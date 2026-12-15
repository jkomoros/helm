/**
 * Markdown to safe HTML. Transcripts are untrusted: a model can be talked
 * into writing anything, and tool output is whatever was on disk or the web.
 * Everything is sanitized, and the page's content security policy stops what
 * is left from loading anything remote.
 */

import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({ gfm: true, breaks: false });

DOMPurify.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName === "A") {
    node.setAttribute("target", "_blank");
    node.setAttribute("rel", "noopener noreferrer");
  }
});

const cache = new Map<string, string>();
const CACHE_LIMIT = 500;

export function renderMarkdown(source: string, remember = true): string {
  const cached = cache.get(source);
  if (cached !== undefined) return cached;
  const html = DOMPurify.sanitize(
    marked.parse(source, { async: false }),
    {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ["style", "form", "input", "button", "iframe", "img"],
      FORBID_ATTR: ["style", "srcset"],
    },
  );
  if (remember) {
    if (cache.size >= CACHE_LIMIT) {
      cache.delete(cache.keys().next().value!);
    }
    cache.set(source, html);
  }
  return html;
}
