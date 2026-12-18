/**
 * Why an agent's spawn is held for the user's yes rather than started: a
 * session only the user may start. An agent may propose one in another
 * repository, on a model costlier than its own, or as a top-level session of
 * the user's own; helm holds its brief unstarted until the user says yes
 * (`proposed` in bus.ts's `#held`). One wording, for the host's log lines and
 * the page's cards alike.
 */

/** On a held brief, the card that asks, and the proposer's mark. */
export interface HeldProposal {
  /** In a directory outside the proposer's repository, which it would trust. */
  outside?: true;
  /** On a model costlier than the proposer's (`over`, null when unnamed). */
  costlier?: { model: string; over: string | null };
  /**
   * As a session of the user's own: once started it has no parent, and
   * reports to nobody.
   */
  topLevel?: true;
}

/** Briefs held before the reasons were written were all outside. */
export function proposalOf(
  proposal: HeldProposal | undefined,
): HeldProposal {
  return proposal && (proposal.outside || proposal.costlier ||
      proposal.topLevel)
    ? proposal
    : { outside: true };
}

/**
 * How it would start, beyond where: "on fable, costlier than its own opus,
 * as a top-level session of your own"; empty for neither. Told to the user,
 * or (`proposer`) to the agent that proposed it.
 */
export function proposalHow(
  raw: HeldProposal | undefined,
  to: "user" | "proposer" = "user",
): string {
  const proposal = proposalOf(raw);
  const parts: string[] = [];
  if (proposal.costlier) {
    const { model, over } = proposal.costlier;
    const own = to === "user" ? "its own" : "your";
    const runs = to === "user" ? "it runs" : "you run";
    parts.push(
      `on ${model}, costlier than ${
        over ? `${own} ${over}` : `the model ${runs} on`
      }`,
    );
  }
  if (proposal.topLevel) {
    parts.push(
      to === "user"
        ? "as a top-level session of your own"
        : "as a top-level session",
    );
  }
  return parts.join(", ");
}

/** Where and how it would start: "in ~/x, outside its own repository, …". */
export function proposalWhere(
  raw: HeldProposal | undefined,
  cwd: string,
  to: "user" | "proposer" = "user",
): string {
  const proposal = proposalOf(raw);
  const own = to === "user" ? "its own" : "your";
  return [
    proposal.outside ? `in ${cwd}, outside ${own} repository` : `in ${cwd}`,
    proposalHow(proposal, to),
  ].filter(Boolean).join(", ");
}

/**
 * What starting it means, after "<proposer> proposes this session, <where>.":
 * what it starts as, and what a no does.
 */
export function proposalTerms(raw: HeldProposal | undefined): string {
  const proposal = proposalOf(raw);
  return [
    `Nothing has started: it starts only if you say so, ${
      proposal.topLevel
        ? "as a session of your own that reports to nobody"
        : "as a child that reports back to it"
    }, never with wider permissions.`,
    ...(proposal.outside
      ? [
        "Starting it also trusts that directory's own instructions, " +
        "settings and hooks, as you would when first starting a session " +
        "there.",
      ]
      : []),
    "If you say no, it is archived and the proposer is told.",
  ].join(" ");
}

/** A `proposal` read back from a log, as the page gets it. */
export function parseProposal(raw: unknown): HeldProposal | undefined {
  if (!raw || typeof raw !== "object") return;
  const data = raw as Record<string, unknown>;
  const costlier = data.costlier && typeof data.costlier === "object"
    ? data.costlier as Record<string, unknown>
    : null;
  const proposal: HeldProposal = {
    ...(data.outside === true ? { outside: true as const } : {}),
    ...(costlier && typeof costlier.model === "string"
      ? {
        costlier: {
          model: costlier.model,
          over: typeof costlier.over === "string" ? costlier.over : null,
        },
      }
      : {}),
    ...(data.topLevel === true ? { topLevel: true as const } : {}),
  };
  return Object.keys(proposal).length > 0 ? proposal : undefined;
}
