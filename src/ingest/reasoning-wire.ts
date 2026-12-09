/* The reasoning DAWN saves with a reply: `{provider, content?, tokens?}` (llm_tool_loop.c
   build_reasoning_json), an object on load_conversation's messages and a JSON string on
   message_appended. Rows the old browser client saved may carry `duration` (seconds). Untrusted:
   only a non-empty string and positive finite numbers are kept. */

import type { Reasoning } from "./ingest.ts";

export function parseReasoning(v: unknown): Reasoning | undefined {
   let o: unknown = v;
   if (typeof v === "string") {
      try {
         o = JSON.parse(v);
      } catch {
         return undefined;
      }
   }
   if (!o || typeof o !== "object") return undefined;
   const { content, tokens, duration } = o as Record<string, unknown>;
   const positive = (n: unknown): number | undefined =>
      typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;
   const r: Reasoning = {};
   if (typeof content === "string" && content.trim()) r.content = content;
   if (positive(tokens)) r.tokens = Math.round(tokens as number);
   if (positive(duration)) r.duration = duration as number;
   return r.content || r.tokens ? r : undefined;
}
