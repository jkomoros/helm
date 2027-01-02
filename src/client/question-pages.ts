/**
 * Several questions standing at once, answered as pages: one question a
 * page, its options in full, a line for an answer of the user's own, and a
 * last page that sums up every answer before one Send. The questions of one
 * AskUserQuestion and a session's standing decision cards both draw through
 * here (`question-pages-view.ts`), so they read and work alike.
 *
 * Why: several things asked at once were hard to see and to answer. A
 * row of buttons, one per question, read as a choice among them, so that
 * answering one seemed to reject the others; and each decision card
 * answered alone sent its own message, which a quick pass counted as the
 * session's one answer, greying out the rest.
 *
 * This file is the model only: what each page holds, where the pages
 * stand, and what one Send of a page of decisions says. No DOM.
 */

/** One option on a page. */
export interface PageOption {
  label: string;
  /** What choosing it means, under its label. */
  means?: string;
  recommended?: boolean;
}

/** One question, as a page. */
export interface QuestionPage {
  /** Stable across re-asks: keys the page's drafts. */
  id: string;
  question: string;
  /** A short tag before the question (AskUserQuestion's `header`). */
  header?: string;
  /** Background under the question, in markdown. */
  detail?: string;
  options: PageOption[];
  /** Any number of options, not one. */
  multi?: boolean;
}

/** What the user entered on a page. */
export interface PageAnswer {
  picked: string[];
  /** Their own words. */
  other: string;
  /** A question of theirs back about it (AskUserQuestion only). */
  ask?: string;
}

export type PageState = "answered" | "asking" | "open";

export function pageState(answer: PageAnswer | undefined): PageState {
  if (!answer) return "open";
  if (answer.ask) return "asking";
  return answer.picked.length > 0 || answer.other ? "answered" : "open";
}

/**
 * The page to show: a saved step kept within the pages, where one past the
 * last question is the summary.
 */
export function pageStep(saved: unknown, pages: number): number {
  const step = Number(saved ?? 0);
  if (!Number.isInteger(step)) return 0;
  return Math.min(Math.max(step, 0), pages);
}

/** "Send answers", or "Send 2 of 3" while some are left. */
export function sendLabel(
  answers: readonly (PageAnswer | undefined)[],
): string {
  const done = answers.filter((each) => pageState(each) !== "open").length;
  return done === answers.length || done === 0
    ? "Send answers"
    : `Send ${done} of ${answers.length}`;
}

/** A standing decision card, as its page knows it. */
export interface DecisionCardRef {
  /** The card's seq: which card a choice answers. */
  seq: number;
  /** The decision, in one line. */
  act: string;
  options: readonly { label: string }[];
}

/**
 * What one Send of a page of decisions says, and which cards it answers:
 * "Decided: <decision> → <label>" for each one chosen, as its own card's
 * button says it; the user's words on a page as discussion of that
 * decision, which leaves its card standing. One left open says nothing:
 * its card stands, and helm tells the agent so. A choice whose label the
 * card no longer offers (asked again, reworded) is dropped. Null when
 * nothing was entered.
 */
export function decisionsSend(
  cards: readonly DecisionCardRef[],
  answers: readonly (PageAnswer | undefined)[],
): { text: string; seqs: number[] } | null {
  const lines: string[] = [];
  const seqs: number[] = [];
  cards.forEach((card, index) => {
    const answer = answers[index];
    if (!answer) return;
    const label = answer.picked.find((each) =>
      card.options.some((option) => option.label === each)
    );
    if (label !== undefined) {
      lines.push(`Decided: ${card.act} → ${label}`);
      seqs.push(card.seq);
    }
    if (answer.other) {
      lines.push(
        label !== undefined
          ? `With it, on “${card.act}”: ${answer.other}`
          : `On “${card.act}” (not decided yet): ${answer.other}`,
      );
    }
  });
  return lines.length ? { text: lines.join("\n"), seqs } : null;
}

/** A prose ask's separate decisions, as pages of Yes and No. */
export function proseDecisionPages(
  items: readonly { text: string; recommend?: string }[],
): QuestionPage[] {
  return items.map((item, index) => {
    const rec = item.recommend?.trim() ?? "";
    const yes = /^yes\b/i.test(rec);
    const no = /^(?:no|not|don['’]t|skip|leave|drop)\b/i.test(rec);
    // A recommendation that is more than yes or no is shown in its words.
    const words = rec.replace(/^(?:yes|no)\b[;,.]?\s*/i, "");
    return {
      id: String(index),
      question: item.text,
      ...(words ? { detail: `Recommended: ${words}` } : {}),
      options: [
        { label: "Yes", ...(yes || (rec && !no) ? { recommended: true } : {}) },
        { label: "No", ...(no ? { recommended: true } : {}) },
      ],
    };
  });
}

/**
 * The one message answering a prose ask's separate decisions, a line each
 * in its order: "1. <decision>: Yes", with the user's words after; one
 * left is "left open". Null when nothing was entered.
 */
export function proseDecisionsSend(
  pages: readonly QuestionPage[],
  answers: readonly (PageAnswer | undefined)[],
): string | null {
  if (answers.every((each) => pageState(each) === "open")) return null;
  return pages.map((page, index) => {
    const answer = answers[index];
    const given = [
      ...(answer?.picked ?? []),
      ...(answer?.other ? [answer.other] : []),
    ].join(", ");
    return `${index + 1}. ${page.question}: ${given || "left open"}`;
  }).join("\n");
}
