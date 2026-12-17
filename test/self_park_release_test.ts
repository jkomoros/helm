import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { selfParkConfig } from "../src/config.ts";
import {
  compareVersions,
  DEFAULT_SELF_PARK_CONFIG,
  type GhRelease,
  globPattern,
  newReleases,
  type ReleaseTarget,
} from "../src/host/waits.ts";
import type { Runner } from "../src/host/pulls.ts";
import type { InputOrigin, WaitCondition } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;
type Release = Extract<WaitCondition, { kind: "release" }>;

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

interface Asset {
  name: string;
  state: string;
}

/** gh as a repository acme/app with these releases would answer. */
function github(
  releases: (GhRelease & { assets?: Asset[] })[],
) {
  const calls: string[] = [];
  const run: Runner = (program, args) => {
    calls.push(`${program} ${args.join(" ")}`);
    const ok = (stdout: string) =>
      Promise.resolve({ ok: true, stdout, stderr: "" });
    if (program === "git" && args[0] === "remote") {
      return ok("git@github.com:acme/app.git\n");
    }
    if (program === "gh" && args[0] === "release" && args[1] === "list") {
      return ok(JSON.stringify(
        releases.map(({ assets: _, ...release }) => release),
      ));
    }
    if (program === "gh" && args[0] === "release" && args[1] === "view") {
      const release = releases.find((each) => each.tagName === args[2]);
      if (!release) {
        return Promise.resolve({
          ok: false,
          stdout: "",
          stderr: "release not found",
        });
      }
      return ok(JSON.stringify({
        publishedAt: release.publishedAt,
        assets: release.assets ?? [],
        url: `https://github.com/acme/app/releases/tag/${release.tagName}`,
      }));
    }
    return Promise.resolve({ ok: false, stdout: "", stderr: "no" });
  };
  return { run, calls };
}

const condition = (over: Partial<Release> = {}): Release => ({
  kind: "release",
  repo: "acme/app",
  tag: "app-*",
  asset: null,
  after: "app-1.2",
  since: "2026-01-01T00:00:00Z",
  prerelease: false,
  target: null,
  ...over,
});

Deno.test("newReleases: the glob, after, drafts and prereleases", () => {
  const releases: GhRelease[] = [
    { tagName: "app-1.4", isDraft: true, publishedAt: null },
    {
      tagName: "app-1.3-rc",
      isPrerelease: true,
      publishedAt: "2026-01-03T00:00:00Z",
    },
    { tagName: "other-9", publishedAt: "2026-01-04T00:00:00Z" },
    { tagName: "app-1.3", publishedAt: "2026-01-02T00:00:00Z" },
    { tagName: "app-1.2", publishedAt: "2026-01-01T00:00:00Z" },
  ];
  assertEquals(
    newReleases(condition(), releases).map((each) => each.tagName),
    ["app-1.3"],
  );
  assertEquals(
    newReleases(condition({ prerelease: true }), releases)
      .map((each) => each.tagName),
    ["app-1.3-rc", "app-1.3"],
  );
  assertEquals(
    newReleases(condition({ tag: null }), releases)[0].tagName,
    "other-9",
  );
  // An after that named no readable release: by version numbers.
  assertEquals(
    newReleases(condition({ since: null, after: "app-1.10" }), releases),
    [],
  );
  assertEquals(compareVersions("app-1.10", "app-1.9") > 0, true);
  assert(globPattern("*.dmg").test("App 1.3.dmg"));
  assert(!globPattern("*.dmg").test("app.dmg.sha256"));
  assert(globPattern("v1.?").test("v1.2"));
});

Deno.test("release: wakes once, from one shared look, with the tag and URL", async () => {
  const releases: (GhRelease & { assets?: Asset[] })[] = [
    { tagName: "app-1.2", publishedAt: "2025-12-01T00:00:00Z" },
  ];
  const gh = github(releases);
  const r = await rig({ run: gh.run });
  const first = await r.start();
  const second = await r.start("another");
  for (const id of [first, second]) {
    const call = await r.driver.tool(id, "park_until", {
      conditions: [{ kind: "release", tag: "app-*", after: "app-1.2" }],
      summary: "next app release",
    });
    assertEquals(call.isError, false, call.text);
    assertStringIncludes(call.text, "gh release list, every 10 minutes");
    assertStringIncludes(
      call.text,
      "acme/app publishes a release tagged app-*",
    );
    r.finish(id, "Parked.");
  }
  await settle();
  const lists = () =>
    gh.calls.filter((c) => c.startsWith("gh release list")).length;
  const before = lists();
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  assertEquals(lists(), before + 1);
  assertEquals(given(r, first).length, 0);

  // A draft and a prerelease do not count; a published release does.
  releases.unshift(
    { tagName: "app-1.4", isDraft: true, publishedAt: null },
    {
      tagName: "app-1.3-rc",
      isPrerelease: true,
      publishedAt: "2025-12-05T00:00:00Z",
    },
  );
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, first).length, 0);
  releases.unshift({
    tagName: "app-1.3",
    name: "App 1.3",
    publishedAt: "2025-12-06T00:00:00Z",
  });
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(lists(), before + 3);
  for (const id of [first, second]) {
    const woke = given(r, id);
    assertEquals(woke.length, 1);
    assertStringIncludes(woke[0].text, 'acme/app published app-1.3 "App 1.3"');
    assertStringIncludes(
      woke[0].text,
      "https://github.com/acme/app/releases/tag/app-1.3",
    );
  }
  await r.host.stop();
});

Deno.test("release with an asset waits for it to be uploaded", async () => {
  const releases: (GhRelease & { assets?: Asset[] })[] = [
    { tagName: "app-1.2", publishedAt: "2025-12-01T00:00:00Z" },
  ];
  const gh = github(releases);
  const r = await rig({ run: gh.run });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{
      kind: "release",
      tag: "app-*",
      asset: "*.dmg",
      after: "app-1.2",
    }],
    summary: "the app build ships",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "with *.dmg uploaded");
  r.finish(id, "Parked.");
  await settle();
  const tagged = {
    tagName: "app-1.3",
    publishedAt: "2025-12-06T00:00:00Z",
    assets: [{ name: "App.dmg", state: "starter" }],
  };
  releases.unshift(tagged);
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  tagged.assets = [{ name: "App.dmg", state: "uploaded" }];
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(woke[0].text, "app-1.3, with App.dmg uploaded");
  await r.host.stop();
});

Deno.test("release targets: configured, named by the agent, listed in the tool", async () => {
  const targets: Record<string, ReleaseTarget> = {
    "app-build": { repo: "acme/app", tag: "app-*", asset: "*.dmg" },
  };
  assertEquals(
    selfParkConfig({ releaseTargets: targets }).releaseTargets,
    targets,
  );
  assertThrows(
    () => selfParkConfig({ releaseTargets: { a: { repo: "nope" } } }),
    Error,
    "owner/name",
  );
  assertThrows(
    () => selfParkConfig({ releaseTargets: { a: { repo: "a/b", url: 1 } } }),
    Error,
    "unknown key url",
  );
  const gh = github([
    { tagName: "app-1.2", publishedAt: "2025-12-01T00:00:00Z" },
  ]);
  const r = await rig({
    run: gh.run,
    selfPark: { ...DEFAULT_SELF_PARK_CONFIG, releaseTargets: targets },
  });
  const id = await r.start();
  const park = r.driver.tools.get(id)!.find((tool) =>
    tool.name === "park_until"
  )!;
  assertStringIncludes(JSON.stringify(park.parameters), "app-build");
  const unknown = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "release", target: "elsewhere" }],
    summary: "x",
  });
  assertEquals(unknown.isError, true);
  assertStringIncludes(unknown.text, "configured releases: app-build");
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "release", target: "app-build", after: "app-1.2" }],
    summary: "the app build ships",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(
    call.text,
    "app-build: acme/app publishes a release tagged app-* newer than " +
      "app-1.2, with *.dmg uploaded",
  );
  await r.host.stop();
});
