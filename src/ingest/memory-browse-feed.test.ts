import { describe, expect, it } from "vitest";
import { MemoryBrowseFeed } from "./memory-browse-feed.ts";
import type { MemoryBrowseSink } from "./memory-browse.ts";

/* The memory browser's reads: each reply settles the request it answers, by `req` with
   request_refs, else the oldest of its type; a refusal naming one is its answer. */

function setup(refs = true) {
   const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
   const got: string[] = [];
   const sink: MemoryBrowseSink = {
      setBrowsable: (on) => void got.push(`browsable:${on}`),
      stats: (id, s) => void got.push(`stats:${id}:${s?.facts ?? "none"}`),
      page: (id, kind, p) =>
         void got.push(
            `page:${id}:${kind}:${p.items.length}:${p.taken}:${p.hasMore}:${p.error ?? ""}`
         ),
      searched: (id, r) => void got.push(`search:${id}:${r.facts.length}:${r.truncated.facts}`),
      source: (id, s) => void got.push(`source:${id}:${s.messages.length}:${s.reason ?? ""}`),
      changed: () => void got.push("changed"),
      linkDown: () => void got.push("down")
   };
   const feed = new MemoryBrowseFeed(
      (m) => (sent.push(m as (typeof sent)[number]), true),
      (f) => refs && f === "request_refs",
      () => sink
   );
   return { feed, sent, got };
}

describe("memory browser reads", () => {
   it("sends a page with its sort, and settles it by req", () => {
      const { feed, sent, got } = setup();
      const a = feed.list("facts", 0, "created_desc");
      const b = feed.list("facts", 0, "confidence");
      expect(sent[0]).toEqual({
         type: "list_memory_facts",
         payload: { limit: 20, offset: 0, sort: "created_desc", req: `mb-${a}` }
      });
      /* The newer one answered first: each goes to its own request. */
      feed.onFrame("list_memory_facts_response", {
         req: `mb-${b}`,
         success: true,
         facts: [{ id: 1, fact_text: "x", confidence: 0.5 }],
         count: 1,
         has_more: false
      });
      feed.onFrame("list_memory_facts_response", {
         req: `mb-${a}`,
         success: true,
         facts: [],
         count: 0
      });
      expect(got).toEqual([`page:${b}:facts:1:1:false:`, `page:${a}:facts:0:0:false:`]);
   });

   it("without request_refs, the oldest of its type", () => {
      const { feed, got } = setup(false);
      const a = feed.list("entities", 0);
      feed.stats();
      feed.onFrame("list_memory_entities_response", {
         success: true,
         entities: [{ id: 4, canonical_name: "Acme", relations: [] }],
         count: 3, // alias rows counted: the offset moves by count
         has_more: true
      });
      expect(got).toEqual([`page:${a}:entities:1:3:true:`]);
      expect(feed.onFrame("list_memory_entities_response", {})).toBe(false); // nothing owed
   });

   it("a refusal naming the request answers it; a search's truncation comes through", () => {
      const { feed, got } = setup();
      const s = feed.search("trip");
      const f = feed.factSource(3);
      expect(feed.settleRefusal({ req: `mb-${f}`, severity: "error", message: "Busy" })).toBe(true);
      feed.onFrame("search_memory_response", {
         req: `mb-${s}`,
         success: true,
         facts: [{ id: 1, fact_text: "a trip", confidence: 1 }],
         truncated: { facts: true }
      });
      expect(got).toEqual([`source:${f}:0:error`, `search:${s}:1:true`]);
   });

   it("a dropped link forgets what's owed", () => {
      const { feed, got } = setup();
      const a = feed.stats();
      feed.linkDown();
      feed.onFrame("get_memory_stats_response", { req: `mb-${a}`, success: true, fact_count: 3 });
      expect(got).toEqual(["down"]);
   });
});

it("an entity shows its display name, not DAWN's matching key", async () => {
   const { parseEntity } = await import("./memory-browse.ts");
   expect(parseEntity({ id: 1, name: "Robin Avery", canonical_name: "robin avery" })?.name).toBe(
      "Robin Avery"
   );
   expect(parseEntity({ id: 2, canonical_name: "acme" })?.name).toBe("acme");
});
