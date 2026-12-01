/* What the reactor's memory core shows, as state: which memories are lit by recall and how
   brightly, which the reply cited, which were just learned and are flying in, the query wave and
   the force field's ripples, the field grid's density, the memory-ID ring and the context gauge.
   DAWN's frames come in through the setters and noteLearned(); tick() advances it all; the layers read the
   result to draw. No pixels and no Three.js here.

   - One recall per turn: an injection lights exactly its items (by score, normalised within the
     set), and a new turn clears the last one. An injection with no items sends no wave.
   - Citations hold gold until the next turn starts (DAWN sends them as the reply ends, and the
     reactor goes idle at once). Only items that were injected can be cited.
   - Learned memories fly in through the field and dock; each item animates once.
   - Reduced motion stops the motion (wave, ripples, flight) but still shows what's recalled,
     cited and learned: that is information. */

import { LinkKind, NodeKind, type MemoryGraph } from "./memory-graph.ts";
import { IdRing } from "./id-ring.ts";
import { ContextGauge } from "./context-gauge.ts";
import type { CoreState } from "./reactor-core.ts";

export interface CoreParams {
   bar: number; // voice ring gain
   core: number; // nucleus intensity floor
   pulse: number; // nucleus oscillation amplitude
   rate: number; // nucleus oscillation speed
   gauge: number; // gauge orbit activity
   hue: number; // 0 = core colours, 1 = alert (error)
   recall: number; // how lit the recalled memories are
   attend: number; // the graph brightening while listening
}

export const CORE_PARAMS: Record<CoreState, CoreParams> = {
   idle: {
      bar: 0.45,
      core: 0.55,
      pulse: 0.12,
      rate: 0.9,
      gauge: 0.3,
      hue: 0,
      recall: 0,
      attend: 0
   },
   listening: {
      bar: 1,
      core: 0.75,
      pulse: 0.22,
      rate: 2.1,
      gauge: 0.34,
      hue: 0,
      recall: 0,
      attend: 1
   },
   thinking: {
      bar: 0.3,
      core: 0.75,
      pulse: 0.4,
      rate: 3.4,
      gauge: 1,
      hue: 0,
      recall: 1,
      attend: 0
   },
   speaking: {
      bar: 1,
      core: 0.85,
      pulse: 0.3,
      rate: 2.6,
      gauge: 0.42,
      hue: 0,
      recall: 0.55,
      attend: 0
   },
   error: {
      bar: 0.16,
      core: 0.46,
      pulse: 0.5,
      rate: 4.6,
      gauge: 0.25,
      hue: 1,
      recall: 0,
      attend: 0
   }
};

export interface RecallItem {
   itemId: string;
   score: number;
   entityId?: string; // DAWN's canonical subject entity, for a fact or relation
}

export interface LearnedItem {
   itemId: string;
   entityId?: string;
}

/* A ripple on the force field: where (angle on its rim), how far along (0 to 1; negative = not
   yet), and how strong (1 = the error's alert colour). */
export interface Hit {
   angle: number;
   age: number;
   k: number;
}

/* A learned memory flying in: from outside the field at `angle`, eased into its target over 1.1 s.
   `target` is a node, or -1 for the center (a memory with no entity). */
export interface Incoming {
   active: boolean;
   angle: number;
   t: number;
   itemId: string;
   entityId: string | undefined;
   target: number;
}

const WAVE_RATE = 1.4; // the query wave reaches the field in about 0.7 s
const FLIGHT = 1.1; // seconds a learned memory takes to dock
const HIT_LIFE = 1.4; // seconds a ripple lasts
const MAX_HITS = 32;
const MAX_INCOMING = 16;
const LIT = 0.04; // a node is drawn hot above this

export class MemoryCore {
   graph: MemoryGraph | null = null;
   state: CoreState = "idle";
   readonly p: CoreParams = { ...CORE_PARAMS.idle };
   /* Per node. */
   lit = new Float32Array(0); // recall brightness (0 to 1)
   cite = new Float32Array(0); // cited gold (0 to 1)
   heat = new Float32Array(0); // a learned memory's flash on its entity (1 decaying)
   born = new Float32Array(0); // a new fact settling in (0 to 1; 1 = settled)
   lift = new Float32Array(0); // an entity brightened by its recalled facts (not itself lit)
   /* Per link (relation edges only). */
   edgeLit = new Float32Array(0);
   edgeCite = new Float32Array(0);
   /* The nodes drawn hot this frame. */
   hot = new Int32Array(0);
   hotCount = 0;

   wave = -1; // the query wave, 0 to 1 while it runs
   flash = 0; // the field's brightness from its ripples
   readonly hits: Hit[] = [];
   readonly incoming: Incoming[] = [];
   learnedCount = 0;
   gridLatitudes = 4; // eased toward the density memory calls for
   clock = 0; // motion time (slowed in standby, frozen under reduced motion): the ID ring turns on it

   readonly ring: IdRing;
   readonly gauge = new ContextGauge();

   private score = new Float32Array(0);
   private cited = new Uint8Array(0);
   private edgeScore = new Float32Array(0);
   private edgeCited = new Uint8Array(0);
   private recallItems: RecallItem[] = [];
   private readonly citedIds = new Set<string>();
   private readonly animated = new Set<string>();
   private turnOpen = false;
   private waveHit = false;
   private liftList = new Int32Array(0);
   private liftCount = 0;

   constructor(private readonly rng: () => number = Math.random) {
      this.ring = new IdRing(rng);
      for (let i = 0; i < MAX_HITS; i++) this.hits.push({ angle: 0, age: 1, k: 0 });
      for (let i = 0; i < MAX_INCOMING; i++) {
         this.incoming.push({
            active: false,
            angle: 0,
            t: 0,
            itemId: "",
            entityId: undefined,
            target: -1
         });
      }
   }

   /* A graph read from DAWN (or a newer one). Memories keep their state by id. */
   setGraph(g: MemoryGraph): void {
      const old = this.graph;
      const carry = (from: Float32Array, fill: number): Float32Array<ArrayBuffer> => {
         const to = new Float32Array(g.count).fill(fill);
         if (old) {
            for (let i = 0; i < old.count; i++) {
               if (from[i] === fill) continue;
               const j = g.nodeOf(old.ids[i]);
               if (j >= 0) to[j] = from[i];
            }
         }
         return to;
      };
      this.lit = carry(this.lit, 0);
      this.cite = carry(this.cite, 0);
      this.heat = carry(this.heat, 0);
      this.born = carry(this.born, 1);
      this.lift = new Float32Array(g.count);
      this.liftList = new Int32Array(g.count);
      this.liftCount = 0;
      this.hot = new Int32Array(g.count);
      this.hotCount = 0;
      this.score = new Float32Array(g.count);
      this.cited = new Uint8Array(g.count);
      const links = g.linkA.length;
      this.edgeLit = new Float32Array(links);
      this.edgeCite = new Float32Array(links);
      this.edgeScore = new Float32Array(links);
      this.edgeCited = new Uint8Array(links);
      this.graph = g;
      this.retarget();
      for (const inc of this.incoming) if (inc.active) inc.target = this.dockOf(inc);
   }

   setState(state: CoreState): void {
      if (state === this.state) return;
      if (state === "thinking" && !this.turnOpen) this.beginTurn();
      if (state === "idle" || state === "error") {
         this.turnOpen = false;
         this.ring.endTurn();
      }
      this.state = state;
   }

   /* Another conversation opened: what this one recalled and cited goes, and the gauge starts
      from the new one's reading. */
   conversationChanged(): void {
      this.beginTurn();
      this.turnOpen = false;
   }

   /* DAWN's context_injection for the conversation on screen: what was pulled into context. */
   setRecall(items: readonly RecallItem[], memoryTokens?: number): void {
      if (!this.turnOpen) this.beginTurn();
      this.recallItems = [...items];
      this.citedIds.clear();
      this.retarget();
      const byScore = [...items].sort((a, b) => b.score - a.score).map((it) => it.itemId);
      this.ring.startTurn();
      this.ring.fillRecall(byScore);
      this.gauge.setRecalled(items.length, memoryTokens);
      this.gauge.setCited(0, items.length);
      if (items.length > 0) {
         this.wave = 0;
         this.waveHit = false;
      }
   }

   /* DAWN's context_citations: the ones the reply cited. Only injected items count. */
   setCitations(itemIds: readonly string[]): void {
      const injected = new Set(this.recallItems.map((it) => it.itemId));
      for (const id of itemIds) if (injected.has(id)) this.citedIds.add(id);
      this.retarget();
      this.ring.markCited([...this.citedIds]);
      this.gauge.setCited(this.citedIds.size, this.recallItems.length);
   }

   /* Memories DAWN just stored. Each flies in once. */
   noteLearned(items: readonly LearnedItem[]): void {
      for (const it of items) {
         if (!it.itemId || this.animated.has(it.itemId)) continue;
         this.animated.add(it.itemId);
         const free = this.incoming.find((inc) => !inc.active);
         /* A burst beyond the pool lands at once, without its flight. */
         const slot = free ?? {
            active: false,
            angle: 0,
            t: 0,
            itemId: "",
            entityId: undefined,
            target: -1
         };
         slot.active = true;
         slot.angle = this.rng() * Math.PI * 2;
         slot.t = 0;
         slot.itemId = it.itemId;
         slot.entityId = it.entityId;
         slot.target = this.dockOf(slot);
         if (free) this.addHit(slot.angle, -0.18, 0.9);
         else this.dock(slot);
      }
   }

   /* How many recalled and cited items this turn holds (the ring and gauge use these). */
   get recallCount(): number {
      return this.recallItems.length;
   }
   get citedCount(): number {
      return this.citedIds.size;
   }

   /* Advance by dt seconds. `energy` is the voice ring's mean level (0 to 1). */
   /* `motionDt` is the frame's motion time step (dt slowed in standby). */
   tick(dt: number, energy: number, reduced: boolean, motionDt = dt): void {
      this.clock += reduced ? 0 : motionDt;
      const tp = CORE_PARAMS[this.state];
      const k = reduced ? 1 : 1 - Math.exp(-2.6 * dt);
      const p = this.p;
      p.bar += (tp.bar - p.bar) * k;
      p.core += (tp.core - p.core) * k;
      p.pulse += (tp.pulse - p.pulse) * k;
      p.rate += (tp.rate - p.rate) * k;
      p.gauge += (tp.gauge - p.gauge) * k;
      p.hue += (tp.hue - p.hue) * k;
      p.recall += (tp.recall - p.recall) * k;
      p.attend += (tp.attend - p.attend) * k;

      const g = this.graph;
      if (g) {
         const target = gridLatitudesFor(g.knownCount);
         this.gridLatitudes +=
            (target - this.gridLatitudes) * (reduced ? 1 : 1 - Math.exp(-1.5 * dt));
         this.tickNodes(g, dt, reduced);
      }

      if (this.wave >= 0) {
         if (reduced) {
            this.wave = -1;
         } else {
            this.wave = Math.min(1, this.wave + dt * WAVE_RATE);
            if (this.wave > 0.95 && !this.waveHit) {
               this.waveHit = true;
               for (let i = 0; i < 4; i++) this.addHit(this.rng() * Math.PI * 2, 0, 0.7);
            }
            if (this.wave >= 1) this.wave = -1;
         }
      }

      if (!reduced) {
         if (p.bar > 0.6 && energy > 0.55 && this.rng() < dt * 6 * p.bar) {
            this.addHit(this.rng() * Math.PI * 2, 0, 0.6);
         }
         if (p.hue > 0.5 && this.rng() < dt * 3) this.addHit(this.rng() * Math.PI * 2, 0, 1);
      }
      let flash = 0;
      for (const h of this.hits) {
         if (h.age >= 1) continue;
         h.age = reduced ? 1 : h.age + dt / HIT_LIFE;
         if (h.age < 1) flash = Math.max(flash, (1 - h.age) * h.k);
      }
      this.flash = flash;

      for (const inc of this.incoming) {
         if (!inc.active) continue;
         inc.t = reduced ? 1 : inc.t + dt / FLIGHT;
         if (inc.t >= 1) this.dock(inc);
      }
      this.ring.tick(dt);
   }

   private tickNodes(g: MemoryGraph, dt: number, reduced: boolean): void {
      const kLit = reduced ? 1 : Math.min(1, dt * 3);
      const kCite = reduced ? 1 : Math.min(1, dt * 2.5);
      const recall = this.p.recall;
      for (let i = 0; i < this.liftCount; i++) this.lift[this.liftList[i]] = 0;
      this.liftCount = 0;
      let hot = 0;
      for (let i = 0; i < g.count; i++) {
         const litTarget = this.score[i] * recall;
         this.lit[i] += (litTarget - this.lit[i]) * kLit;
         this.cite[i] += ((this.cited[i] ? 1 : 0) - this.cite[i]) * kCite;
         if (this.heat[i] > 0) this.heat[i] = Math.max(0, this.heat[i] - dt * 1.4);
         if (this.born[i] < 1) this.born[i] = Math.min(1, this.born[i] + dt * 1.5);
         if (this.lit[i] > LIT || this.cite[i] > LIT || this.heat[i] > 0.02 || this.born[i] < 1) {
            this.hot[hot++] = i;
            const e = g.entityOf[i];
            if (e >= 0 && g.kind[i] === NodeKind.Fact) {
               const l = Math.max(this.lit[i], this.cite[i]) * 0.5;
               if (l > this.lift[e]) {
                  if (this.lift[e] === 0) this.liftList[this.liftCount++] = e;
                  this.lift[e] = l;
               }
            }
         }
      }
      /* An entity brightened by its recalled facts is drawn hot too (without being lit itself). */
      for (let j = 0; j < this.liftCount; j++) {
         const e = this.liftList[j];
         if (
            this.lift[e] > LIT &&
            !(this.lit[e] > LIT || this.cite[e] > LIT || this.heat[e] > 0.02)
         ) {
            this.hot[hot++] = e;
         }
      }
      this.hotCount = hot;
      for (let l = 0; l < this.edgeLit.length; l++) {
         if (g.linkKind[l] !== LinkKind.Relation) continue;
         this.edgeLit[l] += (this.edgeScore[l] * recall - this.edgeLit[l]) * kLit;
         this.edgeCite[l] += ((this.edgeCited[l] ? 1 : 0) - this.edgeCite[l]) * kCite;
      }
   }

   private beginTurn(): void {
      this.turnOpen = true;
      this.recallItems = [];
      this.citedIds.clear();
      this.retarget();
      this.ring.startTurn();
      this.gauge.startTurn();
   }

   /* Map the recall set and citations onto the graph. */
   private retarget(): void {
      this.score.fill(0);
      this.cited.fill(0);
      this.edgeScore.fill(0);
      this.edgeCited.fill(0);
      const g = this.graph;
      if (!g) return;
      let max = 0;
      for (const it of this.recallItems) max = Math.max(max, it.score);
      for (const it of this.recallItems) {
         const t = g.target(it.itemId, it.entityId);
         const s = max > 0 ? Math.max(0.15, it.score / max) : 1;
         const isCited = this.citedIds.has(it.itemId);
         if (t.node >= 0) {
            this.score[t.node] = Math.max(this.score[t.node], s);
            if (isCited) this.cited[t.node] = 1;
         }
         if (t.edge >= 0) {
            this.edgeScore[t.edge] = Math.max(this.edgeScore[t.edge], s);
            if (isCited) this.edgeCited[t.edge] = 1;
         }
      }
   }

   /* Where a learned memory docks: its entity (from the graph or DAWN), else its own node (a
      fact with no entity), else the center. */
   private dockOf(inc: Incoming): number {
      const g = this.graph;
      if (!g) return -1;
      const own = g.nodeOf(inc.itemId);
      if (own >= 0) return g.entityOf[own] >= 0 ? g.entityOf[own] : own;
      const t = g.target(inc.itemId, inc.entityId);
      if (t.node >= 0 && g.kind[t.node] === NodeKind.Entity) return t.node;
      return -1;
   }

   private dock(inc: Incoming): void {
      inc.active = false;
      const g = this.graph;
      if (g) {
         if (inc.target >= 0) this.heat[inc.target] = 1;
         const own = g.nodeOf(inc.itemId);
         if (own >= 0 && g.kind[own] === NodeKind.Fact) this.born[own] = 0;
      }
      this.ring.landNew(inc.itemId, inc.angle, IdRing.rotation(this.clock));
      this.learnedCount++;
   }

   private addHit(angle: number, age: number, k: number): void {
      let slot = this.hits[0];
      for (const h of this.hits) {
         if (h.age >= 1) {
            slot = h;
            break;
         }
         if (h.age > slot.age) slot = h; // all busy: reuse the oldest
      }
      slot.angle = angle;
      slot.age = age;
      slot.k = k;
   }
}

/* The field grid's latitude count for how much memory there is (entities + facts): 4 for a small
   store, finer as it grows, up to 18. Meridians are 2.6 per latitude. */
export function gridLatitudesFor(known: number): number {
   return Math.max(4, Math.min(18, Math.round(4 + 2.2 * Math.log2(Math.max(1, known / 150)))));
}
