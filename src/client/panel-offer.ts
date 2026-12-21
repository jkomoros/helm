/**
 * What a panel's page offers to send, and what helm's one Send does with
 * it (docs/agent-panels.md, "One Send, helm's own"). The page is the
 * agent's, so it never sends: it tells helm what its answer is now, as the
 * user works (`helm.offer`, or the kit's `<helm-send>`), helm draws that
 * in its own part of the card, and helm's Send sends what helm drew. What
 * is decided here, apart from the drawing, so it can be tested:
 *
 * - what a frame's message is taken to offer (`readOffer`);
 * - when an offer counts as shown (`takeOffer`): the same offer again does
 *   not start its clock anew;
 * - what a press of Send sends (`sendPlan`): the value shown, never one
 *   asked of the page afterwards, and nothing at all if what was shown
 *   changed within `SETTLE_MS` of the press, so a page cannot swap its
 *   answer under the user's finger;
 * - what the button says and whether it can be pressed (`sendState`);
 * - how the value reads (`offerLines`): from the value alone, never from
 *   labels the page gives, so what is read is what is sent.
 */

/** A value must be shown unchanged this long before a press sends it. */
export const SETTLE_MS = 400;

const LABEL_MAX = 40;
const MISSING_MAX = 200;

/** What the page says its answer is now. */
export interface Offer {
  /** The value, as JSON text. Without it, the page has nothing to send. */
  data?: string;
  /** What the page asks helm's Send to say, when its value is sent. */
  label?: string;
  /** Why the value is not ready to send; with it, it cannot be sent. */
  missing?: string;
}

/** An offer and when helm first showed it. */
export interface ShownOffer {
  offer: Offer;
  at: number;
  /** It was sent as it stands (an open panel's, which can send again). */
  sent?: boolean;
}

const line = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * The offer in a frame's message: `{helm: "offer", data?, label?,
 * missing?}`, or the older `{helm: "send", data}`, which offers its value.
 * Null if it offers nothing (the page takes its offer back); undefined if
 * the message is not an offer, or its data is not JSON or too long.
 */
export function readOffer(
  message: Record<string, unknown>,
  maxData: number,
): Offer | null | undefined {
  if (message.helm !== "offer" && message.helm !== "send") return undefined;
  const offer: Offer = {};
  if (message.data !== undefined) {
    if (typeof message.data !== "string" || message.data.length > maxData) {
      return undefined;
    }
    try {
      JSON.parse(message.data);
    } catch {
      return undefined;
    }
    offer.data = message.data;
  } else if (message.helm === "send") return undefined;
  if (message.helm === "offer") {
    const label = line(message.label, LABEL_MAX);
    const missing = line(message.missing, MISSING_MAX);
    if (label) offer.label = label;
    if (missing) offer.missing = missing;
  }
  return offer.data === undefined && !offer.missing ? null : offer;
}

/** The draft text an offer is kept as, and read back. */
export function parseShown(
  draft: string | boolean | null | undefined,
): ShownOffer | null {
  if (typeof draft !== "string") return null;
  try {
    const kept = JSON.parse(draft);
    if (
      kept && typeof kept === "object" && typeof kept.at === "number" &&
      kept.offer && typeof kept.offer === "object"
    ) return kept as ShownOffer;
  } catch {
    // Not an offer helm kept.
  }
  return null;
}

/**
 * What is kept once `offer` arrives: null to keep nothing, else the draft
 * text. The same offer as the one shown keeps its time, so a page that
 * says the same thing again does not hold Send back.
 */
export function takeOffer(
  shown: ShownOffer | null,
  offer: Offer | null,
  now: number,
): string | null {
  if (!offer) return null;
  const same = shown !== null && shown.offer.data === offer.data &&
    shown.offer.label === offer.label && shown.offer.missing === offer.missing;
  return JSON.stringify(same ? shown : { offer, at: now });
}

/** What Send would send, and how its button reads. */
export interface SendState {
  enabled: boolean;
  /** What the button says. */
  label: string;
  /** Which of the two goes: the page's value, the user's words, or both. */
  sends: "page" | "words" | "both" | "none";
  /** A line beside the button, where which goes is not plain. */
  says: string;
}

/** The page's value can go: it gave one, and did not call it incomplete. */
const ready = (shown: ShownOffer | null): boolean =>
  shown !== null && shown.offer.data !== undefined && !shown.offer.missing;

export function sendState(
  shown: ShownOffer | null,
  words: string,
  fallback: string,
): SendState {
  const typed = words.trim() !== "";
  const missing = shown?.offer.missing;
  if (shown && ready(shown)) {
    return {
      enabled: true,
      label: shown.offer.label ?? fallback,
      sends: typed ? "both" : "page",
      says: typed ? "Sends the page's answer and your words." : "",
    };
  }
  if (typed) {
    return {
      enabled: true,
      label: fallback,
      sends: "words",
      says: missing
        ? `Sends your words alone. The page's answer is not ready: ${missing}`
        : "Sends your words alone.",
    };
  }
  return {
    enabled: false,
    label: shown?.offer.label ?? fallback,
    sends: "none",
    // Nothing to send: the button, greyed, says so; no line of helm's.
    says: missing ? `Not ready to send: ${missing}` : "",
  };
}

/** What a press of Send does. */
export type SendPlan =
  | { kind: "send"; data?: string; note?: string }
  | { kind: "refuse"; why: string };

/**
 * What a press of helm's Send sends: the value shown (`shown` is what the
 * card drew), with the user's words. `pressedAt` is when the pointer went
 * down on the button, where there was one. A value shown for less than
 * `SETTLE_MS` before that, or changed after it, is not sent: the user could
 * not have read it.
 */
export function sendPlan(
  shown: ShownOffer | null,
  words: string,
  now: number,
  pressedAt?: number,
): SendPlan {
  const note = words.trim() || undefined;
  if (!shown || !ready(shown)) {
    if (note) return { kind: "send", note };
    return {
      kind: "refuse",
      why: shown?.offer.missing
        ? `Not ready to send: ${shown.offer.missing}`
        : "Use the panel first, or write something to the agent.",
    };
  }
  if ((pressedAt ?? now) - shown.at < SETTLE_MS) {
    return {
      kind: "refuse",
      why: "The page changed its answer as you pressed Send, so nothing " +
        "was sent. Check what is shown, then send.",
    };
  }
  return { kind: "send", data: shown.offer.data, ...(note ? { note } : {}) };
}

/** One line of the value as helm shows it. */
export interface OfferLine {
  /** The name, for a value that is an object of named values. */
  key?: string;
  text: string;
}

const scalar = (value: unknown): string =>
  typeof value === "string"
    ? value === "" ? "(empty)" : value
    : value === null
    ? "(nothing)"
    : value === true
    ? "yes"
    : value === false
    ? "no"
    : JSON.stringify(value);

const plain = (value: unknown) => value === null || typeof value !== "object";

/** A value in a line: scalars as they are, a list of them joined. */
function inline(value: unknown): string {
  if (plain(value)) return scalar(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "(none)";
    if (value.every(plain)) return value.map(scalar).join(", ");
  } else {
    // A small object of plain values, such as a player's {t}: "t: 7.5".
    const entries = Object.entries(value as object);
    if (entries.length > 0 && entries.every(([, each]) => plain(each))) {
      return entries.map(([key, each]) => `${key}: ${scalar(each)}`).join(", ");
    }
  }
  return JSON.stringify(value);
}

/**
 * The value as lines to read: an object of named values (what the kit's
 * parts give) as a name and its value each; anything else as one line of
 * its JSON. Made from the value alone.
 */
export function offerLines(data: string): OfferLine[] {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return [{ text: data }];
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length > 0) {
      return entries.map(([key, each]) => ({ key, text: inline(each) }));
    }
  }
  return [{ text: inline(value) }];
}

/** Lines shown before the rest fold away. */
export const FOLD_LINES = 2;

/** Whether the lines are more than the folded preview shows whole. */
export function folds(lines: readonly OfferLine[]): boolean {
  return lines.length > FOLD_LINES ||
    lines.some((each) =>
      (each.key?.length ?? 0) + each.text.length > 48 ||
      each.text.includes("\n")
    );
}
