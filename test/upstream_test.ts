import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { MAX_BACKOFF_MS, Upstream, upstreamText } from "../src/upstream.ts";
import { upstreamCheckSeconds } from "../src/config.ts";
import { checkoutText } from "../src/shared/banner-text.ts";
import { git, tempRepo } from "./git-repo.ts";

/**
 * A bare "origin", helm's checkout cloned from it, and a second clone that
 * lands commits on origin as another Mac's sessions would.
 */
function rig() {
  const seed = tempRepo("seed");
  const base = Deno.realPathSync(
    Deno.makeTempDirSync({ prefix: "helm-upstream-" }),
  );
  const origin = `${base}/origin.git`;
  git(base, "clone", "--quiet", "--bare", seed.dir, origin);
  seed.remove();
  const checkout = `${base}/helm`;
  const lander = `${base}/lander`;
  git(base, "clone", "--quiet", origin, checkout);
  git(base, "clone", "--quiet", origin, lander);
  let n = 0;
  const land = () => {
    Deno.writeTextFileSync(`${lander}/f${++n}.txt`, `${n}\n`);
    git(lander, "add", ".");
    git(lander, "commit", "--quiet", "-m", `landed ${n}`);
    git(lander, "push", "--quiet", "origin", "main");
    return git(lander, "rev-parse", "HEAD");
  };
  return {
    checkout,
    land,
    head: () => git(checkout, "rev-parse", "HEAD"),
    remove: () => Deno.removeSync(base, { recursive: true }),
  };
}

Deno.test("fast-forwards a clean checkout onto what landed on origin", async () => {
  const r = rig();
  try {
    const upstream = new Upstream({ dir: r.checkout, now: () => 1000 });
    await upstream.look();
    assertEquals(upstream.status().behind, 0);
    assertEquals(upstream.status().checkedAt, 1000);
    r.land();
    const landed = r.land();
    let heard = 0;
    upstream.subscribe(() => heard++);
    await upstream.look();
    assertEquals(r.head(), landed);
    assertEquals(upstream.status().behind, 0);
    assertEquals(upstream.status().blocked, null);
    assertEquals(upstream.status().moved?.to, landed);
    assertEquals(heard, 1);
    // Nothing new: nothing moves, nobody is told.
    await upstream.look();
    assertEquals(heard, 1);
  } finally {
    r.remove();
  }
});

Deno.test("leaves a checkout with changes alone and says why", async () => {
  const r = rig();
  try {
    const before = r.head();
    Deno.writeTextFileSync(`${r.checkout}/README.md`, "edited\n");
    r.land();
    const upstream = new Upstream({ dir: r.checkout });
    await upstream.look();
    assertEquals(r.head(), before);
    assertEquals(upstream.status().behind, 1);
    assertStringIncludes(upstream.status().blocked!, "changed file");
    assertEquals(Deno.readTextFileSync(`${r.checkout}/README.md`), "edited\n");
  } finally {
    r.remove();
  }
});

Deno.test("leaves a checkout on another branch alone", async () => {
  const r = rig();
  try {
    git(r.checkout, "checkout", "--quiet", "-b", "topic");
    const before = r.head();
    r.land();
    const upstream = new Upstream({ dir: r.checkout });
    await upstream.look();
    assertEquals(r.head(), before);
    assertEquals(git(r.checkout, "rev-parse", "main"), before);
    assertStringIncludes(upstream.status().blocked!, "on topic, not main");
  } finally {
    r.remove();
  }
});

Deno.test("never merges a checkout that has diverged from origin", async () => {
  const r = rig();
  try {
    Deno.writeTextFileSync(`${r.checkout}/local.txt`, "mine\n");
    git(r.checkout, "add", ".");
    git(r.checkout, "commit", "--quiet", "-m", "local only");
    const before = r.head();
    r.land();
    const upstream = new Upstream({ dir: r.checkout });
    await upstream.look();
    assertEquals(r.head(), before);
    assertEquals(git(r.checkout, "rev-list", "--count", "HEAD"), "2");
    assertStringIncludes(upstream.status().blocked!, "diverged");
  } finally {
    r.remove();
  }
});

Deno.test("a checkout already ahead of origin by a session's pull is fine", async () => {
  const r = rig();
  try {
    const landed = r.land();
    // A session lands and pulls before helm looks.
    git(r.checkout, "pull", "--quiet", "--ff-only", "origin", "main");
    const upstream = new Upstream({ dir: r.checkout });
    await upstream.look();
    assertEquals(r.head(), landed);
    assertEquals(upstream.status().behind, 0);
    assertEquals(upstream.status().moved, null);
  } finally {
    r.remove();
  }
});

Deno.test("a failed fetch is reported and the checkout is untouched", async () => {
  const r = rig();
  try {
    git(r.checkout, "remote", "set-url", "origin", `${r.checkout}/nowhere.git`);
    const before = r.head();
    const upstream = new Upstream({ dir: r.checkout });
    await upstream.look();
    assertEquals(r.head(), before);
    assert(upstream.status().error);
    assertEquals(upstream.status().checkedAt, null);
    assertEquals(upstream.status().fetchedAt, null);
    assertStringIncludes(
      upstreamText(upstream.status(), Date.now()).join("\n"),
      "The last look failed",
    );
  } finally {
    r.remove();
  }
});

Deno.test("held by quiet mode, it does not look", async () => {
  const r = rig();
  try {
    r.land();
    const before = r.head();
    const upstream = new Upstream({ dir: r.checkout, held: () => true });
    await upstream.look();
    assertEquals(r.head(), before);
    assertEquals(upstream.status().checkedAt, null);
  } finally {
    r.remove();
  }
});

Deno.test("fetches only when origin's main moved", async () => {
  const r = rig();
  try {
    const upstream = new Upstream({ dir: r.checkout, now: () => 1000 });
    // Already level with origin: it asks, and fetches nothing.
    await upstream.look();
    assertEquals(upstream.status().checkedAt, 1000);
    assertEquals(upstream.status().fetchedAt, null);
    const landed = r.land();
    await upstream.look();
    assertEquals(upstream.status().fetchedAt, 1000);
    assertEquals(r.head(), landed);
  } finally {
    r.remove();
  }
});

Deno.test("a nudge looks at once, but at most every 15 s", async () => {
  const r = rig();
  try {
    let clock = 0;
    const upstream = new Upstream({ dir: r.checkout, now: () => clock });
    await upstream.nudge();
    const first = r.land();
    clock = 10_000;
    await upstream.nudge();
    assert(r.head() !== first, "a nudge within 15 s does not look");
    clock = 16_000;
    await upstream.nudge();
    assertEquals(r.head(), first);
  } finally {
    r.remove();
  }
});

Deno.test("failed looks back off, doubling up to ten minutes, and reset", async () => {
  const r = rig();
  try {
    const url = git(r.checkout, "remote", "get-url", "origin");
    git(r.checkout, "remote", "set-url", "origin", `${r.checkout}/nowhere.git`);
    const upstream = new Upstream({ dir: r.checkout });
    // Started with a long interval, so only the first look is its own.
    const stop = upstream.start(60_000);
    await upstream.look();
    const seen = [upstream.status().everyMs];
    for (let i = 0; i < 4; i++) {
      await upstream.look();
      seen.push(upstream.status().everyMs);
    }
    // The first look and the one awaited above may be the same one.
    assert(seen.includes(240_000), `doubled: ${seen}`);
    assertEquals(seen.at(-1), MAX_BACKOFF_MS);
    git(r.checkout, "remote", "set-url", "origin", url);
    await upstream.look();
    assertEquals(upstream.status().everyMs, 60_000);
    assertEquals(upstream.status().error, null);
    stop();
  } finally {
    r.remove();
  }
});

Deno.test("the old upstreamFetchMinutes key is still honoured", () => {
  assertEquals(upstreamCheckSeconds({}), 60);
  assertEquals(upstreamCheckSeconds({ upstreamCheckSeconds: 0 }), 0);
  assertEquals(upstreamCheckSeconds({ upstreamFetchMinutes: 2 }), 120);
  assertEquals(upstreamCheckSeconds({ upstreamFetchMinutes: 0 }), 0);
  assertEquals(
    upstreamCheckSeconds({
      upstreamCheckSeconds: 30,
      upstreamFetchMinutes: 10,
    }),
    30,
  );
});

Deno.test("helm_status and the banner say what origin has", () => {
  const text = upstreamText({
    checkedAt: 5 * 60_000 - 20_000,
    fetchedAt: 0,
    everyMs: 60_000,
    error: null,
    behind: 3,
    blocked: "it is on topic, not main",
    moved: null,
  }, 5 * 60_000).join("\n");
  assertStringIncludes(text, "every 60 s, and when a page of helm comes");
  assertStringIncludes(text, "origin last answered 20 s ago");
  assertStringIncludes(text, "last fetched from it 5 min ago");
  assertStringIncludes(
    text,
    "3 commit(s) the checkout lacks; it can't fast-forward because it is on topic",
  );
  const banner = checkoutText({
    dir: "/x",
    branch: "topic",
    home: "main",
    files: [],
    sessions: [],
    upstreamBehind: 3,
  }, false);
  assert(banner.about.some((line) => line.includes("3 new commits")));
});
