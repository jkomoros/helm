/**
 * Needs you and the overview agree on a change's notice. Good news (a change
 * landed, CI passing) was listed in Needs you while the session's overview
 * drew no card for it, and opening the session cleared it: the user clicked
 * an item and found nothing that needed them. Now good news is a row line
 * only, and a failure is in Needs you with a card that stays until Done.
 */

import { assert, assertEquals } from "@std/assert";
import type { Store } from "../src/host/store.ts";
import {
  lifecycleNeedsYou,
  waitingCount,
  waitsOnYou,
} from "../src/client/attention.ts";
import { acpEvents } from "./fake-driver.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

function notice(
  store: Store,
  sessionId: string,
  text: string,
  stage: string,
  to: "done" | "failed",
) {
  store.appendEvent(sessionId, {
    source: "helm",
    kind: "helm.lifecycle.changed",
    role: "system",
    text,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: { stage, from: "running", to, detail: null },
  });
}

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

for (const provider of ["claude", "antigravity"] as const) {
  Deno.test(`${provider}: a landed change is no item of Needs you; opening clears it`, async () => {
    const r = await rig(
      provider === "claude" ? {} : { providers: ["antigravity"] },
    );
    let id: string;
    if (provider === "claude") {
      id = await r.start();
      r.finish(id, "Merged.");
    } else {
      const agy = r.other("antigravity");
      const receipt = await r.execute({
        kind: "start",
        trustDirectory: true,
        cwd,
        prompt: "land it",
        provider: "antigravity",
      });
      id = receipt.sessionId!;
      agy.emit(id, acpEvents.chunk("Merged.", "step-1"));
    }
    await settle();
    notice(r.store, id, "Change landed: #34", "landed", "done");
    const landed = record(r, id);
    assertEquals(landed.lifecycle?.text, "Change landed: #34");
    // Told on its row, but nothing the overview would show as owed.
    assertEquals(lifecycleNeedsYou(landed.lifecycle), false);
    assertEquals(waitsOnYou({ ...landed, asks: false }, 0), false);
    await r.execute({ kind: "set-read", sessionId: id, state: "read" });
    assertEquals(record(r, id).lifecycle, undefined);
    await r.host.stop();
  });
}

Deno.test("a CI failure stays in Needs you when opened, until Done or the next news", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "Opened the PR.");
  await settle();
  notice(r.store, id, "CI failing on #34: lint", "CI", "failed");
  const failed = record(r, id);
  assert(lifecycleNeedsYou(failed.lifecycle));
  assert(waitsOnYou({ ...failed, asks: false }, 0));
  assertEquals(waitingCount([{ ...failed, asks: false }], () => 0), 1);
  // Opening it is no answer: its overview's card is.
  await r.execute({ kind: "set-read", sessionId: id, state: "read" });
  assertEquals(record(r, id).lifecycle?.failed, true);
  // Done on the card clears it.
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  assertEquals(record(r, id).lifecycle, undefined);
  // A new failure, then CI passing: the good news replaces it, and leaves
  // Needs you.
  notice(r.store, id, "CI failing on #34: tests", "CI", "failed");
  assertEquals(record(r, id).lifecycle?.failed, true);
  notice(r.store, id, "CI passing on #34", "CI", "done");
  const passing = record(r, id);
  assertEquals(passing.lifecycle?.failed, false);
  assertEquals(waitsOnYou({ ...passing, asks: false }, 0), false);
  await r.host.stop();
});
