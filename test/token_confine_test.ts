/**
 * A scoped token starts a session, or moves one, only inside the directories
 * the user named for it, no wider than its mode ceiling, and never trusting a
 * directory or turning the sandbox off (docs/api-tokens.md).
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { join } from "node:path";
import { HelmApiError, HelmClient } from "../src/api/client.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import {
  hashToken,
  predatesConfinement,
  TOKEN_MODE_CEILINGS,
  TOKENS_FILE,
  TokenStore,
} from "../src/web/tokens.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { git, tempRepo } from "./git-repo.ts";

const LOCAL_KEY = "c".repeat(64);

interface Dirs {
  root: string;
  /** What the token is given. */
  app: string;
  appSrc: string;
  /** Beside it, and not given. */
  other: string;
}

function dirs(): Dirs {
  const root = Deno.realPathSync(
    Deno.makeTempDirSync({ prefix: "helm-confine-" }),
  );
  const made = {
    root,
    app: join(root, "app"),
    appSrc: join(root, "app", "src"),
    other: join(root, "other"),
  };
  Deno.mkdirSync(made.appSrc, { recursive: true });
  Deno.mkdirSync(made.other);
  return made;
}

async function rig(options: {
  resolveRepo?: boolean;
  worktreesRoot?: string;
} = {}) {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-confine-data-" });
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      nameSessions: false,
      ...(options.worktreesRoot
        ? { worktreesRoot: options.worktreesRoot }
        : {}),
    },
    // Each directory its own repository, unless the test uses real git.
    ...(options.resolveRepo === false ? {} : {
      resolveRepo: (dir: string) => ({ repoRoot: dir, externalGitDir: null }),
    }),
  });
  await host.start();
  const tokens = new TokenStore(dataDir);
  const server = serve({
    host,
    port: 0,
    allowedLogins: [],
    localKey: LOCAL_KEY,
    tokens,
    assets: new PageAssets({ script: "", styles: "" }, "test-confine-1"),
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const client = (token: string) => new HelmClient({ baseUrl, token });
  return {
    host,
    driver,
    tokens,
    dataDir,
    baseUrl,
    client,
    user: new HelmClient({ baseUrl, localKey: LOCAL_KEY }),
    session: (id: string) => host.listSessions().find((s) => s.id === id)!,
    /** The user's own first session in a directory, which trusts it. */
    async trust(dir: string) {
      const receipt = await host.execute({
        id: crypto.randomUUID(),
        issuedBy: "local",
        kind: "start",
        cwd: dir,
        prompt: "hello",
        trustDirectory: true,
      });
      assertEquals(receipt.status, "succeeded");
    },
    /** Ends the session's first turn, so that it can be moved. */
    settle(id: string) {
      driver.emit(id, claudeEvents.init());
      driver.emit(id, claudeEvents.assistant("Done."));
      driver.emit(id, claudeEvents.result());
    },
    async stop() {
      await server.stop();
      await host.stop();
      store.close();
      Deno.removeSync(dataDir, { recursive: true });
    },
  };
}

/** The refusal a call is met with. */
async function refused(run: () => Promise<unknown>): Promise<HelmApiError> {
  const error = await assertRejects(run, HelmApiError);
  assertEquals(error.status, 403);
  return error;
}

Deno.test("a token starts a session inside its directories, and nowhere else", async () => {
  const d = dirs();
  const r = await rig();
  try {
    await r.trust(d.app);
    await r.trust(d.appSrc);
    await r.trust(d.other);
    const minted = await r.tokens.create({
      name: "app",
      workspace: "proj-a",
      scopes: ["read", "sessions:write"],
      dirs: [d.app],
    });
    const client = r.client(minted.token);

    // It is told what confines it.
    const info = await client.info();
    assertEquals(info.startDirs, [d.app]);
    assertEquals(info.modeCeiling, "ask");

    // The directory itself, and one under it.
    for (const cwd of [d.app, d.appSrc]) {
      const started = await client.startSession({ cwd, prompt: "hi" });
      assertEquals(started.status, "succeeded");
      assertEquals(r.session(started.sessionId!).cwd, cwd);
    }

    // One beside it, one above it, and one that is not there: the same
    // answer, so that the token learns nothing of what is on the machine.
    for (const cwd of [d.other, d.root, join(d.root, "missing"), "/"]) {
      const error = await refused(() =>
        client.startSession({ cwd, prompt: "hi" })
      );
      assertEquals(error.code, "directory-forbidden");
    }

    // A directory whose name only starts as the allowed one's does.
    Deno.mkdirSync(`${d.app}-secrets`);
    await r.trust(`${d.app}-secrets`);
    assertEquals(
      (await refused(() =>
        client.startSession({ cwd: `${d.app}-secrets`, prompt: "hi" })
      )).code,
      "directory-forbidden",
    );
    assertEquals(
      r.host.listSessions().filter((s) => s.workspace === "proj-a").length,
      2,
    );
  } finally {
    await r.stop();
    Deno.removeSync(d.root, { recursive: true });
  }
});

Deno.test("a symlink or a .. does not lead a token out of its directories", async () => {
  const d = dirs();
  const r = await rig();
  try {
    await r.trust(d.app);
    await r.trust(d.other);
    const minted = await r.tokens.create({
      name: "app",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [d.app],
    });
    const client = r.client(minted.token);

    // A link inside the allowed directory that points out of it.
    Deno.symlinkSync(d.other, join(d.app, "out"));
    // A path that names the allowed directory and then climbs out.
    for (
      const cwd of [
        join(d.app, "out"),
        `${d.app}/../other`,
        `${d.app}/src/../../other`,
      ]
    ) {
      const error = await refused(() =>
        client.startSession({ cwd, prompt: "hi" })
      );
      assertEquals(error.code, "directory-forbidden", cwd);
    }

    // A link outside that points in is the allowed directory, by its real
    // path: that is where the session starts.
    Deno.symlinkSync(d.app, join(d.root, "in"));
    const started = await client.startSession({
      cwd: join(d.root, "in"),
      prompt: "hi",
    });
    assertEquals(started.status, "succeeded");
    assertEquals(r.session(started.sessionId!).cwd, d.app);

    // A token given a link is given what the link pointed at when it was
    // minted.
    const viaLink = await r.tokens.create({
      name: "via link",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [join(d.root, "in")],
    });
    assertEquals(viaLink.record.dirs, [d.app]);
  } finally {
    await r.stop();
    Deno.removeSync(d.root, { recursive: true });
  }
});

Deno.test("a worktree of an allowed repository counts as inside it", async () => {
  const repo = tempRepo("app");
  const stranger = tempRepo("other");
  const r = await rig({
    resolveRepo: false,
    worktreesRoot: repo.worktreesRoot,
  });
  try {
    await r.trust(repo.dir);
    await r.trust(stranger.dir);
    const minted = await r.tokens.create({
      name: "app",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [repo.dir],
    });
    const client = r.client(minted.token);

    // helm makes the worktree, beside the repository and so outside the
    // directory the token was given: the start is in the repository.
    const started = await client.startSession({
      cwd: repo.dir,
      prompt: "hi",
      worktree: "feature",
    });
    assertEquals(started.status, "succeeded");
    const worktree = r.session(started.sessionId!).cwd;
    assert(!worktree.startsWith(`${repo.dir}/`), worktree);
    assertEquals(git(worktree, "branch", "--show-current"), "feature");

    // A later start names that worktree itself, and a directory in it.
    for (const cwd of [worktree, join(worktree, "src")]) {
      const again = await client.startSession({ cwd, prompt: "more" });
      assertEquals(again.status, "succeeded", cwd);
    }

    // The worktree of a repository the token was not given is refused, and
    // so is that repository.
    git(stranger.dir, "worktree", "add", "-q", "-b", "side", "../side");
    for (const cwd of [stranger.dir, join(stranger.dir, "..", "side")]) {
      const error = await refused(() =>
        client.startSession({ cwd, prompt: "hi" })
      );
      assertEquals(error.code, "directory-forbidden", cwd);
    }

    // A token given only part of a repository is not given its worktrees.
    const part = await r.tokens.create({
      name: "part",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [join(repo.dir, "src")],
    });
    assertEquals(
      (await refused(() =>
        r.client(part.token).startSession({ cwd: worktree, prompt: "hi" })
      )).code,
      "directory-forbidden",
    );
  } finally {
    await r.stop();
    repo.remove();
    stranger.remove();
  }
});

Deno.test("a token cannot move a session out of its directories", async () => {
  const d = dirs();
  const r = await rig();
  try {
    await r.trust(d.app);
    await r.trust(d.appSrc);
    await r.trust(d.other);
    const minted = await r.tokens.create({
      name: "app",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [d.app],
    });
    const client = r.client(minted.token);
    const started = await client.startSession({ cwd: d.app, prompt: "hi" });
    const id = started.sessionId!;
    r.settle(id);

    for (const cwd of [d.other, `${d.app}/../other`, join(d.root, "nope")]) {
      const error = await refused(() => client.move(id, { cwd }));
      assertEquals(error.code, "directory-forbidden", cwd);
    }
    assertEquals(r.session(id).cwd, d.app);

    // Inside them, it moves.
    const moved = await client.move(id, { cwd: d.appSrc });
    assertEquals(moved.status, "succeeded");
    assertEquals(r.session(id).cwd, d.appSrc);

    // The user moves it anywhere.
    r.settle(id);
    assertEquals(
      (await r.user.move(id, { cwd: d.other })).status,
      "succeeded",
    );
    assertEquals(r.session(id).cwd, d.other);
  } finally {
    await r.stop();
    Deno.removeSync(d.root, { recursive: true });
  }
});

Deno.test("a token's mode is held to its ceiling, at the start and after", async () => {
  const d = dirs();
  const r = await rig();
  try {
    await r.trust(d.app);
    const asks = await r.tokens.create({
      name: "asks",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [d.app],
    });
    assertEquals(asks.record.modeCeiling, TOKEN_MODE_CEILINGS.ask);
    const client = r.client(asks.token);

    // helm's usual mode here is auto, wider than the ceiling: left to helm,
    // the session takes the widest mode within the ceiling.
    const started = await client.startSession({ cwd: d.app, prompt: "hi" });
    assertEquals(started.status, "succeeded");
    const id = started.sessionId!;
    assertEquals(r.session(id).mode, "default");

    // A narrower one it asks for, it gets.
    const planned = await client.startSession({
      cwd: d.app,
      prompt: "hi",
      mode: "plan",
    });
    assertEquals(r.session(planned.sessionId!).mode, "plan");

    // A wider one is refused: at the start, and set on a session after it.
    // So is a mode helm does not know, which counts as the widest.
    for (const mode of ["acceptEdits", "auto", "bypassPermissions", "yolo"]) {
      const atStart = await refused(() =>
        client.startSession({ cwd: d.app, prompt: "hi", mode })
      );
      assertEquals(atStart.code, "mode-forbidden", mode);
      const after = await refused(() => client.setMode(id, mode));
      assertEquals(after.code, "mode-forbidden", mode);
    }
    assertEquals(r.session(id).mode, "default");
    assertEquals((await client.setMode(id, "plan")).status, "succeeded");

    // A token given a higher ceiling goes as far as it, and no further.
    const autos = await r.tokens.create({
      name: "autos",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [d.app],
      modeCeiling: TOKEN_MODE_CEILINGS.auto,
    });
    const wide = r.client(autos.token);
    const auto = await wide.startSession({ cwd: d.app, prompt: "hi" });
    assertEquals(r.session(auto.sessionId!).mode, "auto");
    assertEquals(
      (await refused(() => wide.setMode(auto.sessionId!, "bypassPermissions")))
        .code,
      "mode-forbidden",
    );

    // The bypass ceiling is for an admin token only.
    await assertRejects(() =>
      r.tokens.create({
        name: "too wide",
        workspace: "proj-a",
        scopes: ["sessions:write"],
        dirs: [d.app],
        modeCeiling: TOKEN_MODE_CEILINGS.bypass,
      })
    );
  } finally {
    await r.stop();
    Deno.removeSync(d.root, { recursive: true });
  }
});

Deno.test("a token cannot trust a directory or turn the sandbox off; the user can", async () => {
  const d = dirs();
  const r = await rig();
  try {
    const minted = await r.tokens.create({
      name: "app",
      workspace: "proj-a",
      scopes: ["sessions:write"],
      dirs: [d.app],
    });
    const client = r.client(minted.token);

    for (const trustDirectory of [true, false]) {
      const error = await refused(() =>
        client.startSession({ cwd: d.app, prompt: "hi", trustDirectory })
      );
      assertEquals(error.code, "trust-forbidden");
    }
    assertEquals(
      (await refused(() =>
        client.startSession({ cwd: d.app, prompt: "hi", sandbox: false })
      )).code,
      "sandbox-forbidden",
    );

    // In a directory nobody has started a session in, the token's start is
    // not run: being given the directory is not trusting what is in it.
    const untrusted = await assertRejects(
      () => client.startSession({ cwd: d.app, prompt: "hi" }),
      HelmApiError,
    );
    assertEquals(untrusted.code, "untrusted-directory");
    assertEquals(r.host.listSessions().length, 0);

    // The local key is the user: anywhere, trusted, unsandboxed, any mode.
    const own = await r.user.startSession({
      cwd: d.other,
      prompt: "hi",
      trustDirectory: true,
      sandbox: false,
      mode: "auto",
    });
    assertEquals(own.status, "succeeded");
    assertEquals(r.session(own.sessionId!).cwd, d.other);
    assertEquals(r.session(own.sessionId!).sandbox, false);
    assertEquals((await r.user.info()).startDirs, undefined);

    // Once the user has worked there, the token may.
    await r.trust(d.app);
    assertEquals(
      (await client.startSession({ cwd: d.app, prompt: "hi" })).status,
      "succeeded",
    );
  } finally {
    await r.stop();
    Deno.removeSync(d.root, { recursive: true });
  }
});

Deno.test("scope does not lift confinement: an admin token, and one with no directories", async () => {
  const d = dirs();
  const r = await rig();
  try {
    await r.trust(d.app);
    await r.trust(d.other);
    const admin = await r.tokens.create({
      name: "admin",
      workspace: "*",
      scopes: ["admin"],
      dirs: [d.app],
    });
    const client = r.client(admin.token);
    assertEquals(
      (await refused(() => client.startSession({ cwd: d.other, prompt: "hi" })))
        .code,
      "directory-forbidden",
    );
    assertEquals(
      (await refused(() =>
        client.startSession({ cwd: d.app, prompt: "hi", mode: "auto" })
      )).code,
      "mode-forbidden",
    );
    assertEquals(
      (await client.startSession({ cwd: d.app, prompt: "hi" })).status,
      "succeeded",
    );

    // A new token with no directory named starts nothing, and says why.
    const none = await r.tokens.create({
      name: "none",
      workspace: "proj-a",
      scopes: ["read", "sessions:write"],
    });
    assertEquals(none.record.dirs, []);
    const error = await refused(() =>
      r.client(none.token).startSession({ cwd: d.app, prompt: "hi" })
    );
    assertEquals(error.code, "directory-forbidden");
    assert(error.message.includes("token confine"), error.message);
    assertEquals(predatesConfinement(none.record), false);
  } finally {
    await r.stop();
    Deno.removeSync(d.root, { recursive: true });
  }
});

Deno.test("a token record from before confinement starts nothing until it is given directories", async () => {
  const d = dirs();
  const r = await rig();
  try {
    await r.trust(d.app);
    // The record as it was written before: no `dirs`, no `modeCeiling`.
    const secret = `helm_tok_${"ab".repeat(32)}`;
    Deno.writeTextFileSync(
      join(r.dataDir, TOKENS_FILE),
      JSON.stringify({
        version: 1,
        tokens: [{
          id: "tok_old",
          name: "old ui",
          hash: await hashToken(secret),
          workspace: "proj-a",
          scopes: ["read", "sessions:write"],
          createdAt: "2026-01-01T00:00:00.000Z",
        }, {
          id: "tok_reader",
          name: "old reader",
          hash: await hashToken(`${secret}0`),
          workspace: "proj-a",
          scopes: ["read"],
          createdAt: "2026-01-01T00:00:00.000Z",
        }],
      }),
    );
    const client = r.client(secret);

    // It still authenticates, and still reads.
    assertEquals((await client.info()).workspace, "proj-a");
    assertEquals(await client.listSessions(), []);
    assertEquals((await client.info()).startDirs, []);

    // It starts nothing, and is told what mends that.
    const error = await refused(() =>
      client.startSession({ cwd: d.app, prompt: "hi" })
    );
    assertEquals(error.code, "token-unconfined");
    assert(error.message.includes("deno task token confine"), error.message);

    // It is the one named at startup and in the list: a token that could
    // never start a session is not.
    assertEquals(
      r.tokens.list().filter(predatesConfinement).map((t) => t.id),
      ["tok_old"],
    );

    // Given its directories, with the secret it had, it starts there only.
    const confined = r.tokens.confine("tok_old", { dirs: [d.app] });
    assertEquals(confined?.dirs, [d.app]);
    assertEquals(confined?.modeCeiling, TOKEN_MODE_CEILINGS.ask);
    assertEquals(r.tokens.list().filter(predatesConfinement), []);
    assertEquals(
      (await client.startSession({ cwd: d.app, prompt: "hi" })).status,
      "succeeded",
    );
    assertEquals(
      (await refused(() => client.startSession({ cwd: d.other, prompt: "hi" })))
        .code,
      "directory-forbidden",
    );
    assertEquals(r.tokens.confine("tok_missing", { dirs: [d.app] }), null);
  } finally {
    await r.stop();
    Deno.removeSync(d.root, { recursive: true });
  }
});

Deno.test("TokenStore takes only real directories, and drops a record whose confinement it cannot read", async () => {
  const d = dirs();
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-confine-store-" });
  try {
    const store = new TokenStore(dataDir);
    const base = {
      name: "app",
      workspace: "proj-a",
      scopes: ["sessions:write"] as const,
    };
    await assertRejects(() =>
      store.create({ ...base, dirs: [join(d.root, "missing")] })
    );
    await assertRejects(() => store.create({ ...base, dirs: ["app"] }));
    await assertRejects(() => store.create({ ...base, modeCeiling: 7 }));
    assertEquals(store.list(), []);

    const minted = await store.create({ ...base, dirs: [d.app, `${d.app}/`] });
    assertEquals(minted.record.dirs, [d.app]);
    assertThrows(() =>
      store.confine(minted.record.id, {
        dirs: [d.app],
        modeCeiling: TOKEN_MODE_CEILINGS.bypass,
      })
    );

    // Hand-edited to something that is not a list of absolute paths: the
    // record is no token, rather than an unconfined one.
    const path = join(dataDir, TOKENS_FILE);
    const file = JSON.parse(Deno.readTextFileSync(path));
    file.tokens[0].dirs = "*";
    Deno.writeTextFileSync(path, JSON.stringify(file));
    Deno.utimeSync(path, new Date(), new Date(Date.now() + 5000));
    assertEquals(store.list(), []);
    assertEquals(await store.verify(minted.token), null);
  } finally {
    Deno.removeSync(dataDir, { recursive: true });
    Deno.removeSync(d.root, { recursive: true });
  }
});
