import { describe, expect, it } from "vitest";
import { IdRing, SLOTS, SlotKind, ringLabel } from "./id-ring.ts";
import { hashRandom } from "./memory-graph.ts";

/* The memory-ID ring: real ids, as DAWN touches them. */

const slotsOf = (r: IdRing, kind: number): string[] =>
   [...r.label.keys()].filter((s) => r.kind[s] === kind).map((s) => r.label[s]);
const tick = (r: IdRing, secs: number): void => {
   for (let i = 0; i < secs * 60; i++) r.tick(1 / 60);
};

describe("ring labels", () => {
   it("shows each kind's letter and the full number", () => {
      expect(ringLabel("fact:12842")).toBe("F·12842");
      expect(ringLabel("entity:4")).toBe("E·4");
      expect(ringLabel("summary:31")).toBe("S·31");
      expect(ringLabel("relation:77")).toBe("R·77");
      expect(ringLabel("calendar_occ:5")).toBe("C·5");
      expect(ringLabel("document_chunk:9")).toBe("D·9");
      expect(ringLabel("newkind:3")).toBe("N·3");
   });

   it("shows nothing for external content, and keeps the end of an id too long for a slot", () => {
      expect(ringLabel("")).toBe("");
      expect(ringLabel("fact:123456789012")).toBe("…456789012");
   });
});

describe("the ring", () => {
   it("starts empty and streams only ids touched this session", () => {
      const r = new IdRing(hashRandom("a"));
      tick(r, 5);
      expect(r.label.every((l) => l === "")).toBe(true);
      r.fillRecall(["fact:1"]);
      r.endTurn();
      tick(r, 30);
      const shown = new Set(r.label.filter((l) => l !== ""));
      expect([...shown]).toEqual(["F·1"]);
   });

   it("fills with a recall strongest first, at most 24, and cited ones stay gold until the next turn", () => {
      const r = new IdRing(hashRandom("b"));
      const ids = Array.from({ length: 30 }, (_, i) => `fact:${i + 1}`);
      r.fillRecall(ids);
      expect(slotsOf(r, SlotKind.Recall).length).toBe(24);
      expect(slotsOf(r, SlotKind.Recall)).toContain("F·1");
      expect(slotsOf(r, SlotKind.Recall)).not.toContain("F·25");
      r.markCited(["fact:2", "fact:3"]);
      expect(slotsOf(r, SlotKind.Cited).sort()).toEqual(["F·2", "F·3"]);
      r.endTurn();
      tick(r, 10);
      expect(slotsOf(r, SlotKind.Cited).sort()).toEqual(["F·2", "F·3"]); // held
      expect(slotsOf(r, SlotKind.Recall)).toEqual([]); // faded back to the rest stream
      r.startTurn();
      expect(slotsOf(r, SlotKind.Cited)).toEqual([]);
   });

   it("keeps recall entries lit through the turn, then fades them over about 3 s", () => {
      const r = new IdRing(hashRandom("c"));
      r.fillRecall(["fact:1"]);
      const s = r.label.indexOf("F·1");
      tick(r, 5);
      expect(r.recallOn(s)).toBe(1);
      r.endTurn();
      tick(r, 1);
      expect(r.recallOn(s)).toBeCloseTo(0.7, 1);
   });

   it("lands a learned id gold at the slot nearest where it entered, then settles it", () => {
      const r = new IdRing(hashRandom("d"));
      const quarter = Math.PI / 2;
      r.landNew("fact:9", quarter, 0);
      expect(r.label[SLOTS / 4]).toBe("F·9");
      expect(r.kind[SLOTS / 4]).toBe(SlotKind.New);
      r.landNew("fact:10", quarter, quarter); // the ring has turned a quarter: slot 0
      expect(r.label[0]).toBe("F·10");
      tick(r, 4.1);
      expect(slotsOf(r, SlotKind.New)).toEqual([]);
   });
});
