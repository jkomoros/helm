import { assert } from "@std/assert";
import { NOTES_INSTRUCTIONS } from "../src/host/notes.ts";

Deno.test("a notes session is told to end on a process record", () => {
  assert(NOTES_INSTRUCTIONS.includes("process record"));
  assert(NOTES_INSTRUCTIONS.includes("set_goal"));
  assert(NOTES_INSTRUCTIONS.includes("before you ask to be archived"));
});
