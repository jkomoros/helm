/** The page's entry point: defining the elements is all it takes. */
import "./app.ts";
import { autosize, composerMax } from "./autosize.ts";
import { onResume, repaint } from "./resume.ts";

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
  const follow = () => {
    const keyboard = document.documentElement.clientHeight - viewport.height;
    // A locked phone's page is hidden, and its viewport may say anything
    // (resume.ts): no keyboard is up then, so CSS alone sizes the page.
    if (
      document.visibilityState === "hidden" || viewport.height <= 0 ||
      Math.abs(viewport.scale - 1) > 0.01 || keyboard < 120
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
  // And once more after the screen settles: iOS may report the new size a
  // beat after the event.
  const settle = () => {
    follow();
    setTimeout(follow, 400);
  };
  viewport.addEventListener("resize", follow);
  viewport.addEventListener("scroll", follow);
  globalThis.addEventListener("resize", settle);
  globalThis.addEventListener("orientationchange", settle);
  // Back from a locked screen, or the back-forward cache: no resize may
  // come, so measure again.
  onResume(settle);
  follow();
}

// And have the page painted afresh then: WebKit may bring a Home Screen app
// back from a locked screen without (resume.ts).
onResume(() => repaint(document.querySelector("helm-app")));
