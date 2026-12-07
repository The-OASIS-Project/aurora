import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryItems } from "./memory-items.ts";

type Sent = { type: string; payload: { item_ids: string[]; req: string } };

function setup(flag = true): { items: MemoryItems; sent: Sent[] } {
   const sent: Sent[] = [];
   const items = new MemoryItems(
      (msg) => {
         sent.push(msg as Sent);
         return true;
      },
      (f) => flag && f === "memory_items"
   );
   return { items, sent };
}

const fact = (id: string, text: string): object => ({ item_id: id, kind: "fact", fact_text: text });

describe("asking DAWN what memories say", () => {
   beforeEach(() => {
      vi.useFakeTimers();
   });
   afterEach(() => {
      vi.useRealTimers();
   });

   it("asks once for what it doesn't know, matched by req and indexed by id", async () => {
      const { items, sent } = setup();
      const first = items.get(["fact:1", "fact:2", "fact:3"]);
      expect(sent).toHaveLength(1);
      const { req } = sent[0].payload;
      /* Out of order, one left out, plus someone else's reply. */
      items.onResponse({ success: true, req: "other", items: [fact("fact:1", "wrong")] });
      items.onResponse({
         success: true,
         req,
         items: [fact("fact:3", "three"), fact("fact:1", "one")]
      });
      const got = await first;
      expect(got.get("fact:1")).toMatchObject({ text: "one" });
      expect(got.get("fact:3")).toMatchObject({ text: "three" });
      expect(got.has("fact:2")).toBe(false);
      /* All three are known now (fact:2 as missing): no second request. */
      const again = await items.get(["fact:3", "fact:2"]);
      expect(sent).toHaveLength(1);
      expect(again.get("fact:3")).toMatchObject({ text: "three" });
   });

   it("asks only once for an id already asked for, and both callers get it", async () => {
      const { items, sent } = setup();
      const panel = items.get(["summary:1", "summary:2"]);
      const labels = items.get(["summary:2", "summary:3"]); // same frame, overlapping
      expect(sent.map((s) => s.payload.item_ids)).toEqual([
         ["summary:1", "summary:2"],
         ["summary:3"]
      ]);
      const sum = (id: string): object => ({ item_id: id, kind: "summary", summary: id });
      let labelsDone = false;
      void labels.then(() => (labelsDone = true));
      /* Its own request answered, the labels still wait for summary:2's (the panel's). */
      items.onResponse({ success: true, req: sent[1].payload.req, items: [sum("summary:3")] });
      await Promise.resolve();
      await Promise.resolve();
      expect(labelsDone).toBe(false);
      items.onResponse({
         success: true,
         req: sent[0].payload.req,
         items: [sum("summary:1"), sum("summary:2")]
      });
      expect([...(await panel).keys()]).toEqual(["summary:1", "summary:2"]);
      expect([...(await labels).keys()]).toEqual(["summary:2", "summary:3"]);
   });

   it("asks for at most 50, the first first", () => {
      const { items, sent } = setup();
      void items.get(Array.from({ length: 60 }, (_, i) => `fact:${i + 1}`));
      expect(sent[0].payload.item_ids).toHaveLength(50);
      expect(sent[0].payload.item_ids[0]).toBe("fact:1");
   });

   it("caches nothing from a refusal, a failure or a timeout", async () => {
      const { items, sent } = setup();
      const refused = items.get(["fact:1"]);
      expect(items.settleRefusal({ req: sent[0].payload.req, code: "SERVICE_UNAVAILABLE" })).toBe(
         true
      );
      expect((await refused).size).toBe(0);

      const failed = items.get(["fact:1"]);
      items.onResponse({ success: false, req: sent[1].payload.req, error_code: "FAILED" });
      expect((await failed).size).toBe(0);

      const late = items.get(["fact:1"]);
      vi.advanceTimersByTime(15000);
      expect((await late).size).toBe(0);
      /* None of them marked it missing: it's asked for again. */
      void items.get(["fact:1"]);
      expect(sent).toHaveLength(4);
   });

   it("settles what's in flight on a lost link or a new graph, and forgets on a new graph", async () => {
      const { items, sent } = setup();
      const lost = items.get(["fact:1"]);
      items.linkDown();
      expect((await lost).size).toBe(0);

      const known = items.get(["fact:2"]);
      items.onResponse({ success: true, req: sent[1].payload.req, items: [fact("fact:2", "two")] });
      await known;
      items.linkDown(); // a reconnect: what's known stays
      expect((await items.get(["fact:2"])).get("fact:2")).toMatchObject({ text: "two" });

      const pending = items.get(["fact:3"]);
      items.reset();
      expect((await pending).size).toBe(0);
      /* Its late answer is dropped, and fact:2 is asked for again. */
      items.onResponse({ success: true, req: sent[2].payload.req, items: [fact("fact:3", "x")] });
      void items.get(["fact:2", "fact:3"]);
      expect(sent[3].payload.item_ids).toEqual(["fact:2", "fact:3"]);
   });

   it("asks nothing of a DAWN without memory_items", async () => {
      const { items, sent } = setup(false);
      expect((await items.get(["fact:1"])).size).toBe(0);
      expect(sent).toHaveLength(0);
   });
});
