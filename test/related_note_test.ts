import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { relatedNote } from "../src/host/related-note.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

/** Starts a session from the form, as the page does, and returns its id. */
async function startFromForm(
  r: Awaited<ReturnType<typeof rig>>,
  prompt: string,
  extra: Record<string, unknown> = {},
) {
  const receipt = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt,
    ...extra,
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  await settle();
  return receipt.sessionId!;
}

const firstPrompt = (r: Awaited<ReturnType<typeof rig>>, id: string) => {
  const call = r.driver.calls.find((c) =>
    c.id === id && c.method === "startSession"
  );
  assert(call?.method === "startSession", JSON.stringify(r.driver.calls));
  return call.input.text;
};

Deno.test("a start naming related sessions tells the agent of them", async () => {
  const r = await rig();
  const owner = await r.start("Review the glidepath to the connector");
  r.finish(owner, "Reviewed it.");
  await settle();
  const typed = "Check the connector glidepath before the release";
  const fresh = await startFromForm(r, typed, {
    related: [owner, "no-such-session"],
  });
  const text = firstPrompt(r, fresh);
  assert(text.startsWith(typed), text);
  assertStringIncludes(text, "helm's note, not the user's words");
  assertStringIncludes(text, `(${owner}; idle;`);
  assertStringIncludes(text, "read_session");
  assertStringIncludes(text, "propose_handoff");
  assert(!text.includes("no-such-session"), text);
  // The title and the user's own words are what was typed, without the note.
  const prompt = r.store.lastEventOfKind(fresh, "helm.prompt")
    ?.native as { typed?: string };
  assertEquals(prompt.typed, typed);
  await r.host.stop();
});

Deno.test("a start naming none is as before", async () => {
  const r = await rig();
  await r.start("Review the glidepath to the connector");
  const typed = "Check the connector glidepath before the release";
  const fresh = await startFromForm(r, typed);
  assertEquals(firstPrompt(r, fresh), typed);
  await r.host.stop();
});

Deno.test("relatedNote: archived ones are readable, and bringing back is the user's", () => {
  const note = relatedNote([{
    id: "s1",
    title: "Old work",
    status: "idle",
    cwd: "/tmp/app",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archived: true,
  }], true);
  assertStringIncludes(note, "(s1; archived; in /tmp/app;");
  assertStringIncludes(note, "bringing it back is the user's call");
  assertEquals(relatedNote([], true), "");
  assert(
    !relatedNote([{
      id: "s1",
      title: "Old work",
      status: "idle",
      cwd: "/tmp/app",
      updatedAt: "2026-01-01T00:00:00.000Z",
      archived: false,
    }], false).includes("read_session"),
  );
});
