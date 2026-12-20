import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  headerMenu,
  type MenuItem,
  placeMenu,
  placeSubmenu,
  placeUnder,
  type SessionActions,
  sessionMenu,
  type SessionMenuContext,
  subagentMenu,
} from "../src/client/menu.ts";
import { railTree, runningIn, subagentTree } from "../src/client/subagents.ts";
import type {
  ProviderDescription,
  SessionRecord,
  SubagentSummary,
} from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";

const claude: ProviderDescription = {
  id: "claude",
  label: "Claude",
  agent: "Claude Code",
  version: null,
  profiles: ["~/.claude", "~/.claude-work"],
  defaultProfile: "~/.claude",
  reserveProfiles: [],
  modes: [
    { id: "auto", label: "Auto", description: "" },
    { id: "plan", label: "Plan", description: "" },
  ],
  defaultMode: "auto",
  sandbox: true,
  resumesElsewhere: false,
  carriesTranscript: true,
};

const codex: ProviderDescription = {
  ...claude,
  id: "codex",
  label: "Codex",
  agent: "Codex",
  profiles: ["~/.codex"],
  modes: [{ id: "auto", label: "Auto", description: "" }],
};

function session(changes: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: "s1",
    provider: "claude",
    title: "Fix it",
    cwd: "/code/app",
    repoRoot: "/code/app",
    groupRoot: null,
    group: "/code/app",
    unread: false,
    asks: false,
    parked: false,
    profile: "~/.claude",
    mode: "auto",
    model: "large",
    sandbox: false,
    status: "idle",
    statusDetail: null,
    createdAt: "",
    updatedAt: "",
    archived: false,
    lastSeq: 0,
    heldCount: 0,
    role: null,
    parentId: null,
    overage: null,
    archiveRequest: null,
    instructions: null,
    makesTemplates: false,
    templateId: null,
    running: [],
    subagents: [],
    context: null,
    ...changes,
  };
}

/** What each action was called with, in order. */
function recorder() {
  const calls: unknown[][] = [];
  const actions = new Proxy({}, {
    get: (_, name) => (...args: unknown[]) => calls.push([name, ...args]),
  }) as SessionActions;
  return { calls, actions };
}

function context(
  actions: SessionActions,
  changes: Partial<SessionMenuContext> = {},
): SessionMenuContext {
  return {
    current: false,
    providers: [claude, codex],
    models: [
      {
        id: "large",
        resolved: "fake-large",
        label: "Large",
        description: "",
        secondary: false,
        default: true,
      },
      {
        id: "old",
        resolved: "fake-old",
        label: "Old",
        description: "",
        secondary: true,
        default: false,
      },
    ],
    profileLabel: (profile) => `P ${profile}`,
    rail: [],
    hiddenSubagents: 0,
    showingCleared: false,
    moving: false,
    groups: ["/code/app", "/code/lib"],
    actions,
    ...changes,
  };
}

/** The menu as text: one line per entry, submenus indented. */
function outline(items: MenuItem[], depth = 0): string[] {
  const pad = "  ".repeat(depth);
  return items.flatMap((item) => {
    switch (item.kind) {
      case "separator":
        return [`${pad}--`];
      case "heading":
        return [`${pad}# ${item.label}`];
      case "submenu":
        return [
          `${pad}${item.muted ? "~ " : ""}${item.label} >`,
          ...outline(item.items, depth + 1),
        ];
      case "action":
        return [
          `${pad}${item.muted ? "~ " : ""}${
            item.checked ? "* " : ""
          }${item.label}${item.disabled ? " (off)" : ""}`,
        ];
    }
  });
}

function find(items: MenuItem[], label: string): MenuItem | undefined {
  for (const item of items) {
    if ("label" in item && item.label === label) return item;
    if (item.kind === "submenu") {
      const inner = find(item.items, label);
      if (inner) return inner;
    }
  }
}

function choose(items: MenuItem[], label: string): void {
  const item = find(items, label);
  assert(item?.kind === "action", `no action ${label}`);
  item.run();
}

const agent = (
  id: string,
  parentId: string | null,
  state: SubagentSummary["state"] = "done",
  cleared = false,
): SubagentSummary => ({
  id,
  parentId,
  description: `do ${id}`,
  state,
  seq: 1,
  messageable: true,
  promotedTo: null,
  ...(cleared ? { cleared } : {}),
});

Deno.test("a session's menu marks it read, unread or done", () => {
  const labels = (record: Partial<SessionRecord>, more = {}) => {
    const { actions } = recorder();
    return sessionMenu(session(record), context(actions, more))
      .flatMap((item) => "label" in item ? [item.label] : [])
      .filter((label) => label.startsWith("Mark as"));
  };
  assertEquals(labels({}), ["Mark as unread"]);
  assertEquals(labels({ unread: true }), ["Mark as read"]);
  // The open session is read as it is shown...
  assertEquals(labels({ unread: true }, { current: true }), [
    "Mark as unread",
  ]);
  // ...unless the user marked it unread there.
  assertEquals(labels({ unread: true }, { current: true, unread: true }), [
    "Mark as read",
  ]);
  assertEquals(labels({ asks: true }), ["Mark as unread", "Mark as done"]);
  assertEquals(labels({ unread: true, archived: true }), []);
  assertEquals(labels({ role: "claims" }), []);

  const { calls, actions } = recorder();
  const items = sessionMenu(session({ asks: true }), context(actions));
  choose(items, "Mark as unread");
  choose(items, "Mark as done");
  assertEquals(calls, [["setRead", "unread"], ["setRead", "done"]]);
});

Deno.test("an idle session's menu offers what helm can do with it", () => {
  const { actions } = recorder();
  assertEquals(outline(sessionMenu(session(), context(actions))), [
    "Open",
    "Open in new tab",
    "--",
    "Mark as unread",
    "--",
    "Rename",
    "Permission mode >",
    "  * Auto",
    "  Plan",
    "Model >",
    "  * Large",
    "  # More models",
    "  Old",
    "Move to account >",
    "  # Claude",
    "  P ~/.claude-work",
    "  # Codex",
    "  P ~/.codex",
    "Move to directory…",
    "Show under >",
    "  lib",
    "  Other directory…",
    "  --",
    "  * Its own directory",
    "  --",
    "  app is a notes repo",
    "Kind >",
    "  * Code",
    "  Notes",
    "  Question",
    "--",
    "Copy session ID",
    "Copy working directory",
    "--",
    "Save as template…",
    "Feedback about this session…",
    "Park until something new",
    "Park for >",
    "  30 minutes",
    "  1 hour",
    "  5 hours",
    "  1 day",
    "  1 week",
    "Keep private",
    "Archive",
  ]);
});

Deno.test("the menu sets a session's kind, and checks the one it is", () => {
  const { calls, actions } = recorder();
  const items = sessionMenu(
    { ...session(), kind: "question" },
    context(actions),
  );
  const kind = find(items, "Kind");
  assert(kind?.kind === "submenu");
  assertEquals(outline(kind.items), ["Code", "Notes", "* Question"]);
  choose(kind.items, "Code");
  assertEquals(calls.at(-1), ["setKind", "code"]);
});

Deno.test("reserve accounts wait behind one muted line in the move menu", () => {
  const { calls, actions } = recorder();
  const providers = [
    {
      ...claude,
      profiles: ["~/.claude", "~/.claude-work", "~/.claude-spare"],
      reserveProfiles: ["~/.claude-spare"],
    },
    {
      ...codex,
      profiles: ["~/.codex", "~/.codex-spare"],
      reserveProfiles: ["~/.codex-spare"],
    },
  ];
  const items = sessionMenu(session(), context(actions, { providers }));
  const move = find(items, "Move to account");
  assert(move?.kind === "submenu");
  assertEquals(outline(move.items), [
    "# Claude",
    "P ~/.claude-work",
    "# Codex",
    "P ~/.codex",
    "--",
    "~ Reserve accounts (2) >",
    "  # Claude",
    "  ~ P ~/.claude-spare",
    "  # Codex",
    "  ~ P ~/.codex-spare",
  ]);
  choose(items, "P ~/.codex-spare");
  assertEquals(calls, [["move", "codex", "~/.codex-spare"]]);

  // On a reserve account already, the others are still kept back.
  const onReserve = sessionMenu(
    session({ profile: "~/.claude-spare" }),
    context(actions, { providers: [providers[0]] }),
  );
  const moveOn = find(onReserve, "Move to account");
  assert(moveOn?.kind === "submenu");
  assertEquals(outline(moveOn.items), ["P ~/.claude", "P ~/.claude-work"]);
});

Deno.test("a session's menu follows its state", () => {
  const { actions } = recorder();
  const working = outline(
    sessionMenu(
      session({ status: "working", archived: true, mode: "odd" }),
      context(actions, { current: true, models: [], moving: true }),
    ),
  );
  // The open session is not offered again; a working one can be stopped.
  assert(!working.includes("Open"));
  assert(working.includes("Stop"));
  assert(working.includes("Unarchive"));
  // A mode helm does not list still shows as the one in use.
  assert(working.includes("  * odd (off)"));
  // No models known yet: no model menu.
  assert(!working.includes("Model >"));
  assert(working.includes("  P ~/.claude-work (off)"));
  assert(working.includes("Move to directory… (off)"));
  assert(
    outline(sessionMenu(session({ status: "waiting" }), context(actions)))
      .includes("Stop"),
  );
});

Deno.test("a session another one started can be taken over from its menu", () => {
  const { actions, calls } = recorder();
  const label = "Make it a session of your own";
  assert(!outline(sessionMenu(session(), context(actions))).includes(label));
  const items = sessionMenu(session({ parentId: "lead" }), context(actions));
  assert(outline(items).includes(label));
  const item = items.find((each) =>
    each.kind === "action" && each.label === label
  );
  assert(item?.kind === "action");
  item.run();
  assertEquals(calls, [["detach"]]);
});

Deno.test("the orchestrator's menu leaves out what does not apply", () => {
  const { actions } = recorder();
  const items = outline(
    sessionMenu(session({ role: "orchestrator" }), context(actions)),
  );
  assert(!items.includes("Feedback about this session…"));
  // It always runs on Claude, so only Claude's profiles are offered.
  assert(!items.some((line) => line.includes("Codex")));
  assert(items.includes("  P ~/.claude-work"));
  // A single provider needs no heading.
  assert(!items.includes("  # Claude"));
  // It works in helm's checkout, but may be listed elsewhere.
  assert(!items.includes("Move to directory…"));
  assert(items.includes("Show under >"));
  // It is never archived; one archived before that rule can come back.
  assert(!items.some((line) => line.includes("Archive")));
  const archived = outline(
    sessionMenu(
      session({ role: "orchestrator", archived: true }),
      context(actions),
    ),
  );
  assert(archived.some((line) => line.includes("Unarchive")));
});

Deno.test("a claims session's menu offers only what the server allows", () => {
  const { actions } = recorder();
  const items = outline(
    sessionMenu(
      session({ role: "claims", status: "working" }),
      context(actions),
    ),
  );
  for (
    const refused of [
      "Permission mode >",
      "Model >",
      "Move to account >",
      "Move to directory…",
      "Save as template…",
      "Feedback about this session…",
    ]
  ) assert(!items.includes(refused), refused);
  assert(items.includes("Stop"));
  assert(items.includes("Archive"));
  assert(items.includes("Show under >"));
});

Deno.test("a session listed under another group shows it, and can go back", () => {
  const { calls, actions } = recorder();
  const items = sessionMenu(
    session({ groupRoot: "/code/lib", group: "/code/lib" }),
    context(actions),
  );
  const lines = outline(items);
  assert(lines.includes("  * lib"));
  assert(lines.includes("  Its own directory"));
  choose(items, "Its own directory");
  choose(items, "lib");
  choose(items, "Other directory…");
  choose(items, "Move to directory…");
  assertEquals(calls, [
    ["setGroup", null],
    ["setGroup", "/code/lib"],
    ["chooseGroup"],
    ["moveDirectory"],
  ]);
});

Deno.test("a session's menu items call what they name", () => {
  const { calls, actions } = recorder();
  const items = sessionMenu(session(), context(actions));
  choose(items, "Plan");
  choose(items, "Old");
  choose(items, "P ~/.codex");
  choose(items, "Copy session ID");
  choose(items, "Copy working directory");
  choose(items, "Archive");
  assertEquals(calls, [
    ["setMode", "plan"],
    ["setModel", "old"],
    ["move", "codex", "~/.codex"],
    ["copy", "s1", "the session ID"],
    ["copy", "/code/app", "the working directory"],
    ["archive", true],
  ]);
});

Deno.test("a session's menu clears finished sub-agents and shows cleared ones", () => {
  const { calls, actions } = recorder();
  const tree = subagentTree([
    agent("a", null),
    agent("b", "a", "running"),
    agent("c", null, "failed"),
    agent("d", null, "done", true),
  ]);
  const { nodes, hidden } = railTree(tree);
  assertEquals(hidden, 1);
  const items = sessionMenu(
    session(),
    context(actions, { rail: nodes, hiddenSubagents: hidden }),
  );
  choose(items, "Clear finished sub-agents");
  choose(items, "Show cleared sub-agents (1)");
  assertEquals(calls, [["clearSubagents", ["a", "c"]], ["showCleared", true]]);

  const none = outline(sessionMenu(session(), context(actions)));
  assert(!none.some((line) => line.includes("sub-agents")));
  const showing = outline(
    sessionMenu(session(), context(actions, { showingCleared: true })),
  );
  assert(showing.includes("Hide cleared sub-agents"));
});

Deno.test("the sidebar leaves cleared sub-agents out, at any depth", () => {
  const tree = subagentTree([
    agent("a", null, "done", true),
    // Cleared with its parent.
    agent("a1", "a"),
    agent("b", null, "done", true),
    // Still running under a cleared parent: it shows, and so does the parent
    // it hangs from, marked cleared.
    agent("b1", "b", "running"),
    agent("b2", "b"),
    agent("c", null, "running"),
    agent("c1", "c", "done", true),
    agent("c2", "c"),
  ]);
  const shape = (nodes: ReturnType<typeof railTree>["nodes"]): unknown =>
    nodes.map((node) => [
      `${node.agent.id}${node.cleared ? "~" : ""}`,
      shape(node.children),
    ]);
  const shown = railTree(tree);
  assertEquals(shape(shown.nodes), [
    ["b~", [["b1", []]]],
    ["c", [["c2", []]]],
  ]);
  assertEquals(shown.hidden, 4);
  assertEquals(runningIn(shown.nodes), 2);
  const all = railTree(tree, true);
  assertEquals(shape(all.nodes), [
    ["a~", [["a1~", []]]],
    ["b~", [["b1", []], ["b2~", []]]],
    ["c", [["c1~", []], ["c2", []]]],
  ]);
  assertEquals(all.hidden, 0);
});

Deno.test("a sub-agent's menu opens, copies, clears and puts back", () => {
  const calls: unknown[][] = [];
  const actions = {
    open: () => calls.push(["open"]),
    copy: (text: string, what: string) => calls.push(["copy", text, what]),
    clear: (ids: string[], cleared: boolean) =>
      calls.push(["clear", ids, cleared]),
  };
  const tree = railTree(
    subagentTree([
      agent("a", null, "done", true),
      agent("b", "a", "done"),
      agent("c", "b", "running"),
      agent("d", null),
    ]),
    true,
  ).nodes;
  const [a, d] = tree;
  const b = a.children[0];
  const c = b.children[0];
  assertEquals(outline(subagentMenu(d, [], actions)), [
    "Open transcript",
    "--",
    "Clear from sidebar",
    "--",
    "Copy description",
    "Copy ID",
  ]);
  // A running one cannot be cleared.
  assert(
    !outline(subagentMenu(c, [a, b], actions)).includes("Clear from sidebar"),
  );
  choose(subagentMenu(d, [], actions), "Clear from sidebar");
  // Cleared with its parent, it comes back with it.
  choose(subagentMenu(b, [a], actions), "Show in sidebar");
  choose(subagentMenu(d, [], actions), "Copy description");
  choose(subagentMenu(d, [], actions), "Open transcript");
  assertEquals(calls, [
    ["clear", ["d"], true],
    ["clear", ["a"], false],
    ["copy", "do d", "the description"],
    ["open"],
  ]);
});

Deno.test("a menu is kept on screen", () => {
  const window = { width: 800, height: 600 };
  const size = { width: 200, height: 300 };
  // Room below and right: it opens there.
  assertEquals(placeMenu({ x: 100, y: 100 }, size, window), { x: 100, y: 100 });
  // Near the bottom-right corner it opens up and to the left.
  assertEquals(placeMenu({ x: 790, y: 590 }, size, window), { x: 590, y: 290 });
  // Taller than the room either way: against the edge, as far as it fits.
  assertEquals(
    placeMenu({ x: 10, y: 300 }, { width: 200, height: 590 }, window),
    { x: 10, y: 6 },
  );
  assertEquals(
    placeMenu({ x: 10, y: 300 }, { width: 200, height: 900 }, window),
    { x: 10, y: 4 },
  );
  // A submenu goes right of its item, else left, and level with it.
  const item = { left: 100, right: 300, top: 50, bottom: 80 };
  assertEquals(placeSubmenu(item, size, window), { x: 298, y: 46 });
  assertEquals(
    placeSubmenu({ ...item, left: 500, right: 700 }, size, window),
    { x: 302, y: 46 },
  );
  // Under a button, right edges level; above it near the bottom.
  const button = { left: 760, right: 790, top: 100, bottom: 130 };
  assertEquals(placeUnder(button, size, window), { x: 590, y: 132 });
  assertEquals(
    placeUnder({ ...button, top: 560, bottom: 590 }, size, window),
    { x: 590, y: 258 },
  );
});

Deno.test("clear-subagents is checked like any command", () => {
  const message = (command: Record<string, unknown>) =>
    JSON.stringify({ type: "command", command });
  const parsed = parseClientMessage(
    message({
      id: "c1",
      kind: "clear-subagents",
      sessionId: "s1",
      ids: ["a", "b"],
      cleared: true,
    }),
    "me",
  );
  assertEquals(parsed, {
    type: "command",
    command: {
      id: "c1",
      issuedBy: "me",
      kind: "clear-subagents",
      sessionId: "s1",
      ids: ["a", "b"],
      cleared: true,
    },
  });
  for (
    const bad of [
      { ids: "a", cleared: true },
      { ids: [1], cleared: true },
      { ids: ["a"] },
    ]
  ) {
    assertThrows(() =>
      parseClientMessage(
        message({ id: "c", kind: "clear-subagents", sessionId: "s1", ...bad }),
        "me",
      )
    );
  }
});

Deno.test("a sub-agent's menu stops it, makes it a session, or opens the one it became", () => {
  const calls: string[] = [];
  const actions = {
    open: () => calls.push("open"),
    copy: () => {},
    clear: () => {},
    stop: () => calls.push("stop"),
    promote: () => calls.push("promote"),
    openSession: (id: string) => calls.push(`session ${id}`),
  };
  const [running, promoted] = railTree(
    subagentTree([
      agent("r", null, "running"),
      { ...agent("p", null, "stopped"), promotedTo: "s2" },
    ]),
    true,
  ).nodes;
  assertEquals(outline(subagentMenu(running, [], actions)).slice(0, 4), [
    "Open transcript",
    "Stop",
    "Make it a session",
    "--",
  ]);
  const after = outline(subagentMenu(promoted, [], actions));
  assert(after.includes("Open its session"));
  assert(!after.includes("Make it a session") && !after.includes("Stop"));
  choose(subagentMenu(running, [], actions), "Stop");
  choose(subagentMenu(running, [], actions), "Make it a session");
  choose(subagentMenu(promoted, [], actions), "Open its session");
  assertEquals(calls, ["stop", "promote", "session s2"]);
});

Deno.test("set-group and a move to a directory are checked like any command", () => {
  const parse = (command: Record<string, unknown>) =>
    parseClientMessage(
      JSON.stringify({ type: "command", command: { id: "c", ...command } }),
      "me",
    );
  assertEquals(parse({ kind: "set-group", sessionId: "s1", group: "/x" }), {
    type: "command",
    command: {
      id: "c",
      issuedBy: "me",
      kind: "set-group",
      sessionId: "s1",
      group: "/x",
    },
  });
  const reset = parse({ kind: "set-group", sessionId: "s1", group: null });
  assert(reset.type === "command" && reset.command.kind === "set-group");
  assertEquals(reset.command.group, null);
  assertThrows(() => parse({ kind: "set-group", sessionId: "s1" }));
  assertThrows(() => parse({ kind: "set-group", sessionId: "s1", group: 1 }));

  const moved = parse({ kind: "move", sessionId: "s1", cwd: "/y" });
  assert(moved.type === "command" && moved.command.kind === "move");
  assertEquals(moved.command.cwd, "/y");
  assertEquals(moved.command.profile, undefined);
  assertThrows(() => parse({ kind: "move", sessionId: "s1", cwd: 5 }));

  const read = parse({ kind: "set-read", sessionId: "s1", state: "done" });
  assert(read.type === "command" && read.command.kind === "set-read");
  assertEquals(read.command.state, "done");
  assertThrows(() => parse({ kind: "set-read", sessionId: "s1" }));
  assertThrows(() =>
    parse({ kind: "set-read", sessionId: "s1", state: "seen" })
  );
});

Deno.test("a session's menu gives it a linked machine and takes it back", () => {
  const { calls, actions } = recorder();
  const items = (
    record: SessionRecord,
    provider: ProviderDescription = { ...claude, usesMachines: true },
    home?: string,
    machines = [
      { name: "laptop", connected: true, host: "mbp" as string | null },
      { name: "mini", connected: false, host: null },
    ],
  ) => {
    const menu = sessionMenu(record, {
      current: false,
      providers: [provider],
      models: [],
      profileLabel: (profile) => profile,
      rail: [],
      hiddenSubagents: 0,
      showingCleared: false,
      moving: false,
      groups: [],
      machines,
      home,
      actions,
    }).find((item) =>
      item.kind === "submenu" && item.label === "Machines it may use"
    );
    return menu?.kind === "submenu"
      ? menu.items.filter((item) => item.kind === "action")
      : null;
  };
  const [laptop, mini] = items(session({ machines: ["mini"] }))!;
  assertEquals([laptop.label, laptop.checked], ["laptop", false]);
  assertEquals([mini.label, mini.checked], ["mini (not connected)", true]);
  laptop.run();
  mini.run();
  assertEquals(calls, [
    ["setMachine", "laptop", true],
    ["setMachine", "mini", false],
  ]);
  assertEquals(items(session({ sandbox: true }))![0].disabled, true);
  // A provider whose sessions cannot use one is offered none.
  assertEquals(items(session(), claude), null);

  // The line for linking a Mac is there before any is linked, where the
  // page's own address is one another Mac can reach.
  const able = { ...claude, usesMachines: true };
  const [add, ...rest] = items(session(), able, "https://home.test:4780", [])!;
  assertEquals(rest, []);
  calls.length = 0;
  add.run();
  assertEquals(calls, [[
    "copy",
    "curl -fsSL https://home.test:4780/join | bash",
    "the line to paste",
  ]]);
  assertEquals(items(session(), able, "http://127.0.0.1:4780", []), null);
});

Deno.test("the header menu leads to Claims, with its count, sounds and the link", () => {
  const done: string[] = [];
  const items = headerMenu({
    claimsWaiting: 3,
    sounds: true,
    openClaims: () => done.push("claims"),
    openDashboard: () => done.push("dashboard"),
    toggleSounds: () => done.push("sounds"),
    copyLink: () => done.push("copy"),
    openInBrowser: () => done.push("browser"),
    showShortcuts: () => done.push("shortcuts"),
  });
  const actions = items.flatMap((item) => item.kind === "action" ? [item] : []);
  assertEquals(actions.map((item) => item.label), [
    "Dashboard",
    "Claims (3 waiting)",
    "Sounds",
    "Keyboard shortcuts",
    "Copy link",
    "Open in browser",
  ]);
  assertEquals(actions[2].checked, true);
  // Keycaps come from the shortcuts table.
  assertEquals(actions.map((item) => item.shortcut), [
    "go-dashboard",
    "go-claims",
    "sounds",
    "help",
    undefined,
    undefined,
  ]);
  actions.forEach((item) => item.run());
  assertEquals(done, [
    "dashboard",
    "claims",
    "sounds",
    "shortcuts",
    "copy",
    "browser",
  ]);

  // Dreams says how many agents' proposals wait for an Accept.
  const dreams = (dreamsProposed: number) =>
    headerMenu({
      claimsWaiting: 0,
      sounds: false,
      openClaims: () => {},
      openDreams: () => {},
      dreamsProposed,
      toggleSounds: () => {},
      copyLink: () => {},
      showShortcuts: () => {},
    }).flatMap((item) => item.kind === "action" ? [item.label] : []);
  assert(dreams(2).includes("Dreams (2 proposed)"));
  assert(dreams(0).includes("Dreams"));

  // In a browser's own tab there is no browser to open it in.
  const quiet = headerMenu({
    claimsWaiting: 0,
    sounds: false,
    openClaims: () => {},
    toggleSounds: () => {},
    copyLink: () => {},
    showShortcuts: () => {},
  });
  const labels = quiet.flatMap((item) =>
    item.kind === "action" ? [[item.label, item.checked]] : []
  );
  assertEquals(labels, [
    ["Claims", undefined],
    ["Sounds", false],
    ["Keyboard shortcuts", undefined],
    ["Copy link", undefined],
  ]);
});

Deno.test("a top-tier model is marked in the model menu", () => {
  const { actions } = recorder();
  const models = (changes: Partial<SessionMenuContext>) =>
    outline(sessionMenu(session(), context(actions, changes))).filter((line) =>
      line === "  * Large" || line === "  * Large ✦" || line.startsWith("  Old")
    );
  assertEquals(models({ topTierModels: ["large"] }), ["  * Large ✦", "  Old"]);
  assertEquals(models({}), ["  * Large", "  Old"]);
});

Deno.test("the session menu shows e on Archive for the open session only", () => {
  const { actions } = recorder();
  const archive = (current: boolean, archived = false) =>
    sessionMenu(session({ archived }), context(actions, { current }))
      .flatMap((item) =>
        item.kind === "action" &&
          (item.label === "Archive" || item.label === "Unarchive")
          ? [item.shortcut]
          : []
      );
  assertEquals(archive(true), ["archive"]);
  assertEquals(archive(true, true), ["archive"]);
  assertEquals(archive(false), [undefined]);
});

Deno.test("the open session's menu shows the keys that act on it", () => {
  const { actions } = recorder();
  const keys = (current: boolean, changes: Partial<SessionRecord>) => {
    const items = sessionMenu(session(changes), context(actions, { current }));
    return Object.fromEntries(
      items.flatMap((item) =>
        (item.kind === "action" || item.kind === "submenu") && item.shortcut
          ? [[item.label, item.shortcut]]
          : []
      ),
    );
  };
  assertEquals(
    keys(true, { status: "working", asks: true }),
    {
      "Mark as unread": "toggle-unread",
      "Mark as done": "mark-done",
      Rename: "rename",
      Stop: "stop",
      "Move to account": "move",
      "Feedback about this session…": "feedback",
      "Park until something new": "park",
      "Park for": "park-for",
      Archive: "archive",
    },
  );
  assertEquals(
    keys(true, { unread: true })["Mark as read"] ?? null,
    null,
    "the open session is read as it is shown",
  );
  assertEquals(
    sessionMenu(
      session({ unread: true }),
      context(actions, { current: true, unread: true }),
    ).flatMap((item) =>
      item.kind === "action" && item.label === "Mark as read"
        ? [item.shortcut]
        : []
    ),
    ["toggle-unread"],
  );
  // A row's menu for another session: its keys would act on the open one.
  assertEquals(keys(false, { status: "working", asks: true }), {});
});

Deno.test("the header menu shows the sounds key", () => {
  const items = headerMenu({
    claimsWaiting: 0,
    sounds: true,
    openClaims: () => {},
    toggleSounds: () => {},
    copyLink: () => {},
    showShortcuts: () => {},
  });
  assertEquals(
    items.flatMap((item) =>
      item.kind === "action" && item.label === "Sounds" ? [item.shortcut] : []
    ),
    ["sounds"],
  );
});

Deno.test("Park and Unpark sit beside Archive, and call park", () => {
  const { calls, actions } = recorder();
  choose(sessionMenu(session(), context(actions)), "Park until something new");
  choose(sessionMenu(session({ parked: true }), context(actions)), "Unpark");
  choose(sessionMenu(session(), context(actions)), "1 hour");
  assertEquals(calls, [["park", true], ["park", false], ["park", true, 60]]);
  const labels = (changes: Partial<SessionRecord>) =>
    outline(sessionMenu(session(changes), context(actions)));
  assertEquals(
    labels({}).slice(labels({}).indexOf("Park for >")).slice(0, 6),
    [
      "Park for >",
      "  30 minutes",
      "  1 hour",
      "  5 hours",
      "  1 day",
      "  1 week",
    ],
  );
  // An archived session, or helm's own claims call, is not parked.
  for (const changes of [{ archived: true }, { role: "claims" as const }]) {
    assertEquals(
      labels(changes).some((label) => label.includes("Park")),
      false,
    );
  }
});

Deno.test("Save as template is offered for a session, and asks the page to", () => {
  const { calls, actions } = recorder();
  choose(sessionMenu(session(), context(actions)), "Save as template…");
  assertEquals(calls, [["saveAsTemplate"]]);
  const orchestrator = outline(
    sessionMenu(session({ role: "orchestrator" }), context(actions)),
  );
  assert(!orchestrator.includes("Save as template…"));
});

Deno.test("a session started from a template can update it", () => {
  const { calls, actions } = recorder();
  const without = outline(sessionMenu(session(), context(actions)));
  assert(!without.some((line) => line.startsWith("Update “")));
  const items = sessionMenu(
    session({ templateId: "t1" }),
    context(actions, { template: "Reviewer" }),
  );
  choose(items, "Update “Reviewer” from this session…");
  assertEquals(calls, [["updateTemplate"]]);
});

Deno.test("a session's menu says its repository holds notes, or code again", () => {
  const { calls, actions } = recorder();
  choose(sessionMenu(session(), context(actions)), "app is a notes repo");
  const notes = sessionMenu(session({ kind: "notes" }), context(actions));
  assert(outline(notes).includes("  * app is a notes repo"));
  choose(notes, "app is a notes repo");
  assertEquals(calls, [["setNotes", true], ["setNotes", false]]);
});

Deno.test("the header menu ends on Restart helm, after a separator", () => {
  let asked = 0;
  const items = headerMenu({
    claimsWaiting: 0,
    sounds: false,
    openClaims: () => {},
    toggleSounds: () => {},
    copyLink: () => {},
    showShortcuts: () => {},
    restartHelm: () => asked++,
  });
  const last = items.at(-1)!;
  assertEquals(items.at(-2)!.kind, "separator");
  assert(last.kind === "action" && last.label === "Restart helm…");
  last.run();
  assertEquals(asked, 1);
});
