import { describe, expect, it } from "vitest";
import { LinkKind, MemoryGraph, NodeKind, type MemoryGraphData } from "./memory-graph.ts";
import { LayoutDrift, RELAX, relax } from "./memory-layout.ts";
import { scaledShape, standInGraphData } from "./graph-standin.ts";

/* The relaxed layout: related entities together, the user's facts thinning outward and leaning
   toward what each one's conversation was about, the same layout for the same memories, and a
   re-read that barely moves what was there. */

const relaxed = (data: MemoryGraphData, start?: Map<string, Float32Array>): MemoryGraph => {
   const g = new MemoryGraph(data, start);
   if (g.needsRelax) g.setEntityPositions(relax(g.relaxInput(), RELAX));
   return g;
};
const radius = (g: MemoryGraph, i: number): number =>
   Math.hypot(g.pos[i * 3], g.pos[i * 3 + 1], g.pos[i * 3 + 2]);
const between = (g: MemoryGraph, a: number, b: number): number =>
   Math.hypot(
      g.pos[a * 3] - g.pos[b * 3],
      g.pos[a * 3 + 1] - g.pos[b * 3 + 1],
      g.pos[a * 3 + 2] - g.pos[b * 3 + 2]
   );
/* How far node i of graph a sits from the same memory in graph b. */
const moved = (a: MemoryGraph, b: MemoryGraph, i: number): number => {
   const j = b.nodeOf(a.ids[i]);
   return Math.hypot(
      a.pos[i * 3] - b.pos[j * 3],
      a.pos[i * 3 + 1] - b.pos[j * 3 + 1],
      a.pos[i * 3 + 2] - b.pos[j * 3 + 2]
   );
};
const entityPlaces = (g: MemoryGraph): Map<string, Float32Array> => {
   const m = new Map<string, Float32Array>();
   for (let i = 0; i < g.entityCount; i++) m.set(g.ids[i], g.pos.slice(i * 3, i * 3 + 3));
   return m;
};

const data = standInGraphData();
const g = relaxed(data);

describe("the relaxed layout", () => {
   it("draws related entities together", () => {
      const lengths: number[] = [];
      for (let l = 0; l < g.linkA.length; l++) {
         const a = g.linkA[l];
         const b = g.linkB[l];
         if (g.linkKind[l] !== LinkKind.Relation || a === g.selfNode || b === g.selfNode) continue;
         lengths.push(between(g, a, b));
      }
      const mean = lengths.reduce((s, d) => s + d, 0) / lengths.length;
      expect(mean).toBeLessThanOrEqual(0.2);
      expect(lengths.filter((d) => d < 0.25).length / lengths.length).toBeGreaterThanOrEqual(0.9);
   });

   it("keeps every entity in its band and every memory inside the sphere", () => {
      for (let i = 0; i < g.count; i++) {
         expect(radius(g, i)).toBeLessThanOrEqual(1 + 1e-6);
         if (g.kind[i] === NodeKind.Entity && i !== g.selfNode)
            expect(radius(g, i)).toBeGreaterThanOrEqual(0.42 - 1e-6);
      }
      expect(radius(g, g.selfNode)).toBe(0);
   });

   it("leaves no shell of entities against the edge, and no empty band inside it", () => {
      let wall = 0;
      let entities = 0;
      for (let i = 0; i < g.entityCount; i++) {
         if (i === g.selfNode) continue;
         entities++;
         if (radius(g, i) > 0.9) wall++;
      }
      expect(wall / entities).toBeLessThan(0.03); // with no pull toward the user: 15%
      /* The entities thin out toward the edge rather than gathering there. */
      const band = (lo: number, hi: number): number => {
         let n = 0;
         for (let i = 0; i < g.entityCount; i++)
            if (i !== g.selfNode && radius(g, i) >= lo && radius(g, i) < hi) n++;
         return n;
      };
      expect(band(0.6, 0.75)).toBeGreaterThan(band(0.75, 0.9));
      expect(band(0.75, 0.9)).toBeGreaterThan(band(0.9, 1.01));
   });

   it("holds the entities' spread at any store size", () => {
      for (const entities of [300, 775, 3000]) {
         const h = entities === 775 ? g : relaxed(standInGraphData(scaledShape(entities)));
         let wall = 0;
         let innermost = 0;
         let count = 0;
         for (let i = 0; i < h.entityCount; i++) {
            if (i === h.selfNode) continue;
            count++;
            if (radius(h, i) > 0.9) wall++;
            if (radius(h, i) <= 0.425) innermost++; // packed against the inner bound (0.42)
         }
         expect(wall / count, `${entities} at the edge`).toBeLessThan(0.03);
         expect(innermost / count, `${entities} at the inner bound`).toBeLessThanOrEqual(0.4);
      }
   });

   it("thins the user's facts outward with no empty ring before the entities", () => {
      const r: number[] = [];
      for (let i = 0; i < g.count; i++) if (g.entityOf[i] === g.selfNode) r.push(radius(g, i));
      expect(Math.max(...r)).toBeLessThanOrEqual(0.7 + 1e-6);
      const inBand = (lo: number, hi: number): number => r.filter((d) => d >= lo && d < hi).length;
      expect(inBand(0.36, 0.42)).toBeGreaterThan(0); // where the old cloud's border was
      /* Denser near the user: per unit of volume, the inner shell holds far more than the outer. */
      const density = (lo: number, hi: number): number => inBand(lo, hi) / (hi ** 3 - lo ** 3);
      expect(density(0.05, 0.2)).toBeGreaterThan(5 * density(0.4, 0.55));
   });

   it("leans the user's outer facts toward their conversation's main entity", () => {
      /* The main entity other than the user's: most facts and relations there, ties by the lower id. */
      const weight = new Map<number, Map<string, number>>();
      const add = (conv: number | undefined, e: string): void => {
         if (!conv) return;
         const m = weight.get(conv) ?? new Map<string, number>();
         m.set(e, (m.get(e) ?? 0) + 1);
         weight.set(conv, m);
      };
      const convOf = new Map(data.facts.map((f) => [f.id, f.conversationId]));
      for (const e of data.entities) for (const f of e.factIds) add(convOf.get(f), e.id);
      for (const r of data.relations) {
         add(r.conversationId, r.a);
         add(r.conversationId, r.b);
      }
      const num = (id: string): number => Number(id.slice(id.indexOf(":") + 1));
      const mainOf = (conv: number): string | undefined =>
         [...(weight.get(conv) ?? [])]
            .filter(([e]) => e !== "entity:1")
            .sort((a, b) => b[1] - a[1] || num(a[0]) - num(b[0]))[0]?.[0];
      let sum = 0;
      let count = 0;
      for (const f of data.entities[0].factIds) {
         const conv = convOf.get(f);
         const main = conv ? mainOf(conv) : undefined;
         if (!main) continue;
         const i = g.nodeOf(f);
         const m = g.nodeOf(main);
         if (radius(g, i) < 0.5) continue; // nearer the user the lean fades, keeping the core round
         const dot =
            g.pos[i * 3] * g.pos[m * 3] +
            g.pos[i * 3 + 1] * g.pos[m * 3 + 1] +
            g.pos[i * 3 + 2] * g.pos[m * 3 + 2];
         sum += dot / (radius(g, i) * radius(g, m));
         count++;
      }
      expect(count).toBeGreaterThan(500);
      expect(sum / count).toBeGreaterThanOrEqual(0.8);
   });

   it("keeps the core round when one entity is what most of the user's facts are about", () => {
      /* Every conversation the user's facts came from is mostly about one entity. */
      const self = data.entities[0];
      const about = data.entities[40];
      const convOf = new Map(data.facts.map((f) => [f.id, f.conversationId]));
      const convs = new Set(self.factIds.map((f) => convOf.get(f)).filter((c) => c));
      const owned: MemoryGraphData = {
         ...data,
         relations: [
            ...data.relations,
            ...[...convs].map((c, k) => ({
               id: `relation:${70000 + k}`,
               a: about.id,
               b: data.entities[41].id,
               conversationId: c
            })),
            ...[...convs].map((c, k) => ({
               id: `relation:${80000 + k}`,
               a: about.id,
               b: data.entities[42].id,
               conversationId: c
            }))
         ]
      };
      const h = relaxed(owned);
      /* The inner cloud's center of mass stays near the user: no jet toward that entity. */
      const inner = [0, 0, 0];
      let n = 0;
      let rSum = 0;
      for (const f of self.factIds) {
         const i = h.nodeOf(f);
         const r = radius(h, i);
         if (r >= 0.2) continue;
         for (let k = 0; k < 3; k++) inner[k] += h.pos[i * 3 + k];
         rSum += r;
         n++;
      }
      expect(n).toBeGreaterThan(300);
      expect(Math.hypot(...inner) / n).toBeLessThan(0.1 * (rSum / n)); // a full lean: 0.72
   });

   it("keeps the graph's other rules: everything linked, one resting line each, fans of six", () => {
      const linked = new Uint8Array(g.count);
      const resting = new Uint16Array(g.count);
      const fan = new Uint16Array(g.count);
      for (let l = 0; l < g.linkA.length; l++) {
         linked[g.linkA[l]] = 1;
         linked[g.linkB[l]] = 1;
         if (g.linkKind[l] !== LinkKind.Conversation) continue;
         fan[g.linkA[l]]++;
         if (g.restLink[l]) resting[g.linkA[l]]++;
      }
      for (let i = 0; i < g.count; i++) {
         expect(linked[i], g.ids[i]).toBe(1);
         expect(fan[i]).toBeLessThanOrEqual(6);
         if (fan[i]) expect(resting[i], g.ids[i]).toBe(1);
      }
      /* A summary sits beside its main entity: the end of its resting line, when not the user. */
      for (let l = 0; l < g.linkA.length; l++) {
         const s = g.linkA[l];
         if (!g.restLink[l] || g.kind[s] !== NodeKind.Summary || g.linkB[l] === g.selfNode)
            continue;
         expect(between(g, s, g.linkB[l])).toBeLessThanOrEqual(0.07 + 1e-6);
      }
   });

   it("keeps a re-read entity that gained facts inside the sphere", () => {
      /* The entity farthest out, now with many facts: its facts need more room. */
      let far = 1;
      for (let i = 1; i < g.entityCount; i++) if (radius(g, i) > radius(g, far)) far = i;
      const id = g.ids[far];
      const facts = Array.from({ length: 40 }, (_, k) => ({ id: `fact:${80000 + k}` }));
      const more: MemoryGraphData = {
         ...data,
         entities: data.entities.map((e) =>
            e.id === id ? { ...e, factCount: 40, factIds: facts.map((f) => f.id) } : e
         ),
         facts: [...data.facts, ...facts]
      };
      const next = relaxed(more, entityPlaces(g));
      for (let i = 0; i < next.count; i++) expect(radius(next, i)).toBeLessThanOrEqual(1 + 1e-6);
   });

   it("gives the same memories the same layout, whatever order they arrive in", () => {
      const shuffled: MemoryGraphData = {
         entities: [...data.entities].reverse(),
         facts: [...data.facts].reverse(),
         relations: [...data.relations].reverse(),
         summaries: [...data.summaries].reverse(),
         similar: [...data.similar].reverse()
      };
      const again = relaxed(data);
      const other = relaxed(shuffled);
      for (let i = 0; i < g.count; i++) {
         const j = other.nodeOf(g.ids[i]);
         for (let k = 0; k < 3; k++) {
            expect(again.pos[i * 3 + k]).toBe(g.pos[i * 3 + k]);
            expect(other.pos[j * 3 + k], g.ids[i]).toBe(g.pos[i * 3 + k]);
         }
      }
   });

   it("keeps what was there in place when the graph is read again, and settles a new entity", () => {
      const self = data.entities[0];
      const more: MemoryGraphData = {
         ...data,
         entities: [...data.entities, { id: "entity:9000", factCount: 0, factIds: [] }],
         relations: [
            ...data.relations,
            { id: "relation:90001", a: "entity:40", b: "entity:300" },
            { id: "relation:90002", a: "entity:9000", b: "entity:40" },
            { id: "relation:90003", a: "entity:9000", b: self.id }
         ]
      };
      const next = relaxed(more, entityPlaces(g));
      for (let i = 0; i < g.count; i++) {
         if (g.kind[i] === NodeKind.Entity) expect(moved(g, next, i), g.ids[i]).toBe(0);
      }
      /* The new one settles beside what it's related to, not at its hashed place. */
      expect(between(next, next.nodeOf("entity:9000"), next.nodeOf("entity:40"))).toBeLessThan(
         0.25
      );
      /* Nothing new: nothing to relax. */
      expect(new MemoryGraph(data, entityPlaces(g)).needsRelax).toBe(false);
   });
});

describe("re-tightening as memory grows", () => {
   /* The store as it stood when its first `count` entities existed. */
   const upTo = (count: number): MemoryGraphData => {
      const keep = new Set(data.entities.slice(0, count).map((e) => e.id));
      const entities = data.entities.slice(0, count);
      const facts = new Set(entities.flatMap((e) => e.factIds));
      return {
         entities,
         facts: data.facts.filter((f) => facts.has(f.id)),
         relations: data.relations.filter((r) => keep.has(r.a) && keep.has(r.b)),
         summaries: [],
         similar: []
      };
   };
   const meanRelation = (h: MemoryGraph): number => {
      let sum = 0;
      let n = 0;
      for (let l = 0; l < h.linkA.length; l++) {
         const a = h.linkA[l];
         const b = h.linkB[l];
         if (h.linkKind[l] !== LinkKind.Relation || a === h.selfNode || b === h.selfNode) continue;
         sum += between(h, a, b);
         n++;
      }
      return sum / n;
   };

   it("asks for a full relaxation once new entities reach a tenth of the graph", () => {
      const drift = new LayoutDrift();
      expect(drift.note(true, 500, 500)).toBe(false); // a first read relaxes everything anyway
      expect(drift.note(false, 20, 520)).toBe(false);
      expect(drift.note(false, 20, 540)).toBe(false);
      expect(drift.note(false, 20, 560)).toBe(true); // 60 of 560
      /* Still due until a full relaxation lands (one superseded by a later read isn't lost). */
      expect(drift.note(false, 0, 560)).toBe(true);
      drift.tightened();
      expect(drift.note(false, 20, 580)).toBe(false); // counted again from there
      drift.note(false, 40, 620);
      expect(drift.note(true, 0, 620)).toBe(false); // a fresh read starts the count over
      expect(drift.note(false, 50, 670)).toBe(false);
      /* A young store: a tenth is a handful, so it waits for at least 25. */
      const young = new LayoutDrift();
      young.note(true, 30, 30);
      expect(young.note(false, 5, 35)).toBe(false);
      expect(young.note(false, 15, 50)).toBe(false);
      expect(young.note(false, 5, 55)).toBe(true); // 25
      young.tightened();
      expect(young.note(false, 5, 60)).toBe(false);
   });

   it("tightens a layout that new entities loosened, keeping its shape", () => {
      const base = 388;
      let h = relaxed(upTo(base));
      for (let count = base + 8; count <= base * 1.2; count += 8)
         h = relaxed(upTo(count), entityPlaces(h));
      const loose = meanRelation(h);
      const again = new MemoryGraph(upTo(h.entityCount), entityPlaces(h)); // the same memories
      expect(again.newEntities).toBe(0);
      again.freeAll();
      again.setEntityPositions(relax(again.relaxInput(), RELAX));
      const fresh = relaxed(upTo(again.entityCount));
      expect(loose).toBeGreaterThan(1.3 * meanRelation(fresh)); // it had drifted
      expect(meanRelation(again)).toBeLessThan(1.05 * meanRelation(fresh)); // and is tight again
      /* From where it was, so it keeps its shape: most entities move less than from scratch. */
      const median = (k: MemoryGraph): number => {
         const d: number[] = [];
         for (let i = 0; i < h.entityCount; i++) d.push(moved(h, k, i));
         return d.sort((x, y) => x - y)[d.length >> 1];
      };
      expect(median(again)).toBeLessThan(median(fresh));
   });
});
