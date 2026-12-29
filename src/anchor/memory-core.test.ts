import { describe, expect, it } from "vitest";
import { MemoryCore, gridLatitudesFor, type RecallItem } from "./memory-core.ts";
import type { CoreState } from "./reactor-core.ts";
import { MemoryGraph, NodeKind, hashRandom } from "./memory-graph.ts";
import { REAL_SHAPE, scaledShape, standInGraphData } from "./graph-standin.ts";
import { SlotKind } from "./id-ring.ts";

/* The reactor's behavioural contract (the design's acceptance checks): recall lights exactly what
   was injected and holds still for the turn, citations turn gold and hold until the next turn,
   everything else fades at rest, the query wave reaches the field, and learned memories dock. */

const lit = (c: MemoryCore): number[] => [...c.lit.keys()].filter((i) => c.lit[i] > 0.05);
function run(c: MemoryCore, state: CoreState, secs: number, reduced = false): void {
   c.setState(state);
   for (let i = 0; i < secs * 60; i++) c.tick(1 / 60, 0.3, reduced);
}
function setup(shape = REAL_SHAPE): { c: MemoryCore; g: MemoryGraph } {
   const g = new MemoryGraph(standInGraphData(shape));
   const c = new MemoryCore(hashRandom("test"));
   c.setGraph(g);
   return { c, g };
}
/* A recall of `n` distinct memories in the graph (entities, facts and summaries). */
function pickRecall(g: MemoryGraph, n: number, seed: string): RecallItem[] {
   const rnd = hashRandom(seed);
   const picked = new Set<number>();
   while (picked.size < Math.min(n, g.count)) picked.add(Math.floor(rnd() * g.count));
   return [...picked].map((i) => ({ itemId: g.ids[i], score: 0.2 + rnd() * 0.6 }));
}

describe("recall, citations and rest", () => {
   for (const [name, shape] of [
      ["40 entities", scaledShape(40)],
      ["300 entities", scaledShape(300)],
      ["a store shaped like a real one", REAL_SHAPE]
   ] as const) {
      it(`at ${name}`, () => {
         const { c, g } = setup(shape);
         run(c, "idle", 1);
         run(c, "thinking", 0.2);
         const items = pickRecall(g, 14, name);
         c.setRecall(items);
         expect(c.wave).toBe(0); // the query wave leaves the center
         run(c, "thinking", 0.8);
         expect(c.flash).toBeGreaterThan(0); // and ripples the field when it arrives
         run(c, "thinking", 3.2);
         const set = new Set(items.map((it) => g.nodeOf(it.itemId)));
         /* Only the recall set lights, all of it. */
         const first = lit(c);
         expect(first.length).toBe(set.size);
         expect(first.every((i) => set.has(i))).toBe(true);
         expect(c.wave).toBe(-1); // the query wave reached the field and finished
         /* It holds still through the turn. */
         run(c, "thinking", 3);
         expect(lit(c)).toEqual(first);

         /* Two or three of them are cited; anything else named is ignored. */
         const citedIds = [items[0].itemId, items[3].itemId, items[5].itemId];
         c.setCitations([...citedIds, "fact:99999999"]);
         expect(c.citedCount).toBe(3);
         run(c, "speaking", 3);
         const gold = [...c.cite.keys()].filter((i) => c.cite[i] > 0.8);
         expect(gold.sort()).toEqual(citedIds.map((id) => g.nodeOf(id)).sort());
         expect(lit(c).length).toBe(set.size); // still lit while speaking

         /* At rest the recall fades; the cited gold holds until the next turn. */
         run(c, "idle", 4);
         expect(lit(c)).toEqual([]);
         expect([...c.cite.keys()].filter((i) => c.cite[i] > 0.8).length).toBe(3);

         /* The next turn lets the gold go and lights a new set. */
         run(c, "thinking", 0.2);
         const next = pickRecall(g, 12, name + " again");
         c.setRecall(next);
         run(c, "thinking", 3);
         expect([...c.cite.keys()].filter((i) => c.cite[i] > 0.05)).toEqual([]);
         expect(new Set(lit(c))).toEqual(new Set(next.map((it) => g.nodeOf(it.itemId))));
      });
   }

   it("brightens the entity of a recalled fact without counting it as lit", () => {
      const { c, g } = setup(scaledShape(300));
      let fact = -1;
      for (let i = 0; i < g.count; i++) {
         if (g.kind[i] === NodeKind.Fact && g.entityOf[i] >= 0) {
            fact = i;
            break;
         }
      }
      run(c, "thinking", 0.1);
      c.setRecall([{ itemId: g.ids[fact], score: 0.9 }]);
      run(c, "thinking", 2);
      expect(lit(c)).toEqual([fact]);
      expect(c.lift[g.entityOf[fact]]).toBeGreaterThan(0.3);
      expect([...c.hot.slice(0, c.hotCount)]).toContain(g.entityOf[fact]);
   });

   it("puts calendar items, document chunks and external rows on the ring only", () => {
      const { c } = setup(scaledShape(40));
      run(c, "thinking", 0.1);
      c.setRecall([
         { itemId: "calendar_occ:5", score: 1 },
         { itemId: "document_chunk:9", score: 0.5 },
         { itemId: "", score: 0.4 }
      ]);
      run(c, "thinking", 2);
      expect(lit(c)).toEqual([]);
      const labels = [...c.ring.label.keys()]
         .filter((s) => c.ring.kind[s] === SlotKind.Recall)
         .map((s) => c.ring.label[s]);
      expect(labels.sort()).toEqual(["C·5", "D·9"]);
   });

   it("doesn't light the last turn's memories again on a turn with no injection", () => {
      const { c, g } = setup(scaledShape(40));
      run(c, "thinking", 0.1);
      c.setRecall(pickRecall(g, 5, "last turn"));
      run(c, "thinking", 2);
      expect(lit(c).length).toBeGreaterThan(0);
      run(c, "idle", 4);
      run(c, "thinking", 3); // DAWN injected nothing this turn
      expect(lit(c)).toEqual([]);
   });

   it("sends no wave for an injection with nothing in it", () => {
      const { c } = setup(scaledShape(40));
      run(c, "thinking", 0.1);
      c.setRecall([]);
      expect(c.wave).toBe(-1);
   });

   it("lights a relation's edge, and a value relation's entity", () => {
      const { c, g } = setup(scaledShape(300));
      const data = standInGraphData(scaledShape(300));
      const rel = data.relations[0];
      run(c, "thinking", 0.1);
      c.setRecall([
         { itemId: rel.id, score: 1 },
         { itemId: "relation:888888", score: 0.8, entityId: data.entities[3].id }
      ]);
      run(c, "thinking", 2);
      const edge = g.target(rel.id).edge;
      expect(c.edgeLit[edge]).toBeGreaterThan(0.5);
      expect(lit(c)).toEqual([g.nodeOf(data.entities[3].id)]);
   });
});

describe("learning", () => {
   it("flies new memories in once each, docks them on their entity, and counts them", () => {
      const { c, g } = setup(scaledShape(300));
      let fact = -1;
      for (let i = 0; i < g.count; i++) {
         if (g.kind[i] === NodeKind.Fact && g.entityOf[i] >= 0) {
            fact = i;
            break;
         }
      }
      const entity = g.entityOf[fact];
      c.noteLearned([{ itemId: g.ids[fact] }, { itemId: "fact:777777" }]);
      c.noteLearned([{ itemId: g.ids[fact] }]); // the same memory again: not re-animated
      expect(c.incoming.filter((inc) => inc.active).length).toBe(2);
      run(c, "idle", 0.5);
      expect(c.learnedCount).toBe(0); // still in flight
      run(c, "idle", 1);
      expect(c.learnedCount).toBe(2);
      expect(c.heat[entity]).toBeGreaterThan(0);
      expect(c.born[fact]).toBeLessThan(1);
      const gold = [...c.ring.kind.keys()].filter((s) => c.ring.kind[s] === SlotKind.New);
      expect(gold.length).toBe(2);
      run(c, "idle", 5);
      expect([...c.ring.kind].filter((k) => k === SlotKind.New)).toEqual([]);
   });

   it("lands every memory of a large batch, flown or not", () => {
      const { c } = setup(scaledShape(40));
      c.noteLearned(Array.from({ length: 20 }, (_, i) => ({ itemId: `fact:${900000 + i}` })));
      expect(c.learnedCount).toBe(4); // beyond the flights in the air: landed at once
      run(c, "idle", 1.5);
      expect(c.learnedCount).toBe(20);
   });

   it("docks a remembered fact with no entity on its own node", () => {
      const data = standInGraphData(scaledShape(300));
      const g = new MemoryGraph(data);
      const c = new MemoryCore(hashRandom("own"));
      c.setGraph(g);
      let orphan = -1;
      for (let i = 0; i < g.count; i++) {
         if (g.kind[i] === NodeKind.Fact && g.entityOf[i] < 0) {
            orphan = i;
            break;
         }
      }
      c.noteLearned([{ itemId: g.ids[orphan] }]);
      expect(c.incoming.find((inc) => inc.active)?.target).toBe(orphan);
      run(c, "idle", 1.2);
      expect(c.heat[orphan]).toBeGreaterThan(0);
   });

   it("ripples the field where a memory enters", () => {
      const { c } = setup(scaledShape(40));
      c.noteLearned([{ itemId: "fact:1" }]);
      run(c, "idle", 0.3);
      expect(c.flash).toBeGreaterThan(0);
   });
});

describe("reduced motion", () => {
   it("still shows what's recalled, cited and learned, without the motion", () => {
      const { c, g } = setup(scaledShape(40));
      run(c, "thinking", 0.1, true);
      const items = pickRecall(g, 6, "reduced");
      c.setRecall(items);
      run(c, "thinking", 1 / 60, true);
      expect(lit(c).length).toBe(new Set(items.map((it) => g.nodeOf(it.itemId))).size);
      expect(c.wave).toBe(-1);
      c.setCitations([items[0].itemId]);
      run(c, "speaking", 1 / 60, true);
      expect(c.cite[g.nodeOf(items[0].itemId)]).toBe(1);
      c.noteLearned([{ itemId: "fact:42424242" }]);
      run(c, "speaking", 1 / 60, true);
      expect(c.learnedCount).toBe(1);
      expect(c.hits.every((h) => h.age >= 1)).toBe(true);
   });
});

describe("the graph read again", () => {
   it("keeps each memory's state by id", () => {
      const data = standInGraphData(scaledShape(40));
      const { c, g } = setup(scaledShape(40));
      run(c, "thinking", 0.1);
      const items = pickRecall(g, 5, "reread");
      c.setRecall(items);
      run(c, "thinking", 2);
      const before = new Set(lit(c).map((i) => g.ids[i]));
      const grown = new MemoryGraph({
         ...data,
         entities: [{ id: "entity:9999", factCount: 0, factIds: [] }, ...data.entities]
      });
      c.setGraph(grown);
      expect(new Set(lit(c).map((i) => grown.ids[i]))).toEqual(before);
   });
});

describe("the field grid", () => {
   it("grows finer as memory grows, from 4 to 18 latitudes", () => {
      expect(gridLatitudesFor(0)).toBe(4);
      expect(gridLatitudesFor(150)).toBe(4);
      expect(gridLatitudesFor(2100)).toBe(12);
      expect(gridLatitudesFor(7000)).toBe(16);
      expect(gridLatitudesFor(1e7)).toBe(18);
   });

   it("eases toward the density rather than jumping", () => {
      const { c } = setup();
      c.tick(1 / 60, 0, false);
      expect(c.gridLatitudes).toBeGreaterThan(4);
      expect(c.gridLatitudes).toBeLessThan(gridLatitudesFor(c.graph!.knownCount));
      run(c, "idle", 6);
      expect(c.gridLatitudes).toBeCloseTo(gridLatitudesFor(c.graph!.knownCount), 1);
   });
});

describe("another conversation opening", () => {
   it("lets go of what the last one recalled and cited", () => {
      const { c, g } = setup(scaledShape(40));
      run(c, "thinking", 0.2);
      const items = pickRecall(g, 6, "switch");
      c.setRecall(items);
      c.setCitations([items[0].itemId]);
      run(c, "idle", 2);
      expect(c.recallCount).toBe(6);
      c.conversationChanged();
      expect(c.recallCount).toBe(0);
      expect(c.citedCount).toBe(0);
      run(c, "idle", 4, true);
      expect(lit(c)).toEqual([]);
   });
});

describe("what the conversation carries", () => {
   const facts = (g: MemoryGraph): string[] => g.ids.filter((id) => id.startsWith("fact:"));

   it("is mapped once the graph arrives, and again through a new graph", () => {
      const c = new MemoryCore(hashRandom("carry"));
      const g = new MemoryGraph(standInGraphData(scaledShape(40)));
      const id = facts(g)[3];
      c.setCarried([id, "fact:99999999"]);
      c.setGraph(g);
      expect(c.carried[g.nodeOf(id)]).toBe(1);
      const g2 = new MemoryGraph(standInGraphData(scaledShape(40)));
      c.setGraph(g2);
      expect(c.carried[g2.nodeOf(id)]).toBe(1);
      expect([...c.carried].filter(Boolean).length).toBe(1); // the id the graph lacks is skipped
   });

   it("stays apart from recall: carried isn't lit, and a recalled one fades to the carried layer", () => {
      const { c, g } = setup(scaledShape(40));
      const [a, b] = facts(g);
      c.setCarried([a, b]);
      run(c, "thinking", 0.2);
      c.setRecall([{ itemId: a, score: 0.9, state: "referenced" }]);
      run(c, "thinking", 3);
      expect(c.lit[g.nodeOf(a)]).toBeGreaterThan(0.4);
      expect(c.lit[g.nodeOf(b)]).toBe(0);
      run(c, "idle", 4);
      expect(c.lit[g.nodeOf(a)]).toBeLessThan(0.05);
      expect(c.carried[g.nodeOf(a)]).toBe(1);
   });

   it("weighs recall by state: left out not lit nor normalized, carried partway, wave only when fresh", () => {
      const { c, g } = setup(scaledShape(40));
      const [a, b, d] = facts(g);
      run(c, "thinking", 0.2);
      c.setRecall([
         { itemId: a, score: 0.5, state: "new" },
         { itemId: b, score: 0.5, state: "in_context" },
         { itemId: d, score: 2, state: "left_out" }
      ]);
      expect(c.wave).toBe(0);
      run(c, "thinking", 3, true);
      expect(c.lit[g.nodeOf(a)]).toBeCloseTo(1, 1); // the left-out item didn't dim it
      expect(c.lit[g.nodeOf(b)]).toBeCloseTo(0.6, 1);
      expect(c.lit[g.nodeOf(d)]).toBe(0);
      const { c: c2, g: g2 } = setup(scaledShape(40));
      run(c2, "thinking", 0.2);
      c2.setRecall([{ itemId: facts(g2)[0], score: 1, state: "referenced" }]);
      expect(c2.wave).toBe(-1); // nothing sent this turn: no query wave
   });

   it("turns a carried memory gold when the reply cites it, though this turn didn't recall it", () => {
      const { c, g } = setup(scaledShape(40));
      const [a, b] = facts(g);
      c.setCarried([b]);
      run(c, "thinking", 0.2);
      c.setRecall([{ itemId: a, score: 1 }]);
      c.setCitations([b]);
      run(c, "idle", 3, true);
      expect(c.cite[g.nodeOf(b)]).toBeCloseTo(1, 1);
   });
});

describe("a graph taken away", () => {
   it("drops the graph and the ring's seeds, keeping the state and the reading", () => {
      const { c } = setup(scaledShape(40));
      c.gauge.setReading(5000, 100000);
      run(c, "idle", 2); // the ring fills with the graph's newest memories
      const reading = c.gauge.total();
      const shown = (): string[] =>
         c.ring.label.filter((l, s) => l && c.ring.kind[s] === SlotKind.Idle);
      expect(shown().length).toBeGreaterThan(0);
      c.setGraph(null);
      run(c, "idle", 2);
      expect(c.gauge.total()).toBe(reading);
      expect(c.graph).toBeNull();
      expect(c.lit.length).toBe(0);
      expect(shown()).toEqual([]);
      run(c, "thinking", 0.2); // a turn still runs with no graph
      expect(c.state).toBe("thinking");
   });
});
