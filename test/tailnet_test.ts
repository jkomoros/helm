import { assertEquals } from "@std/assert";
import { tailnetUrl } from "../src/tailnet.ts";

const status = {
  TCP: { "443": { HTTPS: true }, "4780": { HTTPS: true } },
  Web: {
    "box.example.ts.net:443": {
      Handlers: { "/": { Proxy: "http://localhost:9900" } },
    },
    "box.example.ts.net:4780": {
      Handlers: { "/": { Proxy: "http://127.0.0.1:4780" } },
    },
  },
};

Deno.test("finds the address serving helm's port", () => {
  assertEquals(tailnetUrl(status, 4780), "https://box.example.ts.net:4780/");
});

Deno.test("leaves the default HTTPS port out", () => {
  assertEquals(tailnetUrl(status, 9900), "https://box.example.ts.net/");
});

Deno.test("is null when nothing serves helm's port", () => {
  assertEquals(tailnetUrl(status, 5000), null);
  assertEquals(tailnetUrl({}, 4780), null);
  assertEquals(tailnetUrl(null, 4780), null);
});

Deno.test("ignores a path handler other than the root", () => {
  const sub = {
    Web: {
      "box.example.ts.net:8443": {
        Handlers: { "/helm": { Proxy: "http://127.0.0.1:4780" } },
      },
    },
  };
  assertEquals(tailnetUrl(sub, 4780), null);
});
