/**
 * Every button on the page takes its look from one place: the "Buttons"
 * section of src/client/styles.css, its base and its named variants.
 *
 * Why: buttons styled one rule at a time drift apart. The new-session form's
 * "Find its session" sat beside Start at another height, padding and size,
 * because a local rule restyled one and not the other. This test makes that
 * structurally hard: a rule outside "Buttons" that targets a button may place
 * it (margin, flex, position, the colour of its words, a touch target's
 * min-height) but may not set its padding, height, radius, font size, border
 * or background. Use a variant (`.small`, `.pill`, `.text-link`, ...) instead.
 *
 * A rule targets a button when the last part of its selector names the
 * `button` element, a `*-button` class, or a class some `<button>` in
 * src/client carries in its template. Components that are not drawn as
 * buttons at all (rail rows, menu items, segmented toggles) carry `.bare` or
 * restyle the whole thing, and are allowed below by a class anywhere in the
 * selector, each with its reason. Adding to the list is the deliberate act
 * this test asks for.
 */

import { assertEquals } from "@std/assert";
import { dirname, join, resolve } from "node:path";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const client = join(root, "src/client");

/** Components not drawn as buttons, which style themselves whole. */
const ALLOWED: Record<string, string> = {
  // The rail: rows and their controls, sized by the rail's own density
  // tokens (--rail-*), dense where a mouse points and roomy for a finger.
  "session-row": "a rail row: a session's line, not a button",
  "subagent-row": "a rail row for a sub-agent",
  "row-more": "a rail row's ⋯, sized to the row",
  "expander": "a rail row's fold toggle, sized to the row",
  "under-dots": "the rail's status dots, each a round hit area",
  "under-dot": "a rail status dot, peeked",
  "team-chip": "a rail team member's bonus toggle, a line of the row",
  "rail-view-button": "the rail's tiny view label in its header corner",
  "groups": "the rail's group folds (Show done, Show archived), rail-sized",
  "show-done": "a rail fold line, rail-sized",
  "artifact-open": "a details rail artifact row: its icon, name and folder",
  "artifact-from": "an artifact row's 'from' line, the meta line's size",
  "artifact-versions": "an artifact row's 'N versions', the meta line's size",
  "shortcuts-button": "the rail foot's Shortcuts line, rail-sized",
  "parked-line": "a rail line under Needs you",
  "awaiting-head": "the Awaiting section's head line, a fold",
  "board-row": "a status board's workstream row: a fold, a line of the list",
  "new-button": "the header's + New, as tall as the header's icon buttons",
  "new-templates": "the header's + New split half",
  // The usage panel: a dense meter table whose rows and heads are buttons.
  "usage": "the usage panel's meter rows and heads",
  "usage-line": "a usage meter row",
  "usage-head": "the usage panel's fold head",
  "reserve-toggle": "the usage panel's reserve line",
  "remote-cpu-chip": "the CPU meter's chip, a line of numbers",
  "cpu-head": "the CPU meter's fold head",
  "usage-spare-offer": "the spare-quota offer line in the usage panel",
  // Menus and pickers.
  "menu-item": "a menu's row",
  "claim-more-menu": "a menu's rows in Claims",
  "comment-pop": "a selection popover's segmented buttons",
  "view-toggle": "a segmented toggle (Chat / Overview)",
  "resume-queue-move": "a resume queue's ↑↓ arrows, glyph-sized",
  "resume-queue-skip": "a resume queue's skip, glyph-sized",
  // Chips and marks whose shape is their own.
  "header-more": "the header's More: its ⋯ glyph drawn at an icon's size",
  "info-button": "the round (i) of an info bubble",
  "html-open": "the corner icons of an HTML block in a message",
  "chip-number": "a quote chip's number badge",
  "question-chip": "a suggested question, in the notes colour",
  "advanced-chip": "a new-session chip whose label opens the setting",
  "fam-chip": "a family chip: a span, whose .needs is not a button's",
  "fold": "a card's fold head, the card's own chrome",
  // The composer, fitted to a phone's width.
  "composer": "the composer's row is fitted to the phone's width",
  "attach": "the paperclip, sized to the row it sits in",
};

/** The properties that make a button's look: set only in "Buttons". */
const LOOK =
  /^(padding(-[a-z]+)?|height|border(-[a-z]+)*|background(-[a-z]+)?|font-size|font)$/;

interface Rule {
  selector: string;
  body: string;
  line: number;
}

/** The style rules of a stylesheet, nested ones too, at-rules left out. */
function rules(css: string): Rule[] {
  const text = css.replace(
    /\/\*[\s\S]*?\*\//g,
    (comment) => comment.replace(/[^\n]/g, " "),
  );
  const found: Rule[] = [];
  const open: { head: string; at: number }[] = [];
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{") {
      open.push({ head: text.slice(from, i).trim(), at: i + 1 });
      from = i + 1;
    } else if (text[i] === "}") {
      const rule = open.pop();
      if (rule && !rule.head.startsWith("@")) {
        const body = text.slice(rule.at, i);
        if (!body.includes("{")) {
          found.push({
            selector: rule.head.replace(/\s+/g, " "),
            body,
            line: text.slice(0, rule.at).split("\n").length,
          });
        }
      }
      from = i + 1;
    } else if (text[i] === ";") {
      // A declaration ends: a nested rule's head starts after it.
      from = i + 1;
    }
  }
  return found;
}

/**
 * Each `<button>` tag's attributes in a template: up to its closing `>`, an
 * arrow's `=>` or a `>` inside `${...}` not counting.
 */
function buttonTags(source: string): string[] {
  const tags: string[] = [];
  for (const start of source.matchAll(/<button\b/g)) {
    let depth = 0;
    let i = start.index! + 7;
    for (; i < source.length; i++) {
      if (source.startsWith("${", i)) depth++, i++;
      else if (source[i] === "{" && depth) depth++;
      else if (source[i] === "}" && depth) depth--;
      else if (source[i] === ">" && !depth && source[i - 1] !== "=") break;
    }
    tags.push(source.slice(start.index! + 7, i));
  }
  return tags;
}

/** Every class a `<button>` carries in its template, as written there. */
function buttonClasses(): Set<string> {
  const classes = new Set<string>();
  for (const entry of Deno.readDirSync(client)) {
    if (!entry.name.endsWith(".ts")) continue;
    const source = Deno.readTextFileSync(join(client, entry.name));
    for (const tag of buttonTags(source)) {
      const value = tag.match(/\bclass="((?:\$\{[^}]*\}|[^"])*)"/)?.[1] ?? "";
      for (const word of value.replace(/\$\{[^}]*\}/g, " ").split(/\s+/)) {
        if (/^[a-z][\w-]*$/.test(word)) classes.add(word);
      }
    }
  }
  return classes;
}

function targetsButton(part: string, classes: Set<string>): boolean {
  const last = part.trim().split(/\s*[\s>+~]\s*/).at(-1) ?? "";
  if (last.includes("::")) return false; // a pseudo-element: not the button
  const compound = last.replace(/:[\w-]+(\([^)]*\))?/g, "");
  if (/^button\b/.test(compound)) return true;
  for (const name of compound.match(/\.[\w-]+/g) ?? []) {
    const word = name.slice(1);
    if (word.endsWith("-button") || classes.has(word)) return true;
  }
  return false;
}

/** The variant classes the system itself defines: never a local target. */
const VARIANTS = new Set([
  "plain",
  "primary",
  "text-link",
  "danger",
  "pill",
  "small",
  "large",
  "flush",
  "current",
  "bare",
]);

Deno.test("no rule outside Buttons restyles a button", () => {
  const css = Deno.readTextFileSync(join(client, "styles.css"));
  const start = css.indexOf("Buttons: the one place a button's look is set.");
  const end = css.indexOf('/* The end of "Buttons". */');
  if (start < 0 || end < start) throw new Error("no Buttons section found");
  const [first, last] = [
    css.slice(0, start).split("\n").length,
    css.slice(0, end).split("\n").length,
  ];
  const classes = buttonClasses();
  for (const variant of VARIANTS) classes.delete(variant);
  const drift: string[] = [];
  for (const rule of rules(css)) {
    if (rule.line >= first && rule.line <= last) continue;
    const parts = rule.selector.split(",").filter((part) => {
      if (!targetsButton(part, classes)) return false;
      const words = (part.match(/\.[\w-]+/g) ?? []).map((name) =>
        name.slice(1)
      );
      return !words.some((word) => word in ALLOWED);
    });
    if (!parts.length) continue;
    const look = rule.body.split(";")
      .map((declaration) => declaration.split(":"))
      .filter(([name, value]) =>
        LOOK.test(name.trim()) &&
        !(name.trim() === "font" && value?.trim() === "inherit")
      )
      .map(([name]) => name.trim());
    if (look.length) {
      drift.push(`styles.css:${rule.line} ${parts.join(",")} sets ${look}`);
    }
  }
  assertEquals(
    drift,
    [],
    "Restyle buttons with a variant in styles.css's Buttons section, or add a component to ALLOWED in this test with its reason.",
  );
});

Deno.test("every allowed component still exists", () => {
  const css = Deno.readTextFileSync(join(client, "styles.css"));
  const stale = Object.keys(ALLOWED).filter((name) =>
    !new RegExp(`\\.${name}(?![\\w-])`).test(css)
  );
  assertEquals(stale, []);
});

Deno.test("no button is styled inline", () => {
  const inline: string[] = [];
  for (const entry of Deno.readDirSync(client)) {
    if (!entry.name.endsWith(".ts")) continue;
    const source = Deno.readTextFileSync(join(client, entry.name));
    for (const tag of buttonTags(source)) {
      if (/\bstyle=/.test(tag)) inline.push(entry.name);
    }
  }
  assertEquals(inline, []);
});
