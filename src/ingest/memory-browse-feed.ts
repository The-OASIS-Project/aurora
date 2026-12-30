/* The memory browser's reads: their requests, and the replies and refusals that settle them.
   A reply names its request with `req` (request_refs); on an older DAWN it's the oldest of its
   type still owed, as DAWN answers these in order. Each request gets an id the panel keeps, so a
   reply to one it has moved on from (a sort flipped, the search edited) changes nothing. */

import {
   parsePage,
   parseSearch,
   parseSource,
   parseStats,
   type MemoryBrowseSink,
   type MemoryKind
} from "./memory-browse.ts";

/* A page (DAWN allows 1 to 50). */
const PAGE = 20;

const LIST_TYPES: Record<MemoryKind, string> = {
   facts: "list_memory_facts",
   preferences: "list_memory_preferences",
   summaries: "list_memory_summaries",
   entities: "list_memory_entities"
};

interface Owed {
   id: number;
   reply: string; // the response type that settles it
   req: string; // "" without request_refs
   kind?: MemoryKind;
}

export class MemoryBrowseFeed {
   private owed: Owed[] = [];
   private seq = 0;

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly hasFeature: (flag: string) => boolean,
      private readonly sink: () => MemoryBrowseSink
   ) {}

   /* The config frame: signed in, so the browser is offered. */
   configured(): void {
      this.sink().setBrowsable(true);
   }

   linkDown(): void {
      this.owed = [];
      this.sink().linkDown();
   }

   /* Memory changed (a push): what the panel shows may be stale. */
   changed(): void {
      this.sink().changed();
   }

   stats(): number {
      return this.ask("get_memory_stats", {});
   }

   list(kind: MemoryKind, offset: number, sort?: string): number {
      const payload: Record<string, unknown> = { limit: PAGE, offset };
      if (sort) payload.sort = sort;
      return this.ask(LIST_TYPES[kind], payload, kind);
   }

   search(query: string): number {
      return this.ask("search_memory", { query });
   }

   factSource(factId: number): number {
      return factId > 0 ? this.ask("get_memory_fact_source", { fact_id: factId }) : 0;
   }

   /* A reply. True when it was one of these. */
   onFrame(type: string, p: Record<string, unknown>): boolean {
      const at = this.owed.findIndex((o) =>
         typeof p.req === "string" && p.req ? o.req === p.req : o.reply === type && !o.req
      );
      if (at < 0 || this.owed[at].reply !== type) return false;
      const [o] = this.owed.splice(at, 1);
      this.settle(o, p);
      return true;
   }

   /* An error naming one of these requests (DAWN refused it): its only answer. */
   settleRefusal(p: Record<string, unknown>): boolean {
      if (typeof p.req !== "string" || !p.req || p.severity === "info") return false;
      const at = this.owed.findIndex((o) => o.req === p.req);
      if (at < 0) return false;
      const [o] = this.owed.splice(at, 1);
      const error =
         typeof p.message === "string" && p.message ? p.message : "Couldn't read your memory.";
      this.settle(o, { success: false, error, reason: "error" });
      return true;
   }

   private settle(o: Owed, p: Record<string, unknown>): void {
      const sink = this.sink();
      if (o.kind) sink.page(o.id, o.kind, parsePage(o.kind, p));
      else if (o.reply === "get_memory_stats_response") sink.stats(o.id, parseStats(p));
      else if (o.reply === "search_memory_response") sink.searched(o.id, parseSearch(p));
      else sink.source(o.id, parseSource(p));
   }

   /* The request's id, or 0 when nothing was sent (not connected). */
   private ask(type: string, payload: Record<string, unknown>, kind?: MemoryKind): number {
      const id = ++this.seq;
      const req = this.hasFeature("request_refs") ? `mb-${id}` : "";
      if (!this.send({ type, payload: req ? { ...payload, req } : payload })) return 0;
      this.owed.push({ id, reply: `${type}_response`, req, ...(kind ? { kind } : {}) });
      return id;
   }
}
