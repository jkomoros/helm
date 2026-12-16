// Fourth devil's-advocate pass over `bus-report-once` (head 0670985), on
// `Bus.#waitTaken`. Each test here failed on that head because of the
// finding it names; the fix (`Bus.#unread`) made them pass.
import { assertEquals } from "@std/assert";
import { Store } from "../src/host/store.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

/** One content block of an assistant message, as Claude Code logs each. */
function block(
  messageId: string,
  content: Record<string, unknown>,
  parent: string | null = null,
) {
  return {
    type: "assistant",
    parent_tool_use_id: parent,
    message: { id: messageId, role: "assistant", content: [content] },
  };
}

/** A parent with `n` children whose reports are held, the family parked. */
async function parked(store: Store, n: number) {
  const r = await rig({ store, bus: { unattendedTurns: n } });
  const parent = await r.start();
  const children: string[] = [];
  for (let i = 0; i < n; i++) children.push(await r.spawn(parent));
  children.forEach((child, i) => r.finish(child, `REPORT-${i}`));
  await settle();
  return { ...r, parent, children };
}

/** How many times, after a restart, the parent was given `text`. */
async function givenAfterRestart(store: Store, parent: string, text: string) {
  const after = await rig({ store, resume: true });
  await settle();
  const count =
    after.driver.calls.filter((c) =>
      c.id === parent && JSON.stringify(c).includes(text)
    ).length;
  await after.host.stop();
  return count;
}

// Finding 7: "anything the agent said after it" counts as proof the wait's
// result was read. But Claude Code logs each content block of one model
// message as an `assistant` event of its own, and runs a tool call while
// the rest of that message is still coming: a block of the same message
// as the wait call (here, a second tool call made alongside it) is logged
// after the take and before any tool result. It was written before the
// model saw the wait's result. Cut off there, the report is marked read and
// given zero times.
Deno.test({
  name:
    "review: a block of the wait call's own message is no proof its result was read",
  fn: async () => {
    const store = new Store(":memory:");
    const r = await parked(store, 1);
    const [child] = r.children;
    r.driver.emit(
      r.parent,
      block("msg_1", {
        type: "tool_use",
        id: "toolu_wait",
        name: "mcp__helm__wait_for_session",
        input: { sessionId: child },
      }),
    );
    const wait = await r.driver.tool(r.parent, "wait_for_session", {
      sessionId: child,
    });
    assertEquals(wait.text.includes("REPORT-0"), true, wait.text);
    // The same model message goes on with a call made beside the wait.
    r.driver.emit(
      r.parent,
      block("msg_1", {
        type: "tool_use",
        id: "toolu_ls",
        name: "Bash",
        input: { command: "ls" },
      }),
    );
    await r.host.stop();
    assertEquals(await givenAfterRestart(store, r.parent, "REPORT-0"), 1);
  },
});

// Finding 8: `#waitTaken` ties each take to the newest wait call logged
// before it. Two waits called in one step both take after both calls are
// logged, so both are tied to the second call. The first wait's own tool
// result is then not recognised: logged, and then cut off, its report is
// given again though the agent has it in its transcript. (Had the second
// call's result come first, it would mark the first's report read with its
// result unlogged: given zero times.)
Deno.test({
  name:
    "review: of two waits in one step, a report whose own result was logged is not given again",
  fn: async () => {
    const store = new Store(":memory:");
    const r = await parked(store, 2);
    const [a, b] = r.children;
    r.driver.emit(
      r.parent,
      claudeEvents.toolUse("mcp__helm__wait_for_session", "toolu_a", {
        sessionId: a,
      }),
    );
    r.driver.emit(
      r.parent,
      claudeEvents.toolUse("mcp__helm__wait_for_session", "toolu_b", {
        sessionId: b,
      }),
    );
    const [waitA, waitB] = await Promise.all([
      r.driver.tool(r.parent, "wait_for_session", { sessionId: a }),
      r.driver.tool(r.parent, "wait_for_session", { sessionId: b }),
    ]);
    assertEquals(waitA.text.includes("REPORT-0"), true, waitA.text);
    assertEquals(waitB.text.includes("REPORT-1"), true, waitB.text);
    // A's result reaches the provider's log; then helm stops.
    r.driver.emit(r.parent, claudeEvents.toolResult("toolu_a", "A's result"));
    await r.host.stop();
    assertEquals(await givenAfterRestart(store, r.parent, "REPORT-0"), 0);
  },
});

// Finding 9: `#waitTaken` reads only the last 400 events. A wait called
// beside a sub-agent (the Task tool) takes its report; the sub-agent's work
// is logged in the parent's session, and none of it is the parent's agent
// going on (`parentToolUseId` is set). Past 400 of those, the take is out
// of sight: after a restart it is neither read nor unread, and the report
// is given zero times.
Deno.test({
  name:
    "review: a report a wait took is given again after a restart however much followed it",
  fn: async () => {
    const store = new Store(":memory:");
    const r = await parked(store, 1);
    const [child] = r.children;
    r.driver.emit(
      r.parent,
      claudeEvents.toolUse("Task", "toolu_task", { prompt: "dig" }),
    );
    r.driver.emit(
      r.parent,
      claudeEvents.toolUse("mcp__helm__wait_for_session", "toolu_wait", {
        sessionId: child,
      }),
    );
    const wait = await r.driver.tool(r.parent, "wait_for_session", {
      sessionId: child,
    });
    assertEquals(wait.text.includes("REPORT-0"), true, wait.text);
    for (let i = 0; i < 401; i++) {
      r.driver.emit(
        r.parent,
        block(`sub_${i}`, { type: "text", text: `step ${i}` }, "toolu_task"),
      );
    }
    await r.host.stop();
    assertEquals(await givenAfterRestart(store, r.parent, "REPORT-0"), 1);
  },
});
