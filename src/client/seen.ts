/**
 * Seen means acknowledged: an answer card, or the answer's message in the
 * Chat tab, that stays on screen in a focused, visible page for `DWELL_MS`
 * acknowledges itself, through the same command as Got it.
 *
 * Why: answers accumulate until acknowledged (so a newer one never hides
 * one the user has not read), but acking each by hand, even the ones they
 * had plainly read, became a treadmill. Looking is reading; an answer that
 * arrives while they are elsewhere still waits until they look.
 *
 * "On screen" is lenient on purpose: a card counts once its top few lines
 * show, so a long one clamped behind More, or one only partly scrolled in,
 * still counts.
 */

export const DWELL_MS = 3000;
/** How much of an element's top must show for it to count, in pixels. */
const TOP_PX = 48;

export class SeenWatcher {
  #observer: IntersectionObserver | null = null;
  /** Watched elements, each with the id it acknowledges. */
  #watched = new Map<Element, string>();
  #showing = new Set<Element>();
  #timers = new Map<Element, ReturnType<typeof setTimeout>>();
  #fired = new Set<string>();

  constructor(
    private readonly onSeen: (id: string) => void,
    private readonly dwell = DWELL_MS,
  ) {
    if (typeof IntersectionObserver === "undefined") return;
    this.#observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const shown = entry.isIntersecting &&
            entry.intersectionRect.height >=
              Math.min(TOP_PX, entry.boundingClientRect.height - 1);
          if (shown) this.#showing.add(entry.target);
          else this.#showing.delete(entry.target);
        }
        this.wake();
      },
      { threshold: [0, 0.01, 0.05, 0.1, 0.25, 0.5, 1] },
    );
    const wake = () => this.wake();
    document.addEventListener("visibilitychange", wake);
    globalThis.addEventListener("focus", wake);
    globalThis.addEventListener("blur", wake);
  }

  /** Watches exactly these elements now, each acknowledging its id. */
  watch(targets: Map<Element, string>): void {
    if (!this.#observer) return;
    for (const element of [...this.#watched.keys()]) {
      if (targets.get(element) === this.#watched.get(element)) continue;
      this.#observer.unobserve(element);
      this.#watched.delete(element);
      this.#showing.delete(element);
      this.#stop(element);
    }
    for (const [element, id] of targets) {
      if (this.#watched.has(element) || this.#fired.has(id)) continue;
      this.#watched.set(element, id);
      this.#observer.observe(element);
    }
  }

  /** Starts or stops each clock as what shows, focus and visibility allow. */
  wake(): void {
    const active = document.visibilityState === "visible" &&
      document.hasFocus();
    for (const element of this.#watched.keys()) {
      if (active && this.#showing.has(element)) {
        if (this.#timers.has(element)) continue;
        this.#timers.set(
          element,
          setTimeout(() => {
            this.#timers.delete(element);
            const id = this.#watched.get(element);
            if (id === undefined || this.#fired.has(id)) return;
            this.#fired.add(id);
            this.onSeen(id);
          }, this.dwell),
        );
      } else this.#stop(element);
    }
  }

  #stop(element: Element): void {
    const timer = this.#timers.get(element);
    if (timer === undefined) return;
    clearTimeout(timer);
    this.#timers.delete(element);
  }
}
