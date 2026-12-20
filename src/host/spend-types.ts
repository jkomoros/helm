/**
 * The shape of the quota spend report (docs/spend.md), apart from the code
 * that adds it up. The page and the protocol import these; `spend.ts` meters
 * spend with the coordinator and the bus, which reach the store and the
 * drivers, so the page must not import it (test/layering_test.ts).
 */

import type { ProviderId } from "./types.ts";

/** What set a turn going. */
export type Starter =
  | "you"
  | "agent"
  | "restart"
  | "wake"
  | "dream"
  /** An outside program's prompt, through `/api/v1` with a scoped token. */
  | "api"
  | "helm";

/** A session or a family, as the view lists it. */
export interface BurnRow {
  /** The session; for a family, its root. */
  sessionId: string;
  title: string;
  /** Weighted tokens. */
  burn: number;
  /** Of the provider's metered spend, 0 to 1. */
  share: number;
  /** Of one account's week, 0 to 1; null where the climb is not known. */
  week: number | null;
  byStarter: Partial<Record<Starter, number>>;
  /** Sessions in it: 1 for a session. */
  sessions: number;
  model: string | null;
  status: string;
  archived: boolean;
}

export type BurnFlagKind = "restarts" | "reasked" | "top-tier";

export interface BurnFlag {
  kind: BurnFlagKind;
  /** The session it is about, if one. */
  sessionId?: string;
  text: string;
}

export interface ProviderBurn {
  provider: ProviderId;
  burn: number;
  /** The climb of its accounts' weeks over the span, summed; null unknown. */
  week: number | null;
  byStarter: Partial<Record<Starter, number>>;
  families: BurnRow[];
  sessions: BurnRow[];
  flags: BurnFlag[];
}

export interface BurnReport {
  /** The span, ms since the epoch. */
  since: number;
  until: number;
  providers: ProviderBurn[];
}
