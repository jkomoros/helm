/**
 * marked's tokenizer for `*em*` and `**strong**`, with one bug fixed.
 *
 * marked matches an opener by scanning ahead for closers and counting. A `*`
 * that can both open and close (punctuation on both sides, as in
 * `` *a `b`*, `` or `*a.*,`) is held back by CommonMark's rule of 3, but
 * marked applied that rule against the outermost opener even when the `*`
 * closes an inner one still open. So `**a *b `c`*, d.**` lost its strong and
 * showed its asterisks. Here the rule applies only to a closer that reaches
 * the outermost opener, as CommonMark's delimiter stack does.
 *
 * The rest follows marked 18's own `Tokenizer.emStrong`, except that the last
 * place a closer could be is taken as the last delimiter character, where
 * marked uses a cache of its own that it does not export.
 */

import type { Tokenizer, Tokens } from "marked";

export function emStrong(
  this: Tokenizer,
  src: string,
  maskedSrc: string,
  prevChar = "",
): Tokens.Em | Tokens.Strong | undefined {
  const inline = this.rules.inline;
  let match = inline.emStrongLDelim.exec(src);
  if (!match || (!match[1] && !match[2] && !match[3] && !match[4])) return;
  const delim = match[0][0];
  if (delim !== "*" && delim !== "_") return;
  const pedantic = !!this.options.pedantic;
  const sameAsPrev = prevChar === delim;
  const start = maskedSrc.length - src.length;
  let runStart = start;
  while (!pedantic && runStart > 0 && maskedSrc[runStart - 1] === delim) {
    runStart--;
  }
  const isPunct = (c: string) =>
    c === "*" || c === "_" || !!inline.punctuation.exec(c);
  const before =
    [...maskedSrc.slice(Math.max(0, runStart - 2), runStart)].at(-1) ?? "";
  const beforeIsPunct = isPunct(before);
  if (runStart < start) prevChar = before;
  const prevIsPunct = runStart < start ? beforeIsPunct : isPunct(prevChar);
  if (match[4] && prevChar.match(this.rules.other.unicodeAlphaNumeric)) return;
  const nextChar = match[1] || match[3] || "";
  if (nextChar && prevChar && !prevIsPunct) return;

  const lLength = [...match[0]].length - 1;
  let open = lLength;
  let skipped = 0;
  /** The runs of the inner openers still open, innermost last. */
  const inner: number[] = [];
  const openerRun = start - runStart + lLength;
  const openerBoth = !pedantic && !!before.trim() &&
    (!!nextChar || (delim === "*" && !beforeIsPunct));
  const endReg = delim === "*"
    ? inline.emStrongRDelimAst
    : inline.emStrongRDelimUnd;
  const offset = start + lLength;
  const last = maskedSrc.lastIndexOf(delim);
  if (last < offset) return;
  const rest = maskedSrc.slice(-1 * src.length + lLength);
  const limit = last - offset;
  endReg.lastIndex = 0;
  while ((match = endReg.exec(rest)) !== null && match.index <= limit) {
    const rDelim = match[1] || match[2] || match[3] || match[4] || match[5] ||
      match[6];
    if (!rDelim) continue;
    let rLength = [...rDelim].length;
    if (match[3] || match[4]) {
      open += rLength;
      inner.push(rLength);
      continue;
    }
    // The fix: a closer is held to the rule of 3 by the opener it would
    // close, the innermost one still open, not always by the outermost.
    const reachesOpener = rLength > open - lLength;
    const both = !!(match[5] || match[6]);
    const innermost = inner.at(-1);
    if (!reachesOpener && both && innermost) {
      if ((innermost % 3 || rLength % 3) && !((innermost + rLength) % 3)) {
        open += rLength;
        inner.push(rLength);
        continue;
      }
    }
    if (
      reachesOpener && (match[5] || match[6] || openerBoth) &&
      openerRun % 3 && !((openerRun + rLength) % 3)
    ) {
      if (sameAsPrev && (match[5] || match[6])) break;
      skipped += rLength;
      continue;
    }
    open -= rLength;
    for (let left = rLength; left > 0 && inner.length;) {
      const taken = Math.min(left, inner.at(-1)!);
      left -= taken;
      inner[inner.length - 1] -= taken;
      if (!inner.at(-1)) inner.pop();
    }
    if (open > 0) continue;
    rLength = Math.min(rLength, rLength + open + skipped);
    const lastCharLength = [...match[0]][0].length;
    const raw = src.slice(0, lLength + match.index + lastCharLength + rLength);
    if (Math.min(lLength, rLength) % 2) {
      const text = raw.slice(1, -1);
      return { type: "em", raw, text, tokens: this.lexer.inlineTokens(text) };
    }
    const text = raw.slice(2, -2);
    return { type: "strong", raw, text, tokens: this.lexer.inlineTokens(text) };
  }
}
