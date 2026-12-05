/* Laying out the memory graph as DAWN re-reads it: each read becomes a MemoryGraph that starts the
   entities already placed where they settled, and the new ones (or, once enough have arrived, all
   of them: LayoutDrift) are relaxed off the main thread in a worker (memory-layout.ts). Each job
   is numbered, so an answer for a graph since replaced is dropped. The worker comes from
   `makeWorker`, on first use: the anchor's real one, or a test's fake. */

import { MemoryGraph, type MemoryGraphData } from "./memory-graph.ts";
import { LayoutDrift, RELAX, type LayoutJob, type LayoutResult } from "./memory-layout.ts";

export class GraphLayout {
   private worker: Worker | null = null;
   private seq = 0;
   private posted = 0; // the last job sent to the worker
   private graph: MemoryGraph | null = null;
   private settled = new Map<string, Float32Array>(); // by entity id: where a re-read starts it
   private readonly drift = new LayoutDrift();

   /* `relaid`: a relaxation landed on the current graph (it moves there). */
   constructor(
      private readonly makeWorker: () => Worker,
      private readonly relaid: () => void
   ) {}

   /* A graph read (null: none): the graph to draw, laid out from where its entities were. */
   read(data: MemoryGraphData | null): MemoryGraph | null {
      const g = data ? new MemoryGraph(data, this.settled) : null;
      this.graph = g;
      const seq = ++this.seq;
      if (!g) {
         this.settled.clear();
         return null;
      }
      /* Enough new entities since the last full relaxation: re-tighten them all this time. */
      const full = this.drift.note(this.settled.size === 0, g.newEntities, g.entityCount);
      if (full) g.freeAll();
      if (!g.needsRelax) this.keepPlaces(g);
      else this.relax(g, seq, full);
      return g;
   }

   dispose(): void {
      this.worker?.terminate();
      this.worker = null;
   }

   /* Relax g's entities off the main thread; until it answers, the graph shows where they start.
      With no worker (it couldn't start), that start stays. */
   private relax(g: MemoryGraph, seq: number, full: boolean): void {
      try {
         if (!this.worker) {
            const w = this.makeWorker();
            /* It failed to load or to run: the graph keeps where it started. Say so once. */
            let told = false;
            w.onerror = (e: Event): void => {
               w.onmessage = null;
               const why = e instanceof ErrorEvent ? e.message : "it couldn't load";
               if (!told) console.warn("[memory core] layout worker failed:", why);
               told = true;
            };
            this.worker = w;
         }
      } catch (e) {
         console.warn("[memory core] layout worker couldn't start:", e);
         return;
      }
      this.worker.onmessage = (e: MessageEvent<LayoutResult>): void => {
         /* The last job sent has answered: let go of g (until the next job). */
         if (e.data.seq === this.posted && this.worker) this.worker.onmessage = null;
         if (e.data.seq !== this.seq || this.graph !== g) return; // replaced since
         g.setEntityPositions(e.data.pos);
         this.keepPlaces(g);
         if (full) this.drift.tightened();
         this.relaid();
      };
      const input = g.relaxInput();
      const job: LayoutJob = { seq, input, options: RELAX };
      this.posted = seq;
      this.worker.postMessage(job, [
         input.pos.buffer,
         input.order.buffer,
         input.free.buffer,
         input.springs.buffer,
         input.outer.buffer
      ]);
   }

   /* Where g's entities are now, for the next read to start from. */
   private keepPlaces(g: MemoryGraph): void {
      this.settled = new Map();
      for (let i = 0; i < g.entityCount; i++)
         this.settled.set(g.ids[i], g.pos.slice(i * 3, i * 3 + 3));
   }
}
