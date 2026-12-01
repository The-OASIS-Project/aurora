import { describe, expect, it } from "vitest";
import { ContextGauge, SEGMENTS, SegmentKind } from "./context-gauge.ts";

/* The context window gauge: DAWN's reading, this turn's recalled memories and the reply, in
   order from 12 o'clock; only the track when there's no reading. */

const kinds = (g: ContextGauge): number[] => {
   const out = new Uint8Array(SEGMENTS);
   g.segments(out);
   return [...out];
};
const count = (k: number[], kind: number): number => k.filter((x) => x === kind).length;

describe("the context gauge", () => {
   it("shows only the track with no reading (0 of 0, or nothing yet)", () => {
      const g = new ContextGauge();
      expect(g.total()).toBeNull();
      expect(count(kinds(g), SegmentKind.Unused)).toBe(SEGMENTS);
      g.setReading(0, 0);
      expect(g.total()).toBeNull();
   });

   it("rises from rest, through recall, to the end of the reply", () => {
      const g = new ContextGauge();
      g.setReading(40_000, 200_000); // 20% at rest
      const rest = g.total()!;
      g.startTurn();
      g.setRecalled(12, 6_000); // DAWN's estimate: 3%
      const thinking = g.total()!;
      g.setReplyTokens(2_000);
      const early = g.total()!;
      g.setReplyTokens(8_000);
      const end = g.total()!;
      expect(rest).toBeCloseTo(0.2);
      expect(thinking).toBeCloseTo(0.23);
      expect(early).toBeGreaterThan(thinking);
      expect(end).toBeGreaterThan(early);
   });

   it("sizes the recall slice by item count when DAWN sends no estimate", () => {
      const g = new ContextGauge();
      g.setReading(20_000, 100_000);
      g.startTurn();
      g.setRecalled(10);
      expect(g.total()).toBeCloseTo(0.2 + 10 * 0.011);
   });

   it("draws conversation, recalled, cited and reply in order, cited inside the recall slice", () => {
      const g = new ContextGauge();
      g.setReading(30_000, 100_000);
      g.startTurn();
      g.setRecalled(0, 12_000);
      g.setCited(1, 4); // a quarter of the recall slice
      g.setReplyTokens(6_000);
      const k = kinds(g);
      const order = k.filter((x, i) => i === 0 || x !== k[i - 1]);
      expect(order).toEqual([
         SegmentKind.Conversation,
         SegmentKind.Recalled,
         SegmentKind.Cited,
         SegmentKind.Reply,
         SegmentKind.Unused
      ]);
      expect(Math.abs(count(k, SegmentKind.Cited) - SEGMENTS * 0.03)).toBeLessThanOrEqual(1);
   });

   it("carves the recall out of DAWN's reading, which counts the prompt, and adds the reply", () => {
      const g = new ContextGauge();
      g.setReading(30_000, 100_000);
      g.startTurn();
      g.setRecalled(0, 10_000);
      g.setReplyTokens(5_000);
      expect(g.total()).toBeCloseTo(0.45);
      g.setReading(41_000, 100_000); // DAWN reads the turn's prompt: conversation + recall
      expect(g.total()).toBeCloseTo(0.46); // + the reply generated after it
      const k = kinds(g);
      expect(count(k, SegmentKind.Conversation)).toBe(Math.round(SEGMENTS * 0.31));
      expect(count(k, SegmentKind.Reply)).toBe(Math.round(SEGMENTS * 0.05));
   });

   it("starts the next turn from the reading plus the last reply", () => {
      const g = new ContextGauge();
      g.setReading(40_000, 100_000);
      g.setReplyTokens(5_000);
      g.startTurn();
      expect(g.total()).toBeCloseTo(0.45);
      g.setRecalled(0, 2_000);
      expect(g.total()).toBeCloseTo(0.47);
   });

   it("settles on DAWN's reading once it comes, even below the turn's estimate", () => {
      const g = new ContextGauge();
      g.startTurn(); // a new chat: nothing read yet
      g.setRecalled(5);
      g.setReplyTokens(2_000);
      expect(g.total()).toBeNull();
      g.setReading(8_000, 200_000); // the turn's reading
      expect(g.total()).toBeCloseTo(0.05); // its prompt, and the 2,000-token reply after it
      /* A turn that compacted: the reading drops. */
      const h = new ContextGauge();
      h.setReading(160_000, 200_000);
      h.startTurn();
      h.setRecalled(0, 2_000);
      h.setReplyTokens(2_000);
      h.setReading(40_000, 200_000);
      expect(h.total()).toBeCloseTo(0.21);
   });

   it("never fills past the whole window", () => {
      const g = new ContextGauge();
      g.setReading(95_000, 100_000);
      g.startTurn();
      g.setRecalled(40);
      g.setReplyTokens(20_000);
      expect(g.total()).toBe(1);
      expect(count(kinds(g), SegmentKind.Unused)).toBe(0);
   });
});

describe("the reply counted in tokens", () => {
   it("is its share of the window, and nothing before the window's size is known", () => {
      const g = new ContextGauge();
      g.setReplyTokens(4_000);
      expect(g.total()).toBeNull(); // no reading: only the track
      g.setReading(40_000, 200_000);
      g.startTurn();
      expect(g.total()).toBeCloseTo(0.22); // that reply stays in context
      g.setReplyTokens(4_000);
      expect(g.total()).toBeCloseTo(0.24);
   });
});

describe("a model with another window size", () => {
   it("measures the turn's parts against the window as it is now", () => {
      const g = new ContextGauge();
      g.setReading(30_000, 100_000);
      g.startTurn();
      g.setRecalled(10, 10_000);
      g.setReplyTokens(5_000);
      g.setReading(60_000, 200_000); // a model with twice the window
      const k = kinds(g);
      expect(count(k, SegmentKind.Recalled)).toBe(6); // 5% of 120
      expect(count(k, SegmentKind.Reply)).toBe(3); // 2.5%
   });
});
