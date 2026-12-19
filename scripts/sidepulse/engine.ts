// Runs SidePulse's own LEDS.LED engine (sdled.wasm, shipped in its installed
// package) so every program is checked by the same parser the firmware uses
// before it reaches the device, and so the preview renders what the device
// would show. The wasm is read from the local install, never copied into
// this repository.

const ERRORS = [
  "ok",
  "null-input",
  "too-long",
  "too-many-lines",
  "too-many-animation-lines",
  "syntax",
  "bad-color",
  "bad-index",
  "bad-time",
  "bad-brightness",
  "bad-repeat",
  "trailing-input",
];

export async function findWasm(): Promise<string> {
  const base = `${Deno.env.get("HOME")}/.local/share/sidepulse/venv/lib`;
  for await (const py of Deno.readDir(base)) {
    const p = `${base}/${py.name}/site-packages/sidepulse/resources/sdled.wasm`;
    try {
      await Deno.stat(p);
      return p;
    } catch { /* next */ }
  }
  throw new Error("sdled.wasm not found: is SidePulse installed?");
}

export class Engine {
  #x: Record<string, CallableFunction> & { memory: WebAssembly.Memory };
  #in: number;
  #out: number;
  constructor(bytes: Uint8Array<ArrayBuffer>) {
    const inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
    // deno-lint-ignore no-explicit-any
    this.#x = inst.exports as any;
    this.#in = this.#x.sdled_input_ptr() as number;
    this.#out = this.#x.sdled_output_ptr() as number;
    this.#x.sdled_reset(8, 0);
  }
  parse(
    text: string,
    now = 0,
  ): { ok: boolean; error: string; line: number; column: number } {
    const bytes = new TextEncoder().encode(text);
    const buf = new Uint8Array(this.#x.memory.buffer, this.#in, 512);
    buf.fill(0);
    buf.set(bytes.slice(0, 512));
    const p = this.#x.sdled_parse(
      8,
      bytes.length > 512 ? 513 : bytes.length,
      now,
    ) as number;
    return {
      ok: (p & 1) === 1,
      error: ERRORS[(p >>> 8) & 255] ?? `error-${(p >>> 8) & 255}`,
      line: (p >>> 16) & 255,
      column: (p >>> 24) & 255,
    };
  }
  step(now: number): number[] {
    this.#x.sdled_step(8, now);
    return Array.from(new Uint8Array(this.#x.memory.buffer, this.#out, 24));
  }
}

/** Throws if the firmware's parser rejects the program, or it breaks a limit. */
export function check(engine: Engine, name: string, program: string): void {
  const bytes = new TextEncoder().encode(program).length;
  const lines = program.split("\n").length;
  const r = engine.parse(program);
  if (!r.ok || bytes > 512 || lines > 20) {
    throw new Error(
      `${name}: ${r.error} at ${r.line}:${r.column} (${bytes} bytes, ${lines} lines)\n${program}`,
    );
  }
}
