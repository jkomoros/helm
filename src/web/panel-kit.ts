/**
 * Ready-made parts for a panel's page, so an agent can build a common panel
 * in a few lines instead of writing it all: a ranked list, option cards, a
 * checklist, a media player, and a mark that offers helm their values to
 * send (helm's own Send sends them). Each keeps its own state
 * across a reload, through the bridge's hook (`panel-page.ts`). See
 * `docs/agent-panels.md`, Step 4.
 *
 * Plain custom elements in the page's own DOM, styled with helm's colours.
 * The page's script runs after these are defined, so it can use them, read
 * their `value`, and listen for `change`.
 */

const SCRIPT = String.raw`
(() => {
  const kit = window.__helmKit;
  delete window.__helmKit;
  const parts = new Map();
  let restored = null;
  kit.onRestore((saved) => {
    restored = saved;
    for (const [name, part] of parts) {
      if (name in saved) part.restore(saved[name]);
    }
  });

  const json = (element, name, fallback) => {
    const text = element.getAttribute(name);
    if (text === null) return fallback;
    try {
      return JSON.parse(text);
    } catch {
      console.error("helm: " + element.localName + " " + name + " is not JSON");
      return fallback;
    }
  };
  // An item may be a string, or {id?, label, description?}.
  const item = (raw) =>
    typeof raw === "string"
      ? { id: raw, label: raw }
      : { id: String(raw.id ?? raw.label), label: String(raw.label ?? raw.id),
        description: raw.description, preview: raw.preview,
        media: raw.media, model: raw.model, up: raw.up };
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  // A player for a media file of the session's, by its path (helm.media):
  // a video unless the name, or kind, says a sound or an image.
  const AUDIO = /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|weba)$/i;
  const IMAGE = /\.(png|jpe?g|gif|webp|avif)$/i;
  const player = (path, kind) => {
    const tag = kind === "image" || (!kind && IMAGE.test(path))
      ? "img"
      : kind === "audio" || (!kind && AUDIO.test(path)) ? "audio" : "video";
    const node = el(tag, "hk-media");
    if (tag !== "img") {
      node.controls = true;
      node.preload = "metadata";
      // Else an iPhone plays it full screen, over helm's page.
      node.setAttribute("playsinline", "");
      // A file this browser cannot play, or that is not there, is said in
      // words: a black box with dead controls tells the user nothing.
      const fail = (why) => {
        if (node.hidden) return;
        node.hidden = true;
        node.after(el("div", "hk-media-error", why + " (" + path + ")"));
      };
      node.addEventListener("error", () =>
        fail("This file cannot be played here: it is missing, or in a " +
          "format this browser does not play."));
      // Sound alone from what should be a video: its picture's format.
      if (tag === "video") {
        node.addEventListener("loadedmetadata", () => {
          if (node.videoWidth === 0) {
            node.after(el("div", "hk-media-error", "This browser cannot " +
              "show this video's picture; only its sound plays. (" + path + ")"));
          }
        });
      }
    }
    // A video starts a moment in: an iPhone draws no picture for one that
    // has not played, only a black box, and four takes look alike.
    node.src = helm.media(path) + (tag === "video" ? "#t=0.001" : "");
    return node;
  };

  /** A part with a name keeps its value across a reload. */
  class Part extends HTMLElement {
    connectedCallback() {
      if (!this.drawn) {
        this.drawn = true;
        this.setup();
      }
      const name = this.getAttribute("name");
      if (name) {
        parts.set(name, this);
        if (restored && name in restored) this.restore(restored[name]);
      }
    }
    changed() {
      const name = this.getAttribute("name");
      if (name) kit.save(name, this.value);
      this.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  /** <helm-rank name="order" items='["a","b"]'>: put items in order. */
  class Rank extends Part {
    setup() {
      this.items = json(this, "items", []).map(item);
      this.draw();
    }
    get value() {
      return this.items.map((each) => each.id);
    }
    set value(ids) {
      this.restore(ids);
    }
    restore(ids) {
      if (!Array.isArray(ids)) return;
      const byId = new Map(this.items.map((each) => [each.id, each]));
      const kept = ids.filter((id) => byId.has(id)).map((id) => byId.get(id));
      const rest = this.items.filter((each) => !ids.includes(each.id));
      this.items = [...kept, ...rest];
      this.draw();
    }
    move(from, to) {
      if (to < 0 || to >= this.items.length || from === to) return;
      const [moved] = this.items.splice(from, 1);
      this.items.splice(to, 0, moved);
      this.draw();
      kit.touched();
      this.changed();
      this.querySelectorAll(".hk-rank-row")[to]?.querySelector("button")?.focus();
    }
    draw() {
      this.replaceChildren();
      const list = el("ol", "hk-rank");
      this.items.forEach((each, index) => {
        const row = el("li", "hk-rank-row");
        row.draggable = true;
        row.append(el("span", "hk-grip", "⋮⋮"));
        const text = el("span", "hk-text");
        text.append(el("span", "hk-label", each.label));
        if (each.description) {
          text.append(el("span", "hk-description", each.description));
        }
        row.append(text);
        const up = el("button", "hk-small", "↑");
        up.type = "button";
        up.title = "Move up";
        up.disabled = index === 0;
        up.onclick = () => this.move(index, index - 1);
        const down = el("button", "hk-small", "↓");
        down.type = "button";
        down.title = "Move down";
        down.disabled = index === this.items.length - 1;
        down.onclick = () => this.move(index, index + 1);
        row.append(up, down);
        row.addEventListener("dragstart", (event) => {
          event.dataTransfer.setData("text/plain", String(index));
          row.classList.add("hk-dragging");
        });
        row.addEventListener("dragend", () => row.classList.remove("hk-dragging"));
        row.addEventListener("dragover", (event) => event.preventDefault());
        row.addEventListener("drop", (event) => {
          event.preventDefault();
          this.move(Number(event.dataTransfer.getData("text/plain")), index);
        });
        list.append(row);
      });
      this.append(list);
    }
  }

  /**
   * <helm-choices name="layout" options='[{"label":"A","preview":"<b>A</b>"}]'
   * multiple>: pick one card, or several.
   */
  class Choices extends Part {
    setup() {
      this.options = json(this, "options", []).map(item);
      this.picked = new Set();
      this.draw();
    }
    get multiple() {
      return this.hasAttribute("multiple");
    }
    get value() {
      const ids = this.options.filter((each) => this.picked.has(each.id))
        .map((each) => each.id);
      return this.multiple ? ids : ids[0] ?? null;
    }
    set value(value) {
      this.restore(value);
    }
    restore(value) {
      const ids = Array.isArray(value) ? value : value == null ? [] : [value];
      this.picked = new Set(ids.map(String));
      this.mark();
    }
    toggle(id) {
      if (this.multiple) {
        if (!this.picked.delete(id)) this.picked.add(id);
      } else {
        this.picked = new Set([id]);
      }
      this.mark();
      kit.touched();
      this.changed();
    }
    mark() {
      for (const [id, card] of this.cards) {
        card.setAttribute("aria-pressed", String(this.picked.has(id)));
      }
    }
    // Drawn once: a player redrawn at each pick would stop playing.
    draw() {
      this.replaceChildren();
      this.cards = new Map();
      const grid = el("div", "hk-choices");
      for (const each of this.options) {
        const card = el("button", "hk-card");
        card.type = "button";
        if (each.preview) {
          // The agent's own markup, in the agent's own sandboxed page.
          const preview = el("div", "hk-preview");
          preview.innerHTML = each.preview;
          card.append(preview);
        }
        card.append(el("span", "hk-label", each.label));
        if (each.description) {
          card.append(el("span", "hk-description", each.description));
        }
        card.onclick = () => this.toggle(each.id);
        this.cards.set(each.id, card);
        if (each.media || each.model) {
          // Above the card, not in it: its controls are its own.
          const option = el("div", "hk-option");
          if (each.model) {
            // A model of its own, unnamed: its view is not part of the answer.
            const model = document.createElement("helm-model");
            model.setAttribute("src", String(each.model));
            const up = each.up ?? this.getAttribute("up");
            if (up) model.setAttribute("up", String(up));
            option.append(model, card);
          } else option.append(player(String(each.media)), card);
          grid.append(option);
        } else grid.append(card);
      }
      this.append(grid);
      this.mark();
    }
  }

  /** <helm-checklist name="keep" items='[...]' checked='[...]'>: tick items. */
  class Checklist extends Part {
    setup() {
      this.items = json(this, "items", []).map(item);
      const checked = json(this, "checked", []);
      this.checked = new Set(
        checked === true ? this.items.map((each) => each.id) : checked.map(String),
      );
      this.draw();
    }
    get value() {
      return this.items.filter((each) => this.checked.has(each.id))
        .map((each) => each.id);
    }
    set value(ids) {
      this.restore(ids);
    }
    restore(ids) {
      if (!Array.isArray(ids)) return;
      this.checked = new Set(ids.map(String));
      this.draw();
    }
    draw() {
      this.replaceChildren();
      const list = el("div", "hk-checklist");
      for (const each of this.items) {
        const row = el("label", "hk-check");
        const box = el("input");
        box.type = "checkbox";
        box.checked = this.checked.has(each.id);
        box.onchange = () => {
          if (box.checked) this.checked.add(each.id);
          else this.checked.delete(each.id);
          kit.touched();
          this.changed();
        };
        const text = el("span", "hk-text");
        text.append(el("span", "hk-label", each.label));
        if (each.description) {
          text.append(el("span", "hk-description", each.description));
        }
        row.append(box, text);
        list.append(row);
      }
      this.append(list);
    }
  }

  /**
   * <helm-media name="cut" src="renders/cut.mp4">: a player for a video, a
   * sound or an image of the session's. Its value is {t}, the seconds played
   * to, so a note sent beside it is a comment at a timecode.
   */
  class Media extends Part {
    setup() {
      this.player = player(
        this.getAttribute("src") || "",
        this.getAttribute("kind"),
      );
      this.timed = this.player.localName !== "img";
      if (this.timed) {
        for (const type of ["pause", "seeked"]) {
          this.player.addEventListener(type, () => this.changed());
        }
      }
      this.append(this.player);
    }
    get value() {
      // The moment in that a video starts at is none.
      const t = this.player.currentTime;
      return this.timed ? { t: t < 0.01 ? 0 : Math.round(t * 1000) / 1000 } : null;
    }
    set value(value) {
      this.restore(value);
    }
    restore(value) {
      const t = value && typeof value === "object" ? Number(value.t) : NaN;
      if (!this.timed || !(t >= 0)) return;
      const seek = () => {
        if (Math.abs(this.player.currentTime - t) > 0.01) {
          this.player.currentTime = t;
        }
      };
      if (this.player.readyState >= 1) seek();
      else this.player.addEventListener("loadedmetadata", seek, { once: true });
      // An iPhone goes to the moment in that the address names (player)
      // after the file's facts load, over a seek made as they did: for a
      // little while, a player found back at its start is put where it was.
      this.wanted = t;
      if (t > 0.01 && !this.settling) {
        const settle = () => {
          if (this.player.currentTime < 0.01 && !this.player.seeking) {
            this.player.currentTime = this.wanted;
          }
        };
        this.player.addEventListener("seeked", settle);
        this.settling = true;
        const end = () => this.player.removeEventListener("seeked", settle);
        const started = () => setTimeout(end, 3000);
        if (this.player.readyState >= 1) started();
        else this.player.addEventListener("loadedmetadata", started, { once: true });
      }
    }
  }

  /**
   * <helm-model name="view" src="out/part.stl" up="z">: an interactive 3D
   * model of a file the agent declared for the page (docs/rich-views.md).
   * Its value is {camera, pick}: the view, and the point last tapped, in the
   * file's own coordinates. The drawing is a module helm carries
   * (vendor/helm-model@1/model.js), imported only once a model is on the
   * page, through the import map.
   */
  class Model extends Part {
    static get observedAttributes() {
      return ["src", "kind", "up", "color", "layers"];
    }
    setup() {
      this.classList.add("hk-model");
      this.textContent = "Loading the 3D viewer…";
      import("helm/model").then((module) => {
        this.view = module.mount(this, {
          save: (value) => {
            this.state = value;
            this.changed();
          },
          initial: this.state,
        });
      }).catch((error) => {
        console.error(error);
        this.textContent = "This page cannot draw 3D models.";
      });
    }
    get src() {
      return this.getAttribute("src") || "";
    }
    set src(path) {
      this.setAttribute("src", path);
    }
    get value() {
      return this.state ?? null;
    }
    set value(value) {
      this.restore(value);
    }
    restore(value) {
      this.state = value && typeof value === "object" ? value : null;
      if (this.view) this.view.restore(this.state);
    }
    /** Reads the same file again, keeping the view. */
    reload() {
      if (this.view) this.view.reload();
    }
    attributeChangedCallback(name, before, after) {
      if (this.view && before !== after) this.view.update(name);
    }
  }

  /**
   * <helm-send label="Use these">: says which answer the page gives. It
   * draws no button: it offers helm one object of every named part's value
   * and every named input's, by name, each time one changes (helm.offer),
   * and helm's own Send, outside the page, takes its label. The offer is
   * not ready while nothing is filled in (unless allow-empty), while a name
   * in require="why pick" is empty, or while its check(values) function
   * gives a reason.
   */
  let sender = null;
  let offered;
  let scheduled = false;
  const empty = (value) =>
    value == null || value === "" ||
    (Array.isArray(value) && value.length === 0);
  const report = () => {
    scheduled = false;
    if (!sender || !sender.isConnected) return;
    const values = collect();
    let missing = "";
    try {
      const said = typeof sender.check === "function"
        ? sender.check(values)
        : null;
      if (typeof said === "string" && said) missing = said;
    } catch (error) {
      console.error(error);
    }
    if (!missing) {
      const needed = (sender.getAttribute("require") || "").split(/\s+/)
        .filter((name) => name && empty(values[name]));
      if (needed.length > 0) missing = "Still needed: " + needed.join(", ");
      else if (
        !sender.hasAttribute("allow-empty") &&
        Object.values(values).every(empty)
      ) missing = "Nothing filled in yet";
    }
    const label = sender.getAttribute("label") || "";
    const text = JSON.stringify([values, label, missing]);
    if (text === offered) return;
    offered = text;
    helm.offer(values, { label, missing });
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(report, 0);
  };
  class Send extends HTMLElement {
    connectedCallback() {
      if (!this.drawn) {
        this.drawn = true;
        const label = this.getAttribute("label") || "Send";
        this.append(el("div", "hk-send-note",
          "Send with \u201c" + label + "\u201d, below this page."));
      }
      if (!sender || !sender.isConnected) sender = this;
      schedule();
    }
    /** Offers again, after a value was set from script. */
    refresh() {
      schedule();
    }
  }
  for (const type of ["input", "change"]) {
    document.addEventListener(type, schedule, true);
  }
  document.addEventListener("DOMContentLoaded", schedule);
  kit.onRestore(schedule);

  /** Every named part's and input's value, by name. */
  function collect() {
    const values = {};
    for (const node of document.querySelectorAll("[name]")) {
      const name = node.getAttribute("name");
      if (node instanceof Part) values[name] = node.value;
      else if (node instanceof HTMLInputElement) {
        if (node.type === "checkbox") values[name] = node.checked;
        else if (node.type === "radio") {
          if (node.checked) values[name] = node.value;
        } else if (node.type === "number" || node.type === "range") {
          values[name] = node.valueAsNumber;
        } else values[name] = node.value;
      } else if (
        node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement
      ) values[name] = node.value;
    }
    return values;
  }

  customElements.define("helm-rank", Rank);
  customElements.define("helm-choices", Choices);
  customElements.define("helm-checklist", Checklist);
  customElements.define("helm-media", Media);
  customElements.define("helm-model", Model);
  customElements.define("helm-send", Send);
  Object.defineProperty(window, "helmCollect", { value: collect });
})();
`;

const STYLE = `
helm-rank, helm-choices, helm-checklist, helm-media, helm-model, helm-send {
  display: block; margin: 6px 0; }
.hk-model { border: 1px solid var(--line); border-radius: 8px;
  overflow: hidden; color: var(--muted); font-size: 12.5px; }
.hk-model-stage { position: relative; min-height: 120px;
  background: center / 100% 100% no-repeat; }
.hk-model-canvas { display: block; width: 100%; height: 100%; }
.hk-model-live { border-color: var(--accent); }
.hk-model-note { position: absolute; left: 8px; bottom: 6px;
  pointer-events: none; }
.hk-model-done { position: absolute; right: 6px; top: 6px; }
.hk-model-layers { display: flex; gap: 8px; align-items: center;
  padding: 4px 8px 6px; border-top: 1px solid var(--line); }
.hk-model-layers[hidden] { display: none; }
.hk-model-layers input { flex: 1; min-width: 0; }
.hk-model-layers span { font-variant-numeric: tabular-nums; white-space: nowrap; }
.hk-media { display: block; width: 100%; max-height: 70vh; border-radius: 6px; }
video.hk-media { background: #000; }
.hk-media[hidden] { display: none; }
.hk-media-error { padding: 10px 12px; border: 1px dashed var(--line);
  border-radius: 6px; color: var(--muted); font-size: 12.5px;
  overflow-wrap: anywhere; }
img.hk-media { width: auto; max-width: 100%; }
.hk-option { display: flex; flex-direction: column; gap: 4px; }
.hk-choices:has(.hk-option) {
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); }
.hk-rank { list-style: none; margin: 0; padding: 0; counter-reset: hk; }
.hk-rank-row { display: flex; align-items: center; gap: 8px; margin: 4px 0;
  padding: 6px 8px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--raised); counter-increment: hk; }
.hk-rank-row::before { content: counter(hk); min-width: 1.2em;
  color: var(--muted); font-variant-numeric: tabular-nums; }
.hk-rank-row.hk-dragging { opacity: 0.5; }
.hk-grip { color: var(--muted); cursor: grab; user-select: none; }
.hk-text { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.hk-label { font-weight: 600; }
.hk-description { font-size: 12.5px; color: var(--muted); }
.hk-small { border: 1px solid var(--line); background: var(--bg);
  color: var(--text); border-radius: 6px; padding: 1px 7px; cursor: pointer; }
.hk-small:disabled { opacity: 0.35; cursor: default; }
.hk-choices { display: grid; gap: 8px;
  grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); }
.hk-card { display: flex; flex-direction: column; gap: 4px; text-align: left;
  padding: 8px 10px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--raised); color: var(--text); font: inherit; cursor: pointer; }
.hk-card:hover { border-color: var(--accent); }
.hk-card[aria-pressed="true"] { border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, var(--raised)); }
.hk-preview { border-radius: 6px; overflow: hidden; }
.hk-checklist { display: flex; flex-direction: column; gap: 4px; }
.hk-check { display: flex; gap: 8px; align-items: baseline; cursor: pointer; }
.hk-send-note { margin-top: 4px; font-size: 12.5px; color: var(--muted); }
`;

/** The parts, put in a panel's page after the bridge and before the agent's. */
export const PANEL_KIT =
  `<script>${SCRIPT}</script>\n<style>${STYLE}</style>\n`;
