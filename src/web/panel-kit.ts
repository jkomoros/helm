/**
 * Ready-made parts for a panel's page, so an agent can build a common panel
 * in a few lines instead of writing it all: a ranked list, option cards, a
 * checklist, a media player, a live feed that shows its true age, and a mark that offers helm their values to
 * send (helm's own Send sends them). Each keeps its own state
 * across a reload, through the bridge's hook (`panel-page.ts`). See
 * `docs/agent-panels.md`, Step 4.
 *
 * Plain custom elements in the page's own DOM, styled with helm's colours.
 * The page's script runs after these are defined, so it can use them, read
 * their `value`, and listen for `change`.
 */

import { RANK_MERGE } from "./rank-merge.ts";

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
        media: raw.media, model: raw.model, up: raw.up,
        image: raw.image, meta: raw.meta };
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
      if (name) kit.save(name, this.saved ? this.saved() : this.value);
      this.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  /**
   * <helm-rank name="order" items='[...]' removable>: put items in order.
   * By dragging: a mouse anywhere on a row, a finger on its grip at once or
   * anywhere on it after a long press (so the page still scrolls under a
   * finger), near the edge of what is seen scrolling it; or with the up and
   * down buttons, which a keyboard reaches. An item may show an image, a
   * still of a 3D model (one live viewer at a time, on a tap), the agent's
   * markup, and short meta text. With removable, a × on each row; what is
   * removed waits in a closed "Removed (n)" list under it, each with a
   * Restore that puts it back beside the item it was beside. Its value is
   * the ids in order, without those removed. A new list (the items property or attribute) keeps the
   * user's order and removals (mergeRank), and waits for a drag to end.
   */
  ${RANK_MERGE}
  const EDGE = 56;
  const STEP_MAX = 18;
  const edgeStep = (y, top, bottom) => {
    const edge = Math.min(EDGE, (bottom - top) / 4);
    const speed = (into) =>
      Math.max(2, Math.round(STEP_MAX * Math.min(1, into / edge)));
    if (y < top + edge) return -speed(top + edge - y);
    if (y > bottom - edge) return speed(y - (bottom - edge));
    return 0;
  };
  const LONG_PRESS = 350;
  const NOT_A_DRAG =
    "button, a, input, select, textarea, label, helm-model, [contenteditable]";
  // The drag in progress, of whichever list: at most one at a time.
  let dragging = null;
  kit.onAutoscrolled((dy) => {
    if (!dragging) return;
    dragging.asked = 0;
    if (dy) {
      dragging.offset += dy;
      dragging.rank.place();
    }
  });
  class Rank extends Part {
    static get observedAttributes() {
      return ["items"];
    }
    setup() {
      this.shown = [];
      this.removed = [];
      // Where each removed item stood: the ids beside it, for Restore.
      this.places = new Map();
      this.removedOpen = false;
      this.edited = false;
      this.stills = new Map();
      this.viewer = null;
      this.undo = null;
      this.take(json(this, "items", []), false);
      // Not passive, so a drag begun by a long press holds the page still.
      this.addEventListener("touchmove", (event) => {
        if (dragging && dragging.rank === this && event.cancelable) {
          event.preventDefault();
        }
      }, { passive: false });
      this.addEventListener("contextmenu", (event) => {
        if (this.pressing || (dragging && dragging.rank === this)) {
          event.preventDefault();
        }
      });
      this.addEventListener("pointerdown", (event) => this.press(event));
    }
    attributeChangedCallback(name, before, after) {
      if (this.drawn && before !== after) this.items = json(this, "items", []);
    }
    get items() {
      return this.shown.map((each) => each.raw);
    }
    set items(list) {
      if (Array.isArray(list)) this.take(list, true);
    }
    get removable() {
      return this.hasAttribute("removable");
    }
    get value() {
      return this.shown.map((each) => each.id);
    }
    /** Puts these ids first, in this order, removed or not. */
    set value(ids) {
      if (!Array.isArray(ids)) return;
      const wanted = ids.map(String).filter((id) => this.all.has(id));
      this.removed = this.removed.filter((id) => !wanted.includes(id));
      for (const id of wanted) this.places.delete(id);
      const rest = this.shown.filter((each) => !wanted.includes(each.id));
      this.shown = [...wanted.map((id) => this.all.get(id)), ...rest];
      this.draw();
      this.changed();
    }
    saved() {
      return {
        order: this.value,
        removed: this.removed,
        edited: this.edited,
        places: Object.fromEntries(this.places),
      };
    }
    restore(saved) {
      const kept = Array.isArray(saved)
        ? { order: saved, removed: [], edited: true }
        : saved && typeof saved === "object" && Array.isArray(saved.order)
        ? saved
        : null;
      if (!kept) return;
      this.removed = Array.isArray(kept.removed) ? kept.removed.map(String) : [];
      this.edited = kept.edited === true;
      this.places = new Map(
        kept.places && typeof kept.places === "object"
          ? Object.entries(kept.places)
          : [],
      );
      this.arrange(kept.order.map(String));
      this.draw();
    }
    /** A new list from the agent, merged with what the user did. */
    take(list, tell) {
      const items = list.map((raw) => ({ ...item(raw), raw }));
      if (dragging && dragging.rank === this) {
        this.pending = list;
        return;
      }
      const before = JSON.stringify(this.value);
      this.all = new Map(items.map((each) => [each.id, each]));
      this.arrange(this.value);
      if (this.viewer && !this.all.has(this.viewer.id)) this.viewer = null;
      this.draw();
      if (tell && JSON.stringify(this.value) !== before) this.changed();
    }
    arrange(current) {
      const merged = mergeRank(
        current,
        [...this.all.keys()],
        this.removed,
        this.edited,
      );
      this.removed = merged.removed;
      for (const id of this.places.keys()) {
        if (!this.removed.includes(id)) this.places.delete(id);
      }
      if (this.undo && !this.removed.includes(this.undo.id)) this.undo = null;
      this.shown = merged.order.map((id) => this.all.get(id));
    }
    edit() {
      this.edited = true;
      this.draw();
      kit.touched();
      this.changed();
    }
    move(from, to) {
      if (to < 0 || to >= this.shown.length || from === to) return;
      const [moved] = this.shown.splice(from, 1);
      this.shown.splice(to, 0, moved);
      this.undo = null;
      this.edit();
    }
    /** Up or down one, by a button, which keeps the keyboard's place. */
    step(index, by) {
      this.move(index, index + by);
      const row = this.rows()[index + by];
      if (!row) return;
      const [up, down] = row.querySelectorAll(".hk-small");
      const same = by < 0 ? up : down;
      (same && !same.disabled ? same : by < 0 ? down : up)?.focus();
    }
    remove(index) {
      const [gone] = this.shown.splice(index, 1);
      if (!gone) return;
      this.removed.push(gone.id);
      this.places.set(gone.id, {
        before: this.shown[index - 1]?.id ?? null,
        after: this.shown[index]?.id ?? null,
      });
      this.undo = { id: gone.id };
      if (this.viewer && this.viewer.id === gone.id) this.viewer = null;
      this.edit();
      this.querySelector(".hk-rank-undo button")?.focus();
    }
    /** Puts a removed item back, beside what it was beside (placeBack). */
    putBack(id) {
      const back = this.all.get(id);
      if (!back || !this.removed.includes(id)) return this.draw();
      this.removed = this.removed.filter((each) => each !== id);
      const place = this.places.get(id);
      this.places.delete(id);
      if (this.undo && this.undo.id === id) this.undo = null;
      const at = placeBack(this.shown.map((each) => each.id), place);
      this.shown.splice(at, 0, back);
      if (!this.removed.length) this.removedOpen = false;
      this.edit();
      // The keyboard's place: the next Restore, else the row put back.
      const next = this.querySelector(".hk-rank-gone button");
      if (next) next.focus();
      else this.rows()[at]?.querySelector("button")?.focus();
    }
    /** Opens or closes the larger view below an item: one at a time. */
    view(id) {
      if (this.viewer && this.viewer.id === id) this.viewer = null;
      else {
        const each = this.all.get(id);
        let node;
        if (each.model) {
          // Unnamed: its view is not part of the answer.
          node = document.createElement("helm-model");
          node.setAttribute("src", String(each.model));
          const up = each.up ?? this.getAttribute("up");
          if (up) node.setAttribute("up", String(up));
        } else {
          node = el("img", "hk-rank-large");
          node.alt = each.label;
          node.src = helm.media(String(each.image));
        }
        this.viewer = { id, node };
      }
      this.draw();
    }
    thumbSize() {
      return parseFloat(getComputedStyle(this).getPropertyValue("--hk-thumb")) ||
        56;
    }
    /** A still of an item's model, drawn once, on a context of its own. */
    still(each, image) {
      const known = this.stills.get(each.id);
      if (known && known.model === each.model) {
        if (known.url) image.src = known.url;
        else known.wait.push(image);
        return;
      }
      const entry = { model: each.model, url: "", wait: [image] };
      this.stills.set(each.id, entry);
      const size = this.thumbSize();
      import("helm/model")
        .then((module) =>
          module.snapshot(String(each.model), {
            up: each.up ?? this.getAttribute("up") ?? undefined,
            width: size,
            height: size,
          })
        )
        .then((url) => {
          entry.url = url;
          for (const wait of entry.wait) wait.src = url;
          entry.wait = [];
        })
        .catch((error) => {
          console.error("helm: no still of " + each.model, error);
          for (const wait of entry.wait) {
            wait.replaceWith(el("span", "hk-thumb-note", "3D"));
          }
          entry.wait = [];
        });
    }
    rows() {
      return [...this.querySelectorAll(".hk-rank-row")];
    }
    draw() {
      this.replaceChildren();
      const list = el("ol", "hk-rank");
      this.list = list;
      this.shown.forEach((each, index) => {
        const row = el("li", "hk-rank-row");
        row.dataset.id = each.id;
        const grip = el("span", "hk-grip", "⋮⋮");
        grip.title = "Drag to move";
        grip.setAttribute("aria-hidden", "true");
        row.append(grip);
        if (each.image || each.model) {
          const thumb = el("button", "hk-thumb");
          thumb.type = "button";
          thumb.title = each.model ? "Show in 3D" : "Show larger";
          thumb.setAttribute("aria-label", thumb.title + ": " + each.label);
          thumb.setAttribute(
            "aria-expanded",
            String(this.viewer?.id === each.id),
          );
          const image = el("img");
          image.alt = "";
          image.draggable = false;
          if (each.image) {
            image.loading = "lazy";
            image.src = helm.media(String(each.image));
          } else this.still(each, image);
          thumb.append(image);
          thumb.onclick = () => this.view(each.id);
          row.append(thumb);
        }
        if (each.preview) {
          // The agent's own markup, in the agent's own sandboxed page.
          const preview = el("div", "hk-preview hk-rank-preview");
          preview.innerHTML = each.preview;
          row.append(preview);
        }
        const text = el("span", "hk-text");
        // The meta beside the label, at the right, or under it if narrow.
        const head = el("span", "hk-rank-head");
        head.append(el("span", "hk-label", each.label));
        if (each.meta !== undefined && each.meta !== null && each.meta !== "") {
          head.append(el("span", "hk-meta", String(each.meta)));
        }
        text.append(head);
        if (each.description) {
          text.append(el("span", "hk-description", each.description));
        }
        row.append(text);
        const button = (glyph, title, disabled, act) => {
          const node = el("button", "hk-small", glyph);
          node.type = "button";
          node.title = title;
          node.setAttribute("aria-label", title + ": " + each.label);
          node.disabled = disabled;
          node.onclick = act;
          return node;
        };
        row.append(
          button("↑", "Move up", index === 0, () => this.step(index, -1)),
          button("↓", "Move down", index === this.shown.length - 1, () =>
            this.step(index, 1)),
        );
        if (this.removable) {
          const remove = button("×", "Remove", false, () => this.remove(index));
          remove.className = "hk-rank-remove";
          row.append(remove);
        }
        list.append(row);
        if (this.viewer && this.viewer.id === each.id) {
          const holder = el("li", "hk-rank-viewer");
          const close = el("button", "hk-small hk-rank-close", "Close");
          close.type = "button";
          close.onclick = () => this.view(each.id);
          holder.append(this.viewer.node, close);
          list.append(holder);
        }
      });
      this.append(list);
      if (this.undo && this.all.has(this.undo.id)) {
        const id = this.undo.id;
        const line = el("div", "hk-rank-undo",
          "Removed \u201c" + this.all.get(id).label + "\u201d. ");
        const back = el("button", "hk-small", "Undo");
        back.type = "button";
        back.onclick = () => this.putBack(id);
        line.append(back);
        this.append(line);
      }
      this.drawRemoved();
    }
    /** What the user removed, newest first, closed until opened. */
    drawRemoved() {
      const gone = this.removed.filter((id) => this.all.has(id)).reverse();
      if (!gone.length) return;
      const box = el("details", "hk-rank-removed");
      box.open = this.removedOpen;
      box.addEventListener("toggle", () => {
        this.removedOpen = box.open;
      });
      box.append(el("summary", "", "Removed (" + gone.length + ")"));
      const list = el("ul", "hk-rank-gone-list");
      for (const id of gone) {
        const each = this.all.get(id);
        const row = el("li", "hk-rank-gone");
        row.dataset.id = id;
        if (each.image || each.model) {
          const image = el("img", "hk-rank-gone-thumb");
          image.alt = "";
          image.draggable = false;
          if (each.image) {
            image.loading = "lazy";
            image.src = helm.media(String(each.image));
          } else this.still(each, image);
          row.append(image);
        }
        const text = el("span", "hk-text");
        const head = el("span", "hk-rank-head");
        head.append(el("span", "hk-label", each.label));
        if (each.meta !== undefined && each.meta !== null && each.meta !== "") {
          head.append(el("span", "hk-meta", String(each.meta)));
        }
        text.append(head);
        row.append(text);
        const restore = el("button", "hk-small", "Restore");
        restore.type = "button";
        restore.setAttribute("aria-label", "Restore: " + each.label);
        restore.onclick = () => this.putBack(id);
        row.append(restore);
        list.append(row);
      }
      box.append(list);
      this.append(box);
    }

    // Dragging, by pointer events: a mouse, a pen or a finger alike.
    press(event) {
      if (dragging || this.pressing) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const target = event.target instanceof Element ? event.target : null;
      const row = target && target.closest(".hk-rank-row");
      if (!row || !this.contains(row) || target.closest(NOT_A_DRAG)) return;
      const index = this.rows().indexOf(row);
      if (index < 0 || this.shown.length < 2) return;
      const touch = event.pointerType === "touch";
      const grip = !!target.closest(".hk-grip");
      const press = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        row,
        index,
        timer: 0,
      };
      this.pressing = press;
      const begin = () => {
        if (this.pressing !== press) return;
        stop();
        this.begin(press, touch);
      };
      const move = (moved) => {
        if (moved.pointerId !== press.id) return;
        press.y = moved.clientY;
        const far = Math.hypot(moved.clientX - press.x, moved.clientY - press.y0);
        // A finger that moves before the long press is scrolling.
        if (touch && !grip && far > 8) cancel();
        else if (!touch && far > 4) begin();
      };
      press.y0 = press.y;
      const cancel = () => {
        stop();
        this.pressing = null;
      };
      const up = (ended) => {
        if (ended.pointerId === press.id) cancel();
      };
      const stop = () => {
        clearTimeout(press.timer);
        removeEventListener("pointermove", move, true);
        removeEventListener("pointerup", up, true);
        removeEventListener("pointercancel", up, true);
      };
      addEventListener("pointermove", move, true);
      addEventListener("pointerup", up, true);
      addEventListener("pointercancel", up, true);
      if (touch && grip) begin();
      else if (touch) press.timer = setTimeout(begin, LONG_PRESS);
    }
    begin(press, touch) {
      this.pressing = null;
      // The larger view would sit between rows: it goes, for the drag.
      if (this.viewer) {
        this.viewer = null;
        this.draw();
        press.row = this.rows()[press.index];
      }
      const rows = this.rows();
      const listTop = this.list.getBoundingClientRect().top;
      const slots = rows.map((row) => {
        const box = row.getBoundingClientRect();
        return { top: box.top - listTop, height: box.height };
      });
      const gap = slots.length > 1
        ? slots[1].top - (slots[0].top + slots[0].height)
        : 8;
      const row = press.row;
      try {
        row.setPointerCapture(press.id);
      } catch {
        // Moves are still heard on the window.
      }
      row.classList.add("hk-dragging");
      this.classList.add("hk-rank-active");
      if (touch && navigator.vibrate) navigator.vibrate(8);
      const drag = {
        rank: this,
        id: press.id,
        row,
        rows,
        slots,
        step: slots[press.index].height + gap,
        from: press.index,
        to: press.index,
        clientY: press.y,
        offset: 0,
        asked: 0,
        frame: 0,
      };
      drag.start = this.pointerY(drag);
      dragging = drag;
      const move = (event) => {
        if (event.pointerId !== drag.id) return;
        drag.clientY = event.clientY;
        drag.offset = 0;
        this.place();
      };
      const end = (event) => {
        if (event.pointerId !== drag.id) return;
        finish(event.type === "pointerup");
      };
      const finish = (drop) => {
        removeEventListener("pointermove", move, true);
        removeEventListener("pointerup", end, true);
        removeEventListener("pointercancel", end, true);
        cancelAnimationFrame(drag.frame);
        dragging = null;
        this.classList.remove("hk-rank-active");
        const pending = this.pending;
        this.pending = null;
        if (drop && drag.to !== drag.from) this.move(drag.from, drag.to);
        else this.draw();
        if (pending) this.take(pending, true);
      };
      addEventListener("pointermove", move, true);
      addEventListener("pointerup", end, true);
      addEventListener("pointercancel", end, true);
      const tick = () => {
        if (dragging !== drag) return;
        this.scrollNear(drag);
        drag.frame = requestAnimationFrame(tick);
      };
      drag.frame = requestAnimationFrame(tick);
      this.place();
    }
    /** Where the pointer is, down the list, as the page has scrolled. */
    pointerY(drag) {
      return drag.clientY + drag.offset - this.list.getBoundingClientRect().top;
    }
    /** Moves the dragged row with the pointer, and the others aside. */
    place() {
      const drag = dragging;
      if (!drag || drag.rank !== this) return;
      const dy = this.pointerY(drag) - drag.start;
      drag.row.style.transform = "translateY(" + dy + "px)";
      const slots = drag.slots;
      const centre = slots[drag.from].top + slots[drag.from].height / 2 + dy;
      let to = drag.from;
      while (to < slots.length - 1 &&
        centre > slots[to + 1].top + slots[to + 1].height / 2) to++;
      while (to > 0 && centre < slots[to - 1].top + slots[to - 1].height / 2) to--;
      drag.to = to;
      drag.rows.forEach((row, index) => {
        if (index === drag.from) return;
        const shift = index > drag.from && index <= to
          ? -drag.step
          : index < drag.from && index >= to
          ? drag.step
          : 0;
        row.style.transform = shift ? "translateY(" + shift + "px)" : "";
      });
    }
    /**
     * Near the edge of what is seen, scrolls: this page, if it scrolls
     * (a panel full screen), else helm's page around the frame.
     */
    scrollNear(drag) {
      const y = drag.clientY + drag.offset;
      const root = document.scrollingElement || document.documentElement;
      if (root.scrollHeight > innerHeight + 1) {
        const step = edgeStep(y, 0, innerHeight);
        const before = root.scrollTop;
        if (step) root.scrollTop = before + step;
        if (root.scrollTop !== before) {
          this.place();
          return;
        }
      }
      const now = performance.now();
      if (drag.asked && now - drag.asked < 300) return;
      drag.asked = now;
      kit.autoscroll(y);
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
   *
   * In a panel left open (not a question), helm sends the user's edits to
   * the agent by itself once they settle: with auto, always; with manual,
   * never (Send does); with neither, when every named value is a
   * <helm-rank>'s or a <helm-checklist>'s, whose every state is a whole
   * answer. Words, choices and the rest may be half done, so they wait for
   * Send unless the page says auto.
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
    const auto = autoSends();
    // Where its value goes: helm's Send, below the page; an auto page needs
    // no word of its own, since helm says under it what it sent.
    if (sender.note) {
      sender.note.textContent = auto
        ? ""
        : "Send with \u201c" + (label || "Send") + "\u201d, below this page.";
      sender.note.hidden = auto;
    }
    const text = JSON.stringify([values, label, missing, auto]);
    if (text === offered) return;
    offered = text;
    helm.offer(values, { label, missing, auto });
  };
  /** Whether helm sends this page's edits by itself (see above). */
  const autoSends = () => {
    if (sender.hasAttribute("manual")) return false;
    if (sender.hasAttribute("auto")) return true;
    const named = [...document.querySelectorAll("[name]")];
    return named.length > 0 &&
      named.every((node) => node instanceof Rank || node instanceof Checklist);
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
        this.note = el("div", "hk-send-note", "");
        this.append(this.note);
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

  /**
   * <helm-live src="live/frame.jpg" every="1s" live="3s" stale="30s">: a
   * feed that an agent's background process keeps writing, shown by its
   * true age. It asks helm when the file was last written (helm.fileInfo,
   * by helm's own clock), loads it again only when that changes, and shows
   * one of three calm states, none of which ticks by the second:
   * "● LIVE" while the file was written within live; "Paused" past that
   * (with "· last frame 2 min ago", in whole minutes, once a minute old);
   * and past stale, "Stale · last frame 1 h 10 min ago", the image
   * dimmed, so a writer that died never passes for live. LIVE is judged on
   * helm's answers alone, and is given up only when two answers in a row
   * are older than live, so a writer every second or two never flaps. An
   * image is shown; a .json file (or kind="json") is read, as a declared
   * file, into its data property, with a "data" event each time it changes.
   * It asks nothing while the page is not on screen. Its live and stale
   * properties, and a change event when either flips, let the page react.
   */
  const duration = (text, fallback) => {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(ms|s|m|h)?\s*$/.exec(text || "");
    if (!match) return fallback;
    const unit = { ms: 1, s: 1000, m: 60000, h: 3600000 }[match[2] || "s"];
    return Number(match[1]) * unit;
  };
  /** An age in whole minutes or coarser: it changes once a minute at most. */
  const ago = (ms) => {
    const m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) return "under a minute ago";
    if (m < 60) return m + " min ago";
    const h = Math.floor(m / 60);
    if (h < 24) return h + " h" + (m % 60 ? " " + (m % 60) + " min" : "") +
      " ago";
    const d = Math.floor(h / 24);
    return d + " d" + (h % 24 ? " " + (h % 24) + " h" : "") + " ago";
  };
  class Live extends HTMLElement {
    connectedCallback() {
      if (!this.drawn) {
        this.drawn = true;
        this.classList.add("hk-live");
        const src = this.getAttribute("src") || "";
        const kind = this.getAttribute("kind") ||
          (/\.json$/i.test(src) ? "json" : IMAGE.test(src) ? "image" : "file");
        this.kind = kind;
        this.stage = el("div", "hk-live-stage");
        if (kind === "image") {
          this.img = el("img", "hk-live-img");
          this.img.alt = this.getAttribute("alt") || "";
          this.stage.append(this.img);
        }
        this.badge = el("span", "hk-live-badge", "…");
        this.stage.append(this.badge);
        this.prepend(this.stage);
        this.mtime = null;
        this.stale = false;
        this.live = false;
        this.over = 0;
        this.data = undefined;
        this.onVisible = () => {
          if (!document.hidden) this.poll();
        };
      }
      document.addEventListener("visibilitychange", this.onVisible);
      this.ticker = setInterval(() => this.draw(), 1000);
      this.poll();
    }
    disconnectedCallback() {
      document.removeEventListener("visibilitychange", this.onVisible);
      clearInterval(this.ticker);
      clearTimeout(this.timer);
    }
    get every() {
      return Math.max(500, duration(this.getAttribute("every"), 1000));
    }
    get liveFor() {
      return duration(this.getAttribute("live"), 3000);
    }
    get staleAfter() {
      return duration(this.getAttribute("stale"), 30000);
    }
    /** How old the file is now, by helm's clock at the last answer. */
    get age() {
      if (this.mtime === null || this.asked === undefined) return null;
      return this.serverNow - this.mtime + (performance.now() - this.asked);
    }
    async poll() {
      clearTimeout(this.timer);
      if (!this.isConnected) return;
      // Nothing is asked while no one can see it; seen again, it asks.
      if (!document.hidden && !this.polling) {
        this.polling = true;
        try {
          await this.fetchInfo();
        } catch (error) {
          console.error("helm-live: could not ask about " +
            this.getAttribute("src"), error);
        } finally {
          this.polling = false;
        }
      }
      if (this.isConnected) {
        this.timer = setTimeout(() => this.poll(), this.every);
      }
    }
    async fetchInfo() {
      const src = this.getAttribute("src") || "";
      const info = await helm.fileInfo(src);
      if (!info || typeof info.mtime !== "number") {
        this.missing = true;
        this.over = 2;
        this.draw();
        return;
      }
      const first = this.asked === undefined;
      this.missing = false;
      this.serverNow = info.now;
      this.asked = performance.now();
      const changed = info.mtime !== this.mtime || info.size !== this.size;
      this.mtime = info.mtime;
      this.size = info.size;
      // LIVE is judged on answers alone, not on the age counted between
      // them, and dropped only on the second old answer in a row (or the
      // first, for a feed already old when the page opens).
      this.over = info.now - info.mtime <= this.liveFor
        ? 0
        : first ? 2 : this.over + 1;
      if (changed) await this.load(src);
      this.draw();
    }
    async load(src) {
      const tag = "v=" + this.mtime + "-" + this.size;
      if (this.img) {
        const url = helm.media(src);
        const next = new Image();
        next.onload = () => { this.img.src = next.src; };
        next.src = url + "&" + tag;
      } else if (this.kind === "json") {
        try {
          const response = await fetch(helm.file(src), { cache: "no-store" });
          if (!response.ok) return;
          this.data = await response.json();
          this.dispatchEvent(new CustomEvent("data", { detail: this.data }));
        } catch (error) {
          console.error("helm-live: " + src + " is not JSON", error);
        }
      }
    }
    draw() {
      const age = this.age;
      const what = this.kind === "image" ? "frame" : "update";
      let stale, live = false, text;
      if (this.missing || age === null) {
        stale = true;
        text = this.missing === undefined
          ? "…"
          : this.mtime === null ? "No feed" : "Feed gone · last " + what +
            " " + ago(age ?? 0);
      } else {
        stale = age > this.staleAfter;
        // An answer that never came (helm unreachable) ends LIVE too.
        const silent = performance.now() - this.asked >
          2 * Math.max(this.liveFor, this.every) + 1000;
        live = !stale && this.over < 2 && !silent;
        text = live
          ? "● " + (this.getAttribute("label") || "LIVE")
          : (stale ? "Stale" : "Paused") +
            (stale || age >= 60000 ? " · last " + what + " " + ago(age) : "");
      }
      if (this.badge.textContent !== text) this.badge.textContent = text;
      // Not "stale" or "live": those attributes are the limits the agent set.
      this.toggleAttribute("data-stale", stale);
      this.toggleAttribute("data-live", live);
      if (stale !== this.stale || live !== this.live) {
        this.stale = stale;
        this.live = live;
        this.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
    get value() {
      return {
        mtime: this.mtime,
        age: this.age,
        live: this.live,
        stale: this.stale,
      };
    }
  }

  customElements.define("helm-rank", Rank);
  customElements.define("helm-choices", Choices);
  customElements.define("helm-checklist", Checklist);
  customElements.define("helm-media", Media);
  customElements.define("helm-model", Model);
  customElements.define("helm-send", Send);
  customElements.define("helm-live", Live);
  Object.defineProperty(window, "helmCollect", { value: collect });
})();
`;

const STYLE = `
helm-rank, helm-choices, helm-checklist, helm-media, helm-model, helm-send,
helm-live {
  display: block; margin: 6px 0; }
.hk-live-stage { position: relative; min-height: 28px; }
.hk-live-img { display: block; width: 100%; height: auto; border-radius: 8px;
  transition: opacity .3s, filter .3s; }
.hk-live-badge { position: absolute; top: 6px; left: 6px; padding: 2px 8px;
  border-radius: 4px; background: #c62828; color: #fff;
  font: 600 11.5px system-ui, sans-serif; font-variant-numeric: tabular-nums;
  white-space: nowrap; }
helm-live:not([data-live]) .hk-live-badge { background: #444c; color: #fff; }
helm-live[data-stale] .hk-live-img { opacity: .45; filter: grayscale(1); }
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
helm-rank { --hk-thumb: 56px; }
.hk-rank-row { position: relative; touch-action: manipulation;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
.hk-rank-row img { -webkit-user-drag: none; }
.hk-rank-active .hk-rank-row { transition: transform 0.15s ease; }
.hk-rank-active .hk-rank-row.hk-dragging { transition: none; z-index: 1;
  opacity: 0.92; box-shadow: 0 6px 18px rgb(0 0 0 / 0.25);
  border-color: var(--accent); cursor: grabbing; }
.hk-grip { color: var(--muted); cursor: grab; user-select: none;
  touch-action: none; padding: 8px 4px; margin: -8px -2px; }
.hk-thumb { flex: none; width: var(--hk-thumb); height: var(--hk-thumb);
  padding: 0; border: 1px solid var(--line); border-radius: 6px;
  overflow: hidden; background: var(--bg); cursor: zoom-in;
  display: flex; align-items: center; justify-content: center; }
.hk-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.hk-thumb[aria-expanded="true"] { border-color: var(--accent); }
.hk-thumb-note { color: var(--muted); font-size: 12px; }
.hk-rank-preview { flex: none; max-width: 40%; }
.hk-rank-head { display: flex; flex-wrap: wrap; align-items: baseline;
  justify-content: space-between; column-gap: 8px; }
.hk-rank-head .hk-label { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 480px) {
  helm-rank { --hk-thumb: 44px; }
  .hk-rank-row { gap: 6px; padding: 6px; }
  .hk-rank-row .hk-small { padding: 1px 5px; }
}
.hk-meta { flex: none; margin-left: auto; color: var(--muted); font-size: 12.5px;
  font-variant-numeric: tabular-nums; white-space: nowrap; }
.hk-rank-viewer { position: relative; margin: -2px 0 6px;
  list-style: none; }
.hk-rank-viewer helm-model { margin: 0; }
.hk-rank-close { position: absolute; right: 6px; bottom: 6px; z-index: 1; }
.hk-rank-large { display: block; max-width: 100%; max-height: 70vh;
  margin: 0 auto; border-radius: 8px; }
.hk-rank-undo { margin: 4px 0; font-size: 12.5px; color: var(--muted); }
.hk-rank-remove { flex: none; display: inline-flex; align-items: center;
  justify-content: center; width: 30px; height: 30px; margin-left: 2px;
  padding: 0; border: 1px solid var(--line); border-radius: 6px;
  background: var(--bg); color: var(--muted); font: inherit;
  font-size: 20px; line-height: 1; cursor: pointer; }
.hk-rank-remove:hover { color: var(--text); border-color: var(--muted); }
.hk-rank-removed { margin: 6px 0 0; color: var(--muted); font-size: 13px; }
.hk-rank-removed > summary { cursor: pointer; padding: 6px 2px;
  width: fit-content; user-select: none; -webkit-user-select: none; }
.hk-rank-gone-list { list-style: none; margin: 0; padding: 0; }
.hk-rank-gone { display: flex; align-items: center; gap: 8px; margin: 4px 0;
  padding: 4px 8px; border: 1px dashed var(--line); border-radius: 8px; }
.hk-rank-gone .hk-label { font-weight: 500; }
.hk-rank-gone-thumb { flex: none; width: 28px; height: 28px; object-fit: cover;
  border-radius: 4px; }
/*
 * A finger's width around the small buttons, without taking that room: where
 * the pointer is coarse, or the screen a phone's (headless Chrome, as the
 * check drives it, never reports a coarse pointer).
 */
@media (pointer: coarse), (max-width: 480px) {
  .hk-rank-remove { width: 36px; height: 36px; }
  .hk-rank-row .hk-small, .hk-rank-gone .hk-small, .hk-rank-undo .hk-small,
  .hk-rank-remove { position: relative; }
  .hk-rank-row .hk-small::after, .hk-rank-gone .hk-small::after,
  .hk-rank-undo .hk-small::after { content: ""; position: absolute;
    inset: -10px -3px; }
  .hk-rank-remove::after { content: ""; position: absolute; inset: -4px; }
  .hk-rank-removed > summary { padding: 10px 2px; }
}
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
