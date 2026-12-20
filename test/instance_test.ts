import { assert, assertEquals, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  hasIdentity,
  instanceIdentity,
  touchIconHref,
  touchIconKey,
} from "../src/shared/instance.ts";
import { inkOn } from "../src/client/touch-icon.ts";
import { Instance } from "../src/host/instance.ts";
import { resolveConfig } from "../src/config.ts";
import {
  dockIdentity,
  markedIcon,
  tabTitle,
  tintedIcon,
} from "../src/client/tab.ts";
import { favicon, manifest, shell } from "../src/web/server.ts";
import { brandLabel, readInstanceForm } from "../src/client/instance-view.ts";
import { headerMenu } from "../src/client/menu.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { rig } from "./bus-rig.ts";

Deno.test("an instance identity is tidied, and checked", () => {
  assertEquals(instanceIdentity(undefined), {});
  assertEquals(
    instanceIdentity({ name: "  my   work ", mark: " 🌩 ", color: "#3A7BE0" }),
    { name: "my work", mark: "🌩", color: "#3a7be0" },
  );
  assertEquals(instanceIdentity({ name: "", mark: null, color: " " }), {});
  // One emoji of many code units is one mark.
  assertEquals(instanceIdentity({ mark: "👨‍👩‍👧‍👦" }).mark, "👨‍👩‍👧‍👦");
  assertEquals(instanceIdentity({ mark: "W2" }).mark, "W2");
  assertEquals(instanceIdentity({ color: "#abc" }).color, "#abc");
  assertThrows(() => instanceIdentity({ mark: "work" }), Error, "mark");
  assertThrows(() => instanceIdentity({ color: "blue" }), Error, "color");
  assertThrows(() => instanceIdentity({ name: "x".repeat(41) }), Error, "name");
  assertThrows(() => instanceIdentity({ nick: "a" }), Error, "unknown key");
  assertThrows(() => instanceIdentity("work"), Error, "object");
  assert(!hasIdentity({}));
  assert(hasIdentity({ color: "#fff" }));
});

Deno.test("instance is read from the config, and checked", () => {
  const base = { profiles: ["~/.claude"], codexProfiles: ["~/.codex"] };
  assertEquals(resolveConfig(base, "/x").instance, {});
  assertEquals(
    resolveConfig({ ...base, instance: { name: "cloud", mark: "☁" } }, "/x")
      .instance,
    { name: "cloud", mark: "☁" },
  );
  assertThrows(
    () => resolveConfig({ ...base, instance: { color: "red" } }, "/x"),
    Error,
    "helm config: instance.color",
  );
});

Deno.test("what the page sets wins over the config, and all empty goes back", () => {
  const db = new DatabaseSync(":memory:");
  const instance = new Instance(db, { name: "work" });
  assertEquals(instance.identity(), { name: "work" });
  assert(!instance.overridden());
  assertEquals(instance.set({ mark: "🚀", color: "#123456" }), {
    mark: "🚀",
    color: "#123456",
  });
  assert(instance.overridden());
  // Kept across a restart.
  assertEquals(new Instance(db, { name: "work" }).identity(), {
    mark: "🚀",
    color: "#123456",
  });
  assertThrows(() => instance.set({ color: "nope" }));
  assertEquals(instance.set({}), { name: "work" });
  assert(!instance.overridden());
});

Deno.test("the tab's title carries the mark first and the name last", () => {
  assertEquals(tabTitle({ kind: "list" }, 0, {}), "helm");
  assertEquals(tabTitle({ kind: "list" }, 0, { name: "work" }), "work · helm");
  assertEquals(
    tabTitle({ kind: "list" }, 2, { name: "work", mark: "🌩" }),
    "🌩 (2) work · helm",
  );
  assertEquals(
    tabTitle({ kind: "session", title: "Fix scroll" }, 0, { name: "work" }),
    "Fix scroll · work",
  );
  assertEquals(
    tabTitle({ kind: "new" }, 0, { mark: "W" }),
    "W New session · helm",
  );
});

Deno.test("the icon takes the colour in its orange", () => {
  const svg = '<svg><circle fill="#e0703a"/><path stroke="#e0703a"/></svg>';
  assertEquals(
    tintedIcon(svg, "#3a7be0"),
    '<svg><circle fill="#3a7be0"/><path stroke="#3a7be0"/></svg>',
  );
});

Deno.test("the sheet's form reads to an identity or a reason", () => {
  assertEquals(brandLabel({}), "helm");
  assertEquals(brandLabel({ name: "work" }), "work");
  assertEquals(brandLabel({ mark: "🚀" }), undefined);
  assertEquals(brandLabel({ mark: "🚀", name: "work" }), "work");
  assertEquals(
    readInstanceForm({
      name: "work",
      mark: "",
      color: "#3a7be0",
      colored: false,
    }),
    { name: "work" },
  );
  assertEquals(
    readInstanceForm({ name: "", mark: "", color: "#3a7be0", colored: true }),
    { color: "#3a7be0" },
  );
  assertEquals(
    typeof readInstanceForm({
      name: "",
      mark: "too long",
      color: "#000000",
      colored: false,
    }),
    "string",
  );
});

Deno.test("the More menu offers to name this helm", () => {
  const noop = () => {};
  const items = (named: boolean) =>
    headerMenu({
      claimsWaiting: 0,
      sounds: false,
      openClaims: noop,
      toggleSounds: noop,
      showShortcuts: noop,
      copyLink: noop,
      nameHelm: noop,
      named,
    } as never).filter((item) => item.kind === "action").map((item) =>
      (item as { label: string }).label
    );
  assert(items(false).includes("Name this helm…"));
  assert(items(true).includes("Rename this helm…"));
});

Deno.test("set-instance parses from the page", () => {
  const message = parseClientMessage(
    JSON.stringify({
      type: "command",
      command: {
        id: "c1",
        kind: "set-instance",
        name: "work",
        mark: null,
        color: "#3a7be0",
      },
    }),
    "alice",
  ) as { command: { kind: string; name: string; mark: null } };
  assertEquals(message.command.kind, "set-instance");
  assertEquals(message.command.name, "work");
  assertEquals(message.command.mark, null);
});

Deno.test("only the user names this helm, and the pages are told", async () => {
  const r = await rig({ instance: { name: "work" } });
  assertEquals(r.host.describe().instance, { name: "work" });
  const told: unknown[] = [];
  r.host.subscribe((n) => n.type === "instance" && told.push(n.instance));
  const refused = await r.host.execute({
    id: "i1",
    issuedBy: "session:abc",
    kind: "set-instance",
    name: "mine",
    mark: null,
    color: null,
  } as never);
  assertEquals(refused.status, "failed");
  const bad = await r.execute({
    kind: "set-instance",
    name: null,
    mark: null,
    color: "red",
  });
  assertEquals(bad.status, "failed");
  const set = await r.execute({
    kind: "set-instance",
    name: "cloud",
    mark: "☁",
    color: null,
  });
  assertEquals(set.status, "succeeded", JSON.stringify(set));
  assertEquals(r.host.describe().instance, { name: "cloud", mark: "☁" });
  assertEquals(told, [{ name: "cloud", mark: "☁" }]);
  await r.execute({
    kind: "set-instance",
    name: null,
    mark: null,
    color: null,
  });
  assertEquals(r.host.describe().instance, { name: "work" });
  await r.host.stop();
});

Deno.test("with nothing set, the description carries no instance", async () => {
  const r = await rig();
  assertEquals(r.host.describe().instance, undefined);
  await r.host.stop();
});

Deno.test("the sheet says what is wrong in plain words", () => {
  assertEquals(
    readInstanceForm({ name: "", mark: "toolong", color: "", colored: false }),
    "The mark must be one emoji or at most 3 characters",
  );
});

Deno.test("the page's shell, manifest and icon carry the name and colour", () => {
  assert(shell("v1").includes("<title>helm</title>"));
  assert(shell("v1").includes('apple-mobile-web-app-title" content="helm"'));
  const named = shell("v1", { name: "a<b" });
  assert(named.includes("<title>a&#60;b · helm</title>"));
  assert(named.includes('apple-mobile-web-app-title" content="a&#60;b"'));
  assertEquals(manifest({}).short_name, "helm");
  assertEquals(manifest({ name: "work" }).short_name, "work");
  assertEquals(manifest({ name: "work" }).name, "work · helm");
  const svg = '<svg fill="#e0703a"/>';
  assertEquals(favicon(svg, {}), svg);
  assertEquals(favicon(svg, { color: "#123456" }), '<svg fill="#123456"/>');
});

Deno.test("the Dock icon carries the mark, else the name's first letter", () => {
  assertEquals(dockIdentity({}), {});
  assertEquals(dockIdentity({ name: "work" }), { mark: "W" });
  assertEquals(dockIdentity({ name: "work", mark: "🚀", color: "#fff" }), {
    mark: "🚀",
    accent: "#fff",
  });
  assertEquals(dockIdentity({ color: "#fff" }), { accent: "#fff" });
});

Deno.test("the Home Screen icon is keyed by the badge alone", () => {
  assertEquals(touchIconKey({}), undefined);
  assertEquals(touchIconHref(undefined), "/apple-touch-icon.png");
  const key = touchIconKey({ mark: "🚀" })!;
  assert(/^[0-9a-z]+$/.test(key));
  assertEquals(touchIconKey({ mark: "🚀", name: "work" }), key);
  assert(touchIconKey({ mark: "🚀", color: "#fff" }) !== key);
  assertEquals(touchIconKey({ name: "work" }), touchIconKey({ mark: "W" }));
  assertEquals(touchIconHref(key), `/apple-touch-icon.png?k=${key}`);
  assertEquals(manifest({}).icons[0].src, "/apple-touch-icon.png");
  assertEquals(manifest({ mark: "🚀" }).icons[0].src, touchIconHref(key));
  assert(
    shell("v1").includes('apple-touch-icon" href="/apple-touch-icon.png"'),
  );
  assert(
    shell("v1", { mark: "🚀" }).includes(
      `apple-touch-icon" href="/apple-touch-icon.png?k=${key}"`,
    ),
  );
});

Deno.test("the tab's icon carries the mark on its colour", () => {
  const svg = "<svg></svg>";
  const marked = markedIcon(svg, "<&>", "#ffffff");
  assert(marked.includes('fill="#ffffff"'));
  assert(marked.includes("&#60;&#38;&#62;</text></svg>"));
  assert(marked.includes('fill="#3d1a08"')); // dark ink on white
  assert(markedIcon(svg, "🚀").includes('fill="#26262b"'));
  assertEquals(inkOn("#000"), "#ffffff");
  assertEquals(inkOn("#ffe0c2"), "#3d1a08");
});
