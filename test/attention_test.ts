import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  askingSentence,
  asksUser,
  attentionOf,
} from "../src/host/attention.ts";
import { Store } from "../src/host/store.ts";
import type { NewEvent } from "../src/host/store.ts";
import { asksLabel, rowTone } from "../src/client/attention.ts";

function words(text: string, parentToolUseId: string | null = null): NewEvent {
  return {
    source: "provider",
    kind: "assistant",
    role: "assistant",
    text,
    toolName: null,
    toolUseId: null,
    parentToolUseId,
    native: { text },
  };
}

const prompt: NewEvent = {
  source: "helm",
  kind: "helm.prompt",
  role: "user",
  text: "go on",
  toolName: null,
  toolUseId: null,
  parentToolUseId: null,
  native: { text: "go on" },
};

function storeWith(id = "s", path = ":memory:"): Store {
  const store = new Store(path);
  store.createSession({
    id,
    provider: "claude",
    title: id,
    cwd: "/tmp",
    repoRoot: "/tmp",
    profile: "~/.claude",
    mode: "auto",
    sandbox: true,
    sandboxWritePaths: [],
  });
  return store;
}

const idle = {
  status: "idle",
  archived: false,
  role: null,
  parentId: null,
} as const;

Deno.test("a question is the last paragraph asking something", () => {
  assertEquals(asksUser("Done. Want me to push it?"), true);
  assertEquals(asksUser("Pushed.\n\nShall I land it?\n"), true);
  assertEquals(asksUser("Should I **land it?**"), true);
  assertEquals(asksUser("Should I land it? I can also wait."), true);
  assertEquals(asksUser("Which one?\n\n- the red\n- the blue"), true);
  assertEquals(asksUser("Did it work? Yes.\n\nAll done."), false);
  assertEquals(asksUser("Fixed the `isReady?` check."), false);
  assertEquals(asksUser("Done.\n\n```js\nconst a = b ? c : d;\n```"), false);
  assertEquals(asksUser("See https://x.test/?q=1 for it."), false);
  assertEquals(
    asksUser("**Not verified**\n- the prompts\n\nWant me to merge `x`?"),
    true,
  );
  assertEquals(asksUser("Which do you want: A or B?\n"), true);
  assertEquals(asksUser("Why did it fail? A stale lock.\n\nFixed."), false);
  // Quoted words and lines ask nothing.
  assertEquals(
    asksUser(
      'On "Status?": suggested templates are merged, but they\'re only live ' +
        "once you press **Now** on the update banner.",
    ),
    false,
  );
  assertEquals(asksUser("Fixed the “Ready?” label."), false);
  assertEquals(asksUser("Renamed the 'Ready?' tab."), false);
  assertEquals(asksUser("You wrote:\n\n> Can it wait?"), false);
  // An apostrophe is not a quote.
  assertEquals(asksUser("It's done, and it's live. Shall I tell them?"), true);
  assertEquals(asksUser('Should I rename it to "Ready"?'), true);
  assertEquals(asksUser(""), false);
});

Deno.test("the asking sentence is the last question of the last paragraph", () => {
  assertEquals(askingSentence("Done.\n\nAll landed."), null);
  assertEquals(
    askingSentence("Pushed it. Should I **land it?** Or wait."),
    "Should I land it?",
  );
  assertEquals(
    askingSentence("Merged. Want me to remove `x`?\n"),
    "Want me to remove `x`?",
  );
  assertEquals(
    askingSentence("Two ways.\n\nWhich one?\n\n- the red\n- the blue"),
    "Which one?",
  );
  assertEquals(
    askingSentence("Is it A? Or is it B?"),
    "Or is it B?",
  );
  assertEquals(
    asksLabel({ asks: true, question: "Shall I land it?" }),
    "Asks you: “Shall I land it?”",
  );
  assertEquals(asksLabel({ asks: true }), "Asks you something");
});

Deno.test("a session is unread when its turn ended with words not yet seen", () => {
  const store = storeWith();
  assertEquals(attentionOf(idle, store.attention("s")), {
    unread: false,
    asks: false,
  });
  store.appendEvent("s", prompt);
  store.appendEvent("s", words("Done."));
  assertEquals(attentionOf(idle, store.attention("s")).unread, true);
  // Not while it works, nor archived.
  assertEquals(
    attentionOf({ ...idle, status: "working" }, store.attention("s")).unread,
    false,
  );
  assertEquals(
    attentionOf({ ...idle, archived: true }, store.attention("s")).unread,
    false,
  );
  // A sub-agent's words are not the session's.
  store.setSeen("s", { seenSeq: store.session("s")!.lastSeq });
  store.appendEvent("s", words("sub-agent says", "tool-1"));
  assertEquals(attentionOf(idle, store.attention("s")).unread, false);
});

Deno.test("a question waits until something is said to the session, or it is done", () => {
  const store = storeWith();
  store.appendEvent("s", words("Want me to push?"));
  const seen = store.session("s")!.lastSeq;
  store.setSeen("s", { seenSeq: seen });
  // Seen, and still asked.
  assertEquals(attentionOf(idle, store.attention("s")), {
    unread: false,
    asks: true,
    question: "Want me to push?",
  });
  // Another session's child asks that one first, while it works.
  assertEquals(
    attentionOf({ ...idle, parentId: "p" }, store.attention("s")).asks,
    false,
  );
  // Once it does not, and did not answer, the question is the human's.
  assertEquals(
    attentionOf({ ...idle, parentId: "p" }, store.attention("s"), true)
      .question,
    "Want me to push?",
  );
  store.setSeen("s", { doneSeq: seen });
  assertEquals(attentionOf(idle, store.attention("s")).asks, false);
  store.appendEvent("s", words("Or shall I wait?"));
  assertEquals(attentionOf(idle, store.attention("s")).asks, true);
  store.appendEvent("s", prompt);
  assertEquals(attentionOf(idle, store.attention("s")).asks, false);
});

Deno.test("a long report's closing question is read from the whole message", () => {
  // The stored text is a 400-character preview; the question is past it.
  const whole = `${"Landed and checked. ".repeat(40)}\n\n` +
    "Want me to squash-merge pull request 36?";
  const store = storeWith();
  store.appendEvent("s", {
    ...words(`${whole.slice(0, 400)}…`),
    native: {
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: whole }] },
    },
  });
  assertEquals(attentionOf(idle, store.attention("s")).asks, true);
  // A report past the preview that asks nothing does not.
  store.appendEvent("s", {
    ...words("Done."),
    native: {
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Is it right? Yes.\n\nAll landed." }],
      },
    },
  });
  assertEquals(attentionOf(idle, store.attention("s")).asks, false);
});

Deno.test("sessions from before read state start read and unasked", () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-test-" });
  const path = `${dir}/helm.db`;
  try {
    const before = storeWith("s", path);
    before.appendEvent("s", words("Want me to push?"));
    before.close();
    const db = new DatabaseSync(path);
    db.exec("ALTER TABLE sessions DROP COLUMN seen_seq");
    db.exec("ALTER TABLE sessions DROP COLUMN done_seq");
    db.close();
    const after = new Store(path);
    assertEquals(attentionOf(idle, after.attention("s")), {
      unread: false,
      asks: false,
    });
    after.close();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a row's dot: what waits on you, then errors, then unread, then status", () => {
  const plain = { status: "idle", unread: false, asks: false } as const;
  assertEquals(rowTone(plain, false), "idle");
  assertEquals(rowTone({ ...plain, unread: true }, false), "unread");
  // Open on a page that can be seen, it is being read.
  assertEquals(rowTone({ ...plain, unread: true }, false, true), "idle");
  assertEquals(rowTone({ ...plain, unread: true, asks: true }, false), "asks");
  // A question stays while it is open: answering it is the task.
  assertEquals(rowTone({ ...plain, asks: true }, false, true), "asks");
  assertEquals(rowTone({ ...plain, asks: true }, true), "waiting");
  assertEquals(rowTone({ ...plain, status: "waiting" }, false), "waiting");
  assertEquals(
    rowTone({ ...plain, status: "error", unread: true }, false),
    "error",
  );
  assertEquals(
    rowTone({ ...plain, status: "listening", unread: true }, false),
    "unread",
  );
  assertEquals(rowTone({ ...plain, status: "working" }, false), "working");
});

Deno.test("an archived session waits on no one, and its held acts stay", async (t) => {
  const { waitsOnYou, waitingCount } = await import(
    "../src/client/attention.ts"
  );
  const base = {
    id: "a",
    archived: false,
    asks: false,
    overage: null as "held" | null,
    busVets: 0,
  };
  await t.step("a held act, credits, a held message or a question", () => {
    assertEquals(waitsOnYou(base, 1), true);
    assertEquals(waitsOnYou({ ...base, overage: "held" }, 0), true);
    assertEquals(waitsOnYou({ ...base, busVets: 2 }, 0), true);
    assertEquals(waitsOnYou({ ...base, asks: true }, 0), true);
    assertEquals(waitsOnYou(base, 0), false);
  });
  await t.step("archived, none of them puts it in Needs you", () => {
    const archived = {
      ...base,
      archived: true,
      asks: true,
      overage: "held" as const,
      busVets: 1,
    };
    assertEquals(waitsOnYou(archived, 3), false);
    // Unarchived, what it still holds shows again.
    assertEquals(waitsOnYou({ ...archived, archived: false }, 3), true);
  });
  await t.step("the tab counts only what is not archived", () => {
    const held: Record<string, number> = { a: 2, b: 5, c: 0 };
    const sessions = [
      { ...base, id: "a", asks: true },
      { ...base, id: "b", archived: true, asks: true, busVets: 1 },
      { ...base, id: "c", busVets: 1 },
    ];
    assertEquals(waitingCount(sessions, (id) => held[id] ?? 0), 4);
  });
});

Deno.test("a parked session is out of Needs you and the tab's count", async () => {
  const { waitsOnYou, waitingCount, parkedLast } = await import(
    "../src/client/attention.ts"
  );
  const base = {
    id: "a",
    archived: false,
    asks: true,
    overage: null,
    busVets: 1,
    parked: false,
  };
  assertEquals(waitsOnYou(base, 1), true);
  assertEquals(waitsOnYou({ ...base, parked: true }, 1), false);
  assertEquals(
    waitingCount(
      [base, { ...base, id: "b", parked: true }],
      () => 1,
    ),
    3,
  );
  // Parked rows go to the bottom of their group, each part in its order.
  const rows = [
    { id: "p1", parked: true },
    { id: "a" },
    { id: "p2", parked: true },
    { id: "b", parked: false },
  ];
  assertEquals(parkedLast(rows).map((row) => row.id), ["a", "b", "p1", "p2"]);
});

Deno.test("an action or a pitch it left open still asks while a message from another session runs a turn", () => {
  const store = storeWith();
  const helmEvent = (kind: string, native: Record<string, unknown>) => ({
    source: "helm" as const,
    kind,
    role: "system" as const,
    text: kind,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  });
  const working = { ...idle, status: "working" } as const;
  store.appendEvent("s", prompt);
  store.appendEvent("s", words("Here is the plan. Shall I start?"));
  // A question is its last words only once its turn has ended.
  assertEquals(attentionOf(working, store.attention("s")).asks, false);
  assertEquals(attentionOf(idle, store.attention("s")).asks, true);

  store.appendEvent(
    "s",
    helmEvent("helm.mark", {
      label: "pitch",
      op: "mark",
      origin: { kind: "agent" },
    }),
  );
  store.appendEvent("s", words("Pitch: do it this way."));
  // A child's report arrives (not a prompt) and runs a turn: still owed.
  store.appendEvent("s", helmEvent("helm.bus.delivered", { messageId: "m" }));
  store.appendEvent("s", words("Noted the child's report."));
  const during = attentionOf(working, store.attention("s"));
  assertEquals(during.asks, true);
  assertEquals(during.awaits?.kind, "pitch");
  assertEquals(during.unread, false);
  // A sub-agent's pitch is the human's to decide, whatever its parent does.
  assertEquals(
    attentionOf({ ...working, parentId: "p" }, store.attention("s")).awaits
      ?.kind,
    "pitch",
  );
  // A reply of the user's does not decide it: it still waits on its card.
  store.appendEvent("s", prompt);
  assertEquals(
    attentionOf(working, store.attention("s")).awaits?.kind,
    "pitch",
  );
  // Unless the agent has since asked a question: the newer ask comes first.
  store.appendEvent("s", words("Which colour, red or blue?"));
  assertEquals(
    attentionOf(idle, store.attention("s")).question,
    "Which colour, red or blue?",
  );
  // A decision from its card clears it.
  store.appendEvent("s", helmEvent("helm.decided", { verdict: "revise" }));
  assertEquals(attentionOf(working, store.attention("s")).asks, false);

  store.appendEvent(
    "s",
    helmEvent("helm.waiting-on-user", { action: "Sign in" }),
  );
  assertEquals(attentionOf(working, store.attention("s")).awaits, {
    kind: "action",
    action: "Sign in",
  });
});
