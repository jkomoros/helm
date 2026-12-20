/**
 * Update status types shared between the deploy watch, the host (helm_status,
 * indicator), the web protocol, and the page's update banner.
 */

/** A commit that failed the checks before a restart, and who has it. */
export interface UpdateFailure {
  commit: string;
  /** Its subject: a squash-merged pull request's title. */
  title: string | null;
  /** What the checks printed, the tail of it. */
  problem: string;
  /** When it failed, in ms. */
  at: number;
  /** The session it was handed to, to fix; null when none has it. */
  fixer: string | null;
  /** The commit helm is running. */
  running: string | null;
}

/** New code in the checkout that could be running instead. */
export interface UpdateStatus {
  /** The commit an answer to the banner names. */
  commit: string;
  /** How it failed its checks, so it will not be used. Null when it passed. */
  problem: string | null;
  /** Subjects of the commits it adds, newest first. */
  changes: string[];
  /**
   * It has been agreed to, and happens as soon as the orchestrator has no
   * sub-agent running. Other sessions are not waited for: the restart resumes
   * them.
   */
  approved: boolean;
  /** The orchestrator's running sub-agents it would wait for now. */
  waitingFor: string[];
  /**
   * Sessions a restart would cut off mid-turn, by provider: each is resumed
   * after it, re-reading its context. One waiting only for the user's
   * answer to a request is not counted: a restart keeps that open. Left
   * out when none is.
   */
  midTurn?: Record<string, number>;
  /** False when nothing would start helm again, so a human has to. */
  canRestart: boolean;
  /**
   * It was not tried because helm's checkout has changes outside a
   * worktree; `problem` lists them. Moving them clears it.
   */
  dirty?: boolean;
  /**
   * The checkout moved past what was offered, and this newer commit is being
   * checked. An answer to it stands once it passes.
   */
  checking?: boolean;
  /**
   * While `checking`, the commit that passed before it and is still on
   * offer (a deploy directory starts it if the user agrees meanwhile).
   */
  passed?: string;
  /**
   * A human pressed Now: the restart waits for no sub-agent, only for a
   * check under way.
   */
  now?: boolean;
  /** The restart waits until no session is mid-turn (`midTurn` empty). */
  whenIdle?: boolean;
  /**
   * helm holds every turn that would start by itself until the restart
   * (docs/deploy-dir.md, "Draining"): the titles of the sessions still
   * running, which it waits for.
   */
  draining?: string[];
  /** Those sessions' ids, in the same order. */
  drainingIds?: string[];
  /** When the drain began, in ms. */
  drainingSince?: number;
  /** The drain has gone on for a while: the pages say so, with Now. */
  stalled?: boolean;
  /** helm is stopping to restart onto it; the page reloads once it is back. */
  restarting?: boolean;
  /**
   * A commit that failed its checks: the one `problem` is about, or a newer
   * one, while what passed before it is still on offer.
   */
  failure?: UpdateFailure;
  /**
   * Not new code: a restart onto the code helm runs now. "asked" is the
   * user's Restart helm; "config" is helm.config.json changed on disk, which
   * helm reads only as it starts. `commit` is the running one.
   */
  restart?: "asked" | "config";
  /**
   * With `restart` "config": why the config on disk would not load. helm
   * offers no restart onto a config it could not start with.
   */
  configError?: string;
}
