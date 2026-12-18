# Draft: marked emStrong rule-of-3 issue, for upstream

## Why

helm renders Markdown with marked, and carries its own copy of
`Tokenizer.emStrong` (`src/client/em-strong.ts`) to work around a bug: bold text
whose inner italic ends in punctuation or a code span, followed by more
punctuation, loses its `<strong>` and shows raw `**`. Agents write this shape
often (`**In`a/b`, a widget becomes a *plain pattern calling`X`*, NOT ...**`).
The bug is still in marked 18.4.2, the latest release on 2026-12-18, and no
existing issue in markedjs/marked covers it (searched "rule of 3", "multiple of
3", "emStrong strong punctuation", "bold italic comma"; the nearest are the
broad CommonMark-gap issues #3996 and #4050, which do not mention it).

Once upstream fixes it, helm can delete `src/client/em-strong.ts` and its wiring
in `src/client/markdown.ts` and `src/client/inline-markdown.ts`, and keep
`test/em_strong_test.ts` as the regression check.

Below is the issue text, ready for the user to post. Nothing has been posted.

---

**Title:** emStrong: rule of 3 (CommonMark rules 9-10) is checked against the
outer opener, not the inner one a closer actually closes

**marked version:** 18.4.2 (also 18.4.1)

### Repro

```js
import { marked } from "marked";
marked.parseInline("**a *b.*, c.**");
marked.parseInline("**a *b `c`*, d.**");
```

| Input                     | marked 18.4.2                         | commonmark.js (reference)                          |
| ------------------------- | ------------------------------------- | -------------------------------------------------- |
| `**a *b.*, c.**`          | `**a <em>b.</em>, c.**`               | `<strong>a <em>b.</em>, c.</strong>`               |
| `**a *b`c`*, d.**`        | `**a <em>b <code>c</code></em>, d.**` | `<strong>a <em>b <code>c</code></em>, d.</strong>` |
| `**a *b*, c.**` (control) | `<strong>a <em>b</em>, c.</strong>`   | same                                               |

The control differs only in that the inner `*` closer has a letter before it, so
it is right-flanking only. When it has punctuation (or a code span) before it
and punctuation after it, it is both left- and right-flanking, and the strong is
lost.

### Expected, per the spec

CommonMark 0.31.2, §6.2 Emphasis and strong emphasis, rules 9 and 10:

> If one of the delimiters can both open and close emphasis, then the sum of the
> lengths of the delimiter runs containing the opening and closing delimiters
> must not be a multiple of 3 unless both lengths are multiples of 3.

"The opening delimiter" here is the one the closer would pair with. In the
_process emphasis_ algorithm (Appendix A), a closer looks back through the
delimiter stack for the **nearest** potential opener; rules 9-10 are checked
against that one. In `**a *b.*, c.**` the `*` after `b.` pairs with the inner
`*` (lengths 1 + 1 = 2, not a multiple of 3), so it closes the `<em>`, and the
final `**` then closes the `<strong>`.

### Actual

marked checks the rule of 3 against the length of the run that started the scan
(the outer `**`, length 2): 2 + 1 = 3, so the both-flanking `*` is treated as
unable to close and pushed as a mid-run opener. The inner `<em>` is still found
later by a separate tokenizer call, but the outer scan never balances, so the
`**` is emitted as text.

### Suspected line

`src/Tokenizer.ts` at v18.4.2, in `emStrong`:

```ts
} else if (match[5] || match[6] || (openerCanClose && closesRun)) { // either Left or Right Delim   // L1303
  if (runLength % 3 && !((runLength + rLength) % 3)) { // CommonMark Emphasis Rules 9-10        // L1304
```

`runLength` is always the outermost opener's run, even when `closesRun` is
false, i.e. when this closer only closes an inner opener that is still open
(`delimTotal - lLength >= rLength`).

### Suggested fix

Track the lengths of inner openers still open (a small stack, pushed on
`match[3] || match[4]`, and on a both-flanking delimiter that the rule kept from
closing), and apply rules 9-10 against the opener the closer would pair with:

- if `closesRun` (the closer reaches the outer run): check against `runLength`,
  as today;
- otherwise: check against the innermost inner opener's length; if the rule
  forbids that pairing, the closer becomes an opener (push it) and the scan
  continues; if it allows it, pop/decrement the inner stack by `rLength`.

We run a version of this as a tokenizer override, and it renders the repros
above as CommonMark does. Happy to turn it into a PR with tests if that approach
is welcome.
