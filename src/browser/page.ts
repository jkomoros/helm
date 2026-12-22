/**
 * One tab, as an agent uses it: read as an outline, clicked and typed in.
 *
 * Only commands a page cannot notice are sent. `Runtime.enable` is never
 * among them: a page can tell when it is on, which is how a driven browser
 * is most often recognised, and sites then refuse the user's sign-in.
 */

import type { Cdp } from "./cdp.ts";

export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  childIds?: string[];
  backendDOMNodeId?: number;
}

/** Roles that say nothing by themselves: their children are shown instead. */
const TRANSPARENT = new Set([
  "none",
  "generic",
  "InlineTextBox",
  "LineBreak",
  "RootWebArea",
  "LayoutTable",
  "LayoutTableRow",
  "LayoutTableCell",
]);

/** Roles an agent acts on, which get a ref. */
const ACTIONABLE = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "menuitem",
  "tab",
  "switch",
  "slider",
  "option",
  "listbox",
  "spinbutton",
]);

/** Roles whose value is what was typed in them. */
const FIELD_ROLES = new Set(["textbox", "searchbox", "combobox", "spinbutton"]);

/** A place for a secret, as the focus hint names it. */
export type SecretField = "password" | "one-time-code";

/** An attribute's value from CDP's flat list of names and values. */
function attributeOf(attributes: string[], name: string): string | null {
  for (let at = 0; at + 1 < attributes.length; at += 2) {
    if (attributes[at].toLowerCase() === name) return attributes[at + 1];
  }
  return null;
}

/** Whether a DOM node, by its name and attributes, is a place for a secret. */
export function secretField(
  nodeName: string,
  attributes: string[],
): SecretField | null {
  if (nodeName.toUpperCase() !== "INPUT") return null;
  const autocomplete = (attributeOf(attributes, "autocomplete") ?? "")
    .toLowerCase().split(/\s+/);
  if (autocomplete.includes("one-time-code")) return "one-time-code";
  if (attributeOf(attributes, "type")?.toLowerCase() === "password") {
    return "password";
  }
  return autocomplete.includes("current-password") ||
      autocomplete.includes("new-password")
    ? "password"
    : null;
}

/** The longest outline given whole; a longer one is cut, and says so. */
export const OUTLINE_MAX = 60_000;

/**
 * An accessibility tree as indented lines. `[ref=N]` names an element to
 * click; N is Chrome's backend id of its DOM node, which lasts as long as the
 * node does.
 */
export function outline(nodes: AxNode[]): string {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: string[] = [];
  const walk = (node: AxNode, depth: number) => {
    const role = String(node.role?.value ?? "");
    const name = String(node.name?.value ?? "").trim();
    const shown = !node.ignored && !TRANSPARENT.has(role) &&
      (role !== "StaticText" || name !== "");
    if (shown) {
      const value = node.value?.value;
      const ref = ACTIONABLE.has(role) && node.backendDOMNodeId
        ? ` [ref=${node.backendDOMNodeId}]`
        : "";
      lines.push(
        "  ".repeat(depth) + (role === "StaticText" ? JSON.stringify(name) : (
          role + (name ? " " + JSON.stringify(name) : "") +
          (value !== undefined && value !== ""
            ? ` value=${JSON.stringify(value)}`
            : "") +
          ref
        )),
      );
    }
    // A named control's text children only repeat its name.
    if (shown && ACTIONABLE.has(role) && name) return;
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) walk(child, shown ? depth + 1 : depth);
    }
  };
  if (nodes[0]) walk(nodes[0], 0);
  const text = lines.join("\n");
  return text.length > OUTLINE_MAX
    ? text.slice(0, OUTLINE_MAX) +
      `\n… cut: the page's outline is ${text.length} characters long.`
    : text;
}

export type Key =
  | "Enter"
  | "Tab"
  | "Escape"
  | "Backspace"
  | "Delete"
  | "ArrowUp"
  | "ArrowDown"
  | "ArrowLeft"
  | "ArrowRight"
  | "PageUp"
  | "PageDown"
  | "Home"
  | "End";

/** Each key's Windows virtual key code, which is what Chrome goes by. */
export const KEYS: Record<Key, number> = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  Delete: 46,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  PageUp: 33,
  PageDown: 34,
  Home: 36,
  End: 35,
};

const LOAD_WAIT_MS = 15_000;

export interface Picture {
  /** Base64. */
  data: string;
  mimeType: string;
}

/**
 * How long a picture is waited for before the tab is made to paint, and how
 * long in all. A Chrome whose window is covered, or whose display sleeps,
 * can stop drawing the tab, and `Page.captureScreenshot` then waits for a
 * frame that never comes.
 */
export const SHOT_STALL_MS = 5_000;
export const SHOT_LIMIT_MS = 20_000;

export interface PageOptions {
  /** Chrome is sending frames of this tab already, for the user's view. */
  casting?: () => boolean;
  stallMs?: number;
  limitMs?: number;
  /**
   * Elements (by backend id) whose value a snapshot never shows: fields the
   * user entered a secret in, whatever they have become since.
   */
  secretRefs?: () => ReadonlySet<number>;
}

/** What a tab is driven through: the connection, or a narrower one. */
export type Connection = Pick<Cdp, "send" | "on">;

export class Page {
  constructor(
    readonly cdp: Connection,
    readonly session: string,
    readonly options: PageOptions = {},
  ) {}

  #send(method: string, params: Record<string, unknown> = {}) {
    return this.cdp.send(method, params, this.session);
  }

  /** Resolves at the tab's next load event, or after `LOAD_WAIT_MS`. */
  #nextLoad(): { loaded: Promise<void>; cancel(): void } {
    let stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const loaded = new Promise<void>((resolve) => {
      stop = this.cdp.on("Page.loadEventFired", (_params, from) => {
        if (from === this.session) resolve();
      });
      timer = setTimeout(resolve, LOAD_WAIT_MS);
    });
    const cancel = () => {
      stop();
      clearTimeout(timer);
    };
    loaded.then(cancel);
    return { loaded, cancel };
  }

  /** Goes to `url` and waits for it to load. Throws if it cannot be reached. */
  async navigate(url: string): Promise<void> {
    await this.#send("Page.enable");
    const { loaded, cancel } = this.#nextLoad();
    try {
      const result = await this.#send("Page.navigate", { url });
      if (typeof result.errorText === "string" && result.errorText) {
        throw new Error(result.errorText);
      }
      await loaded;
    } finally {
      cancel();
    }
  }

  async url(): Promise<string> {
    const { frameTree } = await this.#send("Page.getFrameTree") as {
      frameTree: { frame: { url: string } };
    };
    return frameTree.frame.url;
  }

  /**
   * The page's outline. A text field's value is shown, but never a secret's:
   * each field with a value is asked of its DOM node, all at once, and one
   * that is a password or one-time-code field, or cannot say, or that the
   * user entered a secret in (`secretRefs`, though the page has since
   * revealed it as text), is shown without it.
   */
  async snapshot(): Promise<string> {
    const { nodes } = await this.#send("Accessibility.getFullAXTree") as {
      nodes?: AxNode[];
    };
    const all = nodes ?? [];
    const valued = all.filter((node) =>
      FIELD_ROLES.has(String(node.role?.value ?? "")) &&
      node.value?.value !== undefined && node.value.value !== ""
    );
    const secretRefs = this.options.secretRefs?.() ?? new Set<number>();
    const hidden = await Promise.all(
      valued.map((node) =>
        node.backendDOMNodeId && !secretRefs.has(node.backendDOMNodeId)
          ? this.#isSecretField(node.backendDOMNodeId).catch(() => true)
          : Promise.resolve(true)
      ),
    );
    const drop = new Set(valued.filter((_node, at) => hidden[at]));
    return outline(
      drop.size === 0 ? all : all.map((node) => {
        if (!drop.has(node)) return node;
        const { value: _value, ...rest } = node;
        return rest;
      }),
    );
  }

  /** The centre of an element, scrolled into view, in viewport pixels. */
  async #centre(ref: number): Promise<{ x: number; y: number }> {
    await this.#send("DOM.scrollIntoViewIfNeeded", { backendNodeId: ref });
    const { quads } = await this.#send("DOM.getContentQuads", {
      backendNodeId: ref,
    }) as { quads: number[][] };
    const quad = quads[0];
    if (!quad) throw new Error("it has no box: it is not visible");
    return {
      x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4,
      y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4,
    };
  }

  async clickAt(x: number, y: number): Promise<void> {
    const at = { x, y, button: "left", clickCount: 1 };
    await this.#send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.#send("Input.dispatchMouseEvent", {
      ...at,
      type: "mousePressed",
      buttons: 1,
    });
    await this.#send("Input.dispatchMouseEvent", {
      ...at,
      type: "mouseReleased",
    });
  }

  async click(ref: number): Promise<void> {
    const { x, y } = await this.#centre(ref);
    await this.clickAt(x, y);
  }

  async #isSecretField(ref: number): Promise<boolean> {
    const { node } = await this.#send("DOM.describeNode", {
      backendNodeId: ref,
    }) as { node: { nodeName: string; attributes?: string[] } };
    return secretField(node.nodeName, node.attributes ?? []) !== null;
  }

  /** Whether an element is a password field. */
  async isPassword(ref: number): Promise<boolean> {
    const { node } = await this.#send("DOM.describeNode", {
      backendNodeId: ref,
    }) as { node: { nodeName: string; attributes?: string[] } };
    return attributeOf(node.attributes ?? [], "type")?.toLowerCase() ===
      "password";
  }

  /**
   * What has focus in the page: whether it looks like a place for a secret
   * (a password field, or a field for a one-time code), and its backend id. Asked of the document
   * as it is, with nothing enabled: only the main document's own focus is
   * seen, not one inside a frame or a shadow tree, so it is a hint and
   * nothing more.
   */
  async focusedField(): Promise<
    { field: SecretField | null; ref: number | null } | null
  > {
    const { root } = await this.#send("DOM.getDocument", { depth: 1 }) as {
      root?: { nodeId?: number };
    };
    if (!root?.nodeId) return null;
    const { nodeId } = await this.#send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: ":focus",
    }) as { nodeId?: number };
    if (!nodeId) return null;
    const { node } = await this.#send("DOM.describeNode", { nodeId }) as {
      node?: {
        nodeName?: string;
        attributes?: string[];
        backendNodeId?: number;
      };
    };
    if (!node) return null;
    return {
      field: secretField(node.nodeName ?? "", node.attributes ?? []),
      ref: typeof node.backendNodeId === "number" ? node.backendNodeId : null,
    };
  }

  /**
   * Whether the main document has an element matching `selector`, asked as
   * `focusedField` asks, with nothing enabled and nothing injected; only
   * whether one is there, never what it holds. Rejects on a selector Chrome
   * refuses.
   */
  async has(selector: string): Promise<boolean> {
    const { root } = await this.#send("DOM.getDocument", { depth: 1 }) as {
      root?: { nodeId?: number };
    };
    if (!root?.nodeId) return false;
    const { nodeId } = await this.#send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector,
    }) as { nodeId?: number };
    return Boolean(nodeId);
  }

  /** Types into whatever has focus. */
  async type(text: string): Promise<void> {
    await this.#send("Input.insertText", { text });
  }

  async key(key: Key): Promise<void> {
    const event = {
      key,
      code: key,
      windowsVirtualKeyCode: KEYS[key],
      nativeVirtualKeyCode: KEYS[key],
    };
    // Enter types a carriage return; without the text no form is submitted.
    await this.#send("Input.dispatchKeyEvent", {
      ...event,
      type: key === "Enter" ? "keyDown" : "rawKeyDown",
      ...(key === "Enter" ? { text: "\r" } : {}),
    });
    await this.#send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  }

  async scroll(deltaY: number): Promise<void> {
    const { cssVisualViewport: view } = await this.#send(
      "Page.getLayoutMetrics",
    ) as { cssVisualViewport: { clientWidth: number; clientHeight: number } };
    await this.#send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: view.clientWidth / 2,
      y: view.clientHeight / 2,
      deltaX: 0,
      deltaY,
    });
  }

  /**
   * The viewport as the user would see it. A capture that has not come back
   * within `stallMs` is asked again under a tiny screencast, which makes
   * Chrome draw the tab however its window is hidden; the screencast is
   * stopped once there is a picture or the time is up.
   */
  async screenshot(): Promise<Picture> {
    const capture = () =>
      this.#send("Page.captureScreenshot", { format: "jpeg", quality: 80 })
        .then(({ data }) => ({ data: String(data), mimeType: "image/jpeg" }));
    const stallMs = this.options.stallMs ?? SHOT_STALL_MS;
    const limitMs = this.options.limitMs ?? SHOT_LIMIT_MS;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const after = (ms: number) =>
      new Promise<null>((resolve) =>
        timers.push(setTimeout(resolve, ms, null))
      );
    let stopCast: (() => void) | null = null;
    try {
      const first = capture();
      const quick = await Promise.race([first, after(stallMs)]);
      if (quick) return quick;
      // A view of the tab is casting already, and would lose its frames if
      // this cast were stopped: the capture is only asked again.
      if (!this.options.casting?.()) stopCast = await this.#tinyCast();
      const picture = await Promise.race([
        first,
        capture(),
        after(Math.max(0, limitMs - stallMs)),
      ]);
      if (picture) return picture;
      throw new Error(
        `Chrome took no picture of the page within ${limitMs / 1000} s: ` +
          "its window may be hidden, or the Mac's display asleep.",
      );
    } finally {
      for (const timer of timers) clearTimeout(timer);
      stopCast?.();
    }
  }

  /** A screencast of the smallest frames, each acknowledged so it goes on. */
  async #tinyCast(): Promise<() => void> {
    const unlisten = this.cdp.on("Page.screencastFrame", (params, from) => {
      if (from !== this.session) return;
      this.#send("Page.screencastFrameAck", { sessionId: params.sessionId })
        .catch(() => {});
    });
    const stop = () => {
      unlisten();
      this.#send("Page.stopScreencast").catch(() => {});
    };
    try {
      await this.#send("Page.startScreencast", {
        format: "jpeg",
        quality: 10,
        maxWidth: 16,
        maxHeight: 16,
      });
    } catch {
      // Chrome would not cast: the capture is asked again all the same.
    }
    return stop;
  }
}
