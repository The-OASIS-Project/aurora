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
