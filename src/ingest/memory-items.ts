/* The memory core's explore panel asks DAWN what its memories say (get_memory_items, DAWN's
   `memory_items` flag): names, fact and summary text, relation predicates. One request per panel,
   for the ids not already known, matched by `req`; answers are kept by id until the graph changes
   (the feed calls reset with each new version). Only reads: nothing here changes memory. */

import { parseMemoryItem, type MemoryItem } from "./memory-graph-wire.ts";

const MAX_IDS = 50; // DAWN's limit per request
const TIMEOUT_MS = 15000;

type Items = ReadonlyMap<string, MemoryItem>;

interface Pending {
   ids: readonly string[]; // what the caller wants back
   asked: readonly string[]; // what this request asked DAWN for
   resolve: (items: Items) => void;
   timer: ReturnType<typeof setTimeout>;
}

export class MemoryItems {
   /* By id: what DAWN said, or null when a successful answer left it out (gone, or not live). */
   private known = new Map<string, MemoryItem | null>();
   private readonly pending = new Map<string, Pending>(); // by req
   private seq = 0;

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly hasFeature: (flag: string) => boolean
   ) {}

   /* What DAWN says about `ids` (the first first: at most 50 are asked for). Resolves with what is
      known on a refusal, a timeout, a lost link or a new graph, and at once on a DAWN without it. */
   get(ids: readonly string[]): Promise<Items> {
      const wanted = [...new Set(ids)].slice(0, MAX_IDS);
      const ask = wanted.filter((id) => !this.known.has(id));
      if (ask.length === 0 || !this.hasFeature("memory_items"))
         return Promise.resolve(this.of(wanted));
      return new Promise((resolve) => {
         const req = `items-${++this.seq}`;
         if (!this.send({ type: "get_memory_items", payload: { item_ids: ask, req } })) {
            resolve(this.of(wanted));
            return;
         }
         const timer = setTimeout(() => this.settle(req), TIMEOUT_MS);
         this.pending.set(req, { ids: wanted, asked: ask, resolve, timer });
      });
   }

   onResponse(p: Record<string, unknown>): void {
      const req = typeof p.req === "string" ? p.req : "";
      const asked = this.pending.get(req);
      if (!asked) return; // not ours, or settled already
      if (p.success === true) {
         const items = new Map<string, MemoryItem>();
         for (const r of Array.isArray(p.items) ? p.items : []) {
            const item = parseMemoryItem(r);
            if (item) items.set(item.itemId, item);
         }
         /* Only a successful answer says an id is missing (and then until the graph changes). */
         for (const id of asked.asked) this.known.set(id, items.get(id) ?? null);
      }
      this.settle(req);
   }

   /* An `error` frame naming our request (request_refs): it's settled with what is known. */
   settleRefusal(p: Record<string, unknown>): boolean {
      const req = typeof p.req === "string" ? p.req : "";
      if (!this.pending.has(req)) return false;
      this.settle(req);
      return true;
   }

   /* The socket closed: what's in flight won't be answered (what's known stays valid). */
   linkDown(): void {
      for (const req of [...this.pending.keys()]) this.settle(req);
   }

   /* A new graph: what's known may have changed. */
   reset(): void {
      this.linkDown();
      this.known = new Map();
   }

   private settle(req: string): void {
      const p = this.pending.get(req);
      if (!p) return;
      this.pending.delete(req);
      clearTimeout(p.timer);
      p.resolve(this.of(p.ids));
   }

   private of(ids: readonly string[]): Items {
      const out = new Map<string, MemoryItem>();
      for (const id of ids) {
         const item = this.known.get(id);
         if (item) out.set(id, item);
      }
      return out;
   }
}
