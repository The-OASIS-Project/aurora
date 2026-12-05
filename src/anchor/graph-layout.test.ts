import { describe, expect, it } from "vitest";
import { GraphLayout } from "./graph-layout.ts";
import type { MemoryGraphData } from "./memory-graph.ts";
import { scaledShape, standInGraphData } from "./graph-standin.ts";
import type { LayoutJob, LayoutResult } from "./memory-layout.ts";

/* A worker that keeps the jobs it's sent and answers when told, with the positions it was given. */
class FakeWorker {
   jobs: LayoutJob[] = [];
   onmessage: ((e: MessageEvent<LayoutResult>) => void) | null = null;
   onerror: ((e: Event) => void) | null = null;
   terminated = false;
   postMessage(job: LayoutJob): void {
      this.jobs.push(job);
   }
   answer(job: LayoutJob): void {
      this.onmessage?.({
         data: { seq: job.seq, pos: job.input.pos }
      } as MessageEvent<LayoutResult>);
   }
   terminate(): void {
      this.terminated = true;
   }
}

/* The stand-in store, cut to its first `count` entities (and what hangs off them). */
const data = standInGraphData(scaledShape(400));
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
const freed = (job: LayoutJob): number => job.input.free.reduce((n, f) => n + f, 0);
/* Every entity that moves is free (the user's own stays pinned at the centre). */
const all = (job: LayoutJob): boolean => freed(job) === job.input.order.length;

function setup(): { layout: GraphLayout; worker: FakeWorker; relaid: () => number } {
   const worker = new FakeWorker();
   let relaid = 0;
   const layout = new GraphLayout(
      () => worker as unknown as Worker,
      () => relaid++
   );
   return { layout, worker, relaid: () => relaid };
}

describe("laying out the graph as it's re-read", () => {
   it("relaxes only the new entities, until enough arrive to re-tighten them all", () => {
      const { layout, worker, relaid } = setup();
      layout.read(upTo(300));
      worker.answer(worker.jobs[0]); // the first read relaxes everything
      expect(relaid()).toBe(1);

      const some = layout.read(upTo(310)); // 10 new: under a tenth
      expect(freed(worker.jobs[1])).toBe(10);
      worker.answer(worker.jobs[1]);
      expect(some?.newEntities).toBe(10);

      layout.read(upTo(340)); // 40 new since the last full relaxation: a tenth of 340
      const full = worker.jobs[2];
      expect(all(full)).toBe(true);
      worker.answer(full);
      expect(relaid()).toBe(3);

      /* That full relaxation landed: the count starts again. */
      layout.read(upTo(345));
      expect(freed(worker.jobs[3])).toBe(5);
   });

   it("keeps a re-tighten due when its answer is superseded, and drops the stale answer", () => {
      const { layout, worker, relaid } = setup();
      layout.read(upTo(300));
      worker.answer(worker.jobs[0]);
      layout.read(upTo(340)); // due: a full relaxation is sent
      const superseded = worker.jobs[1];
      expect(all(superseded)).toBe(true);
      layout.read(upTo(342)); // another read before it answered
      worker.answer(superseded);
      expect(relaid()).toBe(1); // the stale answer moved nothing
      expect(all(worker.jobs[2])).toBe(true); // still due, so this one relaxes them all
   });

   it("starts known entities where they settled, and lets go of the worker", () => {
      const { layout, worker } = setup();
      const first = layout.read(upTo(300))!;
      worker.answer(worker.jobs[0]);
      expect(worker.onmessage).toBeNull(); // the last job answered: it holds no graph
      const at = Array.from(first.pos.slice(0, 3));
      const again = layout.read(upTo(305))!;
      expect(Array.from(again.pos.slice(0, 3))).toEqual(at);
      expect(layout.read(null)).toBeNull();
      layout.dispose();
      expect(worker.terminated).toBe(true);
   });
});
