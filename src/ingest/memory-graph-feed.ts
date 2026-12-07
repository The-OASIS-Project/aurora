/* The graph the reactor's memory core draws (DAWN's `memory_graph` flag): read once a connection
   is configured, and again whenever DAWN pushes a version other than the one held. Memories DAWN
   just learned (a recorded batch's added facts, or a `remember`) fly in before the re-read lands
   them in the graph. Only reads: nothing here changes memory. */

import type { IngestSinks } from "./ingest.ts";
import { parseLearned, parseMemoryGraph } from "./memory-graph-wire.ts";

/* Every fact (DAWN's ceiling; a large store is about 7,300 nodes). */
const GRAPH_LIMIT = 10_000;
/* DAWN answers BUSY when too many reads wait already: ask again after this. */
const BUSY_RETRY_MS = 5000;

type Sinks = Pick<IngestSinks, "reactor">;

export class MemoryGraphFeed {
   private held: string | null = null; // the version of the graph the reactor has
   private reading: string | null = null; // the `req` of the read in flight
   private pushed: string | null = null; // a version DAWN pushed while that read ran
   private seq = 0;
   private retry: ReturnType<typeof setTimeout> | undefined;

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly hasFeature: (flag: string) => boolean,
      private readonly getSinks: () => Sinks,
      private readonly graphChanged: () => void = () => {}
   ) {}

   /* The socket closed: the read in flight won't be answered. */
   linkDown(): void {
      this.reading = null;
      this.pushed = null;
      clearTimeout(this.retry);
   }

   /* The config frame: read the graph, or say there is none on a DAWN without it. */
   configured(): void {
      if (!this.hasFeature("memory_graph")) {
         this.held = null;
         this.getSinks().reactor.setMemoryGraph(null);
         return;
      }
      this.read();
   }

   onFrame(type: string, p: Record<string, unknown>): void {
      if (!this.hasFeature("memory_graph")) return;
      switch (type) {
         case "get_memory_graph_response":
            this.answered(p);
            break;
         case "memory_learned":
            this.getSinks().reactor.noteLearned(
               (Array.isArray(p.item_ids) ? p.item_ids : [])
                  .filter((id): id is string => typeof id === "string" && id !== "")
                  .map((itemId) => ({ itemId }))
            );
            this.changed(p.version);
            break;
         case "memory_graph_changed":
            this.changed(p.version);
            break;
         case "memory_batch": {
            const learned = parseLearned(p);
            if (learned.length) this.getSinks().reactor.noteLearned(learned);
            break;
         }
      }
   }

   /* An `error` frame naming our read (request_refs) is its answer: the next push reads again. */
   settleRefusal(p: Record<string, unknown>): boolean {
      if (this.reading === null || p.req !== this.reading) return false;
      this.reading = null;
      this.pushed = null;
      return true;
   }

   private changed(version: unknown): void {
      if (typeof version !== "string" || version === this.held) return;
      if (this.reading !== null)
         this.pushed = version; // the read may predate it: checked when it lands
      else this.read();
   }

   private read(): void {
      clearTimeout(this.retry);
      if (this.reading !== null) return; // one at a time
      const req = `graph-${++this.seq}`;
      const sent = this.send({
         type: "get_memory_graph",
         payload: { limit: GRAPH_LIMIT, facts_per_entity: 0, req }
      });
      if (sent) this.reading = req;
   }

   private answered(p: Record<string, unknown>): void {
      if (this.reading === null || p.req !== this.reading) return; // not our read in flight
      this.reading = null;
      const pushed = this.pushed;
      this.pushed = null;
      if (p.success === true) {
         const version = typeof p.version === "string" ? p.version : null;
         if (version === null || version !== this.held) {
            this.held = version;
            this.graphChanged();
            this.getSinks().reactor.setMemoryGraph(parseMemoryGraph(p));
         }
         /* A push that came while this was built may be newer than it. */
         if (pushed !== null && pushed !== this.held) this.read();
         return;
      }
      if (p.error_code === "MEMORY_DISABLED") {
         this.held = null;
         this.graphChanged();
         this.getSinks().reactor.setMemoryGraph(null);
      } else if (p.error_code === "BUSY") {
         this.retry = setTimeout(() => this.read(), BUSY_RETRY_MS);
      }
      /* FAILED: keep what's drawn; the next push reads again. */
   }
}
