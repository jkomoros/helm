/**
 * Whether `<helm-send>`'s offer (`panel-kit.ts`) is ready, from the page's
 * values: plain JavaScript, put into the kit's script as it is, and tested
 * by itself.
 *
 * requiredNames(text) reads require="why pick": names apart by spaces,
 * commas, or both ("front,back", "front, back" and "front back" are the
 * same two names).
 *
 * missingReason(values, require, allowEmpty) gives "" when ready, else why
 * not: "Still needed: front, back", listing only the required names whose
 * value is empty (null, "", or an empty list), in the order require gives
 * them; else, unless allowEmpty, "Nothing filled in yet" while every value
 * is empty.
 */
export const SEND_READY = String.raw`
function requiredNames(text) {
  return [...new Set(String(text || "").split(/[\s,]+/).filter(Boolean))];
}
function emptyValue(value) {
  return value == null || value === "" ||
    (Array.isArray(value) && value.length === 0);
}
function missingReason(values, require, allowEmpty) {
  const needed = requiredNames(require)
    .filter((name) => emptyValue(values[name]));
  if (needed.length > 0) return "Still needed: " + needed.join(", ");
  if (!allowEmpty && Object.values(values).every(emptyValue)) {
    return "Nothing filled in yet";
  }
  return "";
}
`;
