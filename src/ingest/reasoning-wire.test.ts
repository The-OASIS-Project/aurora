import { expect, it } from "vitest";
import { parseReasoning } from "./reasoning-wire.ts";

it("reads the saved reasoning as an object or a JSON string", () => {
   const saved = { provider: "claude", content: "Weigh it first.", tokens: 120 };
   expect(parseReasoning(saved)).toEqual({ content: "Weigh it first.", tokens: 120 });
   expect(parseReasoning(JSON.stringify(saved))).toEqual({
      content: "Weigh it first.",
      tokens: 120
   });
   expect(parseReasoning({ provider: "openai", tokens: 4096 })).toEqual({ tokens: 4096 });
   expect(parseReasoning({ content: "x", duration: 2.4 })).toEqual({ content: "x", duration: 2.4 });
});

it("keeps nothing it can't trust", () => {
   for (const v of [
      undefined,
      null,
      "",
      "not json",
      "[]",
      42,
      { content: "   " },
      { tokens: -3 },
      { tokens: Infinity },
      { tokens: "100" },
      { content: 7, tokens: 0 }
   ])
      expect(parseReasoning(v)).toBeUndefined();
   expect(parseReasoning({ content: "ok", tokens: NaN, duration: -1 })).toEqual({ content: "ok" });
});

it("reads the time: DAWN's milliseconds, else an older row's seconds (a number or a string)", () => {
   expect(parseReasoning({ content: "x", duration_ms: 3250 })?.duration).toBe(3.25);
   expect(parseReasoning({ content: "x", duration: "3.0" })?.duration).toBe(3);
   expect(parseReasoning({ content: "x", duration: 2.4 })?.duration).toBe(2.4);
   expect(parseReasoning({ content: "x", duration_ms: 1200, duration: "9.0" })?.duration).toBe(1.2);
   expect(parseReasoning({ content: "x", duration_ms: 0 })?.duration).toBeUndefined();
   expect(parseReasoning({ content: "x", duration: "soon" })?.duration).toBeUndefined();
});
