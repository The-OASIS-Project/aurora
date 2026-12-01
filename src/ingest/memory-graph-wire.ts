/* The wire side of the reactor's memory core (DAWN's `memory_graph` flag): the graph a
   get_memory_graph_response carries, the items a context_injection recalled, and the memories a
   recorded memory_batch added. Ids stay DAWN's own `<prefix>:<id>` strings. Anything malformed is
   left out rather than guessed at. */

import type { MemoryGraphData } from "../anchor/memory-graph.ts";
import type { LearnedItem, RecallItem } from "../anchor/memory-core.ts";

const ITEM_ID = /^[a-z_]+:\d+$/;

function itemId(v: unknown): string | null {
   return typeof v === "string" && ITEM_ID.test(v) ? v : null;
}

function rows(v: unknown): Record<string, unknown>[] {
   return Array.isArray(v)
      ? v.filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
      : [];
}

function conversationId(v: unknown): number | undefined {
   return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : undefined;
}

/* A get_memory_graph_response's graph (the caller has checked `success`). */
export function parseMemoryGraph(p: Record<string, unknown>): MemoryGraphData {
   const entities: Array<MemoryGraphData["entities"][number]> = [];
   for (const e of rows(p.entities)) {
      const id = itemId(e.item_id);
      if (!id) continue;
      const count = e.fact_count;
      entities.push({
         id,
         ...(e.self === true ? { self: true } : {}),
         factCount: typeof count === "number" && count > 0 ? Math.floor(count) : 0,
         factIds: Array.isArray(e.fact_ids)
            ? e.fact_ids.map(itemId).filter((f): f is string => f !== null)
            : []
      });
   }
   const withConversation = (
      r: Record<string, unknown>
   ): { id: string; conversationId?: number } | null => {
      const id = itemId(r.item_id);
      if (!id) return null;
      const c = conversationId(r.conversation_id);
      return c === undefined ? { id } : { id, conversationId: c };
   };
   const facts = rows(p.facts)
      .map(withConversation)
      .filter((f) => f !== null);
   const summaries = rows(p.summaries)
      .map(withConversation)
      .filter((s) => s !== null);
   const relations: Array<MemoryGraphData["relations"][number]> = [];
   for (const r of rows(p.relations)) {
      const id = itemId(r.item_id);
      const a = itemId(r.a);
      const b = itemId(r.b);
      if (!id || !a || !b) continue;
      const factId = itemId(r.fact_id);
      const c = conversationId(r.conversation_id);
      relations.push({
         id,
         a,
         b,
         ...(factId ? { factId } : {}),
         ...(c !== undefined ? { conversationId: c } : {})
      });
   }
   const similar: Array<{ a: string; b: string }> = [];
   for (const s of rows(p.similar)) {
      const a = itemId(s.a);
      const b = itemId(s.b);
      if (a && b) similar.push({ a, b });
   }
   return { entities, facts, relations, summaries, similar };
}

/* A context_injection's items, as recall: every item with an id (calendar and document ones go
   to the ID ring only; the reactor sorts that out). An external row (no id) can't be shown. */
export function parseRecall(items: unknown): RecallItem[] {
   const out: RecallItem[] = [];
   for (const it of rows(items)) {
      const id = itemId(it.item_id);
      if (!id) continue;
      const score = typeof it.score === "number" && Number.isFinite(it.score) ? it.score : 0;
      const entity = itemId(it.entity_id);
      const state = typeof it.state === "string" && it.state !== "" ? it.state : undefined;
      out.push({
         itemId: id,
         score,
         ...(entity ? { entityId: entity } : {}),
         ...(state ? { state } : {})
      });
   }
   return out;
}

/* DAWN's context_items (every memory the conversation's context holds), or undefined when the
   field is absent (an older DAWN, or a set it couldn't read: keep what's known). */
export function parseContextItems(v: unknown): string[] | undefined {
   if (!Array.isArray(v)) return undefined;
   return v.map(itemId).filter((id): id is string => id !== null);
}

/* The memories a memory_batch push says were just learned: only a batch DAWN just recorded
   (`change: "recorded"`; its re-pushes after an undo, a keep or a forget aren't learning), and of
   it only the facts it added and applied. */
export function parseLearned(p: Record<string, unknown>): LearnedItem[] {
   if (p.change !== "recorded") return [];
   const out: LearnedItem[] = [];
   for (const op of rows(p.ops)) {
      if (op.op !== "added" || (op.status ?? "applied") !== "applied") continue;
      const fact = op.fact_id;
      if (typeof fact !== "number" || !Number.isInteger(fact) || fact <= 0) continue;
      const subject = op.subject_entity_id;
      out.push(
         typeof subject === "number" && Number.isInteger(subject) && subject > 0
            ? { itemId: `fact:${fact}`, entityId: `entity:${subject}` }
            : { itemId: `fact:${fact}` }
      );
   }
   return out;
}
