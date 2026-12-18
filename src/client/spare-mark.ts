/**
 * Which sessions are spare-quota work (docs/spare-quota.md §3½ and §5), so
 * the sidebar, the switcher, Needs you and the overview can mark them with a
 * small spark: the user sees "Spending spare quota" on an account's usage line,
 * and needs to tell which of the sessions listed are that spending.
 *
 * Derived, not stored: a session is spare work while a run that has not
 * ended holds it, as the spender of a "Spend it" run (`rootId`) or a member
 * of an offer's team (`teamId`), or anything started under either.
 */

import { html, nothing, type TemplateResult } from "lit";
import { icon } from "./icons.ts";
import type { SessionRecord } from "../host/types.ts";
import type { SpareRun } from "../host/spare-run.ts";

export interface SpareMark {
  runId: string;
  profile: string;
  /** When the run stops, ms: the cutoff, or the reset once wrapped up. */
  stops: number;
  /**
   * Held at the run's end (a spender's family, a team member with its
   * deadline), or carries on as an ordinary session after it.
   */
  bonusOnly: boolean;
  /** The team it is listed under, for a run started from an offer. */
  teamId?: string;
  /** The session at the top of the run's family it is in. */
  rootId: string;
  /** The dream it works on, as the run last heard: its own or an ancestor's. */
  item?: string;
}

type Linked = Pick<SessionRecord, "id" | "parentId" | "teamId" | "deadline">;

/** When a run stops, as its usage line says: the cutoff, then the reset. */
export function runStops(run: SpareRun): number {
  return run.wrappedAt ? run.resetsAt : run.cutoff;
}

/**
 * Each session in a live run's family, with what it is marked by. A session
 * whose own ancestors are not loaded is judged by those that are.
 */
export function spareMarks(
  sessions: Iterable<Linked>,
  runs: readonly SpareRun[],
): Map<string, SpareMark> {
  const marks = new Map<string, SpareMark>();
  const live = runs.filter((run) => run.endedAt === null);
  if (live.length === 0) return marks;
  const byId = new Map<string, Linked>();
  for (const session of sessions) byId.set(session.id, session);
  const runOf = (session: Linked): SpareRun | undefined =>
    live.find((run) =>
      run.teamId ? session.teamId === run.teamId : session.id === run.rootId
    );
  for (const session of byId.values()) {
    // Bounded, in case stored links ever formed a loop.
    let at: Linked | undefined = session;
    const chain: string[] = [];
    for (let hops = 0; at && hops < 16; hops++) {
      chain.push(at.id);
      const run = runOf(at);
      if (run) {
        // The nearest in its line the run recorded a dream for.
        const item = chain.map((id) =>
          (run.items ?? []).find((each) => each.sessionId === id)
        ).find((each) => each !== undefined);
        marks.set(session.id, {
          runId: run.id,
          profile: run.profile,
          stops: runStops(run),
          // A spender's family stops with the run; a team member only if
          // its deadline still stands (the user may flip it).
          bonusOnly: run.teamId ? !!at.deadline : true,
          ...(run.teamId ? { teamId: run.teamId } : {}),
          rootId: at.id,
          ...(item ? { item: item.title } : {}),
        });
        break;
      }
      at = at.parentId ? byId.get(at.parentId) : undefined;
    }
  }
  return marks;
}

/** The words of a mark's tooltip and the overview's line. */
export function spareText(
  mark: SpareMark,
  account: string,
  clock: (ms: number) => string,
): string {
  return `Spare quota · ${account} · stops ${clock(mark.stops)} · ${
    mark.bonusOnly ? "bonus only" : "keeps going"
  }`;
}

/** The small spark before a session's title. */
export function spareMarkView(
  mark: SpareMark | undefined,
  account: (profile: string) => string,
  clock: (ms: number) => string,
): TemplateResult | typeof nothing {
  if (!mark) return nothing;
  const text = spareText(mark, account(mark.profile), clock);
  return html`<span class="spare-mark" title="${text}">${icon("spark")}<span
      class="visually-hidden"
    >${text}. </span></span>`;
}
