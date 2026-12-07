/* The wire side of the reactor's memory core (DAWN's `memory_graph` flag): the graph a
   get_memory_graph_response carries, the items a context_injection recalled, and the memories a
   recorded memory_batch added. Ids stay DAWN's own `<prefix>:<id>` strings. Anything malformed is
   left out rather than guessed at. */

import type { MemoryGraphData } from "../anchor/memory-graph.ts";
import type { LearnedItem, RecallItem } from "../anchor/memory-core.ts";

const ITEM_ID = /^[a-z_]+:\d+$/;

function itemIdOf(v: unknown): string | null {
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
      const id = itemIdOf(e.item_id);
      if (!id) continue;
      const count = e.fact_count;
      const name = typeof e.name === "string" ? e.name.trim() : "";
      entities.push({
         id,
         ...(e.self === true ? { self: true } : {}),
         ...(name ? { name } : {}),
         factCount: typeof count === "number" && count > 0 ? Math.floor(count) : 0,
         factIds: Array.isArray(e.fact_ids)
            ? e.fact_ids.map(itemIdOf).filter((f): f is string => f !== null)
            : []
      });
   }
   const withConversation = (
      r: Record<string, unknown>
   ): { id: string; conversationId?: number } | null => {
      const id = itemIdOf(r.item_id);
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
      const id = itemIdOf(r.item_id);
      const a = itemIdOf(r.a);
      const b = itemIdOf(r.b);
      if (!id || !a || !b) continue;
      const factId = itemIdOf(r.fact_id);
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
      const a = itemIdOf(s.a);
      const b = itemIdOf(s.b);
      if (a && b) similar.push({ a, b });
   }
   return { entities, facts, relations, summaries, similar };
}

/* A context_injection's items, as recall: every item with an id (calendar and document ones go
   to the ID ring only; the reactor sorts that out). An external row (no id) can't be shown. */
export function parseRecall(items: unknown): RecallItem[] {
   const out: RecallItem[] = [];
   for (const it of rows(items)) {
      const id = itemIdOf(it.item_id);
      if (!id) continue;
      const score = typeof it.score === "number" && Number.isFinite(it.score) ? it.score : 0;
      const entity = itemIdOf(it.entity_id);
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
   return v.map(itemIdOf).filter((id): id is string => id !== null);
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

/* What get_memory_items (DAWN's `memory_items` flag) tells about one memory, as much of it as
   the explore panel shows. Times are epoch seconds; every string is DAWN's (memory text can carry
   an outsider's words, so the view binds it as text). */
export type MemoryItem =
   | {
        kind: "entity";
        itemId: string;
        name: string;
        entityType?: string;
        mentions?: number;
        firstSeen?: number;
        lastSeen?: number;
     }
   | {
        kind: "fact";
        itemId: string;
        text: string;
        learned?: string; // told / inferred / imported / noted
        createdAt?: number;
     }
   | {
        kind: "summary";
        itemId: string;
        text: string;
        topics?: string;
        createdAt?: number;
        messages?: number;
     }
   | { kind: "relation"; itemId: string; relation: string; a: string; b: string };

function text(v: unknown): string | undefined {
   return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

function count(v: unknown): number | undefined {
   return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined;
}

/* A time DAWN sent, when it's a finite positive number (as the Context panel takes them). */
function time(v: unknown): number | undefined {
   return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}

/* One of a get_memory_items_response's items, or null when it's malformed. */
export function parseMemoryItem(r: unknown): MemoryItem | null {
   if (!r || typeof r !== "object") return null;
   const o = r as Record<string, unknown>;
   const itemId = itemIdOf(o.item_id);
   if (!itemId) return null;
   const opt = <K extends string, V>(k: K, v: V | undefined): { [P in K]?: V } =>
      (v === undefined ? {} : { [k]: v }) as { [P in K]?: V };
   switch (o.kind) {
      case "entity": {
         const name = text(o.name);
         if (!name) return null;
         return {
            kind: "entity",
            itemId,
            name: name.trim(),
            ...opt("entityType", text(o.entity_type)),
            ...opt("mentions", count(o.mention_count)),
            ...opt("firstSeen", time(o.first_seen)),
            ...opt("lastSeen", time(o.last_seen))
         };
      }
      case "fact": {
         const t = text(o.fact_text);
         if (!t) return null;
         return {
            kind: "fact",
            itemId,
            text: t,
            ...opt("learned", text(o.learned)),
            ...opt("createdAt", time(o.created_at))
         };
      }
      case "summary": {
         const t = text(o.summary);
         if (!t) return null;
         return {
            kind: "summary",
            itemId,
            text: t,
            ...opt("topics", text(o.topics)),
            ...opt("createdAt", time(o.created_at)),
            ...opt("messages", count(o.message_count))
         };
      }
      case "relation": {
         const relation = text(o.relation);
         const a = itemIdOf(o.a);
         const b = itemIdOf(o.b);
         return relation && a && b ? { kind: "relation", itemId, relation, a, b } : null;
      }
      default:
         return null;
   }
}
