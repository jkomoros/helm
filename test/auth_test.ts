import { assertEquals } from "@std/assert";
import { authorize, sameOrigin } from "../src/web/auth.ts";

const allowed = ["alice@example.com"];
const local = { host: "127.0.0.1:4780" };
const proxied = {
  host: "mac.tail.ts.net:4780",
  "x-forwarded-for": "100.64.0.7",
  "x-forwarded-host": "mac.tail.ts.net:4780",
  "x-forwarded-proto": "https",
};

function check(headers: Record<string, string>, logins = allowed) {
  const result = authorize(new Headers(headers), logins);
  return result.ok ? result.user : false;
}

Deno.test("a direct loopback request is the local user", () => {
  assertEquals(check(local), "local");
  assertEquals(check({ host: "localhost:4780" }), "local");
  assertEquals(check({ host: "[::1]:4780" }), "local");
  assertEquals(check(local, []), "local");
});

Deno.test("an allowlisted Tailscale login is accepted, whatever its case", () => {
  const headers = { ...proxied, "tailscale-user-login": "The user@Example.com" };
  assertEquals(check(headers), "alice@example.com");
});

Deno.test("any other login is refused", () => {
  const login = (value: string) =>
    check({ ...proxied, "tailscale-user-login": value });
  assertEquals(login("mallory@example.com"), false);
  assertEquals(login(""), false);
  assertEquals(login("alice@example.com.evil.net"), false);
  assertEquals(login("alice@example.com, mallory@example.com"), false);
  // An empty allowlist lets no login in.
  assertEquals(
    check({ ...proxied, "tailscale-user-login": "alice@example.com" }, []),
    false,
  );
  // A login header on a direct request is held to the list too.
  assertEquals(
    check({ ...local, "tailscale-user-login": "mallory@example.com" }),
    false,
  );
});

Deno.test("a proxied request without a login is refused", () => {
  // A tagged device or Funnel traffic: tailscale serve adds no login.
  assertEquals(check(proxied), false);
  assertEquals(check({ ...local, "x-forwarded-for": "203.0.113.9" }), false);
  assertEquals(check({ ...local, "tailscale-funnel-request": "?1" }), false);
});

Deno.test("a direct request naming another host is refused", () => {
  // DNS rebinding: a web page's hostname resolving to 127.0.0.1.
  assertEquals(check({ host: "evil.example:4780" }), false);
  assertEquals(check({ host: "127.0.0.1.evil.example" }), false);
  assertEquals(check({}), false);
});

Deno.test("a WebSocket upgrade must come from helm's own page", () => {
  const origin = (
    value: string | null,
    extra: Record<string, string> = local,
  ) =>
    sameOrigin(
      new Headers(value === null ? extra : { ...extra, origin: value }),
    );
  assertEquals(origin("http://127.0.0.1:4780"), true);
  assertEquals(origin("https://mac.tail.ts.net:4780", proxied), true);
  assertEquals(
    origin("https://mac.tail.ts.net", {
      ...proxied,
      host: "mac.tail.ts.net:443",
    }),
    true,
  );
  assertEquals(origin("https://evil.example"), false);
  assertEquals(origin("http://127.0.0.1:9999"), false);
  assertEquals(origin("null"), false);
  assertEquals(origin(null), false);
});
