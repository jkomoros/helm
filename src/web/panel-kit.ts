/**
 * Ready-made parts for a panel's page, so an agent can build a common panel
 * in a few lines instead of writing it all: a ranked list, option cards, a
 * checklist, and a send button that gathers them. Each keeps its own state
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
        description: raw.description, preview: raw.preview };
  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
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
      this.draw();
    }
    toggle(id) {
      if (this.multiple) {
        if (!this.picked.delete(id)) this.picked.add(id);
      } else {
        this.picked = new Set([id]);
      }
      this.draw();
      this.changed();
    }
    draw() {
      this.replaceChildren();
      const grid = el("div", "hk-choices");
      for (const each of this.options) {
        const card = el("button", "hk-card");
        card.type = "button";
        card.setAttribute("aria-pressed", String(this.picked.has(each.id)));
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
        grid.append(card);
      }
      this.append(grid);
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
   * <helm-send label="Use these">: sends one object of every named part's
   * value and every named input's, by name, with helm.send.
   */
  class Send extends HTMLElement {
    connectedCallback() {
      if (this.drawn) return;
      this.drawn = true;
      const button = el("button", "hk-send", this.getAttribute("label") || "Send");
      button.type = "button";
      button.onclick = () => helm.send(collect());
      this.append(button);
    }
  }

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
  customElements.define("helm-send", Send);
  Object.defineProperty(window, "helmCollect", { value: collect });
})();
`;

const STYLE = `
helm-rank, helm-choices, helm-checklist, helm-send { display: block; margin: 6px 0; }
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
.hk-send { margin-top: 4px; padding: 6px 14px; border: 0; border-radius: 6px;
  background: var(--accent); color: white; font: inherit; font-weight: 600;
  cursor: pointer; }
`;

/** The parts, put in a panel's page after the bridge and before the agent's. */
export const PANEL_KIT =
  `<script>${SCRIPT}</script>\n<style>${STYLE}</style>\n`;
