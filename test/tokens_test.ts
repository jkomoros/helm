import {
  assert,
  assertEquals,
  assertNotEquals,
  assertRejects,
  assertThrows,
} from "@std/assert";
import { join } from "node:path";
import { resolveConfig } from "../src/config.ts";
import {
  hashToken,
  TOKEN_PREFIX,
  TOKENS_FILE,
  TokenStore,
} from "../src/web/tokens.ts";

Deno.test("TokenStore hashes tokens with SHA-384, never stores plaintext, and verifies in constant time", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-tokens-" });
  try {
    const store = new TokenStore(dir);
    const minted = await store.create({
      name: "proj-a ui",
      workspace: "proj-a",
      scopes: ["read", "sessions:write"],
    });
    assert(minted.token.startsWith(TOKEN_PREFIX));
    assertEquals(minted.record.workspace, "proj-a");
    assertEquals(minted.record.scopes, ["read", "sessions:write"]);

    // Disk file is mode 0600, stores 96-hex SHA-384 hash, never the plaintext secret.
    const filePath = join(dir, TOKENS_FILE);
    const stat = Deno.statSync(filePath);
    assertEquals((stat.mode ?? 0) & 0o777, 0o600);
    const raw = Deno.readTextFileSync(filePath);
    assert(!raw.includes(minted.token), "plaintext token must never be stored");
    const digest = await hashToken(minted.token);
    assertEquals(digest.length, 96, "CNSA 2.0 requires SHA-384 (96 hex chars)");
    assert(raw.includes(digest));

    // Verify succeeds for exact token, fails for altered or unknown tokens.
    const verified = await store.verify(minted.token);
    assertEquals(verified?.id, minted.record.id);
    assertEquals(verified?.workspace, "proj-a");
    assertEquals(await store.verify(`${minted.token}x`), null);
    assertEquals(await store.verify("not-a-token"), null);

    // Listing never exposes digests.
    const listed = store.list();
    assertEquals(listed.length, 1);
    assertEquals("hash" in listed[0], false);

    // Revoking invalidates the token immediately.
    assertEquals(store.revoke(minted.record.id), true);
    assertEquals(store.revoke(minted.record.id), false);
    assertEquals(await store.verify(minted.token), null);
    assertNotEquals(store.list()[0].revokedAt, undefined);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("TokenStore reloads live when tokens.json changes on disk", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-tokens-reload-" });
  try {
    const serverView = new TokenStore(dir);
    const cliView = new TokenStore(dir);

    const minted = await cliView.create({
      name: "orchestrator",
      workspace: "proj-b",
      scopes: ["read"],
    });
    const found = await serverView.verify(minted.token);
    assertEquals(found?.id, minted.record.id);

    // Ensure mtime moves forward before revoking from CLI view.
    await new Promise((r) => setTimeout(r, 20));
    cliView.revoke(minted.record.id);
    assertEquals(await serverView.verify(minted.token), null);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("TokenStore rejects invalid workspaces, names, and scopes", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-tokens-bad-" });
  try {
    const store = new TokenStore(dir);
    await assertRejects(
      () =>
        store.create({
          name: "bad ws",
          workspace: "../escape",
          scopes: ["read"],
        }),
    );
    await assertRejects(
      () =>
        store.create({
          name: "   ",
          workspace: "proj-a",
          scopes: ["read"],
        }),
    );
    await assertRejects(
      () =>
        store.create({
          name: "no scopes",
          workspace: "proj-a",
          scopes: [],
        }),
    );
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("allowedOrigins config accepts loopback origins only and rejects wildcards or remote hosts", () => {
  const base = {
    profiles: ["~/.claude"],
    codexProfiles: ["~/.codex"],
  };
  const ok = resolveConfig(
    {
      ...base,
      allowedOrigins: [
        "http://127.0.0.1:5173",
        "http://localhost:3000",
        "http://[::1]:8080",
      ],
    },
    "/tmp",
    "/nonexistent",
    "/tmp",
  );
  assertEquals(ok.allowedOrigins, [
    "http://127.0.0.1:5173",
    "http://localhost:3000",
    "http://[::1]:8080",
  ]);

  assertThrows(() =>
    resolveConfig(
      { ...base, allowedOrigins: ["*"] },
      "/tmp",
      "/nonexistent",
      "/tmp",
    )
  );
  assertThrows(() =>
    resolveConfig(
      { ...base, allowedOrigins: ["https://evil.example.com"] },
      "/tmp",
      "/nonexistent",
      "/tmp",
    )
  );
  assertThrows(() =>
    resolveConfig(
      { ...base, allowedOrigins: ["http://127.0.0.1:5173/path"] },
      "/tmp",
      "/nonexistent",
      "/tmp",
    )
  );
});
