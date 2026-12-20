/**
 * Keep awake: while agents work, helm keeps the Mac from sleeping, so that
 * the work goes on when the user steps away.
 *
 * It holds only when sleeping would cost work and staying up costs little:
 * an agent is working (or was, within a short grace, so it does not flap
 * between turns), the Mac is on mains power from a charger good enough to
 * keep it charged, and the battery is charged or nearly. It starts only on
 * an unlocked Mac: the user was there, so this is their work going on, not
 * a Mac woken in a bag. Once held, a later lock does not release it, so the
 * work goes on overnight.
 *
 * The hold is `caffeinate -i -w <helm's pid>`: idle system sleep is
 * prevented (the display still sleeps, and the screen still locks), nothing
 * of the machine's settings changes, and `-w` ends it with helm, so it never
 * outlives helm, whatever way helm ends. helm cannot wake a sleeping Mac,
 * and does not try; closing the lid still sleeps it.
 *
 * GUI work needs more than a Mac that is awake: helm's browser stops
 * rendering, and screen capture, Accessibility and computer use fail, once
 * the display sleeps and the screen locks. So while it holds, and an agent
 * has driven helm's browser within the same grace, the hold also keeps the
 * display on (`caffeinate -d`), which keeps the display from sleeping and so
 * from locking the screen on that account; it is dropped when the browser
 * work ends. CLI agents work fine with the display asleep, so they never
 * hold it.
 *
 * Wi-Fi is not among the conditions: macOS hides the network's name from
 * command-line tools that lack Location permission, so a rule on it could
 * not be met. The user's switch, kept in the database, turns it all off.
 */

import type { DatabaseSync } from "node:sqlite";
import type { Power } from "./power.ts";
import type { KeepAwakeStatus } from "./types.ts";
export type { KeepAwakeStatus };

export interface KeepAwakeConfig {
  /** The switch's default, before the user first flips it. */
  enabled: boolean;
  /** Battery percentage from which it holds, unless pmset says charged. */
  minPercent: number;
  /** A charger under this many watts does not count; 0: any. */
  minWatts: number;
  /** Minutes it keeps holding after the last agent stops working. */
  graceMinutes: number;
}

export const DEFAULT_KEEP_AWAKE_CONFIG: KeepAwakeConfig = {
  enabled: true,
  minPercent: 80,
  minWatts: 30,
  graceMinutes: 10,
};

/** What the decision is made from. */
export interface KeepAwakeReading {
  /** Sessions working now, and background tasks running. */
  working: number;
  /** When the last agent was seen working (ms), or null for never. */
  lastWorkAt: number | null;
  /** The power source: undefined not yet read, null a Mac with no battery. */
  power: Power | null | undefined;
  /** The screen is locked; null if it cannot be read. */
  locked: boolean | null;
  now: number;
  /** When an agent last drove helm's browser (ms), or null for never. */
  lastGuiAt?: number | null;
}

export interface KeepAwakeDecision {
  hold: boolean;
  /** The hold keeps the display on too, for GUI work. */
  display: boolean;
  line: string;
  /** The sidebar's terse label, while holding: "Awake · 3 working". */
  short?: string;
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

/** Whether to hold the Mac awake, and the line the page shows for it. */
export function decideKeepAwake(
  on: boolean,
  holding: boolean,
  reading: KeepAwakeReading,
  config: KeepAwakeConfig,
): KeepAwakeDecision {
  const not = (why: string) => ({
    hold: false,
    display: false,
    line: `Not keeping awake: ${why}`,
  });
  if (!on) return { hold: false, display: false, line: "Keep awake is off." };

  const { working, lastWorkAt, power, locked, now } = reading;
  const graceMs = config.graceMinutes * 60_000;
  let work: string;
  let brief: string;
  if (working > 0) {
    work = plural(working, "agent working", "agents working");
    brief = `${working} working`;
  } else if (lastWorkAt !== null && now - lastWorkAt < graceMs) {
    const minutes = Math.floor((now - lastWorkAt) / 60_000);
    work = minutes < 1
      ? "agents finished just now"
      : `agents finished ${minutes} min ago`;
    brief = minutes < 1 ? "done just now" : `done ${minutes} min ago`;
  } else {
    return not("no agent is working");
  }

  if (power === undefined) return not("power not read yet");
  const parts = [work];
  if (power === null) {
    parts.push("on mains power");
  } else {
    if (power.onBattery) return not(`on battery (${power.percent}%)`);
    const watts = power.watts ?? null;
    if (watts !== null && config.minWatts > 0 && watts < config.minWatts) {
      return not(
        `the charger gives ${watts} W (needs ${config.minWatts} W)`,
      );
    }
    if (!power.charged && power.percent < config.minPercent) {
      return not(
        `charging, at ${power.percent}% (holds from ${config.minPercent}%)`,
      );
    }
    parts.push(watts !== null ? `on ${watts} W power` : "on mains power");
    parts.push(`${power.percent}%`);
  }

  // The user must have been here when it began; a later lock is fine.
  if (!holding && locked === true) return not("the screen is locked");
  const gui = reading.lastGuiAt ?? null;
  const display = gui !== null && now - gui < graceMs;
  if (display) parts.push("display on for browser work");
  return {
    hold: true,
    display,
    line: `Keeping awake: ${parts.join(" · ")}`,
    short: `Awake · ${brief}`,
  };
}

/** A running hold: a `caffeinate` process. */
export interface AwakeHold {
  stop(): void;
  /** Settles when the process ends, by `stop` or by itself. */
  exited: Promise<unknown>;
}

/**
 * Starts `caffeinate -i -w <pid>`, with `-d` too when the display is to stay
 * on.
 */
export function caffeinate(pid: number, display = false): AwakeHold {
  const child = new Deno.Command("caffeinate", {
    args: [...(display ? ["-d"] : []), "-i", "-w", String(pid)],
    stdin: "null",
    stdout: "null",
    stderr: "null",
  }).spawn();
  return {
    stop: () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    },
    exited: child.status,
  };
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS keep_awake (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL
)`;

/** How often activity, power and the lock are looked at. */
const TICK_MS = 30_000;

export interface KeepAwakeOptions {
  db: DatabaseSync;
  config: KeepAwakeConfig;
  now?: () => number;
  /** Sessions with a turn working now. */
  working: () => number;
  power: () => Promise<Power | null>;
  locked: () => Promise<boolean | null>;
  /** Starts the hold; `display`: keep the display on too. */
  hold: (display: boolean) => AwakeHold;
  changed: (status: KeepAwakeStatus) => void;
}

export class KeepAwake {
  readonly #options: KeepAwakeOptions;
  readonly #now: () => number;
  #on: boolean;
  #hold: AwakeHold | null = null;
  /** The hold keeps the display on. */
  #display = false;
  #power: Power | null | undefined = undefined;
  #locked: boolean | null = null;
  #lastWorkAt: number | null = null;
  #lastGuiAt: number | null = null;
  #line = "";
  #short: string | undefined;
  #timer: ReturnType<typeof setInterval> | undefined;
  #reading = false;
  #stopped = false;
  /** The last hold would not start, or ended at once. */
  #failed = false;

  constructor(options: KeepAwakeOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    options.db.exec(SCHEMA);
    const row = options.db.prepare(
      "SELECT enabled FROM keep_awake WHERE id = 1",
    ).get() as { enabled: number } | undefined;
    this.#on = row ? row.enabled === 1 : options.config.enabled;
    // Power is not read yet, so this never holds; it only sets the line.
    this.#line = this.#on
      ? "Not keeping awake: power not read yet"
      : "Keep awake is off.";
  }

  start(): void {
    void this.tick();
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    if (typeof this.#timer === "object") this.#timer.unref?.();
    else Deno.unrefTimer(this.#timer);
  }

  /** Lets go of the hold, and looks no more. */
  stop(): void {
    this.#stopped = true;
    clearInterval(this.#timer);
    this.#release();
  }

  status(): KeepAwakeStatus {
    return {
      on: this.#on,
      holding: this.#hold !== null,
      display: this.#hold !== null && this.#display,
      locked: this.#locked,
      line: this.#line,
      ...(this.#hold !== null && this.#short ? { short: this.#short } : {}),
    };
  }

  /**
   * An agent drove helm's browser: while the hold lasts and for the grace
   * after, the display stays on too.
   */
  guiWork(): void {
    this.#lastGuiAt = this.#now();
    this.#decide();
  }

  /** Reads the lock now, for an agent's GUI tool; null if unreadable. */
  async readLocked(): Promise<boolean | null> {
    const locked = await this.#options.locked().catch(() => null);
    this.#locked = locked;
    return locked;
  }

  /** The user's switch. */
  set(on: boolean): void {
    this.#options.db.prepare(
      `INSERT INTO keep_awake (id, enabled) VALUES (1, ?)
       ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled`,
    ).run(on ? 1 : 0);
    this.#on = on;
    // What was read before it was turned off is no longer known.
    if (!on) this.#power = undefined;
    this.#decide(true);
    // Turned on: read power and the lock now, not at the next tick.
    if (on) void this.tick();
  }

  /** Reads what the decision needs, and holds or lets go. */
  async tick(): Promise<void> {
    if (this.#reading) return;
    this.#reading = true;
    try {
      // The lock is read even when off: agents and helm_status are told it.
      const [power, locked] = await Promise.all([
        this.#on
          ? this.#options.power().catch(() => this.#power)
          : Promise.resolve(this.#power),
        this.#options.locked().catch(() => null),
      ]);
      this.#power = power;
      this.#locked = locked;
      this.#decide();
    } finally {
      this.#reading = false;
    }
  }

  #decide(force = false): void {
    if (this.#stopped) return;
    const now = this.#now();
    const working = this.#on ? this.#options.working() : 0;
    if (working > 0) this.#lastWorkAt = now;
    const before = this.status();
    const { hold, display, line, short } = decideKeepAwake(
      this.#on,
      this.#hold !== null,
      {
        working,
        lastWorkAt: this.#lastWorkAt,
        power: this.#power,
        locked: this.#locked,
        now,
        lastGuiAt: this.#lastGuiAt,
      },
      this.#options.config,
    );
    if (hold && this.#hold === null) this.#take(display);
    else if (hold && display !== this.#display) {
      // The new hold first, then the old let go: no gap between them.
      const old = this.#hold;
      this.#take(display);
      if (this.#hold !== old) old?.stop();
    } else if (!hold) this.#release();
    this.#line = hold && this.#hold === null && this.#failed
      ? "Not keeping awake: caffeinate would not start"
      : line;
    this.#short = short;
    const after = this.status();
    if (
      force || after.on !== before.on || after.holding !== before.holding ||
      after.line !== before.line || after.short !== before.short ||
      after.display !== before.display
    ) this.#options.changed(after);
  }

  #take(display: boolean): void {
    let hold: AwakeHold;
    const since = this.#now();
    try {
      hold = this.#options.hold(display);
    } catch {
      this.#failed = true;
      return;
    }
    this.#hold = hold;
    this.#display = display;
    hold.exited.then(() => {
      // Ended by itself (killed from outside): the next tick takes it again.
      if (this.#hold !== hold) return;
      this.#hold = null;
      // Ended at once: it cannot run here; say so rather than "keeping".
      this.#failed = this.#now() - since < 5_000;
      if (this.#failed) {
        this.#line = "Not keeping awake: caffeinate would not start";
      }
      this.#options.changed(this.status());
    }, () => {});
    this.#failed = false;
  }

  #release(): void {
    const hold = this.#hold;
    this.#hold = null;
    hold?.stop();
  }
}
