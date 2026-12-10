// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SchedulerFeed } from "./scheduler-feed.ts";
import { AlarmsFeed } from "./alarms-feed.ts";
import type { AlarmChime } from "../audio/alarm-chime.ts";

const sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
const send = (m: object): boolean => (sent.push(m as (typeof sent)[number]), true);
const schedule = { setEvents: vi.fn(), setStale: vi.fn(), writeFailed: vi.fn() };
const spike = vi.fn();
let refs = true;
const feed = (): SchedulerFeed =>
   new SchedulerFeed(
      send,
      () => ({ schedule }),
      () => refs,
      spike
   );

beforeEach(() => {
   vi.useFakeTimers();
   sent.length = 0;
   refs = true;
   vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe("the schedule feed", () => {
   it("lists on connect, and again (once) after a burst of changes", () => {
      const f = feed();
      f.linkUp();
      expect(sent).toEqual([{ type: "scheduler_action", payload: { action: "list" } }]);
      f.onFrame("scheduler_events_changed", {});
      f.onFrame("scheduler_events_changed", {});
      vi.advanceTimersByTime(300);
      expect(sent).toHaveLength(2);
   });

   it("shows DAWN's list, and keeps it (out of date) when a list is refused or the link goes", () => {
      const f = feed();
      f.onFrame("scheduler_events_response", {
         success: true,
         events: [{ id: 1, event_type: "alarm", status: "pending", name: "Wake up" }]
      });
      expect(schedule.setEvents).toHaveBeenCalledWith([expect.objectContaining({ id: 1 })]);
      f.onFrame("scheduler_events_response", { success: false });
      f.linkDown();
      expect(schedule.setStale).toHaveBeenCalledTimes(2);
      expect(schedule.setEvents).toHaveBeenCalledTimes(1);
   });

   it("names each write, and a refusal brings its row's button back with DAWN's reason", () => {
      const f = feed();
      f.cancel(7, true);
      f.cancel(8, false);
      f.clearMissed(9);
      f.setInstructions(10, "Short.");
      f.respond(11, "snooze", 10);
      f.respond(12, "dismiss");
      const p = sent.map((m) => m.payload);
      expect(p.map((x) => x.action)).toEqual([
         "cancel_occurrence",
         "cancel",
         "clear_missed",
         "update",
         "snooze",
         "dismiss"
      ]);
      expect(p[4]).toMatchObject({ event_id: 11, snooze_minutes: 10, req: expect.any(String) });
      expect(f.settleRefusal({ req: p[5].req, message: "Not ringing" })).toBe(true);
      expect(schedule.writeFailed).toHaveBeenCalledWith(12); // Dismissing… comes back too
      expect(p[3]).toMatchObject({ event_id: 10, instructions: "Short." });
      expect(
         f.settleRefusal({
            req: p[1].req,
            code: "ALREADY_RESOLVED",
            message: "Event already fired"
         })
      ).toBe(true);
      expect(schedule.writeFailed).toHaveBeenCalledWith(8);
      expect(spike).toHaveBeenCalledWith(
         "schedule-refused-8",
         "schedule",
         "Schedule not changed",
         expect.objectContaining({ detail: "Event already fired" })
      );
      /* A new list settles what's left; a refusal naming one of them is then not this feed's. */
      f.onFrame("scheduler_events_response", { success: true, events: [] });
      expect(f.settleRefusal({ req: p[0].req, message: "x" })).toBe(false);
   });

   it("sends no req to a DAWN without request_refs, and reads the list again after it", () => {
      refs = false;
      feed().cancel(7, false);
      expect(sent.map((m) => m.payload)).toEqual([
         { action: "cancel", event_id: 7 },
         { action: "list" } // done or refused, the row is redrawn as DAWN has it
      ]);
   });
});

describe("the alarm feed's part", () => {
   const chime = {
      startLoop: vi.fn(),
      stopLoop: vi.fn(),
      playChime: vi.fn()
   } as unknown as AlarmChime;
   const notifications = { remove: vi.fn() };
   const alarms = (): AlarmsFeed =>
      new AlarmsFeed(send, () => ({ notifications }) as never, vi.fn(), chime);

   it("tells DAWN a missed replay was seen when its notice is closed", () => {
      const a = alarms();
      a.onFrame("scheduler_notification", {
         event_id: 5,
         event_type: "alarm",
         status: "ringing",
         name: "Take medication",
         missed: true,
         missed_notif_id: 31
      });
      a.dismiss("scheduler-5");
      expect(sent).toEqual([
         {
            type: "scheduler_action",
            payload: { action: "dismiss_missed", missed_notif_id: 31, event_id: 5 }
         }
      ]);
   });

   it("clears a missed replay's notice when the schedule's Got it clears the event", () => {
      const a = alarms();
      a.onFrame("scheduler_notification", {
         event_id: 5,
         status: "ringing",
         missed: true,
         missed_notif_id: 31
      });
      a.missedCleared(5);
      expect(sent[0].payload).toMatchObject({ action: "dismiss_missed", missed_notif_id: 31 });
      expect(notifications.remove).toHaveBeenCalledWith("scheduler-5");
      a.missedCleared(6); // no replay up: nothing sent
      expect(sent).toHaveLength(1);
   });

   it("answers a ringing event from the schedule even if this tab never saw it ring", () => {
      alarms().respond(12, "snooze", 10);
      expect(sent[0].payload).toEqual({ action: "snooze", event_id: 12, snooze_minutes: 10 });
   });
});
