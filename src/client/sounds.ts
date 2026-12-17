/**
 * A chime when a session finishes its turn or comes to need the human.
 *
 * What chimes is decided by pure functions below, which the tests drive. The
 * `Sounds` class wires them to the page: it hears each status change seen
 * live, and of all helm tabs open in this browser only one plays, preferring
 * one that can (its audio unlocked) and one in sight. Tabs tell each other
 * where they are over a BroadcastChannel.
 */

import type { LifecycleNotice, SessionStatus } from "../host/types.ts";

/** `done`: a turn ended. `needs`: a held act waits. `error`: it broke. */
export type Chime = "done" | "needs" | "error";

/** Which one wins when several fall together: the one that asks most. */
const WEIGHT: Record<Chime, number> = { done: 1, error: 2, needs: 3 };

/**
 * The chime for a session going from one status to another, if any. A
 * session seen for the first time has no earlier status and does not chime.
 */
export function chimeFor(
  before: SessionStatus | undefined,
  after: SessionStatus,
): Chime | null {
  if (before === undefined || before === after) return null;
  if (after === "waiting") return "needs";
  if (after === "error") return "error";
  if (
    (before === "working" || before === "waiting") &&
    (after === "idle" || after === "listening")
  ) {
    return "done";
  }
  return null;
}

/**
 * The chime for a session coming to wait on the human without a held act:
 * its turn ended on a question, an action for them, or a pitch or plan to
 * decide on. That can be learned after the status changed (a pitch is
 * marked once the turn has ended), so it is heard apart from the status.
 */
export function asksChime(
  before: boolean | undefined,
  after: boolean,
): Chime | null {
  return before === false && after ? "needs" : null;
}

/**
 * The chime for a session's change moving (`lifecycle`): the error tone
 * when its CI failed, the soft one when it landed or shipped further, and
 * none for CI passing, which is on the way. Only for a notice new since the
 * page last knew the session; one handed over at connect does not chime.
 */
export function lifecycleChime(
  known: boolean,
  before: Pick<LifecycleNotice, "seq"> | undefined,
  after: Pick<LifecycleNotice, "seq" | "stage" | "failed"> | undefined,
): Chime | null {
  if (!known || !after || after.seq === before?.seq) return null;
  if (after.failed) return "error";
  return after.stage === "CI" ? null : "done";
}

/** Where a helm tab in this browser is, as it last said. */
export interface Peer {
  id: string;
  /** It can make a sound: the user has clicked or typed in it. */
  audible: boolean;
  visible: boolean;
  focused: boolean;
  /** The session open in it. */
  open: string | null;
  /** When it last said so, in ms. */
  seen: number;
}

/** A tab not heard from for this long is taken to be gone. */
export const PEER_TTL_MS = 6000;
const HEARTBEAT_MS = 2000;

function live(peers: Peer[], now: number): Peer[] {
  return peers.filter((peer) => now - peer.seen < PEER_TTL_MS);
}

/** The user is plainly watching this session in some tab. */
export function watched(peers: Peer[], session: string, now: number): boolean {
  return live(peers, now).some((peer) =>
    peer.visible && peer.focused && peer.open === session
  );
}

/**
 * The one tab that plays: audible before not, in sight before hidden,
 * focused before not, then the lowest id, so every tab picks the same one.
 */
export function chimer(peers: Peer[], now: number): string | null {
  const rank = (peer: Peer) =>
    (peer.audible ? 4 : 0) + (peer.visible ? 2 : 0) + (peer.focused ? 1 : 0);
  const sorted = live(peers, now).sort((a, b) =>
    rank(b) - rank(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  return sorted[0]?.id ?? null;
}

/** How long a burst is gathered before its one chime plays. */
export const GATHER_MS = 400;
/** After a chime, as loud a one or quieter is not played for this long. */
export const QUIET_MS = 1600;

/**
 * Folds bursts of chimes into one. The first starts a short gathering; when
 * it is `due`, the weightiest gathered plays. For a while after, chimes no
 * weightier are dropped, so a few sessions ending a second apart chime once,
 * but one coming to need the human still says so.
 */
export class Coalescer {
  #pending: { chime: Chime; since: number } | null = null;
  #last: { chime: Chime; at: number } | null = null;

  /** Takes a chime; true when it starts a gathering, to be `due` later. */
  add(chime: Chime, now: number): boolean {
    if (
      this.#last && now - this.#last.at < QUIET_MS &&
      WEIGHT[chime] <= WEIGHT[this.#last.chime]
    ) {
      return false;
    }
    if (this.#pending) {
      if (WEIGHT[chime] > WEIGHT[this.#pending.chime]) {
        this.#pending.chime = chime;
      }
      return false;
    }
    this.#pending = { chime, since: now };
    return true;
  }

  /** The chime to play now, once a gathering is over. */
  due(now: number): Chime | null {
    if (!this.#pending || now - this.#pending.since < GATHER_MS) return null;
    const { chime } = this.#pending;
    this.#pending = null;
    this.#last = { chime, at: now };
    return chime;
  }
}

// The page

const ENABLED_KEY = "helm.sounds";
const CHANNEL = "helm.sounds";

/** One note: a pitch, its start, its length, how loud, in what voice. */
type Note = [
  hz: number,
  at: number,
  length: number,
  gain: number,
  OscillatorType,
];

/**
 * The chimes, each under 0.6 s. `done`: a soft rising fifth, E5 then B5, in
 * sine. `needs`: two quick taps on A5 and a lift to E6, in triangle, a little
 * louder. `error`: a falling minor third, C5 to A4, in triangle.
 */
const NOTES: Record<Chime, Note[]> = {
  done: [
    [659.25, 0, 0.3, 0.12, "sine"],
    [987.77, 0.12, 0.4, 0.1, "sine"],
  ],
  needs: [
    [880, 0, 0.12, 0.1, "triangle"],
    [880, 0.14, 0.12, 0.1, "triangle"],
    [1318.51, 0.28, 0.28, 0.09, "triangle"],
  ],
  error: [
    [523.25, 0, 0.22, 0.12, "triangle"],
    [440, 0.18, 0.36, 0.12, "triangle"],
  ],
};

function storage(): Storage | null {
  try {
    return globalThis.localStorage;
  } catch {
    return null;
  }
}

declare global {
  interface Window {
    /** Every chime this tab played, for a test to read. */
    __helmChimes?: Chime[];
  }
}

export class Sounds {
  readonly #id = crypto.randomUUID();
  #audio: AudioContext | null = null;
  #channel: BroadcastChannel | null = null;
  #peers = new Map<string, Peer>();
  #coalescer = new Coalescer();
  #open: () => string | null;
  #onChange: () => void;
  /** Whether quiet mode hushes every chime now (docs/quiet.md). */
  hushed: () => boolean = () => false;

  /**
   * `open` names the session open in this tab; `onChange` is told when
   * the setting changes, here or in another tab.
   */
  constructor(open: () => string | null, onChange: () => void) {
    this.#open = open;
    this.#onChange = onChange;
    // Browsers keep a page quiet until the user has done something in it.
    const unlock = () => this.#unlock();
    addEventListener("pointerdown", unlock, true);
    addEventListener("keydown", unlock, true);
    try {
      this.#channel = new BroadcastChannel(CHANNEL);
      this.#channel.onmessage = (event) => this.#hear(event.data);
    } catch {
      // Alone, then: this tab plays.
    }
    const tell = () => this.#tell();
    for (const type of ["focus", "blur", "hashchange"]) {
      addEventListener(type, () => setTimeout(tell));
    }
    document.addEventListener("visibilitychange", tell);
    addEventListener("pagehide", () =>
      this.#channel?.postMessage({
        bye: this.#id,
      }));
    addEventListener("storage", (event) => {
      if (event.key === ENABLED_KEY) this.#onChange();
    });
    setInterval(tell, HEARTBEAT_MS);
    this.#tell(true);
  }

  get enabled(): boolean {
    return storage()?.getItem(ENABLED_KEY) !== "off";
  }

  toggle(): void {
    storage()?.setItem(ENABLED_KEY, this.enabled ? "off" : "on");
    this.#unlock();
    this.#onChange();
  }

  /**
   * A session's status changed, as seen live. Not to be called for the
   * statuses a page is handed when it connects.
   */
  observe(
    session: string,
    before: SessionStatus | undefined,
    after: SessionStatus,
    asks?: { before: boolean | undefined; after: boolean },
    lifecycle?: Chime | null,
  ): void {
    const chime = (asks && asksChime(asks.before, asks.after)) ??
      lifecycle ?? chimeFor(before, after);
    // Coming to need the human chimes once it has for a while: `needs`,
    // told by the grace period (needs-grace.ts), not here.
    if (!chime || chime === "needs") return;
    this.#chime(session, chime);
  }

  /**
   * A session, or a repository's red CI, has come to need the human: the
   * `needs` chime, unless the human is watching it.
   */
  needs(session: string): void {
    this.#chime(session, "needs");
  }

  #chime(session: string, chime: Chime): void {
    const now = Date.now();
    if (watched(this.#everyone(now), session, now)) return;
    if (this.#coalescer.add(chime, now)) {
      setTimeout(() => {
        const due = this.#coalescer.due(Date.now());
        if (due) this.#play(due);
      }, GATHER_MS);
    }
  }

  #self(now: number): Peer {
    return {
      id: this.#id,
      audible: this.#audio?.state === "running",
      visible: document.visibilityState === "visible",
      focused: document.hasFocus(),
      open: this.#open(),
      seen: now,
    };
  }

  #everyone(now: number): Peer[] {
    return [...this.#peers.values(), this.#self(now)];
  }

  #tell(ask = false): void {
    this.#channel?.postMessage({ peer: this.#self(Date.now()), ask });
  }

  #hear(data: { peer?: Peer; bye?: string; ask?: true }): void {
    if (data.bye) this.#peers.delete(data.bye);
    if (data.peer) {
      // Its own clock, not trusted: heard now.
      this.#peers.set(data.peer.id, { ...data.peer, seen: Date.now() });
      // A tab just opened asks who is here.
      if (data.ask) this.#tell();
    }
  }

  #unlock(): void {
    try {
      this.#audio ??= new AudioContext();
      if (this.#audio.state !== "running") {
        this.#audio.resume().then(() => this.#tell(), () => {});
      }
    } catch {
      // No Web Audio here: stay quiet.
    }
  }

  #play(chime: Chime): void {
    if (!this.enabled || this.hushed()) return;
    const now = Date.now();
    if (chimer(this.#everyone(now), now) !== this.#id) return;
    const audio = this.#audio;
    if (!audio || audio.state !== "running") return;
    (globalThis.window.__helmChimes ??= []).push(chime);
    const start = audio.currentTime + 0.02;
    for (const [hz, at, length, gain, type] of NOTES[chime]) {
      const oscillator = audio.createOscillator();
      const envelope = audio.createGain();
      oscillator.type = type;
      oscillator.frequency.value = hz;
      // A quick swell, then a smooth fall to silence.
      envelope.gain.setValueAtTime(0.0001, start + at);
      envelope.gain.exponentialRampToValueAtTime(gain, start + at + 0.012);
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + at + length);
      oscillator.connect(envelope).connect(audio.destination);
      oscillator.start(start + at);
      oscillator.stop(start + at + length + 0.02);
    }
  }
}
