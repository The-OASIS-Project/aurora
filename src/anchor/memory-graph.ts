/* The memory graph the reactor draws: DAWN's entities, facts, relations and summaries, and the
   links between them. Every node is linked to something, and every link means something:
   - a fact to its entity;
   - entities to each other through relations;
   - a summary to the entities (else the facts) learned in its conversation;
   - a fact with no entity to the entities of the other memories from its conversation;
   - by meaning (DAWN's `similar` pairs) only where nothing else links a node, drawn fainter.
   The layout is fixed per id (a hash), so a node keeps its place when the graph is read again
   after memory changes; a summary moves only when its conversation is now mostly about another
   entity (a forget or undo changed that). The user's own entity sits at the center with its facts
   around it.

   Positions are in graph units: the graph fills a sphere of radius 1. No pixels and no
   Three.js here; the layers draw from this. */

export interface MemoryGraphData {
   entities: ReadonlyArray<{
      id: string;
      self?: boolean;
      factCount: number;
      factIds: readonly string[];
   }>;
   facts: ReadonlyArray<{ id: string; conversationId?: number }>;
   relations: ReadonlyArray<{
      id: string;
      a: string;
      b: string;
      factId?: string;
      conversationId?: number;
   }>;
   summaries: ReadonlyArray<{ id: string; conversationId?: number }>;
   similar: ReadonlyArray<{ a: string; b: string }>;
}

export const NodeKind = { Entity: 0, Fact: 1, Summary: 2 } as const;
export type NodeKind = (typeof NodeKind)[keyof typeof NodeKind];

export const LinkKind = {
   Tether: 0, // fact to its entity
   Relation: 1, // entity to entity
   Conversation: 2, // summary or entity-less fact to its conversation's memories
   Similar: 3 // by meaning, only where nothing else links a node
} as const;
export type LinkKind = (typeof LinkKind)[keyof typeof LinkKind];

/* Where a recalled, cited or learned item lands in the graph. */
export interface GraphTarget {
   node: number; // node index, or -1
   edge: number; // relation edge index (a link index), or -1
}

/* The user's own facts, around the center, reach this far; other entities start beyond it. */
const SELF_CLOUD_R = 0.36;
const ENTITY_R_MIN = 0.42;
/* A summary sits within this of its conversation's main entity; with none other than the user's,
   somewhere in this band. */
const SUMMARY_NEAR = 0.07;
const SUMMARY_BAND = [0.3, 0.5] as const;
/* A small entity's facts sit 0.035 to 0.085 from it; the shell grows with the square root of the
   facts it holds, to a cap. */
const FACT_SHELL_MIN = 0.035;
const FACT_SHELL_SPAN = 0.05;
const FACT_SHELL_REF = 12;
const FACT_SHELL_CAP = 0.2;
const ENTITY_WEIGHT_CAP = 7;
/* An entity-less fact sits this close to what it's linked to. */
const ORPHAN_SHELL = FACT_SHELL_MIN + FACT_SHELL_SPAN;
/* A conversation link fans out to at most this many of its conversation's memories. */
const CONVERSATION_FAN = 6;

export class MemoryGraph {
   readonly count: number;
   readonly kind: Uint8Array;
   readonly ids: string[];
   readonly pos: Float32Array; // x, y, z per node
   /* An entity's weight: 1 for an entity with no facts, growing with the square root of its facts,
      to a cap (a hub that holds thousands stays a point). The graph layer turns it into a size. */
   readonly weight: Float32Array;
   readonly entityOf: Int32Array; // a fact's entity, or -1
   readonly selfNode: number;
   /* Links as node pairs, with their kind. Relation links carry the relation's id. */
   readonly linkA: Int32Array;
   readonly linkB: Int32Array;
   readonly linkKind: Uint8Array;
   readonly linkId: (string | null)[];
   /* Per link: a conversation link that is its node's one link at rest (to its nearest target);
      the others of the fan show only when it, or a target, is hot. */
   readonly restLink: Uint8Array;
   readonly entityCount: number;
   readonly factCount: number; // drawn facts
   readonly knownCount: number; // entities + facts DAWN knows of (true counts, for the field grid)
   private readonly index = new Map<string, number>();
   private readonly edgeIndex = new Map<string, number>();
   /* The relation a fact was learned from, by fact node (lights with its edge). */
   readonly factEdge = new Map<number, number>();

   constructor(data: MemoryGraphData) {
      const kinds: number[] = [];
      const ids: string[] = [];
      const add = (id: string, k: NodeKind): number => {
         const existing = this.index.get(id);
         if (existing !== undefined) return existing;
         const i = ids.length;
         ids.push(id);
         kinds.push(k);
         this.index.set(id, i);
         return i;
      };
      let selfNode = -1;
      let known = 0;
      const statedFacts: number[] = []; // DAWN's true fact count, by entity node
      for (const e of data.entities) {
         const i = add(e.id, NodeKind.Entity);
         if (e.self && selfNode < 0) selfNode = i;
         if (statedFacts[i] === undefined) known += 1 + Math.max(e.factCount, e.factIds.length);
         statedFacts[i] = Math.max(statedFacts[i] ?? 0, e.factCount);
      }
      const entityCount = ids.length;
      const entityOfList: number[] = [];
      for (const e of data.entities) {
         const ei = this.index.get(e.id) ?? -1;
         for (const f of e.factIds) {
            const fi = add(f, NodeKind.Fact);
            entityOfList[fi] = ei;
         }
      }
      for (const f of data.facts) {
         if (!this.index.has(f.id)) known++; // an entity-less fact
         add(f.id, NodeKind.Fact);
      }
      for (const s of data.summaries) add(s.id, NodeKind.Summary);

      const n = ids.length;
      this.count = n;
      this.ids = ids;
      this.kind = Uint8Array.from(kinds);
      this.selfNode = selfNode;
      this.entityCount = entityCount;
      this.factCount = kinds.filter((k) => k === NodeKind.Fact).length;
      this.knownCount = known;
      this.entityOf = new Int32Array(n).fill(-1);
      for (let i = 0; i < n; i++)
         if (entityOfList[i] !== undefined) this.entityOf[i] = entityOfList[i];

      /* Conversations: which entities and facts each one produced. */
      const convOf = new Map<number, number>(); // node -> conversation id
      for (const f of data.facts) {
         const i = this.index.get(f.id);
         if (i !== undefined && f.conversationId) convOf.set(i, f.conversationId);
      }
      for (const s of data.summaries) {
         const i = this.index.get(s.id);
         if (i !== undefined && s.conversationId) convOf.set(i, s.conversationId);
      }
      const convEntities = new Map<number, number[]>();
      const convFacts = new Map<number, number[]>();
      const push = (m: Map<number, number[]>, k: number, v: number): void => {
         const list = m.get(k);
         if (!list) m.set(k, [v]);
         else if (!list.includes(v)) list.push(v);
      };
      /* How much of each conversation is about each entity: its facts and relations there. */
      const convWeight = new Map<number, Map<number, number>>();
      const weigh = (conv: number, ent: number): void => {
         const m = convWeight.get(conv) ?? new Map<number, number>();
         m.set(ent, (m.get(ent) ?? 0) + 1);
         convWeight.set(conv, m);
      };
      for (const [node, conv] of convOf) {
         if (this.kind[node] !== NodeKind.Fact) continue;
         const ent = this.entityOf[node];
         if (ent >= 0) {
            push(convEntities, conv, ent);
            weigh(conv, ent);
         } else push(convFacts, conv, node);
      }

      const la: number[] = [];
      const lb: number[] = [];
      const lk: number[] = [];
      const lid: (string | null)[] = [];
      const linked = new Uint8Array(n);
      const link = (a: number, b: number, k: LinkKind, id: string | null = null): number => {
         la.push(a);
         lb.push(b);
         lk.push(k);
         lid.push(id);
         linked[a] = 1;
         linked[b] = 1;
         return la.length - 1;
      };
      for (let i = 0; i < n; i++) {
         if (this.entityOf[i] >= 0) link(i, this.entityOf[i], LinkKind.Tether);
      }
      for (const r of data.relations) {
         const a = this.index.get(r.a);
         const b = this.index.get(r.b);
         if (a === undefined || b === undefined || a === b) continue;
         const li = link(a, b, LinkKind.Relation, r.id);
         this.edgeIndex.set(r.id, li);
         if (r.conversationId) {
            push(convEntities, r.conversationId, a);
            push(convEntities, r.conversationId, b);
            weigh(r.conversationId, a);
            weigh(r.conversationId, b);
         }
         const fi = r.factId ? this.index.get(r.factId) : undefined;
         if (fi !== undefined) this.factEdge.set(fi, li);
      }
      /* Summaries and entity-less facts: to what their conversation produced, its main entity
         (the one most of it is about, ties by id; the user's own entity last) first, so the cap
         never drops it. A summary's main entity other than the user's is where it sits. */
      const idNum = (node: number): number => Number(ids[node].slice(ids[node].indexOf(":") + 1));
      /* By id, so the order DAWN sends memories in never moves anything. */
      const byId = (a: number, b: number): number =>
         idNum(a) - idNum(b) || (ids[a] < ids[b] ? -1 : ids[a] > ids[b] ? 1 : 0);
      const mainOf = new Map<number, number>(); // summary -> its main entity (the user's if only)
      for (let i = 0; i < n; i++) {
         const k = this.kind[i];
         const isOrphanFact = k === NodeKind.Fact && this.entityOf[i] < 0;
         if (k !== NodeKind.Summary && !isOrphanFact) continue;
         const conv = convOf.get(i);
         if (conv === undefined) continue;
         const weights = convWeight.get(conv);
         let targets = [...(convEntities.get(conv) ?? [])].sort(
            (a, b) =>
               Number(a === selfNode) - Number(b === selfNode) ||
               (weights?.get(b) ?? 0) - (weights?.get(a) ?? 0) ||
               idNum(a) - idNum(b)
         );
         if (k === NodeKind.Summary && targets.length) mainOf.set(i, targets[0]);
         if (!targets.length)
            targets = (convFacts.get(conv) ?? []).filter((f) => f !== i).sort(byId); // stable caps
         for (const t of targets.slice(0, CONVERSATION_FAN)) link(i, t, LinkKind.Conversation);
      }
      /* By meaning, only for what nothing else links. */
      for (const s of data.similar) {
         const a = this.index.get(s.a);
         const b = this.index.get(s.b);
         if (a === undefined || b === undefined || a === b) continue;
         if (linked[a] && linked[b]) continue;
         link(a, b, LinkKind.Similar);
      }
      this.linkA = Int32Array.from(la);
      this.linkB = Int32Array.from(lb);
      this.linkKind = Uint8Array.from(lk);
      this.linkId = lid;

      /* Layout. */
      this.pos = new Float32Array(n * 3);
      this.weight = new Float32Array(n);
      const factsOf = new Map<number, number>();
      for (let i = 0; i < n; i++) {
         const e = this.entityOf[i];
         if (e >= 0) factsOf.set(e, (factsOf.get(e) ?? 0) + 1);
      }
      const factTotal = (e: number): number => Math.max(factsOf.get(e) ?? 0, statedFacts[e] ?? 0);
      const shellOf = (e: number): number =>
         e === selfNode
            ? SELF_CLOUD_R
            : Math.min(
                 FACT_SHELL_CAP,
                 FACT_SHELL_MIN + FACT_SHELL_SPAN * Math.sqrt(factTotal(e) / FACT_SHELL_REF)
              );
      for (let i = 0; i < entityCount; i++) {
         this.weight[i] = Math.min(ENTITY_WEIGHT_CAP, 1 + 0.5 * Math.sqrt(factTotal(i)));
         if (i === selfNode) continue; // the center
         const h = hashRandom(ids[i]);
         /* Far enough out to clear the user's facts, close enough that its own facts stay inside
            the graph's sphere (the gauge orbits pass just outside it). */
         const r = ENTITY_R_MIN + Math.sqrt(h()) * (1 - shellOf(i) - ENTITY_R_MIN);
         this.place(i, h, r, r);
      }
      for (let i = entityCount; i < n; i++) {
         if (this.kind[i] !== NodeKind.Fact) continue;
         const e = this.entityOf[i];
         if (e >= 0) this.placeNear(i, e, hashRandom(ids[i]), shellOf(e));
      }
      /* What each entity-less fact is linked to by conversation, the user's own entity only when
         there's nothing else: it sits at the center, and the user is in most conversations. */
      const convTargets = new Map<number, number[]>();
      for (let l = 0; l < la.length; l++)
         if (lk[l] === LinkKind.Conversation) push(convTargets, la[l], lb[l]);
      const besideOf = (i: number): number[] => {
         const all = convTargets.get(i) ?? [];
         const others = all.filter((t) => t !== selfNode);
         return others.length ? others : all;
      };
      /* A summary beside its main entity; with none, or only the user's (which would gather them
         all at the center again), somewhere in the band. */
      for (let i = entityCount; i < n; i++) {
         if (this.kind[i] !== NodeKind.Summary) continue;
         const h = hashRandom(ids[i]);
         const main = mainOf.get(i);
         if (main !== undefined && main !== selfNode) this.placeBeside(i, main, h);
         else this.place(i, h, SUMMARY_BAND[0], SUMMARY_BAND[1]);
      }
      /* Entity-less facts beside something already placed that they're linked to. One linked only
         to other entity-less facts takes a place of its own, and they gather beside it. In id
         order, so the order DAWN sends memories in moves nothing. */
      const placed = new Uint8Array(n).fill(1);
      for (let i = entityCount; i < n; i++) {
         if (this.kind[i] === NodeKind.Fact && this.entityOf[i] < 0) placed[i] = 0;
      }
      const orphans: number[] = [];
      for (let i = entityCount; i < n; i++) if (!placed[i]) orphans.push(i);
      for (const i of orphans.sort(byId)) {
         const h = hashRandom(ids[i]);
         /* Beside its first placed target (its conversation's main entity first, the user's only
            if nothing else); with none placed, the placed node linked to it that comes first by
            id. */
         const anchor =
            besideOf(i).find((t) => placed[t]) ?? this.firstPlacedLinkOf(i, placed, byId);
         if (anchor >= 0 && radiusOf(this.pos, anchor) <= 1 - ORPHAN_SHELL) {
            this.placeNear(i, anchor, h, ORPHAN_SHELL);
         } else {
            this.place(i, h, ENTITY_R_MIN, 1 - ORPHAN_SHELL);
         }
         placed[i] = 1;
      }

      /* Each summary's and entity-less fact's one link at rest: a summary's to its main entity, an
         entity-less fact's to its nearest target (the user's own entity only when there's no
         other). Two entity-less facts linked both ways share one resting line. */
      this.restLink = new Uint8Array(la.length);
      const nearest = new Map<number, { l: number; d: number }>();
      for (let l = 0; l < la.length; l++) {
         if (lk[l] !== LinkKind.Conversation) continue;
         const main = mainOf.get(la[l]);
         if (main !== undefined ? lb[l] !== main : !besideOf(la[l]).includes(lb[l])) continue;
         const d = distance(this.pos, la[l], lb[l]);
         const best = nearest.get(la[l]);
         if (!best || d < best.d) nearest.set(la[l], { l, d });
      }
      for (const [a, { l }] of nearest) {
         /* A pair resting on each other share one line: the lower id's. */
         const back = nearest.get(lb[l]);
         if (back && lb[back.l] === a && byId(lb[l], a) < 0) continue;
         this.restLink[l] = 1;
      }
   }

   /* The node for an item id, or -1. */
   nodeOf(itemId: string): number {
      return this.index.get(itemId) ?? -1;
   }

   /* Where an injected, cited or learned item lights: its own node or relation edge; else the
      entity DAWN names for it (a relation with a value object, or a fact outside the graph);
      else nothing (calendar items, document chunks and external rows show on the ID ring only). */
   target(itemId: string, entityId?: string): GraphTarget {
      const node = this.index.get(itemId);
      if (node !== undefined) return { node, edge: this.factEdge.get(node) ?? -1 };
      const edge = this.edgeIndex.get(itemId);
      if (edge !== undefined) return { node: -1, edge };
      const ent = entityId ? this.index.get(entityId) : undefined;
      if (ent !== undefined) return { node: ent, edge: -1 };
      return { node: -1, edge: -1 };
   }

   /* The placed node linked to i that comes first by id, or -1. */
   private firstPlacedLinkOf(
      i: number,
      placed: Uint8Array,
      byId: (a: number, b: number) => number
   ): number {
      let best = -1;
      for (let l = 0; l < this.linkA.length; l++) {
         const other =
            this.linkA[l] === i ? this.linkB[l] : this.linkB[l] === i ? this.linkA[l] : -1;
         if (other >= 0 && placed[other] && (best < 0 || byId(other, best) < 0)) best = other;
      }
      return best;
   }

   /* A node at a random direction, at a radius between rMin and rMax. */
   private place(i: number, h: () => number, rMin: number, rMax: number): void {
      const [x, y, z] = unitVector(h);
      const r = rMin + h() * (rMax - rMin);
      this.pos[i * 3] = x * r;
      this.pos[i * 3 + 1] = y * r;
      this.pos[i * 3 + 2] = z * r;
   }

   /* A summary beside its main entity (within SUMMARY_NEAR, hashed, so it keeps its place),
      inside the graph's sphere. */
   private placeBeside(i: number, main: number, h: () => number): void {
      this.placeNear(i, main, h, SUMMARY_NEAR);
      const r = radiusOf(this.pos, i);
      if (r > 0.95) for (let k = 0; k < 3; k++) this.pos[i * 3 + k] *= 0.95 / r;
   }

   /* A node within `shell` of another, filling the volume (denser toward the middle). */
   private placeNear(i: number, around: number, h: () => number, shell: number): void {
      const [x, y, z] = unitVector(h);
      const d = shell * (0.4 + 0.6 * Math.cbrt(h()));
      this.pos[i * 3] = this.pos[around * 3] + x * d;
      this.pos[i * 3 + 1] = this.pos[around * 3 + 1] + y * d;
      this.pos[i * 3 + 2] = this.pos[around * 3 + 2] + z * d;
   }
}

/* A deterministic random sequence from a string (FNV-1a seed, mulberry32 steps), so a memory's
   place depends on its id alone. */
export function hashRandom(s: string): () => number {
   let h = 2166136261;
   for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
   }
   let a = h >>> 0;
   return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
   };
}

function distance(pos: Float32Array, a: number, b: number): number {
   return Math.hypot(
      pos[a * 3] - pos[b * 3],
      pos[a * 3 + 1] - pos[b * 3 + 1],
      pos[a * 3 + 2] - pos[b * 3 + 2]
   );
}

function radiusOf(pos: Float32Array, i: number): number {
   return Math.hypot(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
}

function unitVector(h: () => number): [number, number, number] {
   const u = h() * 2 - 1;
   const ph = h() * Math.PI * 2;
   const s = Math.sqrt(1 - u * u);
   return [Math.cos(ph) * s, u, Math.sin(ph) * s];
}
