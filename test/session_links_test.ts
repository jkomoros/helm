import { assertEquals } from "@std/assert";
import {
  sessionDirectory,
  sessionHref,
  type SessionRef,
  sessionRefs,
} from "../src/client/session-links.ts";

const ALPHA = "1a2b3c4d-0000-4000-8000-000000000001";
const BETA = "1a2b3c4e-0000-4000-8000-000000000002";
const GAMMA = "9f8e7d6c-0000-4000-8000-000000000003";

const dir = sessionDirectory([
  { id: ALPHA, title: "Fix the login form", status: "idle" },
  { id: BETA, title: "Docs pass: the  setup guide", status: "working" },
  { id: GAMMA, title: "Fix the login form", status: "idle", archived: true },
]);

/** The linked words and where they go. */
const links = (text: string) =>
  sessionRefs(text, dir).map((ref: SessionRef) => [
    text.slice(ref.start, ref.end),
    ref.href,
  ]);

Deno.test("a quoted title that is a session's links to it", () => {
  assertEquals(links(`Where: the card in "Docs pass: the setup guide".`), [
    ["Docs pass: the setup guide", `#/s/${BETA}`],
  ]);
  // Curly quotes too, and the live one of two with the same title.
  assertEquals(links(`Archive the “Fix the login form” session`), [
    ["Fix the login form", `#/s/${ALPHA}`],
  ]);
  assertEquals(links(`See ‘Fix the login form’.`), [
    ["Fix the login form", `#/s/${ALPHA}`],
  ]);
});

Deno.test("an ordinary quoted phrase is left as words", () => {
  assertEquals(links(`It said "fix the login form" and "done".`), []);
  assertEquals(links(`"Fix the login"`), []);
  assertEquals(links(`Fix the login form, unquoted`), []);
});

Deno.test("an id, whole or a clear prefix, links", () => {
  assertEquals(links(`session ${GAMMA} is done`), [[GAMMA, `#/s/${GAMMA}`]]);
  assertEquals(links(`(9f8e7d6c)`), [["9f8e7d6c", `#/s/${GAMMA}`]]);
  // A prefix two ids share, a longer hex word, or part of a word: no link.
  assertEquals(links(`1a2b3c4 and 1a2b3c4d9 and x9f8e7d6c`), []);
  assertEquals(links(`commit 9f8e7d6c0a1b`), []);
});

Deno.test("a pull request named in full links to GitHub", () => {
  assertEquals(links(`Landed acme/app#123, see also #4.`), [
    ["acme/app#123", "https://github.com/acme/app/pull/123"],
  ]);
  assertEquals(links(`https://example.com/acme/app#123 src/x.ts#L1`), []);
});

Deno.test("a link to a session's place is read in every form", () => {
  assertEquals(sessionHref(`#/s/${ALPHA}`), ALPHA);
  assertEquals(sessionHref(`/#/s/${ALPHA}`), ALPHA);
  assertEquals(sessionHref(`/s/${ALPHA}`), ALPHA);
  assertEquals(sessionHref(`http://127.0.0.1:8080/#/s/${ALPHA}`), ALPHA);
  assertEquals(sessionHref(`#/claims`), null);
  assertEquals(sessionHref(`https://example.com/docs`), null);
});
