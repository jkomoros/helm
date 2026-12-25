/**
 * Deadlines and pins on a family (docs/session-groups.md §1–2): a pin keeps a
 * family on one account until a time, then is cleared; a deadline tells the
 * family to wrap up, then holds it, once. A deadline is a fixed time, or a
 * reset of the family's account ("pause at reset"): then helm keeps its time
 * on that account's next reset of a window, so the family spends what is left
 * of the window and nothing of the next, wherever it runs. One mechanism, for
 * the user's own "Pause at reset", a session marking itself on the user's
 * word, and the Dreams spare-quota runs (src/policies/spare.ts), which hold
 * their sessions before the reset through it.
 */

import { CommandError } from "../host/errors.ts";
import type { Periodic } from "../host/schedule.ts";
import type { Store } from "../host/store.ts";
import {
  deadlineStep,
  isResetWindow,
  resetDeadline,
  trackReset,
  wrapText,
} from "../host/teams.ts";
import {
  HELM_ISSUER,
  type InputOrigin,
  type ProfileLimit,
  type ResetWindow,
  type SessionDeadline,
  type SetDeadlineCommand,
  type StartCommand,
  type StoredSession,
} from "../host/types.ts";
import type { Policy } from "./policy.ts";

export interface DeadlinePolicyPort {
  store: Store;
  limits(): ProfileLimit[];
  now(): number;
  isStopped(): boolean;
  requireSession(sessionId: string): StoredSession;
  rootOf(sessionId: string): string;
  familyOf(rootId: string): StoredSession[];
  updateSession(
    sessionId: string,
    changes: Parameters<Store["updateSession"]>[1],
    touch: boolean,
  ): void;
  give(
    session: StoredSession,
    text: string,
    origin: InputOrigin,
  ): Promise<void>;
  interrupt(
    sessionId: string,
    issuedBy: string,
    origin: InputOrigin,
  ): Promise<void>;
  /** Stops what is below a session; `itself`: a sub-agent's own turn too. */
  stopFamily(sessionId: string, itself?: boolean): void;
  throttle(rootId: string, detail: string, auto: boolean): void;
  enqueue(sessionId: string, fn: () => Promise<void>): Promise<void>;
  isHumanIssuer(issuedBy: string): boolean;
  /** Pins or deadlines changed: the views that list them redraw. */
  changed(): void;
}

/** Told when a family is held at its deadline, by the layer that set it. */
export type HeldHook = (root: StoredSession) => void;

export class DeadlinePolicy implements Policy {
  readonly name = "deadline";
  #port: DeadlinePolicyPort;
  #held: HeldHook[] = [];

  constructor(port: DeadlinePolicyPort) {
    this.#port = port;
  }

  periodic(): Periodic[] {
    return [{
      name: "deadline",
      every: 60_000,
      firstNow: false,
      when: () => true,
      run: () => {
        try {
          this.check();
        } catch (error) {
          console.error("helm: the deadline check failed", error);
        }
      },
    }];
  }

  /** `hook` is told of each family held at its deadline. */
  onHeld(hook: HeldHook): void {
    this.#held.push(hook);
  }

  /**
   * Clears pins whose time came, keeps reset deadlines on their account's
   * reset, and wraps up or holds the families whose deadline came.
   */
  check(): void {
    if (this.#port.isStopped()) return;
    const now = this.#port.now();
    let limits: ProfileLimit[] | null = null;
    let changed = false;
    // A root's deadline holds its family; a sub-agent's, it and what it
    // started.
    for (const root of this.#port.store.listSessions()) {
      if (root.archived) continue;
      if (
        root.parentId === null && root.pin && root.pin.until !== null &&
        root.pin.until <= now
      ) {
        this.#port.updateSession(root.id, { pin: null }, false);
        changed = true;
      }
      let deadline = root.deadline;
      if (!deadline) continue;
      if (deadline.reset && deadline.firedAt === undefined) {
        limits ??= this.#port.limits();
        const moved = trackReset(deadline, limits, root.profile, now);
        if (moved) {
          deadline = moved;
          this.#port.updateSession(root.id, { deadline }, false);
          changed = true;
        }
      }
      const step = deadlineStep(deadline, now);
      if (step === "wrap") {
        this.#port.updateSession(root.id, {
          deadline: { ...deadline, wrappedAt: now },
        }, false);
        const text = wrapText(
          new Date(deadline.at).toLocaleTimeString("en-US", {
            hour: "numeric",
            minute: "2-digit",
          }),
          deadline.reset?.leadMs === 0,
        );
        for (const session of this.#port.familyOf(root.id)) {
          if (!busy(session.status)) continue;
          this.#port.give(session, text, {
            kind: "system",
            reason: "deadline",
          }).catch((error) =>
            console.error("helm: telling a family to wrap up failed", error)
          );
        }
        changed = true;
      } else if (step === "hold") {
        this.fire(
          { ...root, deadline },
          deadline.reset ? "its account's quota reset" : "its deadline came",
        );
        changed = true;
      }
    }
    if (changed) this.#port.changed();
  }

  /**
   * Holds a root's family at its deadline now, once: marks it fired, stops
   * its turns, holds its spawns and wakes until the user looks in, and tells
   * the layers that hold their own work there.
   */
  fire(root: StoredSession, detail: string): void {
    if (root.deadline) {
      this.#port.updateSession(root.id, {
        deadline: { ...root.deadline, firedAt: this.#port.now() },
      }, false);
    }
    this.hold(root.id, detail);
    for (const hook of this.#held) {
      try {
        hook(root);
      } catch (error) {
        console.error("helm: a deadline's hold hook failed", error);
      }
    }
  }

  /**
   * Stops a family's turns and holds its spawns and wakes. A sub-agent's:
   * its turn and those below it, and the bus wakes none of them until the
   * user writes to it (`Bus`, by its fired deadline).
   */
  hold(rootId: string, detail: string): void {
    if (this.#port.store.session(rootId)?.parentId) {
      this.#port.stopFamily(rootId, true);
      return;
    }
    const family = this.#port.familyOf(rootId);
    this.#port.throttle(rootId, detail, true);
    if (!family.some((session) => busy(session.status))) return;
    this.#port.stopFamily(rootId);
    const root = family[0];
    if (root && root.id === rootId && busy(root.status)) {
      this.#port.enqueue(
        root.id,
        () =>
          this.#port.interrupt(root.id, HELM_ISSUER, {
            kind: "system",
            reason: "deadline",
          }),
      ).catch((error) => console.error("helm: holding a family failed", error));
    }
  }

  /**
   * A reset deadline on `profile`, for a session starting there: `spec` as
   * a start or a spawn gives it. Throws when no reset of that window is
   * known on the account, or it is too near.
   */
  forReset(
    spec: NonNullable<StartCommand["untilReset"]>,
    profile: string,
    setBy: NonNullable<SessionDeadline["setBy"]>,
  ): SessionDeadline | null {
    if (spec === false) return null;
    const options: { leadMs?: number; wrapMs?: number } =
      typeof spec === "object" ? spec : {};
    const window = spec === true
      ? null
      : typeof spec === "string"
      ? spec
      : spec.window;
    if (window !== null && !isResetWindow(window)) {
      throw new CommandError(
        "bad-window",
        `A session is held at the reset of "five_hour" or "seven_day", ` +
          `not "${window}".`,
      );
    }
    const deadline = resetDeadline(
      this.#port.limits(),
      profile,
      window,
      this.#port.now(),
      {
        leadMs: Math.max(0, options.leadMs ?? 0),
        ...(options.wrapMs !== undefined
          ? { wrapMs: Math.max(0, options.wrapMs) }
          : {}),
        setBy,
      },
    );
    if (!deadline) {
      throw new CommandError(
        "no-reset",
        `${profile} has said nothing of ${
          window ? `its ${windowName(window)} window` : "when its quota resets"
        } yet, or it resets too soon to stop before it.`,
      );
    }
    return deadline;
  }

  /** The user sets when a root is wrapped up and held, or clears it. */
  setDeadline(command: SetDeadlineCommand): Record<string, unknown> {
    if (!this.#port.isHumanIssuer(command.issuedBy)) {
      throw new CommandError(
        "not-the-user",
        "Only the user sets a session's deadline.",
      );
    }
    const session = this.#port.requireSession(command.sessionId);
    if (session.parentId !== null) {
      throw new CommandError(
        "not-a-root",
        "A deadline is kept on the session the family started from.",
      );
    }
    const deadline: SessionDeadline | null = command.reset !== undefined
      ? this.forReset(command.reset, session.profile, "user")
      : command.at === null
      ? null
      : { at: command.at, setBy: "user" };
    this.#port.updateSession(session.id, { deadline }, false);
    this.#port.changed();
    return { at: deadline?.at ?? null };
  }

  /**
   * A session, on the user's word, holds itself and what it starts at its
   * account's next reset. Only ever narrows: a deadline already there that comes sooner
   * stands, and none is cleared this way.
   */
  pauseAtReset(
    sessionId: string,
    window: ResetWindow | null,
  ): { at: number; window: ResetWindow; kept: boolean } {
    // Its own: a root's holds its family, a sub-agent's it and below.
    const root = this.#port.requireSession(sessionId);
    const deadline = this.forReset(
      window ?? true,
      root.profile,
      "agent",
    )!;
    const standing = root.deadline;
    if (
      standing && standing.firedAt === undefined && standing.at <= deadline.at
    ) {
      return {
        at: standing.at,
        window: standing.reset?.window ?? deadline.reset!.window,
        kept: true,
      };
    }
    this.#port.updateSession(root.id, { deadline }, false);
    this.#port.changed();
    return { at: deadline.at, window: deadline.reset!.window, kept: false };
  }

  /**
   * The user wrote to a session held at its deadline: the hold is lifted by
   * that, so the deadline that fired is done with.
   */
  userSpoke(sessionId: string): void {
    const session = this.#port.store.session(sessionId);
    if (session?.deadline?.firedAt === undefined) return;
    this.#port.updateSession(session.id, { deadline: null }, false);
    this.#port.changed();
  }
}

function busy(status: string): boolean {
  return status === "working" || status === "waiting" ||
    status === "listening" || status === "starting";
}

function windowName(window: ResetWindow): string {
  return window === "five_hour" ? "5-hour" : "weekly";
}
