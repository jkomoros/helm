/**
 * A short git branch name for a piece of work, from its title or first
 * prompt. The host names a new session's worktree with it when the person
 * left the branch blank, and checks any name that comes back with
 * `validBranchName`, so both halves use this one.
 */

const MAX_WORDS = 4;
const MAX_LENGTH = 30;

/**
 * Words that say little about the work: grammar, and the politeness and
 * asking that open a prompt. Dropped unless nothing else is left.
 */
const STOPWORDS = new Set(
  (
    "a an the and or but if then so of to in on at by for from with into " +
    "onto about as is are was were be been being am do does did done it its " +
    "this that these those there here i me my we us our you your he she they " +
    "them their his her what which who whom whose when where why how all any " +
    "some each every no not can could would should will shall may might must " +
    "please pls hey hi hello thanks thank just also too very really now " +
    "let lets let's want wants wanted need needs like would i'd i'm im ok okay " +
    "go get got make sure able up out over again still yet only than more " +
    "most much many such same other another one thing things something"
  ).split(" "),
);

/** The words of `text`, lowercased, accents and punctuation gone. */
function words(text: string): string[] {
  return text.toLowerCase().normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’]/g, "")
    .match(/[a-z0-9]+/g) ?? [];
}

/**
 * A few meaningful words of `text` as a kebab-case branch name: up to four,
 * at most 30 characters, stopwords dropped. `fallback` when `text` has no
 * words at all.
 */
export function branchName(text: string, fallback = "work"): string {
  const all = words(text);
  const meaningful = all.filter((word) => !STOPWORDS.has(word));
  const chosen = meaningful.length > 0 ? meaningful : all;
  let name = "";
  for (const word of chosen.slice(0, MAX_WORDS)) {
    const next = name ? `${name}-${word}` : word;
    if (next.length > MAX_LENGTH) break;
    name = next;
  }
  return name || chosen[0]?.slice(0, MAX_LENGTH) || fallback;
}

/**
 * Whether `name` is a branch helm will make: lowercase-safe characters,
 * no leading dash or dot, no `..`, nothing git refuses in a ref name.
 */
export function validBranchName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,99}$/.test(name) &&
    !name.includes("..") && !name.includes("//") && !name.endsWith("/") &&
    !name.endsWith(".lock") && !name.endsWith(".") &&
    !name.split("/").some((part) => part.startsWith("."));
}
