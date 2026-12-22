/**
 * What Codex's auto-review decided, as a line for the log. In helm's `auto`
 * mode Codex routes each escalation (a command leaving its sandbox, the
 * network, a write outside the workspace, an MCP tool that asks) to a
 * reviewer sub-agent of its own rather than to the human, as Claude's
 * classifier does in Claude's auto. Its decisions arrive as
 * `item/autoApprovalReview/completed`, whose payload Codex marks unstable, so
 * anything unknown here reads as "an act".
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const AUTO_REVIEW_DONE = "item/autoApprovalReview/completed";

const LIMIT = 300;

function short(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > LIMIT ? `${line.slice(0, LIMIT)}…` : line;
}

/** The act reviewed, in a few words. */
function actOf(action: unknown): string {
  if (!isRecord(action)) return "an act";
  const str = (value: unknown) => typeof value === "string" ? value : "";
  switch (action.type) {
    case "command":
      return str(action.command)
        ? `“${short(str(action.command))}”`
        : "a command";
    case "execve": {
      const argv = Array.isArray(action.argv)
        ? action.argv.filter((word) => typeof word === "string")
        : [];
      const line = argv.length ? argv.join(" ") : str(action.program);
      return line ? `“${short(line)}”` : "a command";
    }
    case "applyPatch": {
      const files = Array.isArray(action.files) ? action.files.length : 0;
      return files === 1 ? "an edit to 1 file" : `an edit to ${files} files`;
    }
    case "networkAccess":
      return str(action.host)
        ? `network access to ${short(str(action.host))}`
        : "network access";
    case "mcpToolCall":
      return `the ${short(str(action.server) || "MCP")} tool ${
        short(str(action.toolName) || "call")
      }`;
    case "requestPermissions":
      return "wider permissions";
    case "writeStdin":
      return "input to a running command";
    default:
      return "an act";
  }
}

const OUTCOMES: Record<string, string> = {
  approved: "allowed",
  denied: "refused",
  timedOut: "timed out on",
  aborted: "stopped reviewing",
};

/**
 * The line for one completed review, and whether it went against the act.
 * Null for what is not one.
 */
export function autoReviewLine(
  params: Record<string, unknown>,
): { text: string; refused: boolean } | null {
  const review = isRecord(params.review) ? params.review : null;
  if (!review || typeof review.status !== "string") return null;
  const outcome = OUTCOMES[review.status];
  if (!outcome) return null;
  const risk = typeof review.riskLevel === "string"
    ? ` (${review.riskLevel} risk)`
    : "";
  const why = typeof review.rationale === "string" && review.rationale.trim()
    ? `: ${short(review.rationale)}`
    : "";
  return {
    text: `Codex's auto-review ${outcome} ${actOf(params.action)}${risk}${why}`,
    refused: review.status !== "approved",
  };
}
