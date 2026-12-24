/* The reasoning DAWN saves with a reply: `{provider, content?, tokens?, duration_ms?}`
   (llm_tool_loop.c build_reasoning_json), an object on load_conversation's messages and a JSON
   string on message_appended. `duration_ms` is the time the model spent reasoning in that call
   (DAWN #203; present only when measured). Rows DAWN's own page saved before it carry `duration` in
   seconds, a string such as "3.0". Untrusted: only a non-empty string and positive finite numbers
   are kept. */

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
   const { content, tokens, duration, duration_ms } = o as Record<string, unknown>;
   const positive = (n: unknown): number | undefined =>
      typeof n === "number" && Number.isFinite(n) && n > 0 ? n : undefined;
   const r: Reasoning = {};
   if (typeof content === "string" && content.trim()) r.content = content;
   if (positive(tokens)) r.tokens = Math.round(tokens as number);
   /* In seconds: DAWN's milliseconds, else an older row's seconds (a number or its string). */
   const seconds =
      positive(duration_ms) !== undefined
         ? (duration_ms as number) / 1000
         : positive(typeof duration === "string" ? Number(duration) : duration);
   if (seconds !== undefined) r.duration = seconds;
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
