import { describe, expect, it } from "vitest";
import {
   LinkKind,
   MemoryGraph,
   NodeKind,
   hashRandom,
   type MemoryGraphData
} from "./memory-graph.ts";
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

   it("puts the user at the center among their facts, and other entities beyond them", () => {
      const g = new MemoryGraph(standInGraphData());
      expect(radius(g, g.selfNode)).toBe(0);
      for (let i = 0; i < g.count; i++) {
         expect(radius(g, i)).toBeLessThanOrEqual(1 + 1e-6); // inside the orbits
         if (g.entityOf[i] === g.selfNode) expect(radius(g, i)).toBeLessThanOrEqual(0.6 + 1e-6);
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

describe("summaries and entity-less facts", () => {
   const g = new MemoryGraph(standInGraphData(REAL_SHAPE));
   const conversational = (i: number): boolean =>
      g.kind[i] === NodeKind.Summary || (g.kind[i] === NodeKind.Fact && g.entityOf[i] < 0);
   const convLinks = (i: number): number[] => {
      const out: number[] = [];
      for (let l = 0; l < g.linkA.length; l++)
         if (g.linkKind[l] === LinkKind.Conversation && (g.linkA[l] === i || g.linkB[l] === i))
            out.push(l);
      return out;
   };

   it("leaves no dot without a line at rest, and each rests on exactly one conversation link", () => {
      const shown = new Uint8Array(g.count);
      const linked = new Uint8Array(g.count);
      const restOf = new Uint8Array(g.count);
      for (let l = 0; l < g.linkA.length; l++) {
         linked[g.linkA[l]] = linked[g.linkB[l]] = 1;
         if (g.linkKind[l] === LinkKind.Conversation && !g.restLink[l]) continue;
         shown[g.linkA[l]] = shown[g.linkB[l]] = 1;
         if (g.restLink[l]) {
            restOf[g.linkA[l]]++;
            restOf[g.linkB[l]]++;
         }
      }
      for (let i = 0; i < g.count; i++) if (linked[i]) expect(shown[i], g.ids[i]).toBe(1);
      /* One resting line from each (two entity-less facts linked both ways share theirs). */
      const own = new Uint8Array(g.count);
      for (let l = 0; l < g.linkA.length; l++) if (g.restLink[l]) own[g.linkA[l]]++;
      for (let i = 0; i < g.count; i++) {
         if (!conversational(i) || !convLinks(i).some((l) => g.linkA[l] === i)) continue;
         expect(own[i], g.ids[i]).toBeLessThanOrEqual(1);
         expect(restOf[i], g.ids[i]).toBeGreaterThan(0);
      }
   });

   it("rests an entity-less fact on the nearest of its fan", () => {
      for (let l = 0; l < g.linkA.length; l++) {
         if (!g.restLink[l]) continue;
         const a = g.linkA[l];
         if (g.kind[a] !== NodeKind.Fact) continue; // a summary rests on its main entity
         const d = (b: number): number =>
            Math.hypot(
               g.pos[a * 3] - g.pos[b * 3],
               g.pos[a * 3 + 1] - g.pos[b * 3 + 1],
               g.pos[a * 3 + 2] - g.pos[b * 3 + 2]
            );
         /* Among its targets other than the user's own entity, when it has any. */
         const fan = convLinks(a).filter((x) => g.linkA[x] === a);
         const others = fan.filter((x) => g.linkB[x] !== g.selfNode);
         for (const o of others.length ? others : fan)
            expect(d(g.linkB[l])).toBeLessThanOrEqual(d(g.linkB[o]));
      }
   });

   it("puts a summary beside what it's linked to, not on a shell, and not into the user's cloud", () => {
      const between = (i: number, p: number[]): number =>
         Math.hypot(g.pos[i * 3] - p[0], g.pos[i * 3 + 1] - p[1], g.pos[i * 3 + 2] - p[2]);
      const now: number[] = [];
      const old: number[] = [];
      const radii: number[] = [];
      let inCloud = 0;
      for (let i = 0; i < g.count; i++) {
         if (g.kind[i] !== NodeKind.Summary) continue;
         radii.push(radius(g, i));
         if (radius(g, i) < 0.36) inCloud++;
         const targets = convLinks(i)
            .map((l) => g.linkB[l])
            .filter((t) => t !== g.selfNode);
         if (!targets.length) continue;
         /* Where the old layout put it: its own hash, at radius 0.4. */
         const h = hashRandom(g.ids[i]);
         const u = h() * 2 - 1;
         const ph = h() * Math.PI * 2;
         const sq = Math.sqrt(1 - u * u);
         const was = [Math.cos(ph) * sq * 0.4, u * 0.4, Math.sin(ph) * sq * 0.4];
         const here = [g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]];
         now.push(Math.min(...targets.map((t) => between(t, here))));
         old.push(Math.min(...targets.map((t) => between(t, was))));
      }
      const median = (v: number[]): number =>
         [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
      expect(median(now)).toBeLessThan(median(old) * 0.5);
      expect(inCloud / radii.length).toBeLessThan(0.25); // not gathered inside the user's facts
      /* Spread out, not one radius. */
      const mean = radii.reduce((a, b) => a + b, 0) / radii.length;
      const spread = Math.sqrt(radii.reduce((a, r) => a + (r - mean) ** 2, 0) / radii.length);
      expect(spread).toBeGreaterThan(0.05);
   });

   it("rests a summary's line on someone other than the user when it can", () => {
      for (let l = 0; l < g.linkA.length; l++) {
         if (!g.restLink[l] || g.linkB[l] !== g.selfNode) continue;
         const others = convLinks(g.linkA[l]).filter(
            (x) => g.linkA[x] === g.linkA[l] && g.linkB[x] !== g.selfNode
         );
         expect(others.length, g.ids[g.linkA[l]]).toBe(0);
      }
   });
});

describe("a summary's main entity", () => {
   const data = (): MemoryGraphData => ({
      entities: [
         { id: "entity:1", self: true, factCount: 2, factIds: ["fact:1", "fact:2"] },
         { id: "entity:5", factCount: 1, factIds: ["fact:5"] },
         { id: "entity:3", factCount: 2, factIds: ["fact:3", "fact:4"] },
         { id: "entity:7", factCount: 1, factIds: ["fact:7"] },
         { id: "entity:8", factCount: 1, factIds: ["fact:8"] }
      ],
      facts: [
         { id: "fact:1", conversationId: 10 },
         { id: "fact:2", conversationId: 20 },
         { id: "fact:3", conversationId: 10 },
         { id: "fact:4", conversationId: 10 },
         { id: "fact:5", conversationId: 10 },
         { id: "fact:7", conversationId: 30 },
         { id: "fact:8", conversationId: 30 }
      ],
      relations: [{ id: "relation:1", a: "entity:5", b: "entity:1", conversationId: 10 }],
      summaries: [
         { id: "summary:1", conversationId: 10 }, // entity:3 (2 facts) over entity:5 (1 + 1 relation)… a tie
         { id: "summary:2", conversationId: 20 }, // only the user
         { id: "summary:3", conversationId: 30 } // entity:7 and entity:8 tie: the lower id
      ],
      similar: []
   });
   const restTarget = (g: MemoryGraph, id: string): string => {
      const i = g.nodeOf(id);
      for (let l = 0; l < g.linkA.length; l++)
         if (g.restLink[l] && g.linkA[l] === i) return g.ids[g.linkB[l]];
      return "";
   };
   const between = (g: MemoryGraph, a: string, b: string): number => {
      const i = g.nodeOf(a);
      const j = g.nodeOf(b);
      return Math.hypot(
         g.pos[i * 3] - g.pos[j * 3],
         g.pos[i * 3 + 1] - g.pos[j * 3 + 1],
         g.pos[i * 3 + 2] - g.pos[j * 3 + 2]
      );
   };

   it("is the one the conversation is most about, ties by the lower id, never the user", () => {
      const g = new MemoryGraph(data());
      /* entity:3 has 2 facts in conversation 10; entity:5 has 1 fact and 1 relation: a tie, so 3. */
      expect(restTarget(g, "summary:1")).toBe("entity:3");
      expect(between(g, "summary:1", "entity:3")).toBeLessThan(0.08);
      expect(restTarget(g, "summary:3")).toBe("entity:7");
      expect(between(g, "summary:3", "entity:7")).toBeLessThan(0.08);
   });

   it("with only the user, sits in the band and rests its line on the user", () => {
      const g = new MemoryGraph(data());
      expect(restTarget(g, "summary:2")).toBe("entity:1");
      expect(radius(g, g.nodeOf("summary:2"))).toBeGreaterThanOrEqual(0.3);
      expect(radius(g, g.nodeOf("summary:2"))).toBeLessThanOrEqual(0.5);
   });

   it("puts an entity-less fact beside its conversation's main entity, not the user's", () => {
      const g = new MemoryGraph({
         entities: [
            { id: "entity:1", self: true, factCount: 1, factIds: ["fact:1"] },
            { id: "entity:9", factCount: 3, factIds: ["fact:91", "fact:92", "fact:93"] },
            { id: "entity:4", factCount: 1, factIds: ["fact:41"] }
         ],
         facts: [
            { id: "fact:1", conversationId: 7 },
            { id: "fact:91", conversationId: 7 },
            { id: "fact:92", conversationId: 7 },
            { id: "fact:93", conversationId: 7 },
            { id: "fact:41", conversationId: 7 },
            { id: "fact:50", conversationId: 7 }
         ],
         relations: [],
         summaries: [],
         similar: []
      });
      expect(between(g, "fact:50", "entity:9")).toBeLessThan(0.09);
   });

   it("keeps a conversation without entities in place, whatever order it arrives in", () => {
      const d: MemoryGraphData = {
         entities: [{ id: "entity:1", self: true, factCount: 0, factIds: [] }],
         facts: Array.from({ length: 12 }, (_, i) => ({ id: `fact:${i + 1}`, conversationId: 4 })),
         relations: [],
         summaries: [{ id: "summary:1", conversationId: 4 }],
         similar: []
      };
      const a = new MemoryGraph(d);
      const b = new MemoryGraph({ ...d, facts: [...d.facts].reverse() });
      for (const id of ["summary:1", ...d.facts.map((f) => f.id)]) {
         const i = a.nodeOf(id);
         const j = b.nodeOf(id);
         for (let k = 0; k < 3; k++) expect(b.pos[j * 3 + k], id).toBeCloseTo(a.pos[i * 3 + k], 6);
         expect(restTarget(b, id), id).toBe(restTarget(a, id));
      }
   });

   it("keeps its place when the graph is read again in another order", () => {
      const a = new MemoryGraph(data());
      const d = data();
      const b = new MemoryGraph({
         ...d,
         entities: [...d.entities].reverse(),
         facts: [...d.facts].reverse()
      });
      for (const id of ["summary:1", "summary:2", "summary:3"]) {
         const i = a.nodeOf(id);
         const j = b.nodeOf(id);
         for (let k = 0; k < 3; k++) expect(b.pos[j * 3 + k]).toBeCloseTo(a.pos[i * 3 + k], 6);
         expect(restTarget(b, id)).toBe(restTarget(a, id));
      }
   });
});
