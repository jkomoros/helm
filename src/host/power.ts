/**
 * What macOS says about the machine's power and its screen, read from its
 * own command-line tools (`pmset`, `ioreg`). Quiet mode reads the battery
 * from here, and keep-awake reads the battery, the charger and the lock.
 */

/** What the power source says: null on a Mac without a battery. */
export interface Power {
  onBattery: boolean;
  percent: number;
  /** pmset says "charged": full, or held at a charge limit. */
  charged?: boolean;
  /** The charger's rating in watts, where macOS reports one. */
  watts?: number | null;
}

async function run(command: string, args: string[]): Promise<string | null> {
  const output = await new Deno.Command(command, {
    args,
    stdout: "piped",
    stderr: "null",
  }).output();
  return output.success ? new TextDecoder().decode(output.stdout) : null;
}

/** Reads macOS's power source; null where there is no battery. */
export async function readPower(): Promise<Power | null> {
  const text = await run("pmset", ["-g", "batt"]);
  // Not read is not "no battery": the caller keeps what it knew.
  if (text === null) throw new Error("pmset -g batt failed");
  const power = parsePower(text);
  if (power === null || power.onBattery) return power;
  const adapter = await run("pmset", ["-g", "adapter"]).catch(() => null);
  return { ...power, watts: adapter === null ? null : parseWatts(adapter) };
}

export function parsePower(text: string): Power | null {
  const percent = text.match(/(\d+)%/);
  if (!percent) return null;
  return {
    // 'Battery Power', or a desktop's 'UPS Power': anything but the mains.
    onBattery: /Now drawing from '/.test(text) &&
      !/Now drawing from 'AC Power'/.test(text),
    percent: Number(percent[1]),
    // A charge limit or optimised charging holds it "not charging" below
    // full; on the mains that is as good as charged.
    charged: /\d+%;\s*(charged|AC attached; not charging|finishing charge)/
      .test(text),
  };
}

/** The charger's watts from `pmset -g adapter`, or null if it says none. */
export function parseWatts(text: string): number | null {
  const watts = text.match(/Wattage\s*=\s*(\d+)\s*W/i);
  return watts ? Number(watts[1]) : null;
}

/**
 * Whether the console's screen is locked now, from `ioreg -n Root -d1`:
 * macOS adds `CGSSessionScreenIsLocked` to the console user's entry while
 * it is. Null if it cannot be read.
 */
export async function readScreenLocked(): Promise<boolean | null> {
  const text = await run("ioreg", ["-n", "Root", "-d1"]);
  return text === null ? null : parseScreenLocked(text);
}

export function parseScreenLocked(text: string): boolean | null {
  if (!/IOConsoleUsers/.test(text)) return null;
  return /"?CGSSessionScreenIsLocked"?\s*=\s*Yes/.test(text);
}
