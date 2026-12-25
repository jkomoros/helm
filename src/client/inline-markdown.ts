/**
 * Inline markdown for the one-liners agents write into helm's cards and rows:
 * what a session waits on the user to do, what it parked on, an assumption,
 * the person a draft goes to. Bold, italic, `code`, strikethrough and links;
 * never a block (no paragraph, list, heading or quote), so the words sit in
 * the line they are given.
 *
 * Safe by construction, with no DOM needed: any HTML in the source is shown
 * as text, and a link keeps only an address of a kind helm allows. On the
 * page `inlineMarkdown` also runs the result through DOMPurify, as
 * `renderMarkdown` does.
 *
 * Where there is no room for formatting (a sidebar row, a tooltip),
 * `plainInline` gives the words alone, without the asterisks.
 */

import DOMPurify from "dompurify";
import { html, type TemplateResult } from "lit";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import { Marked, type Token } from "marked";
import { emStrong } from "./em-strong.ts";

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** An address a link may keep: the web, mail, or a place in helm. */
function safeHref(href: string): string | null {
  const trimmed = href.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  if (/^[#/]/.test(trimmed) && !trimmed.startsWith("//")) return trimmed;
  return null;
}

const inline = new Marked({ gfm: true, breaks: false });
inline.use({
  tokenizer: { emStrong },
  renderer: {
    // Raw HTML in the source is words, not markup.
    html({ text }) {
      return escape(text);
    },
    image({ text }) {
      return escape(text);
    },
    link({ href, title, tokens }) {
      const words = this.parser.parseInline(tokens);
      const safe = safeHref(href);
      if (!safe) return words;
      const titled = title ? ` title="${escape(title)}"` : "";
      // A place in the page (`#/s/<id>`) opens here, not in a new tab.
      const away = safe.startsWith("#")
        ? ""
        : ` target="_blank" rel="noopener noreferrer"`;
      return `<a href="${escape(safe)}"${titled}${away}>${words}</a>`;
    },
  },
});

/** Inline markdown to HTML, safe without a sanitizer. */
export function inlineHtml(source: string): string {
  return inline.parseInline(source, { async: false });
}

const INLINE_TAGS = ["strong", "em", "code", "del", "a"];
const cache = new Map<string, string>();
const CACHE_LIMIT = 500;

/** Inline markdown as a Lit part, sanitized as `renderMarkdown` is. */
export function inlineMarkdown(source: string): TemplateResult {
  let out = cache.get(source);
  if (out === undefined) {
    out = inlineHtml(source);
    if (DOMPurify.isSupported) {
      out = DOMPurify.sanitize(out, {
        ALLOWED_TAGS: INLINE_TAGS,
        ALLOWED_ATTR: ["href", "title", "target", "rel"],
      });
    }
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
    cache.set(source, out);
  }
  return html`${unsafeHTML(out)}`;
}

/** The words of an inline markdown one-liner, without its marks. */
export function plainInline(source: string): string {
  return plain(inline.Lexer.lexInline(source, inline.defaults));
}

function plain(tokens: Token[]): string {
  return tokens.map((token) => {
    if ("tokens" in token && token.tokens) return plain(token.tokens);
    if (token.type === "escape") return token.raw.slice(1);
    if (token.type === "codespan") return token.text;
    if (token.type === "br") return " ";
    return token.raw;
  }).join("");
}
