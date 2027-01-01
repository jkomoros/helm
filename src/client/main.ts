/** The page's entry point: defining the elements is all it takes. */
import "./app.ts";
import { autosize, composerMax } from "./autosize.ts";
import { installImagePreview } from "./image-preview.ts";
import { onResume, repaint } from "./resume.ts";

// A thumbnail hovered (or long-pressed) is shown large.
installImagePreview();

// So that a reload while helm is restarting shows "restarting" and comes
// back by itself, not a blank page (src/web/service-worker.ts). A WebView
// without service workers has the Mac app's own wait instead.
navigator.serviceWorker?.register("/sw.js").catch(() => {});

// The page fills the part of the screen that shows. CSS pins it to the
// screen's edges, which the browser keeps right through a rotation or a
// foldable opening out. Only the iOS keyboard needs more: it covers the page
// rather than shortening it, and pans the page up to show the field being
// typed in. So while the visual viewport is much shorter than the layout
// viewport (a keyboard is up), the page follows it: its top and height, into
// --app-top and --app-height, which styles.css reads. Otherwise, and
// pinch-zoomed, it is left to CSS: a height set here at any other time can go
// stale (iOS reports one late after the screen changes shape) and leave the
// foot of the page off the screen. data-soft-keyboard says the keyboard is
// up, so the session pane can give the message box the little room there is
// (styles.css, "Typing above the iOS keyboard"). Not data-keyboard: that one
// says a hardware keyboard has driven the device.
const viewport = globalThis.visualViewport;
if (viewport) {
  const root = document.documentElement.style;
  // The message box is reshaped when the keyboard comes or goes (wider,
  // taller allowed), so its height is measured again for its text.
  const reshape = (up: boolean) => {
    const root = document.documentElement;
    if (up === (root.dataset.softKeyboard !== undefined)) return;
    if (up) root.dataset.softKeyboard = "";
    else delete root.dataset.softKeyboard;
    requestAnimationFrame(() => {
      for (
        const box of document.querySelectorAll<HTMLTextAreaElement>(
          ".pane.session > .composer textarea",
        )
      ) autosize(box, composerMax());
    });
  };
  // A full-screen panel is fitted to the screen above the keyboard, and
  // scrolls within itself: the field the keyboard came for (helm's box, or
  // the panel's frame) may be left below its fold, where iOS, which pans
  // the page for a field, does not look. So once the room changes, the
  // field is brought into view.
  let room = 0;
  const showField = () => {
    if (viewport.height === room) return;
    room = viewport.height;
    requestAnimationFrame(() => {
      const field = document.activeElement;
      if (field instanceof HTMLElement && field.closest(".panel-fullscreen")) {
        field.scrollIntoView({ block: "nearest" });
      }
    });
  };
  // The keyboard is up only while a field has the focus: a viewport still
  // short once nothing has it is a stale report (iOS can leave one after
  // the screen changes shape, a foldable opening out mid-typing), not a
  // keyboard, and following it would leave the foot of the screen empty.
  const typing = () => typingField(document.activeElement);
  const follow = () => {
    const keyboard = document.documentElement.clientHeight - viewport.height;
    // A locked phone's page is hidden, and its viewport may say anything
    // (resume.ts): no keyboard is up then, so CSS alone sizes the page.
    if (
      document.visibilityState === "hidden" || viewport.height <= 0 ||
      Math.abs(viewport.scale - 1) > 0.01 || keyboard < 120 || !typing()
    ) {
      root.removeProperty("--app-top");
      root.removeProperty("--app-height");
      reshape(false);
      return;
    }
    reshape(true);
    root.setProperty("--app-top", `${viewport.offsetTop}px`);
    root.setProperty("--app-height", `${viewport.height}px`);
    showField();
  };
  // At most once a frame, however many events a change brings.
  let queued = false;
  const schedule = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      follow();
    });
  };
  // A message box sized to its text at one width is the wrong height at
  // another: a line that wrapped four times on a folded screen fits on one
  // opened out. So when the width changes, each is measured again.
  let width = globalThis.innerWidth;
  const refit = () => {
    if (globalThis.innerWidth === width) return;
    width = globalThis.innerWidth;
    requestAnimationFrame(() => {
      for (
        const box of document.querySelectorAll<HTMLTextAreaElement>(
          ".pane.session > .composer textarea",
        )
      ) autosize(box, composerMax());
    });
  };
  // And again as the screen settles: iOS may report the new size a beat, or
  // a second, after the event, and may send no event for it at all.
  let timers: ReturnType<typeof setTimeout>[] = [];
  const settle = () => {
    schedule();
    refit();
    for (const timer of timers) clearTimeout(timer);
    timers = [100, 400, 1000].map((ms) =>
      setTimeout(() => {
        follow();
        refit();
      }, ms)
    );
  };
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  globalThis.addEventListener("resize", settle);
  globalThis.addEventListener("orientationchange", settle);
  // The keyboard comes with a field's focus and goes with it.
  document.addEventListener("focusin", settle);
  document.addEventListener("focusout", settle);
  // Back from a locked screen, or the back-forward cache: no resize may
  // come, so measure again.
  onResume(settle);
  follow();
  undoFieldZoom(viewport);
}

/** A field that raises the keyboard (or a panel's frame, which may hold one). */
function typingField(el: Element | null): boolean {
  return el instanceof HTMLIFrameElement || el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    (el instanceof HTMLInputElement &&
      !/^(checkbox|radio|range|color|file|button|submit|reset|image)$/.test(
        el.type,
      )) ||
    (el instanceof HTMLElement && el.isContentEditable);
}

/**
 * iOS zooms the page in when a field under 16px takes focus, and leaves it
 * zoomed once the field lets go: the page is pinned to the screen, so its
 * right side, Send and all, stays cut off until a pinch. styles.css keeps
 * helm's own fields at 16px on a touch screen; this undoes a zoom one brings
 * all the same (a panel's frame, which helm's styles do not reach). Only a
 * zoom that came while a field had focus: one the user pinched is theirs.
 * The page asks for a scale of at most 1 for a moment, which brings iOS back
 * to it, and then lets go, so a pinch works as before.
 */
function undoFieldZoom(viewport: VisualViewport): void {
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="viewport"]',
  );
  if (!meta) return;
  const typing = typingField;
  // The scale before a field took focus, while one has it.
  let before: number | undefined;
  document.addEventListener("focusin", (event) => {
    if (before === undefined && typing(event.target as Element)) {
      before = viewport.scale;
    }
  });
  const check = () =>
    setTimeout(() => {
      if (before === undefined || typing(document.activeElement)) return;
      const was = before;
      before = undefined;
      if (viewport.scale <= was + 0.01) return;
      const content = meta.content;
      meta.content = `${content}, maximum-scale=1`;
      setTimeout(() => meta.content = content, 300);
    }, 0);
  document.addEventListener("focusout", check);
  // Back from a panel's frame: the frame's field lets go there, not here.
  globalThis.addEventListener("focus", check);
}

// And have the page painted afresh then: WebKit may bring a Home Screen app
// back from a locked screen without (resume.ts).
onResume(() => repaint(document.querySelector("helm-app")));
