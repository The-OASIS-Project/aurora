import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryGraphFeed } from "./memory-graph-feed.ts";

function setup(flag = true) {
   const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
   const reactor = { setMemoryGraph: vi.fn(), noteLearned: vi.fn() };
   const feed = new MemoryGraphFeed(
      (msg) => {
         sent.push(msg as (typeof sent)[number]);
         return true;
      },
      (f) => flag && f === "memory_graph",
      () => ({ reactor }) as never
   );
   const lastReq = (): string => String(sent[sent.length - 1].payload.req);
   const reply = (version: string, extra: Record<string, unknown> = {}): void =>
      feed.onFrame("get_memory_graph_response", {
         success: true,
         req: lastReq(),
         version,
         entities: [],
         ...extra
      });
   return { sent, reactor, feed, lastReq, reply };
}

describe("the memory graph feed", () => {
   beforeEach(() => vi.useFakeTimers());
   afterEach(() => vi.useRealTimers());

   it("reads the whole graph on connect, and draws it", () => {
      const t = setup();
      t.feed.configured();
      expect(t.sent).toHaveLength(1);
      expect(t.sent[0].type).toBe("get_memory_graph");
      expect(t.sent[0].payload).toMatchObject({ limit: 10000, facts_per_entity: 0 });
      t.reply("v1");
      expect(t.reactor.setMemoryGraph).toHaveBeenCalledTimes(1);
   });

   it("asks nothing of a DAWN without the graph, and says there's none", () => {
      const t = setup(false);
      t.feed.configured();
      expect(t.sent).toHaveLength(0);
      expect(t.reactor.setMemoryGraph).toHaveBeenCalledWith(null);
   });

   it("reads again only for a version it doesn't hold", () => {
      const t = setup();
      t.feed.configured();
      t.reply("v1");
      t.feed.onFrame("memory_graph_changed", { version: "v1" });
      expect(t.sent).toHaveLength(1);
      t.feed.onFrame("memory_graph_changed", { version: "v2" });
      expect(t.sent).toHaveLength(2);
   });

   it("reads once more when a push lands during a read", () => {
      const t = setup();
      t.feed.configured();
      t.feed.onFrame("memory_graph_changed", { version: "v2" });
      t.feed.onFrame("memory_graph_changed", { version: "v3" });
      expect(t.sent).toHaveLength(1); // one read at a time
      t.reply("v2");
      expect(t.sent).toHaveLength(2);
      t.reply("v3");
      expect(t.sent).toHaveLength(2);
      expect(t.reactor.setMemoryGraph).toHaveBeenCalledTimes(2);
   });

   it("ignores a reply that isn't the read in flight", () => {
      const t = setup();
      t.feed.configured();
      t.feed.onFrame("get_memory_graph_response", { success: true, req: "other", version: "v9" });
      expect(t.reactor.setMemoryGraph).not.toHaveBeenCalled();
   });

   it("lets a remembered fact fly in, then reads the graph that holds it", () => {
      const t = setup();
      t.feed.configured();
      t.reply("v1");
      t.feed.onFrame("memory_learned", { item_ids: ["fact:9201"], version: "v2" });
      expect(t.reactor.noteLearned).toHaveBeenCalledWith([{ itemId: "fact:9201" }]);
      expect(t.sent).toHaveLength(2);
   });

   it("lets a recorded batch's new facts fly in", () => {
      const t = setup();
      t.feed.onFrame("memory_batch", {
         change: "recorded",
         ops: [{ op: "added", status: "applied", fact_id: 7, subject_entity_id: 3 }]
      });
      expect(t.reactor.noteLearned).toHaveBeenCalledWith([
         { itemId: "fact:7", entityId: "entity:3" }
      ]);
   });

   it("clears the graph when memory is off, and asks again later when DAWN is busy", () => {
      const t = setup();
      t.feed.configured();
      t.feed.onFrame("get_memory_graph_response", {
         success: false,
         req: t.lastReq(),
         error_code: "BUSY"
      });
      expect(t.sent).toHaveLength(1);
      vi.advanceTimersByTime(5000);
      expect(t.sent).toHaveLength(2);
      t.feed.onFrame("get_memory_graph_response", {
         success: false,
         req: t.lastReq(),
         error_code: "MEMORY_DISABLED"
      });
      expect(t.reactor.setMemoryGraph).toHaveBeenCalledWith(null);
   });

   it("takes a refusal naming its read as the answer", () => {
      const t = setup();
      t.feed.configured();
      expect(t.feed.settleRefusal({ req: t.lastReq() })).toBe(true);
      t.feed.onFrame("memory_graph_changed", { version: "v2" });
      expect(t.sent).toHaveLength(2); // nothing in flight any more
   });
});

describe("the memory graph feed across a reconnect", () => {
   beforeEach(() => vi.useFakeTimers());
   afterEach(() => vi.useRealTimers());

   it("reads once after reconnecting, whatever was pushed before", () => {
      const t = setup();
      t.feed.configured();
      t.reply("v1");
      t.feed.onFrame("memory_graph_changed", { version: "v2" });
      t.reply("v2");
      t.feed.linkDown();
      t.feed.configured();
      t.reply("v3"); // DAWN restarted: a version never pushed
      expect(t.sent).toHaveLength(3);
   });

   it("doesn't read again for a push the read already holds", () => {
      const t = setup();
      t.feed.configured();
      t.feed.onFrame("memory_graph_changed", { version: "v2" });
      t.reply("v2");
      expect(t.sent).toHaveLength(1);
   });
});
