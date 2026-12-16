/**
 * Reading the Agent Client Protocol: what the driver hands on, the normalizer
 * indexes and the page draws all come from here. Pure, so the page can use it.
 *
 * A native event is the ACP object itself, without its JSON-RPC envelope, as
 * the lib connector's `DriverEvent.native` is: a `SessionNotification`
 * (`{ sessionId, update }`) for everything that happens in a turn, the
 * `PromptResponse` (`{ stopReason }`) that ends one, and the responses that
 * opened the session. A request refused is `{ error }`.
 */

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

/** The update a `SessionNotification` carries. */
export function acpUpdate(native: unknown): Json | null {
  return isRecord(native) && isRecord(native.update) &&
      typeof native.update.sessionUpdate === "string"
    ? native.update
    : null;
}

/** An `InitializeResponse`. */
function isInitialized(native: Json): boolean {
  return typeof native.protocolVersion === "number";
}

/** The response to `session/new` or `session/resume`. */
function isOpened(native: Json): boolean {
  return typeof native.sessionId === "string" && isRecord(native.modes);
}

/** How a turn ended: the `PromptResponse`, or the error in its place. */
export function acpTurnEnd(
  native: unknown,
): { stopReason: string | null; error: string | null } | null {
  if (!isRecord(native)) return null;
  if (typeof native.stopReason === "string") {
    return { stopReason: native.stopReason, error: null };
  }
  if (!isRecord(native.error)) return null;
  return {
    stopReason: null,
    error: str(native.error.message) ?? "The agent reported an error",
  };
}

/** Whether an event without a `type` or a `method` is ACP's. */
export function isAcp(native: unknown): boolean {
  return isRecord(native) &&
    (acpUpdate(native) !== null || acpTurnEnd(native) !== null ||
      isInitialized(native) || isOpened(native));
}

/** The kind helm logs an ACP event under when it has no shared meaning. */
export function acpKind(native: Json): string {
  const update = acpUpdate(native);
  if (update) return `acp.${update.sessionUpdate}`;
  if (isInitialized(native)) return "acp.initialized";
  return isOpened(native) ? "acp.opened" : "unknown";
}

// Speech

export interface AcpSpeech {
  type: "text" | "thinking";
  messageId: string | null;
  text: string;
  /** A fragment of a message still being written, not the whole of it. */
  partial: boolean;
}

const SPEECH: Record<string, AcpSpeech["type"]> = {
  agent_message_chunk: "text",
  agent_thought_chunk: "thinking",
};

/**
 * What the agent said or thought. ACP streams a message in chunks and never
 * sends it whole, so the driver puts it together (`assembled`). A chunk that
 * is not text (an image) is whole as it is.
 */
export function acpSpeech(native: unknown): AcpSpeech | null {
  const update = acpUpdate(native);
  const type = update ? SPEECH[String(update.sessionUpdate)] : undefined;
  if (!update || !type) return null;
  const content = isRecord(update.content) ? update.content : {};
  const text = content.type === "text" ? str(content.text) : undefined;
  const meta = isRecord(update._meta) ? update._meta : {};
  return {
    type,
    messageId: str(update.messageId) ?? null,
    text: text ?? `[${String(content.type ?? "content")}]`,
    partial: text !== undefined && !isRecord(meta.helm),
  };
}

/**
 * A whole message, from its chunks: the single update the agent itself
 * replays such a message as, marked as helm's doing.
 */
export function assembled(last: Json, text: string, chunks: number): Json {
  return {
    ...last,
    update: {
      ...acpUpdate(last),
      content: { type: "text", text },
      _meta: { helm: { assembledFrom: chunks } },
    },
  };
}

// Acts

export interface AcpAct {
  id: string;
  name: string;
  input: Json;
}

const diffsOf = (call: Json): Json[] =>
  (Array.isArray(call.content) ? call.content.filter(isRecord) : [])
    .filter((part) => part.type === "diff" && typeof part.path === "string");

/**
 * A tool call under the names and fields helm's cards know, so a command is
 * drawn as a command and an edit as a diff. Whatever of the agent's own
 * arguments those fields do not repeat is kept beside them: a human deciding
 * on an act must see all of it.
 */
export function acpAct(call: Json): AcpAct | null {
  const id = str(call.toolCallId);
  if (id === undefined) return null;
  const raw = isRecord(call.rawInput) ? call.rawInput : {};
  const act = (name: string, known: Json): AcpAct => {
    const repeated = new Set(Object.values(known));
    const rest = Object.entries(raw).filter(([key, value]) =>
      !(key in known) && !(typeof value === "string" && repeated.has(value))
    );
    return { id, name, input: { ...known, ...Object.fromEntries(rest) } };
  };
  // Antigravity names the argument `CommandLine`; ACP itself names none.
  const command = str(raw.CommandLine) ?? str(raw.command);
  if (call.kind === "execute" && command !== undefined) {
    return act("Shell", { command });
  }
  const diffs = diffsOf(call);
  const location = Array.isArray(call.locations) && isRecord(call.locations[0])
    ? str(call.locations[0].path)
    : undefined;
  if (call.kind === "edit" && diffs.length > 0) {
    const path = diffs[0].path;
    if (diffs.every((diff) => diff.path === path)) {
      // Where the path given leads, when that is somewhere else.
      const resolved = location && location !== path
        ? { resolved_path: location }
        : {};
      const [only] = diffs;
      if (diffs.length === 1 && typeof only.oldText !== "string") {
        return act("Write", {
          file_path: path,
          content: only.newText,
          ...resolved,
        });
      }
      const edit = (diff: Json) => ({
        old_string: str(diff.oldText) ?? "",
        new_string: str(diff.newText) ?? "",
      });
      return act("Edit", {
        file_path: path,
        ...(diffs.length === 1 ? edit(only) : { edits: diffs.map(edit) }),
        ...resolved,
      });
    }
    return act("Edit several files", { diffs });
  }
  if (call.kind === "edit" && location) {
    return act("Edit", { file_path: location });
  }
  return act(str(call.name) ?? str(call.title) ?? "tool", {});
}

export interface AcpOutcome {
  id: string;
  text: string;
  failed: boolean;
}

/** How a finished tool call came out; null for one still under way. */
export function acpOutcome(native: unknown): AcpOutcome | null {
  const update = acpUpdate(native);
  if (!update) return null;
  const { sessionUpdate, status } = update;
  if (sessionUpdate !== "tool_call" && sessionUpdate !== "tool_call_update") {
    return null;
  }
  if (status !== "completed" && status !== "failed") return null;
  const id = str(update.toolCallId);
  if (id === undefined) return null;
  const output = isRecord(update.rawOutput) ? update.rawOutput : {};
  const parts = Array.isArray(update.content)
    ? update.content.filter(isRecord)
    : [];
  const text = parts.map((part) => {
    if (part.type === "diff") return String(part.path);
    const content = isRecord(part.content) ? part.content : {};
    return str(content.text) ?? `[${String(content.type ?? part.type)}]`;
  }).join("\n") || (str(output.output) ?? "");
  return {
    id,
    text,
    failed: status === "failed" ||
      (typeof output.exit_code === "number" && output.exit_code !== 0),
  };
}
