// The SidePulse adapter for helm's indicator pipe (src/host/indicator.ts).
//
// Why: helm tells a configured program its state as newline-delimited JSON
// and knows no device. This program is the device half. It turns each state
// into a looping LEDS.LED baseline and each event into a short flourish, in
// the language of LANGUAGE.md (patterns.ts), and shows them on a SidePulse
// Pro through the SidePulse daemon's local socket.
//
// In helm.config.json:
//   "indicator": { "command": ["deno", "run", "-A",
//     "<helm checkout>/scripts/sidepulse/adapter.ts"] }
//
// Options:
//   --flip          LED 0 (the beacon) at the other end of the strip
//   --night 22-7    the hours the strip whispers (default 22-7; "off" for none)
//   --dry-run       print programs to stderr, write nothing
//
// What the adapter owns (LANGUAGE.md, "What the adapter owns"): the clock
// (the beacon's rise and settle, red's ten minutes, night), the event queue
// (priority, coalescing, the recap after a demo or a locked screen), the
// hold, and `gone()` when helm disappears.
//
// The hold: `write_led` shows a program and pauses SidePulse's own display
// for HOLD_S; `output_control` with `pause_seconds` extends that pause
// without writing the device, so renewing never restarts an animation. If
// this program dies, SidePulse takes its display back within HOLD_S.
import {
  baseline,
  type EventName,
  flourish,
  gone,
  type Snapshot,
  type View,
} from "./patterns.ts";

const HOLD_S = 300;
const RENEW_MS = 90_000;
const TICK_MS = 60_000;
/** helm resends its picture every 30 s; twice that with nothing is gone. */
const SILENT_MS = 65_000;
const COALESCE_MS = 5_000;
const GONE_HOLD_S = 180;

/** Most pressing first (LANGUAGE.md, "Event priority"). */
export const PRIORITY: EventName[] = [
  "restart-down",
  "red-main",
  "needs-you",
  "ci-failed",
  "burn",
  "limit-paused",
  "landed",
  "shipped",
  "main-green",
  "red-main-claimed",
  "limit-lifted",
  "update-offered",
  "answered",
  "spare-start",
  "session-error",
  "restart-up",
];
/** What still plays at night. */
const NIGHT_EVENTS = new Set<EventName>([
  "needs-you",
  "red-main",
  "restart-down",
  "restart-up",
]);

const args = Deno.args;
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dryRun = args.includes("--dry-run");
const flip = args.includes("--flip");
const nightHours = parseNight(opt("--night") ?? "22-7");
const log = (line: string) => console.error(`sidepulse adapter: ${line}`);

function parseNight(spec: string): [number, number] | null {
  if (spec === "off") return null;
  const m = spec.match(/^(\d{1,2})-(\d{1,2})$/);
  if (!m) throw new Error(`--night must be like 22-7 or off, not ${spec}`);
  return [Number(m[1]), Number(m[2])];
}

export function isNight(
  hours: [number, number] | null,
  date: Date,
): boolean {
  if (!hours) return false;
  const [from, to] = hours;
  const h = date.getHours();
  return from <= to ? h >= from && h < to : h >= from || h < to;
}

/** Mirrors a program end to end, for a strip whose LED 0 is the far one. */
export function flipped(program: string): string {
  return program.replace(
    /(^|[\s;])(\d):#/g,
    (_m, pre, i) => `${pre}${7 - Number(i)}:#`,
  );
}

const SOCKET = `${
  Deno.env.get("HOME")
}/.local/state/sidepulse/agent-monitor/program-status.sock`;

async function daemon(command: Record<string, unknown>): Promise<void> {
  const conn = await Deno.connect({ transport: "unix", path: SOCKET });
  try {
    await conn.write(
      new TextEncoder().encode(JSON.stringify({ v: 1, ...command })),
    );
    await conn.closeWrite();
    const reply = JSON.parse(await new Response(conn.readable).text());
    if (!reply.ok) throw new Error(reply.error ?? "refused");
  } finally {
    try {
      conn.close();
    } catch { /* closed */ }
  }
}

let target: string | null = null;
async function deviceTarget(): Promise<string | null> {
  if (target) return target;
  try {
    const out = await new Deno.Command("sidepulse", {
      args: ["list", "--json"],
    }).output();
    const rows = JSON.parse(new TextDecoder().decode(out.stdout));
    const pro = (Array.isArray(rows) ? rows : []).find((
      d: Record<string, string>,
    ) => d.model === "SidePulse Pro");
    target = pro ? `${pro.device}/LEDS.LED` : null;
  } catch {
    target = null;
  }
  return target;
}

async function show(program: string, holdS = HOLD_S): Promise<void> {
  const text = flip ? flipped(program) : program;
  if (dryRun) {
    log(`program:\n${text}`);
    return;
  }
  const where = await deviceTarget();
  if (!where) {
    log("no SidePulse Pro connected");
    return;
  }
  try {
    await daemon({
      type: "write_led",
      program: text,
      target: where,
      hold_seconds: holdS,
    });
  } catch (error) {
    // The device may have been unplugged and come back elsewhere.
    target = null;
    throw error;
  }
}

async function renewHold(): Promise<void> {
  if (dryRun) return;
  await daemon({ type: "output_control", pause_seconds: HOLD_S });
}

type Queued = { name: EventName; n: number; at: number };

/**
 * Plays what helm says, one write at a time: the most pressing queued
 * flourish runs its course, then the baseline of the newest state goes on.
 */
class Player {
  state: Snapshot | null = null;
  #shown = "";
  #queue: Queued[] = [];
  /** Held back during a demo or a locked screen, for the recap. */
  #away: Queued[] = [];
  #playing = false;
  #lastLine = Date.now();
  #wasAway = false;
  #sawStopping = false;
  #first = true;
  #gone = false;

  view(): View {
    return { now: Date.now(), night: isNight(nightHours, new Date()) };
  }

  away(): boolean {
    const s = this.state;
    return !!s && (s.quiet.demo || s.keepAwake?.locked === true);
  }

  onState(s: Snapshot): void {
    this.#lastLine = Date.now();
    this.#gone = false;
    this.state = s;
    if (this.#first) {
      this.#first = false;
      this.event("restart-up");
      return;
    }
    const away = this.away();
    if (this.#wasAway && !away) this.#recap();
    this.#wasAway = away;
    this.#pump();
  }

  event(name: EventName): void {
    this.#lastLine = Date.now();
    if (name === "restart-down") this.#sawStopping = true;
    const view = this.view();
    if (this.away() && name !== "restart-down") {
      this.#add(this.#away, name);
      return;
    }
    if (view.night && !NIGHT_EVENTS.has(name)) return;
    this.#add(this.#queue, name);
    this.#pump();
  }

  /** The clock moved: the baseline may have aged (urgency, red, night). */
  tick(): void {
    if (Date.now() - this.#lastLine > SILENT_MS) this.helmGone();
    else this.#pump();
  }

  /** helm stopped talking without saying it was stopping. */
  helmGone(): void {
    if (this.#gone || this.#sawStopping) return;
    this.#gone = true;
    log("helm is silent: showing gone()");
    void show(gone(), GONE_HOLD_S).catch((e) => log(String(e)));
    this.#shown = "";
  }

  get sawStopping(): boolean {
    return this.#sawStopping;
  }

  #add(list: Queued[], name: EventName): void {
    const now = Date.now();
    const same = list.find((q) => q.name === name && now - q.at < COALESCE_MS);
    if (same) same.n++;
    else list.push({ name, n: 1, at: now });
    list.sort((a, b) => PRIORITY.indexOf(a.name) - PRIORITY.indexOf(b.name));
    // A queue deeper than three drops the least pressing.
    if (list === this.#queue) list.splice(3);
  }

  /** Coming back: what happened while away, coalesced, at most four. */
  #recap(): void {
    const by = new Map<EventName, Queued>();
    for (const q of this.#away) {
      const had = by.get(q.name);
      if (had) had.n += q.n;
      else by.set(q.name, { ...q });
    }
    this.#away = [];
    this.#queue.push(...[...by.values()]);
    this.#queue.sort((a, b) =>
      PRIORITY.indexOf(a.name) - PRIORITY.indexOf(b.name)
    );
    this.#queue.splice(4);
  }

  async #pump(): Promise<void> {
    if (this.#playing || !this.state || this.#gone) return;
    this.#playing = true;
    try {
      while (this.#queue.length && this.state) {
        const q = this.#queue.shift()!;
        const f = flourish(q.name, this.state, this.view(), q.n);
        await this.#write(f.program);
        await new Promise((r) => setTimeout(r, f.ms));
        if (q.name === "restart-down") return;
      }
      if (this.state && !this.#sawStopping) {
        const program = baseline(this.state, this.view());
        if (program !== this.#shown) await this.#write(program);
      }
    } finally {
      this.#playing = false;
    }
  }

  async #write(program: string): Promise<void> {
    try {
      await show(program);
      this.#shown = program;
    } catch (error) {
      log(`write failed: ${error}`);
    }
  }

  async drained(): Promise<void> {
    while (this.#playing) await new Promise((r) => setTimeout(r, 50));
  }
}

/** helm's event names, as patterns.ts knows them. */
export const EVENTS: Record<string, EventName> = {
  stopping: "restart-down",
};

if (import.meta.main) {
  const player = new Player();
  const tick = setInterval(() => player.tick(), TICK_MS);
  const renew = setInterval(
    () => void renewHold().catch((e) => log(`renew failed: ${e}`)),
    RENEW_MS,
  );
  const reader = Deno.stdin.readable.pipeThrough(new TextDecoderStream())
    .getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let msg: { type?: string; name?: string };
      try {
        msg = JSON.parse(line);
      } catch {
        log(`not JSON: ${line.slice(0, 80)}`);
        continue;
      }
      if (msg.type === "state") player.onState(msg as unknown as Snapshot);
      else if (msg.type === "event" && msg.name) {
        const name = (EVENTS[msg.name] ?? msg.name) as EventName;
        if (PRIORITY.includes(name)) player.event(name);
      }
    }
  }
  // helm closed the pipe. Having said it was stopping, the restart-down
  // flourish is on its hold; otherwise helm died: show gone().
  clearInterval(tick);
  clearInterval(renew);
  await player.drained();
  if (!player.sawStopping) player.helmGone();
  await new Promise((r) => setTimeout(r, 200));
}
