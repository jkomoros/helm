/**
 * Markdown that is still arriving, cut so that what the page draws of it only
 * grows. Drawn as is, a message mid-stream flashes half-parsed syntax: a
 * table's header row reads as a paragraph until its separator comes, and a
 * `**` or a backtick not yet closed shows as a literal mark, then turns into
 * bold or code a moment later. This holds back the fragment that would change
 * shape, and closes a code fence still open, which marked would draw as code
 * anyway, so the block keeps its look as it fills.
 *
 * Pure: the page calls it on every delta, and the tests pin it.
 */

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * The part of `text` safe to draw as markdown now. Whole once streaming ends:
 * call it only on a message still arriving.
 */
export function streamableMarkdown(text: string): string {
  const lines = text.split("\n");
  // Inside a fence, whatever arrives is code: close it and show it all.
  let fence: string | null = null;
  for (const line of lines) {
    const open = FENCE.exec(line);
    if (!open) continue;
    const marker = open[1];
    if (fence === null) fence = marker;
    else if (
      marker[0] === fence[0] && marker.length >= fence.length &&
      line.trim() === marker
    ) {
      fence = null;
    }
  }
  if (fence !== null) {
    return `${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
  }
  const partial = lines.pop()!;
  // A table whose separator row has not come reads as a paragraph: held back
  // until it does, so it appears once, as a table.
  let start = lines.length;
  while (start > 0 && /^\s*\|/.test(lines[start - 1])) start--;
  const rows = lines.slice(start);
  const tableHeld = (rows.length > 0 || /^\s*\|/.test(partial)) &&
    !rows.some((row, index) => index > 0 && /^\s*\|?\s*:?-{3,}/.test(row));
  if (tableHeld) return lines.slice(0, start).join("\n");
  // A table row arrives whole or not at all.
  if (rows.length > 0 && /^\s*\|/.test(partial)) {
    return lines.join("\n");
  }
  const whole = lines.join("\n");
  const held = holdUnclosed(partial);
  return lines.length ? `${whole}\n${held}` : held;
}

/**
 * The line still arriving, without the fragment that starts at a mark not yet
 * closed: an inline code span, bold, or a link.
 */
function holdUnclosed(line: string): string {
  let cut = line.length;
  // Code spans first: what is inside one is not markdown.
  const ticks = [...line.matchAll(/`+/g)];
  let openTick: RegExpMatchArray | null = null;
  const outside: [number, number][] = [];
  let from = 0;
  for (const tick of ticks) {
    if (openTick === null) {
      openTick = tick;
      outside.push([from, tick.index!]);
    } else if (tick[0] === openTick[0]) {
      openTick = null;
      from = tick.index! + tick[0].length;
    }
  }
  if (openTick !== null) cut = openTick.index!;
  else outside.push([from, line.length]);
  const plain = outside.map(([a, b]) => line.slice(a, Math.min(b, cut)));
  const offsets = outside.map(([a]) => a);
  // Bold: an odd number of `**` outside code leaves the last one open.
  const stars: number[] = [];
  plain.forEach((part, index) => {
    for (const match of part.matchAll(/\*\*/g)) {
      stars.push(offsets[index] + match.index!);
    }
  });
  if (stars.length % 2 === 1) cut = Math.min(cut, stars[stars.length - 1]);
  // A link: a `[` with no `](…)` closing it yet.
  plain.forEach((part, index) => {
    const at = part.lastIndexOf("[");
    if (at < 0) return;
    const rest = part.slice(at);
    if (/^\[[^\]]*\]\([^)]*\)/.test(rest)) return;
    // A closed `[x]` with no `(` after it is plain text, or a task box.
    if (/^\[[^\]]*\](?!\(|$)/.test(rest)) return;
    cut = Math.min(cut, offsets[index] + at);
  });
  return line.slice(0, cut);
}
