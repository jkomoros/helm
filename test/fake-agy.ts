/**
 * Plays `agy acp` for the keeper's end-to-end tests, as a process of its own.
 * A prompt of "ask" asks permission for a command, then says what the answer
 * was and ends the turn; "slow" says a first part, waits a while, then says
 * the rest and ends the turn; anything else is answered at once.
 */

const encoder = new TextEncoder();
const write = (message: Record<string, unknown>) =>
  Deno.stdout.write(
    encoder.encode(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"),
  );
const say = (text: string) =>
  write({
    method: "session/update",
    params: {
      sessionId: "agy-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text },
      },
    },
  });
const end = (id: unknown) => write({ id, result: { stopReason: "end_turn" } });

/** Answers to the requests it made, by id. */
const answers = new Map<unknown, (result: unknown) => void>();
let asked = 0;

async function prompt(id: unknown, text: string): Promise<void> {
  if (text === "ask") {
    const askId = `ask-${++asked}`;
    const answered = new Promise((resolve) => answers.set(askId, resolve));
    await write({
      id: askId,
      method: "session/request_permission",
      params: {
        sessionId: "agy-1",
        toolCall: {
          toolCallId: "call-1",
          title: "rm -r build",
          kind: "execute",
          rawInput: { command: "rm -r build" },
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      },
    });
    const result = await answered as { outcome?: { optionId?: string } };
    await say(`answered ${result.outcome?.optionId ?? "cancelled"}`);
    await end(id);
  } else if (text === "slow") {
    await say("first part, ");
    await new Promise((done) => setTimeout(done, 600));
    await say("second part");
    await end(id);
  } else {
    await say(`heard ${text}`);
    await end(id);
  }
}

let buffer = "";
const decoder = new TextDecoder();
for await (const chunk of Deno.stdin.readable) {
  buffer += decoder.decode(chunk, { stream: true });
  let at;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const message = JSON.parse(buffer.slice(0, at));
    buffer = buffer.slice(at + 1);
    const { id, method, params } = message;
    if (!method) {
      answers.get(id)?.(message.result);
      continue;
    }
    switch (method) {
      case "initialize":
        await write({ id, result: { protocolVersion: 1 } });
        break;
      case "session/new":
      case "session/resume":
        await write({
          id,
          result: {
            sessionId: "agy-1",
            modes: { currentModeId: "auto" },
          },
        });
        break;
      case "session/prompt":
        prompt(id, params.prompt?.[0]?.text ?? "");
        break;
      default:
        await write({ id, result: {} });
    }
  }
}
