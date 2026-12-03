import { describe, expect, it } from "vitest";
import { IdRing, SLOTS, SlotKind, newestIds, ringLabel } from "./id-ring.ts";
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

describe("the ring at rest, before anything is touched", () => {
   it("shows the graph's newest memories, mixed across kinds", () => {
      const ids = [
         ...Array.from({ length: 50 }, (_, i) => `fact:${i + 1}`),
         ...Array.from({ length: 10 }, (_, i) => `entity:${i + 1}`),
         ...Array.from({ length: 10 }, (_, i) => `summary:${i + 1}`)
      ];
      const newest = newestIds(ids, 6);
      expect(newest).toEqual([
         "fact:50",
         "entity:10",
         "summary:10",
         "fact:49",
         "entity:9",
         "summary:9"
      ]);
      const r = new IdRing(hashRandom("seed"));
      r.seed(newestIds(ids));
      expect(r.label.filter(Boolean).length).toBe(SLOTS); // labelled at once, no recall needed
   });

   it("lets touched ids take the seeds' place", () => {
      const r = new IdRing(hashRandom("take-over"));
      r.seed(Array.from({ length: 64 }, (_, i) => `fact:${1000 - i}`));
      r.fillRecall(Array.from({ length: 64 }, (_, i) => `summary:${i + 1}`));
      r.endTurn();
      for (let i = 0; i < 2000; i++) r.tick(0.5);
      const shown = r.label.filter(Boolean);
      expect(shown.every((l) => l.startsWith("S·"))).toBe(true); // the seeds have all given way
   });
});

describe("no id twice on the ring", () => {
   const twice = (r: IdRing): string[] => {
      const shown = r.label.filter(Boolean);
      return shown.filter((l, i) => shown.indexOf(l) !== i);
   };

   it("with more ids than slots, a few hundred rest swaps never show one twice", () => {
      const r = new IdRing(hashRandom("many"));
      r.seed(Array.from({ length: 50 }, (_, i) => `fact:${i + 1}`));
      for (let i = 0; i < 400; i++) {
         r.tick(0.5);
         expect(twice(r)).toEqual([]);
      }
   });

   it("with fewer ids than slots, none twice, and the spare slots stay as they were", () => {
      const r = new IdRing(hashRandom("few"));
      r.seed(Array.from({ length: 10 }, (_, i) => `fact:${i + 1}`));
      const empty = [...r.label.keys()].filter((s) => r.label[s] === "");
      expect(empty.length).toBe(SLOTS - 10);
      for (let i = 0; i < 400; i++) r.tick(0.5);
      expect(twice(r)).toEqual([]);
      for (const s of empty) expect(r.label[s]).toBe("");
   });

   it("a recall doesn't leave an id it shows on an idle slot too", () => {
      const r = new IdRing(hashRandom("recall"));
      r.seed(Array.from({ length: 50 }, (_, i) => `fact:${i + 1}`));
      r.fillRecall(Array.from({ length: 10 }, (_, i) => `fact:${i + 1}`));
      expect(twice(r)).toEqual([]);
   });
});

describe("the ring after the graph is read again", () => {
   it("lets go of seeds the new graph no longer has, keeping touched ids", () => {
      const r = new IdRing(hashRandom("reseed"));
      r.seed(Array.from({ length: 20 }, (_, i) => `fact:${i + 1}`));
      r.landNew("fact:500", 0, 0); // touched this session
      r.seed([]); // those memories are gone
      const shown = r.label.filter(Boolean);
      expect(shown).toEqual(["F·500"]);
   });
});

describe("a learned id recalled while it's still gold", () => {
   it("shows once", () => {
      const r = new IdRing(hashRandom("gold"));
      r.landNew("fact:900", 0, 0);
      r.startTurn();
      r.fillRecall(["fact:900", "fact:901"]);
      const shown = r.label.filter(Boolean);
      expect(shown.filter((l) => l === "F·900").length).toBe(1);
   });
});

describe("a slot a recall or a learned id freed", () => {
   it("is the next the rest stream fills", () => {
      const r = new IdRing(hashRandom("freed"));
      r.seed(Array.from({ length: 50 }, (_, i) => `fact:${i + 1}`));
      const shown = r.label.indexOf("F·1");
      r.landNew("fact:1", ((shown + 16) % SLOTS) * ((Math.PI * 2) / SLOTS), 0); // lands elsewhere
      expect(r.label[shown]).toBe("");
      r.tick(0.5);
      expect(r.label[shown]).not.toBe("");
   });
});
