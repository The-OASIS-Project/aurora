/* The user's schedule (DAWN's scheduler): the list for the calendar panel's Schedule and Today
   tabs and the line under the clock, and the writes the panel makes. Only `list` has a reply;
   every write is answered by `scheduler_events_changed` (refetch) or, when refused, an `error`
   naming its `req` (request_refs). Nothing is removed before DAWN's new list says so. */

import type { IngestSinks, SpikeNotice } from "./ingest.ts";
import { parseScheduleEvents } from "./schedule-wire.ts";

type Sinks = Pick<IngestSinks, "schedule">;

export class SchedulerFeed {
   private refetch = 0;
   private seq = 0;
   /* Writes still owed an answer, by the `req` they carry: the event each one is for. */
   private readonly pending = new Map<string, number>();

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly getSinks: () => Sinks,
      private readonly hasFeature: (flag: string) => boolean,
      private readonly spikeNotice: SpikeNotice
   ) {}

   private get sinks(): Sinks {
      return this.getSinks();
   }

   linkUp(): void {
      this.list();
   }

   /* The socket closed: what's shown is the last list DAWN sent. */
   linkDown(): void {
      window.clearTimeout(this.refetch);
      this.pending.clear();
      this.sinks.schedule.setStale(true);
   }

   onFrame(type: string, p: Record<string, unknown>): void {
      if (type === "scheduler_events_changed") {
         /* A write, a fire, a snooze: read the list again (a burst becomes one read). */
         window.clearTimeout(this.refetch);
         this.refetch = window.setTimeout(() => this.list(), 300);
         return;
      }
      if (type !== "scheduler_events_response") return;
      if (p.success === false) {
         this.sinks.schedule.setStale(true); // keep the list shown
         return;
      }
      /* A write DAWN did shows in this list; one it refused would have come as an error. */
      this.pending.clear();
      this.sinks.schedule.setEvents(parseScheduleEvents(p.events));
   }

   private list(): void {
      this.send({ type: "scheduler_action", payload: { action: "list" } });
   }

   private write(action: string, eventId: number, extra: object = {}): boolean {
      const req = this.hasFeature("request_refs") ? `sched-${++this.seq}` : "";
      const payload = { action, event_id: eventId, ...extra, ...(req ? { req } : {}) };
      if (!this.send({ type: "scheduler_action", payload })) return false;
      /* An older DAWN can't say which write it refused: read the list again after it (DAWN
         answers in order), so the row is drawn as DAWN has it either way. */
      if (req) this.pending.set(req, eventId);
      else this.list();
      return true;
   }

   /* `occurrence`: skip this one only (a repeating event's next is scheduled), else end it. */
   cancel(eventId: number, occurrence: boolean): boolean {
      return this.write(occurrence ? "cancel_occurrence" : "cancel", eventId);
   }

   /* A ringing one: dismissed, or snoozed for 1 to 120 minutes. */
   respond(eventId: number, action: "dismiss" | "snooze", minutes?: number): boolean {
      const extra =
         action === "snooze" && minutes !== undefined && minutes >= 1 && minutes <= 120
            ? { snooze_minutes: Math.round(minutes) }
            : {};
      return this.write(action, eventId, extra);
   }

   clearMissed(eventId: number): boolean {
      return this.write("clear_missed", eventId);
   }

   /* A briefing's instructions ("" clears them; DAWN keeps at most 1023 bytes). */
   setInstructions(eventId: number, instructions: string): boolean {
      return this.write("update", eventId, { instructions });
   }

   /* An error naming one of these writes: DAWN refused it. Its row's button comes back and
      DAWN's reason shows. Whether it was one. */
   settleRefusal(p: Record<string, unknown>): boolean {
      const eventId = typeof p.req === "string" ? this.pending.get(p.req) : undefined;
      if (eventId === undefined || p.severity === "info") return false;
      this.pending.delete(p.req as string);
      const message =
         typeof p.message === "string" && p.message ? p.message : "DAWN couldn't change it.";
      this.sinks.schedule.writeFailed(eventId);
      this.spikeNotice(`schedule-refused-${eventId}`, "schedule", "Schedule not changed", {
         tone: "nominal",
         hold: 6,
         detail: message
      });
      return true;
   }
}
