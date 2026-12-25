import { assert, assertEquals } from "@std/assert";
import { held, watchLoop } from "../src/host/loop-watch.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const hold = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) { /* holds the loop */ }
};

Deno.test("a stall of the event loop is logged, with what held it", async () => {
  const lines: string[] = [];
  const stop = watchLoop({
    log: (line) => lines.push(line),
    tickMs: 10,
    stallMs: 150,
  });
  try {
    await sleep(40);
    assertEquals(lines, []);
    held("git status", () => hold(300));
    await sleep(40);
    assertEquals(lines.length, 1, lines.join("\n"));
    assert(
      /held for \d+\.\d s \(git status took \d+\.\d s\)/.test(lines[0]),
      lines[0],
    );
  } finally {
    stop();
  }
});

Deno.test("many short stalls are logged as a share of the time", async () => {
  const lines: string[] = [];
  const stop = watchLoop({
    log: (line) => lines.push(line),
    tickMs: 10,
    stallMs: 5_000,
    windowMs: 300,
  });
  try {
    for (let i = 0; i < 8; i++) {
      hold(40);
      await sleep(12);
    }
    await sleep(30);
    assert(
      lines.some((line) => /held for \d+\.\d s of the last/.test(line)),
      lines.join("\n"),
    );
  } finally {
    stop();
  }
});
