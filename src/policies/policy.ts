/**
 * A pluggable autonomous policy running on top of helm's session core and bus
 * (e.g. spare quota & teams, red CI, idle sweep, claims).
 *
 * Policies talk to the core through narrow ports and register their periodic
 * work into the host's scheduler table (`src/host/schedule.ts`), so they can
 * be extracted, tested in isolation, or disabled for headless/embedded use.
 */

import type { Periodic } from "../host/schedule.ts";

export interface Policy {
  readonly name: string;
  /** Periodic ticks registered into the host's scheduler table. */
  periodic?(): Periodic[];
  stop?(): void | Promise<void>;
}
