/**
 * The host's periodic jobs, as one table run by one small scheduler, so a test
 * can swap the timers and see which jobs start, when, and how often
 * (docs/design/split-host.md, "Host timers").
 *
 * The scheduler does not catch: a job that should survive its own error
 * catches it itself. An uncaught timer error ends the process, and launchd
 * restarts it; wrapping every job alike would change that.
 */

/** Runs `fn` every `ms`, and returns what stops it. */
export interface Timers {
  every(ms: number, fn: () => void): () => void;
}

export const realTimers: Timers = {
  every(ms, fn) {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
};

export interface Periodic {
  name: string;
  /** Its interval, in milliseconds. */
  every: number;
  /** Runs one tick synchronously, before the interval starts. */
  firstNow: boolean;
  /** Whether the job starts at all. */
  when(): boolean;
  run(): void | Promise<void>;
}

/** Starts the jobs whose `when` holds, in order; returns what stops them. */
export function schedule(timers: Timers, jobs: Periodic[]): () => void {
  const stops: (() => void)[] = [];
  for (const job of jobs) {
    if (!job.when()) continue;
    if (job.firstNow) job.run();
    stops.push(timers.every(job.every, () => void job.run()));
  }
  return () => {
    for (const stop of stops) stop();
  };
}
