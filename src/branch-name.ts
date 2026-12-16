/**
 * A short git branch name for a piece of work, from its title or first
 * prompt. The page proposes it in the new-session form and the host checks
 * what comes back, so both use this one.
 */

const MAX_WORDS = 4;
const MAX_LENGTH = 32;

/** A few words of `text` as a branch name, or "work" when it has none. */
export function branchName(text: string): string {
  const words = text.toLowerCase().normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .match(/[a-z0-9]+/g) ?? [];
  let name = "";
  for (const word of words.slice(0, MAX_WORDS)) {
    const next = name ? `${name}-${word}` : word;
    if (next.length > MAX_LENGTH) break;
    name = next;
  }
  return name || words[0]?.slice(0, MAX_LENGTH) || "work";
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
