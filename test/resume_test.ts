import { assertEquals } from "@std/assert";
import { onResume, type PageEnv, whenShown } from "../src/client/resume.ts";

/** A page whose visibility, frames and timers the test drives by hand. */
function fakePage(hidden: boolean) {
  const listeners = new Map<string, Set<() => void>>();
  const frames: (() => void)[] = [];
  const timers: (() => void)[] = [];
  const fire = (type: string) => {
    for (const listener of [...(listeners.get(type) ?? [])]) listener();
  };
  const state = { hidden };
  const page = {
    env: {
      hidden: () => state.hidden,
      on: (type, listener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(listener);
      },
      off: (type, listener) => listeners.get(type)?.delete(listener),
      frame: (fn) => frames.push(fn),
      later: (fn) => timers.push(fn),
    } as PageEnv,
    fire,
    show() {
      state.hidden = false;
      fire("visibilitychange");
    },
    hide() {
      state.hidden = true;
      fire("visibilitychange");
    },
    /** Runs the frames and then the timers due, as a browser would. */
    tick() {
      for (const fn of frames.splice(0)) fn();
      for (const fn of timers.splice(0)) fn();
    },
    listening: () =>
      [...listeners.values()].reduce((n, set) => n + set.size, 0),
  };
  return page;
}

Deno.test("a reload asked for while hidden waits until the page shows and settles", () => {
  const page = fakePage(true);
  let reloads = 0;
  whenShown(() => reloads++, page.env);
  page.tick();
  assertEquals(reloads, 0);
  page.show();
  assertEquals(reloads, 0, "not in the moment it shows");
  page.tick();
  assertEquals(reloads, 1);
  assertEquals(page.listening(), 0, "it lets go of the page's events");
  page.hide();
  page.show();
  page.tick();
  assertEquals(reloads, 1, "once only");
});

Deno.test("a page hidden again before it settles waits for the next showing", () => {
  const page = fakePage(true);
  let reloads = 0;
  whenShown(() => reloads++, page.env);
  page.show();
  page.hide();
  page.tick();
  assertEquals(reloads, 0);
  page.show();
  page.tick();
  assertEquals(reloads, 1);
});

Deno.test("a visible page reloads after one frame and the settle", () => {
  const page = fakePage(false);
  let reloads = 0;
  whenShown(() => reloads++, page.env);
  assertEquals(reloads, 0);
  page.fire("pageshow");
  page.fire("visibilitychange");
  page.tick();
  assertEquals(reloads, 1, "the events while waiting start no second wait");
});

Deno.test("onResume fires on showing and on a back-forward restore, not on hiding", () => {
  const page = fakePage(false);
  let resumes = 0;
  onResume(() => resumes++, page.env);
  page.hide();
  assertEquals(resumes, 0);
  page.show();
  assertEquals(resumes, 1);
  page.fire("pageshow");
  assertEquals(resumes, 2);
});
