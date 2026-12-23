/* The reasoning DAWN saves with a reply: `{provider, content?, tokens?}` (llm_tool_loop.c
   build_reasoning_json), an object on load_conversation's messages and a JSON string on
   message_appended. Rows the old browser client saved may carry `duration` (seconds). Untrusted:
   only a non-empty string and positive finite numbers are kept. */

import type { Reasoning, FailedReason } from "./ingest.ts";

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

/* A user row's `failed` (flag failed_turns_marked): why its turn ended with no reply, and, for a
   wordless ending, the reasoning it left. Anything else: none. */
export function toFailed(v: unknown): { reason: FailedReason; reasoning?: Reasoning } | undefined {
   if (!v || typeof v !== "object") return undefined;
   const o = v as { reason?: unknown; reasoning?: unknown };
   if (o.reason !== "unavailable" && o.reason !== "error" && o.reason !== "no_reply")
      return undefined;
   const reasoning = o.reason === "no_reply" ? parseReasoning(o.reasoning) : undefined;
   return reasoning ? { reason: o.reason, reasoning } : { reason: o.reason };
}
