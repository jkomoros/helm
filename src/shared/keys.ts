/**
 * Constant-time key comparison shared between web auth and linked-machine
 * enrolment without tying machines to the web layer.
 */

/** Compares without stopping at the first difference. */
export function keyMatches(presented: string | null, key: string): boolean {
  if (presented === null || presented.length !== key.length) return false;
  let difference = 0;
  for (let index = 0; index < key.length; index++) {
    difference |= presented.charCodeAt(index) ^ key.charCodeAt(index);
  }
  return difference === 0;
}
