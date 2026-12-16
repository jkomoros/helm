import { assertEquals } from "@std/assert";
import {
  reserveHeading,
  reserveToggleLabel,
  splitReserve,
} from "../src/client/reserve.ts";

const reserve = (profile: string) => profile.endsWith("-personal");

Deno.test("reserve profiles are split off, each side in its own order", () => {
  assertEquals(
    splitReserve(
      ["~/.claude-other", "~/.claude", "~/.b-personal", "~/.claude-work"],
      reserve,
    ),
    {
      everyday: ["~/.claude", "~/.claude-work"],
      reserve: ["~/.claude-other", "~/.b-personal"],
    },
  );
  assertEquals(splitReserve([], reserve), { everyday: [], reserve: [] });
});

Deno.test("the account a session runs on is listed even when reserve", () => {
  assertEquals(
    splitReserve(
      ["~/.claude", "~/.claude-other", "~/.b-personal"],
      reserve,
      (profile) => profile === "~/.claude-other",
    ),
    {
      everyday: ["~/.claude", "~/.claude-other"],
      reserve: ["~/.b-personal"],
    },
  );
});

Deno.test("the reserve line says how many and which way it opens", () => {
  assertEquals(reserveHeading(2), "Reserve accounts (2)");
  assertEquals(reserveToggleLabel(1, false), "Reserve accounts (1) ›");
  assertEquals(reserveToggleLabel(1, true), "Reserve accounts (1) ⌄");
});
