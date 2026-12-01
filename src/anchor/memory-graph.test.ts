import { describe, expect, it } from "vitest";
import { LinkKind, MemoryGraph, NodeKind, type MemoryGraphData } from "./memory-graph.ts";
import { REAL_SHAPE, scaledShape, standInGraphData } from "./graph-standin.ts";

/* The memory graph the reactor draws: every node linked, every link meaning something, and each
   memory keeping its place when the graph is read again. */

const radius = (g: MemoryGraph, i: number): number =>
   Math.hypot(g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]);
const linkedNodes = (g: MemoryGraph): Uint8Array => {
   const seen = new Uint8Array(g.count);
   for (let l = 0; l < g.linkA.length; l++) {
      seen[g.linkA[l]] = 1;
      seen[g.linkB[l]] = 1;
   }
   return seen;
};
const linksOf = (g: MemoryGraph, i: number, kind: number): number[] => {
   const out: number[] = [];
   for (let l = 0; l < g.linkA.length; l++) {
      if (g.linkKind[l] !== kind) continue;
      if (g.linkA[l] === i) out.push(g.linkB[l]);
      else if (g.linkB[l] === i) out.push(g.linkA[l]);
   }
   return out;
};

const small: MemoryGraphData = {
   entities: [
      { id: "entity:1", self: true, factCount: 3, factIds: ["fact:1", "fact:2", "fact:3"] },
      { id: "entity:2", factCount: 1, factIds: ["fact:4"] },
      { id: "entity:3", factCount: 0, factIds: [] }
   ],
   facts: [
      { id: "fact:1", conversationId: 7 },
      { id: "fact:2" },
      { id: "fact:3" },
      { id: "fact:4", conversationId: 7 },
      { id: "fact:9", conversationId: 7 }, // no entity, but its conversation has some
      { id: "fact:10" } // no entity and no conversation: only meaning can link it
   ],
   relations: [{ id: "relation:5", a: "entity:1", b: "entity:2", factId: "fact:2" }],
   summaries: [{ id: "summary:3", conversationId: 7 }],
   similar: [
      { a: "fact:10", b: "fact:3" },
      { a: "entity:3", b: "entity:2" },
      { a: "fact:1", b: "fact:4" } // both already linked: not drawn
   ]
};

describe("the memory graph", () => {
   it("leaves no memory unlinked, on a store shaped like a real one", () => {
      for (const shape of [REAL_SHAPE, scaledShape(40), scaledShape(300)]) {
         const g = new MemoryGraph(standInGraphData(shape));
         const linked = linkedNodes(g);
         const loose = [...linked.keys()].filter((i) => !linked[i]).map((i) => g.ids[i]);
         expect(loose).toEqual([]);
      }
   });

   it("holds every memory DAWN sent, and counts what it knows", () => {
      const g = new MemoryGraph(standInGraphData());
      const kinds = [0, 0, 0];
      for (let i = 0; i < g.count; i++) kinds[g.kind[i]]++;
      expect(kinds).toEqual([
         REAL_SHAPE.entities,
         REAL_SHAPE.selfFacts + REAL_SHAPE.otherFacts + REAL_SHAPE.orphanFacts,
         REAL_SHAPE.summaries
      ]);
      expect(g.knownCount).toBe(kinds[0] + kinds[1]);
   });

   it("puts the user at the center inside their facts, and other entities beyond them", () => {
      const g = new MemoryGraph(standInGraphData());
      expect(radius(g, g.selfNode)).toBe(0);
      for (let i = 0; i < g.count; i++) {
         expect(radius(g, i)).toBeLessThanOrEqual(1 + 1e-6); // inside the orbits
         if (g.entityOf[i] === g.selfNode) expect(radius(g, i)).toBeLessThanOrEqual(0.36 + 1e-6);
         if (g.kind[i] === NodeKind.Entity && i !== g.selfNode) {
            expect(radius(g, i)).toBeGreaterThanOrEqual(0.42 - 1e-6);
         }
      }
   });

   it("draws a hub as a point, not a disc", () => {
      const g = new MemoryGraph(standInGraphData());
      expect(g.weight[g.selfNode]).toBe(7);
      const two = new MemoryGraph(small);
      expect(two.weight[two.nodeOf("entity:2")]).toBeCloseTo(1.5);
      expect(two.weight[two.nodeOf("entity:3")]).toBe(1);
   });

   it("keeps each memory's place when the graph is read again with more in it", () => {
      const first = new MemoryGraph(small);
      const grown = new MemoryGraph({
         ...small,
         entities: [...small.entities, { id: "entity:4", factCount: 1, factIds: ["fact:20"] }],
         facts: [...small.facts, { id: "fact:20" }]
      });
      for (const id of ["entity:2", "fact:4", "fact:1", "summary:3", "fact:9"]) {
         const a = first.nodeOf(id);
         const b = grown.nodeOf(id);
         expect([...grown.pos.slice(b * 3, b * 3 + 3)]).toEqual([
            ...first.pos.slice(a * 3, a * 3 + 3)
         ]);
      }
   });

   it("links each kind of memory by what the store records", () => {
      const g = new MemoryGraph(small);
      const n = (id: string): number => g.nodeOf(id);
      expect(linksOf(g, n("fact:4"), LinkKind.Tether)).toEqual([n("entity:2")]);
      expect(linksOf(g, n("entity:1"), LinkKind.Relation)).toEqual([n("entity:2")]);
      /* A summary and an entity-less fact join what their conversation produced. */
      expect(linksOf(g, n("summary:3"), LinkKind.Conversation).sort()).toEqual(
         [n("entity:1"), n("entity:2")].sort()
      );
      expect(linksOf(g, n("fact:9"), LinkKind.Conversation).sort()).toEqual(
         [n("entity:1"), n("entity:2")].sort()
      );
      /* Meaning only where nothing else links a node. */
      expect(linksOf(g, n("fact:10"), LinkKind.Similar)).toEqual([n("fact:3")]);
      expect(linksOf(g, n("entity:3"), LinkKind.Similar)).toEqual([n("entity:2")]);
      expect(linksOf(g, n("fact:1"), LinkKind.Similar)).toEqual([]);
   });

   it("finds where an item lights", () => {
      const g = new MemoryGraph(small);
      const edge = g.target("relation:5").edge;
      expect(g.linkKind[edge]).toBe(LinkKind.Relation);
      expect(g.target("fact:4")).toEqual({ node: g.nodeOf("fact:4"), edge: -1 });
      /* A fact a relation was learned from lights with that edge. */
      expect(g.target("fact:2")).toEqual({ node: g.nodeOf("fact:2"), edge });
      /* A relation with a value object, or a fact outside the graph, lights its entity. */
      expect(g.target("relation:99", "entity:2")).toEqual({ node: g.nodeOf("entity:2"), edge: -1 });
      expect(g.target("fact:4444", "entity:1")).toEqual({ node: g.nodeOf("entity:1"), edge: -1 });
      /* Calendar items, document chunks and external rows aren't in the graph. */
      expect(g.target("calendar_occ:3")).toEqual({ node: -1, edge: -1 });
      expect(g.target("")).toEqual({ node: -1, edge: -1 });
   });

   it("keeps entity-less facts out of the user's cloud, even when linked only to each other", () => {
      const g = new MemoryGraph({
         entities: [{ id: "entity:1", self: true, factCount: 1, factIds: ["fact:1"] }],
         facts: [
            { id: "fact:1" },
            { id: "fact:7", conversationId: 7 },
            { id: "fact:8", conversationId: 7 },
            { id: "fact:9", conversationId: 7 }
         ],
         relations: [],
         summaries: [],
         similar: [{ a: "fact:20", b: "fact:21" }]
      });
      for (const id of ["fact:7", "fact:8", "fact:9"]) {
         expect(radius(g, g.nodeOf(id))).toBeGreaterThan(0.36);
      }
      /* They gather beside each other. */
      const p = (id: string): number[] => [...g.pos.slice(g.nodeOf(id) * 3, g.nodeOf(id) * 3 + 3)];
      const d = Math.hypot(...p("fact:8").map((v, k) => v - p("fact:7")[k]));
      expect(d).toBeLessThan(0.2);
   });

   it("copes with an empty store", () => {
      const g = new MemoryGraph({
         entities: [],
         facts: [],
         relations: [],
         summaries: [],
         similar: []
      });
      expect(g.count).toBe(0);
      expect(g.selfNode).toBe(-1);
      expect(g.knownCount).toBe(0);
   });
});
