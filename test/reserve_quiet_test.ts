import { assertEquals } from "@std/assert";
import {
  reserveHeading,
  reserveToggleLabel,
  splitReserve,
} from "../src/client/reserve.ts";

const reserve = (profile: string) => profile.endsWith("-spare");

Deno.test("reserve profiles are split off, each side in its own order", () => {
  assertEquals(
    splitReserve(
      ["~/.claude-spare", "~/.claude", "~/.b-spare", "~/.claude-work"],
      reserve,
    ),
    {
      everyday: ["~/.claude", "~/.claude-work"],
      reserve: ["~/.claude-spare", "~/.b-spare"],
    },
  );
  assertEquals(splitReserve([], reserve), { everyday: [], reserve: [] });
});

Deno.test("the account a session runs on is listed even when reserve", () => {
  assertEquals(
    splitReserve(
      ["~/.claude", "~/.claude-spare", "~/.b-spare"],
      reserve,
      (profile) => profile === "~/.claude-spare",
    ),
    {
      everyday: ["~/.claude", "~/.claude-spare"],
      reserve: ["~/.b-spare"],
    },
  );
});

Deno.test("the reserve line says how many and which way it opens", () => {
  assertEquals(reserveHeading(2), "Reserve accounts (2)");
  assertEquals(reserveToggleLabel(1, false), "Reserve accounts (1) ›");
  assertEquals(reserveToggleLabel(1, true), "Reserve accounts (1) ⌄");
});
