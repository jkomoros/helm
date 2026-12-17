/**
 * Runs backups while helm runs. Each is a process of its own, so reading and
 * writing a large database never holds up a session, and a backup that
 * crashes takes nothing with it.
 */

export function scheduleBackups(
  projectDir: string,
  intervalMinutes: number,
  /** Whether quiet mode holds backups now; a held one is tried a minute on. */
  held: () => boolean = () => false,
): void {
  async function run() {
    if (held()) {
      Deno.unrefTimer(setTimeout(run, 60_000));
      return;
    }
    try {
      const { success } = await new Deno.Command(Deno.execPath(), {
        args: ["task", "--quiet", "backup"],
        cwd: projectDir,
        stdin: "null",
        stdout: "inherit",
        stderr: "inherit",
      }).output();
      if (!success) console.error("helm: the backup failed; see above.");
    } catch (error) {
      console.error("helm: the backup could not start:", error);
    }
    // Counted from the end of one to the start of the next: they never
    // overlap. The timer does not keep helm alive.
    Deno.unrefTimer(setTimeout(run, intervalMinutes * 60_000));
  }
  run();
}
