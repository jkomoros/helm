// Plays the helm indicator tour on a SidePulse Pro, or renders it as HTML.
//
//   deno run -A scripts/sidepulse/demo.ts --check            validate every program
//   deno run -A scripts/sidepulse/demo.ts --preview out.html  animated preview
//   deno run -A scripts/sidepulse/demo.ts --play [--only N]   play on the device
//
// --play borrows the device through the SidePulse daemon's own `write_led`
// command, whose hold_seconds pauses the daemon's display while the scene
// plays; when the last hold lapses the daemon puts its own display back.
// Nothing is left running, and no file on the device is written directly.
import { check, Engine, findWasm } from "./engine.ts";
import { TOUR } from "./tour.ts";

const args = Deno.args;
const wasmPath = await findWasm();
const wasm = await Deno.readFile(wasmPath);
const engine = new Engine(wasm);

for (const s of TOUR) check(engine, s.title, s.program);

if (args.includes("--check")) {
  for (const s of TOUR) {
    console.log(
      `${s.title.padEnd(32)} ${
        String(new TextEncoder().encode(s.program).length).padStart(3)
      } B ` +
        `${s.program.split("\n").length} lines  ${(s.ms / 1000).toFixed(1)}s`,
    );
  }
  console.log(`all ${TOUR.length} programs pass the firmware parser`);
}

const pi = args.indexOf("--preview");
if (pi >= 0) {
  const out = args[pi + 1] ?? "sidepulse-preview.html";
  const tpl = await Deno.readTextFile(
    new URL("./preview.html", import.meta.url),
  );
  const b64 = btoa(String.fromCharCode(...wasm));
  await Deno.writeTextFile(
    out,
    tpl.replace("__WASM__", b64).replace("__TOUR__", JSON.stringify(TOUR)),
  );
  console.log(`wrote ${out}`);
}

if (args.includes("--play")) {
  const oi = args.indexOf("--only");
  const scenes = oi >= 0 ? [TOUR[Number(args[oi + 1])]] : TOUR;
  const target = await deviceTarget();
  const sock = `${
    Deno.env.get("HOME")
  }/.local/state/sidepulse/agent-monitor/program-status.sock`;
  for (const s of scenes) {
    console.log(`▶ ${s.title}: ${s.why}`);
    await daemon(sock, {
      v: 1,
      type: "write_led",
      program: s.program,
      target,
      hold_seconds: s.ms / 1000 + 1.5,
    });
    await new Promise((r) => setTimeout(r, s.ms));
  }
  console.log("done; the SidePulse daemon takes the display back in ~1.5s");
}

async function deviceTarget(): Promise<string> {
  const out = await new Deno.Command("sidepulse", { args: ["list", "--json"] })
    .output();
  const rows = JSON.parse(new TextDecoder().decode(out.stdout));
  const list = Array.isArray(rows) ? rows : rows.devices ?? [];
  const pro = list.find((d: Record<string, string>) =>
    d.model === "SidePulse Pro"
  );
  if (!pro) throw new Error("no SidePulse Pro connected");
  return `${pro.device}/LEDS.LED`;
}

async function daemon(path: string, cmd: unknown): Promise<void> {
  const conn = await Deno.connect({ transport: "unix", path });
  try {
    await conn.write(new TextEncoder().encode(JSON.stringify(cmd)));
    await conn.closeWrite();
    const reply = await new Response(conn.readable).text();
    const r = JSON.parse(reply);
    if (!r.ok) throw new Error(`SidePulse daemon: ${r.error ?? reply}`);
  } catch (e) {
    try {
      conn.close();
    } catch { /* closed */ }
    throw e;
  }
}
