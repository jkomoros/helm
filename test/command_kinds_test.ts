// Every command the page sends must get past the server's parser. A command
// added to the host and the client but not to src/web/protocol.ts fails only
// at the tap, as an "unknown command kind" toast: spare-offer, team, set-pin
// and set-deadline all shipped that way, until #114 made the parser's table
// total over the Command union. This catches the other half: a kind the page
// sends that the union (and so the parser) lacks. It scans the client's source
// for `command({ kind: "..." })` and asks the parser about each one.
import { assert, assertEquals } from "@std/assert";
import { parseClientMessage } from "../src/web/protocol.ts";

function parseError(command: Record<string, unknown>): string | undefined {
  try {
    parseClientMessage(
      JSON.stringify({ type: "command", command: { id: "c1", ...command } }),
      "alice",
    );
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

async function clientKinds(): Promise<Map<string, string>> {
  const kinds = new Map<string, string>();
  const root = new URL("../src/client/", import.meta.url);
  for await (const entry of Deno.readDir(root)) {
    if (!entry.name.endsWith(".ts")) continue;
    const source = await Deno.readTextFile(new URL(entry.name, root));
    for (
      const match of source.matchAll(/command\(\s*\{\s*kind:\s*"([a-z-]+)"/g)
    ) {
      kinds.set(match[1], entry.name);
    }
  }
  return kinds;
}

Deno.test("the parser knows every command kind the client sends", async () => {
  const kinds = await clientKinds();
  assert(
    kinds.size > 40,
    `found only ${kinds.size} kinds: is the scan broken?`,
  );
  const unknown = [...kinds].filter(([kind]) =>
    parseError({ kind }) === "unknown command kind"
  ).map(([kind, file]) => `${kind} (${file})`);
  assertEquals(unknown, []);
});

Deno.test("the Dreams card's spare-offer buttons, and team, set-pin and set-deadline, parse", () => {
  for (
    const command of [
      {
        kind: "spare-offer",
        action: "start",
        profile: "claude-a",
        window: "seven_day",
        items: [{ id: "d1", keepGoing: true }],
      },
      {
        kind: "spare-offer",
        action: "snooze",
        profile: "claude-a",
        window: "seven_day",
      },
      { kind: "spare-offer", action: "never", profile: "claude-a" },
      { kind: "spare-offer", action: "allow", profile: "claude-a" },
      { kind: "team", teamId: "t1", action: "ungroup" },
      { kind: "set-pin", sessionId: "s1", pinned: true },
      { kind: "set-deadline", sessionId: "s1", at: null },
    ]
  ) assertEquals(parseError(command), undefined, JSON.stringify(command));
  assert(parseError({ kind: "spare-offer", action: "burn", profile: "a" }));
});

Deno.test("a refused command names its id, for a failed receipt", async () => {
  const { refusedCommandId } = await import("../src/web/protocol.ts");
  assertEquals(
    refusedCommandId(
      JSON.stringify({ type: "command", command: { id: "c9", kind: "nope" } }),
    ),
    "c9",
  );
  assertEquals(refusedCommandId(JSON.stringify({ type: "open" })), null);
  assertEquals(refusedCommandId("not json"), null);
});
