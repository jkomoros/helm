/**
 * Line breaks as every reader sees them. Text an agent or a program wrote is
 * quoted line by line, and a line is only as safe as the splitter: CR, NEL
 * and the Unicode line and paragraph separators break a line for a model as
 * a newline does, so each is made the newline helm prefixes.
 */
const LINE_BREAKS = /\r\n|[\r\v\f\u0085\u2028\u2029]/g;

/** The text with every kind of line break made a newline. */
export function newlines(text: string): string {
  return text.replace(LINE_BREAKS, "\n");
}

/** The text's lines, however it breaks them. */
export function lines(text: string): string[] {
  return newlines(text).split("\n");
}

/** Text as it may appear on one line. */
export function oneLine(text: string): string {
  // deno-lint-ignore no-control-regex
  return text.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ")
    .trim();
}
