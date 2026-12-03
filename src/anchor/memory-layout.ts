/* The entities' layout, relaxed: related entities drawn together, the rest pushed apart, so the
   graph reads as groups instead of lines crossing the whole sphere. Pure arithmetic on the
   entities' positions (facts, summaries and entity-less facts follow their anchors afterwards),
   run in a worker so it never holds up a frame. The user's entity stays at the center and takes
   no part.

   - Springs pull: a relation between two entities, neither the user's (those would drag
     everything inward); and, more weakly, a chain through each conversation's entities.
   - A gentle pull toward the user, on every entity, keeps those nothing else pulls from being
     pushed out against the edge of the sphere.
   - Repulsion pushes: each entity against a sample of the others, from a seeded sequence.
   - Each step moves an entity along its net force by at most a cooling amount, and keeps it
     within its band (beyond the user's densest facts, inside the sphere with room for its own).

   Only the entities marked free move; the others still pull and push. A page load relaxes them
   all; a re-read frees only the new ones, so what's already there doesn't shift while you watch,
   until enough new ones have come to re-tighten them all (LayoutDrift). A later page load,
   relaxing everything at once, can arrange the same memories a little differently. The same input gives the same output: the entities go in id order and the
   samples come from a fixed seed. */

import { hashRandom } from "./memory-graph.ts";

export interface RelaxInput {
   pos: Float32Array; // x, y, z per entity: where each starts
   order: Int32Array; // the entities other than the user's, in id order
   free: Uint8Array; // per entity: 1 if it may move
   springs: Float32Array; // entity a, entity b, weight; in a fixed order
   inner: number; // no entity closer to the center than this
   outer: Float32Array; // per entity, the farthest out it may sit
}

export interface RelaxOptions {
   iterations: number;
   cool: number; // the most an entity moves in the first step (graph units); it cools from there
}

export const RELAX: RelaxOptions = { iterations: 160, cool: 0.05 };

/* Re-reads relax only new entities, settling them among neighbours that can't move to meet them,
   so the groups slowly loosen as memory grows (relations 22% longer than a fresh layout's once the
   store has grown a tenth, 40% at a fifth). Once the new entities since the last full relaxation
   reach RETIGHTEN of the graph, the next one relaxes them all, from where they are: the layout
   tightens again and keeps its shape. At a real store's pace (about 12% a month) that's a gentle
   settle every few weeks on a screen left running; a page load relaxes everything anyway. And at
   least RETIGHTEN_MIN of them, so a young store (where a tenth is a handful) doesn't move whole
   on nearly every new memory. */
const RETIGHTEN = 0.1;
const RETIGHTEN_MIN = 25;

export class LayoutDrift {
   private added = 0;

   /* A graph was read: `fresh` when it relaxes every entity anyway (a first read), else how many
      of its `entities` are new. True when this read should relax them all: until one has (the
      count resets only when a full relaxation lands, so one superseded by a later read isn't
      lost; that read's new entities are counted again, which only brings it sooner). */
   note(fresh: boolean, newEntities: number, entities: number): boolean {
      if (fresh) {
         this.added = 0;
         return false;
      }
      this.added += newEntities;
      return this.added >= Math.max(RETIGHTEN * entities, RETIGHTEN_MIN);
   }

   /* A full relaxation landed: the layout is tight again. */
   tightened(): void {
      this.added = 0;
   }
}

/* A job for the worker (memory-layout.worker.ts) and its answer, numbered so a stale one is
   dropped. */
export interface LayoutJob {
   seq: number;
   input: RelaxInput;
   options: RelaxOptions;
}

export interface LayoutResult {
   seq: number;
   pos: Float32Array;
}

const SAMPLES = 24; // others each entity is pushed by, per step
const REST = 0.1; // a spring's length at rest
const MIN_STEP = 0.003; // what every step may still move, once cooled
/* The pull toward the user, per unit of distance, as a multiple of the repulsion's strength, which
   grows with the number of entities: so the balance holds at any size (tuned at 775 entities, where
   it's 0.016). The balance is narrow: much weaker leaves the unrelated entities as a shell at the
   edge, much stronger draws the whole graph in against the user's facts. */
const PULL_PER_PUSH = 0.016 / ((1.4e-5 * 774) / SAMPLES);

/* The entities' relaxed positions (a new array, the same layout as `pos`). */
export function relax(input: RelaxInput, options: RelaxOptions): Float32Array {
   const { order, free, springs, inner, outer } = input;
   const pos = Float64Array.from(input.pos);
   const n = order.length;
   const out = Float32Array.from(input.pos);
   const force = new Float64Array(pos.length);
   const rnd = hashRandom("layout");
   const push = (1.4e-5 * n) / SAMPLES;
   const pull = PULL_PER_PUSH * push;
   for (let it = 0; it < options.iterations; it++) {
      const cool = options.cool * (1 - it / options.iterations) + MIN_STEP;
      force.fill(0);
      for (let k = 0; k < n; k++) {
         const i = order[k] * 3;
         /* A fixed entity's own push goes unused: draw its samples (so the sequence, and every
            other entity's, stays the same) and skip the arithmetic. It still pushes the others. */
         if (!free[order[k]]) {
            for (let m = 0; m < SAMPLES; m++) rnd();
            continue;
         }
         for (let m = 0; m < SAMPLES; m++) {
            const j = order[Math.floor(rnd() * n)] * 3;
            if (j === i) continue;
            const dx = pos[i] - pos[j];
            const dy = pos[i + 1] - pos[j + 1];
            const dz = pos[i + 2] - pos[j + 2];
            const d2 = dx * dx + dy * dy + dz * dz + 1e-4;
            const f = Math.min(push / d2, 2) / Math.sqrt(d2);
            force[i] += dx * f;
            force[i + 1] += dy * f;
            force[i + 2] += dz * f;
         }
      }
      for (let s = 0; s < springs.length; s += 3) {
         const a = springs[s] * 3;
         const b = springs[s + 1] * 3;
         const ex = pos[b] - pos[a];
         const ey = pos[b + 1] - pos[a + 1];
         const ez = pos[b + 2] - pos[a + 2];
         const len = Math.sqrt(ex * ex + ey * ey + ez * ez) + 1e-6;
         const f = (springs[s + 2] * (len - REST)) / len;
         force[a] += ex * f;
         force[a + 1] += ey * f;
         force[a + 2] += ez * f;
         force[b] -= ex * f;
         force[b + 1] -= ey * f;
         force[b + 2] -= ez * f;
      }
      /* A gentle pull toward the user, so an entity related to nothing else isn't pushed out
         against the edge of the sphere. */
      for (let k = 0; k < n; k++) {
         const i = order[k] * 3;
         force[i] -= pull * pos[i];
         force[i + 1] -= pull * pos[i + 1];
         force[i + 2] -= pull * pos[i + 2];
      }
      for (let k = 0; k < n; k++) {
         const e = order[k];
         if (!free[e]) continue;
         const i = e * 3;
         const mag = Math.hypot(force[i], force[i + 1], force[i + 2]);
         if (mag > 0) {
            const step = Math.min(cool, mag) / mag;
            pos[i] += force[i] * step;
            pos[i + 1] += force[i + 1] * step;
            pos[i + 2] += force[i + 2] * step;
         }
         const r = Math.hypot(pos[i], pos[i + 1], pos[i + 2]) || 1e-6;
         const rc = Math.min(Math.max(r, inner), outer[e]);
         if (rc !== r) {
            pos[i] *= rc / r;
            pos[i + 1] *= rc / r;
            pos[i + 2] *= rc / r;
         }
      }
   }
   for (let k = 0; k < n; k++) {
      const i = order[k] * 3;
      out[i] = pos[i];
      out[i + 1] = pos[i + 1];
      out[i + 2] = pos[i + 2];
   }
   return out;
}
