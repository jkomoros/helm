/**
 * helm's own UI chrome draws its icons from `src/client/icons.ts`, never as
 * emoji or symbol glyphs: an emoji renders in the platform's colour font and
 * looks out of place ("they look trashy", the user said of the 🔔 by Send),
 * and a symbol glyph (✕ ✓ ✦) comes from whichever font has it, at its own
 * size and weight. Agents' own text is not page source, so not checked here.
 */

import { assertEquals } from "@std/assert";

const DIR = new URL("../src/client/", import.meta.url);

/**
 * Any pictographic emoji or emoji variation selector. Arrows (U+2190 to
 * U+21FF: ↗ ↩) are typography in prose and keycaps and every text font has
 * them, so they are left out.
 */
const EMOJI = /(?![←-⇿])\p{Extended_Pictographic}|️/u;

/** Symbol glyphs that read as icons. */
const ICON_GLYPHS = /[✓✔✕✗✘✦✻✎☐☑×⋯○●◆◐]/u;

/**
 * Where a glyph stays text because no SVG can go there: a native <option>'s
 * label and a tooltip carry only text. Each entry: file, and the line's text.
 */
const ALLOWED: [string, RegExp][] = [
  // The top-tier model's mark in a <select>'s option and a menu label.
  ["top-tier.ts", /TOP_TIER_MARK = "✦"/],
  // A provider's mark as text, kept for tests of their distinctness.
  ["usage.ts", /^\s*(claude|codex|antigravity): "[✻◆◐]",$/],
  // A label menu as a native <select>, and a tooltip naming the ⋯ menu.
  ["transcript-view.ts", /<option value="" selected>⋯<\/option>/],
  ["limits-view.ts", /the ⋯ menu, Keep Mac awake/],
  // A multiplication sign in prose, and a viewport's size.
  ["claims-view.ts", /×/],
  ["app.ts", /innerWidth\}×\$\{innerHeight/],
];

function isComment(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("*") || trimmed.startsWith("//") ||
    trimmed.startsWith("/*");
}

Deno.test("helm's own UI uses icons.ts, not emoji or symbol glyphs", async () => {
  const found: string[] = [];
  for await (const entry of Deno.readDir(DIR)) {
    if (!/\.(ts|css)$/.test(entry.name) || entry.name.includes("_test")) {
      continue;
    }
    const text = await Deno.readTextFile(new URL(entry.name, DIR));
    text.split("\n").forEach((line, index) => {
      if (isComment(line)) return;
      if (!EMOJI.test(line) && !ICON_GLYPHS.test(line)) return;
      const allowed = ALLOWED.some(([file, pattern]) =>
        file === entry.name && pattern.test(line) && !EMOJI.test(line)
      );
      if (!allowed) found.push(`src/client/${entry.name}:${index + 1}`);
    });
  }
  assertEquals(
    found,
    [],
    "Draw UI icons with icon() from src/client/icons.ts (monochrome SVG, " +
      "currentColor), not emoji or symbol glyphs: " + found.join(", "),
  );
});
