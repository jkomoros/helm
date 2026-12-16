/**
 * The page a panel's frame loads: the agent's html, with helm's small bridge
 * put in front of it, under a policy of its own. See `docs/agent-panels.md`,
 * Containing the agent's HTML.
 */

/**
 * The panel's own policy. `sandbox` gives the document an opaque origin even
 * when its address is opened on its own, so it can reach neither the page's
 * storage nor its socket. With no `connect-src`, nothing goes out: no fetch,
 * no socket, no beacon. Images and fonts only from data the agent inlined.
 */
export const PANEL_CSP = "sandbox allow-scripts; default-src 'none'; " +
  "script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; media-src data: blob:; " +
  "form-action 'none'; base-uri 'none'; frame-ancestors 'self'";

/**
 * helm's part of the page: `helm.send()`, the theme, and the panel's height,
 * all by `postMessage` to the page holding the frame. The page checks that
 * each message comes from this frame.
 */
const BRIDGE = `<script>
(() => {
  const post = (message) => parent.postMessage(message, "*");
  // What the agent pushed with update_panel, newest kept, and who listens.
  let data;
  const listeners = [];
  // What the page saved with helm.save, given back after a reload.
  let state;
  const stateListeners = [];
  Object.defineProperty(window, "helm", {
    value: Object.freeze({
      send(value) {
        const text = JSON.stringify(value);
        if (text === undefined) throw new TypeError("helm.send needs a JSON value");
        post({ helm: "send", data: text });
      },
      save(value) {
        const text = JSON.stringify(value);
        if (text === undefined) throw new TypeError("helm.save needs a JSON value");
        state = value;
        post({ helm: "save", state: text });
      },
      on(type, listener) {
        if (typeof listener !== "function") return;
        if (type === "data") listeners.push(listener);
        if (type === "state") stateListeners.push(listener);
      },
      get data() {
        return data;
      },
      get state() {
        return state;
      },
    }),
  });
  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const message = event.data;
    if (!message) return;
    if (message.helm === "data" && typeof message.data === "string") {
      try {
        data = JSON.parse(message.data);
      } catch {
        return;
      }
      for (const listener of listeners) {
        try {
          listener(data);
        } catch (error) {
          console.error(error);
        }
      }
      return;
    }
    if (message.helm === "state") {
      try {
        state = typeof message.state === "string"
          ? JSON.parse(message.state)
          : null;
      } catch {
        state = null;
      }
      for (const listener of stateListeners) {
        try {
          listener(state);
        } catch (error) {
          console.error(error);
        }
      }
      return;
    }
    if (message.helm !== "theme") return;
    for (const [name, value] of Object.entries(message.vars || {})) {
      if (/^--[a-z-]+$/.test(name) && typeof value === "string") {
        document.documentElement.style.setProperty(name, value);
      }
    }
  });
  const size = () => post({
    helm: "size",
    height: Math.ceil(document.documentElement.getBoundingClientRect().height),
  });
  addEventListener("load", size);
  new ResizeObserver(size).observe(document.documentElement);
  post({ helm: "ready" });
})();
</script>
<style>
:root { color-scheme: light dark; }
body { margin: 0; padding: 8px; font: 14px/1.45 system-ui, sans-serif;
  color: var(--text); background: transparent; }
</style>
`;

/** The agent's html with the bridge first, without forcing quirks mode. */
export function panelPage(html: string): string {
  for (
    const pattern of [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i]
  ) {
    const match = pattern.exec(html);
    if (match) {
      const end = match.index + match[0].length;
      return html.slice(0, end) + BRIDGE + html.slice(end);
    }
  }
  return `<!doctype html>${BRIDGE}${html}`;
}
