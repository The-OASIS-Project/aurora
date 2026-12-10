import { describe, expect, it } from "vitest";
import type { ScheduleEvent } from "../ingest/ingest.ts";
import {
   clockLine,
   countdown,
   groupSchedule,
   kindText,
   repeats,
   timerLeft,
   todayItems,
   whenText
} from "./schedule-model.ts";

const TZ = "America/New_York";
/* Wed 9 Dec 2026, 3:00 PM in New York (20:00 UTC). */
const NOW = Date.UTC(2026, 11, 9, 20, 0, 0) / 1000;
const at = (h: number, m: number, day = 9): number => Date.UTC(2026, 11, day, h + 5, m) / 1000; // NY = UTC-5

let nextId = 1;
const ev = (o: Partial<ScheduleEvent>): ScheduleEvent => ({
   id: nextId++,
   kind: "reminder",
   status: "pending",
   name: "x",
   message: "",
   fireAt: 0,
   effectiveFireAt: 0,
   durationSec: 0,
   recurrence: "once",
   recurrenceDays: [],
   instructions: "",
   runs: [],
   deliverTo: "",
   sayAloud: "",
   ...o
});

describe("groupSchedule", () => {
   it("puts each event where it belongs, in the user's zone", () => {
      const missed = ev({ status: "missed", name: "Take medication", fireAt: at(9, 0) });
      const ringing = ev({ status: "ringing", kind: "alarm", name: "Leave", effectiveFireAt: NOW });
      const timer = ev({
         kind: "timer",
         name: "Pasta",
         effectiveFireAt: NOW + 252,
         durationSec: 600
      });
      const vet = ev({ name: "Call the vet", effectiveFireAt: at(15, 30) });
      const lights = ev({ kind: "task", name: "Porch lights", effectiveFireAt: at(23, 0) });
      const wake = ev({ kind: "alarm", name: "Wake up", effectiveFireAt: at(7, 0, 10) });
      const passport = ev({ name: "Renew passport", effectiveFireAt: at(10, 0, 12) });
      const g = groupSchedule([lights, passport, missed, wake, ringing, vet, timer], NOW, TZ);
      expect(g.needsYou.map((e) => e.name)).toEqual(["Leave", "Take medication"]);
      expect(g.running.map((e) => e.name)).toEqual(["Pasta"]);
      /* A briefing DAWN marks ringing is running: it needs nothing from the user. */
      const briefing = ev({ status: "ringing", kind: "briefing", effectiveFireAt: NOW });
      const g2 = groupSchedule([briefing], NOW, TZ);
      expect(g2.needsYou).toHaveLength(0);
      expect(g2.running).toEqual([briefing]);
      expect(g.today.map((e) => e.name)).toEqual(["Call the vet", "Porch lights"]);
      expect(g.tomorrow.map((e) => e.name)).toEqual(["Wake up"]);
      expect(g.later.map((e) => e.name)).toEqual(["Renew passport"]);
   });

   it("reads 11:30 PM New York as today, though it's tomorrow in UTC", () => {
      const late = ev({ name: "Late", effectiveFireAt: at(23, 30) });
      expect(groupSchedule([late], NOW, TZ).today).toHaveLength(1);
      expect(groupSchedule([late], NOW, "UTC").tomorrow).toHaveLength(1);
   });
});

describe("wording", () => {
   it("says when, plainly", () => {
      expect(whenText(ev({ effectiveFireAt: at(15, 30) }), NOW, TZ)).toEqual({ main: "3:30 PM" });
      expect(whenText(ev({ effectiveFireAt: at(23, 0) }), NOW, TZ)).toEqual({ main: "11:00 PM" });
      expect(whenText(ev({ effectiveFireAt: at(10, 0, 12) }), NOW, TZ).sub).toBe("10:00 AM");
      expect(whenText(ev({ status: "missed", fireAt: at(9, 0) }), NOW, TZ).main).toBe(
         "Missed at 9:00 AM"
      );
      expect(whenText(ev({ status: "snoozed", effectiveFireAt: at(15, 10) }), NOW, TZ).main).toBe(
         "Snoozed until 3:10 PM"
      );
      expect(whenText(ev({ status: "ringing", kind: "briefing" }), NOW, TZ).main).toBe(
         "Running now"
      );
   });

   it("names the kind and how it repeats", () => {
      expect(kindText(ev({ kind: "alarm", recurrence: "weekdays" }))).toBe("Alarm, weekdays");
      expect(kindText(ev({ kind: "task", recurrence: "daily" }))).toBe("Task, every day");
      expect(
         kindText(ev({ kind: "alarm", recurrence: "custom", recurrenceDays: ["mon", "wed"] }))
      ).toBe("Alarm, Mon, Wed");
      expect(kindText(ev({}))).toBe("Reminder");
      expect(repeats(ev({ recurrence: "weekly" }))).toBe(true);
      expect(repeats(ev({ recurrence: "once" }))).toBe(false);
   });
});

describe("timers and the clock line", () => {
   it("counts a timer down", () => {
      expect(timerLeft(ev({ effectiveFireAt: NOW + 252, durationSec: 600 }), NOW)).toEqual({
         left: 252,
         fraction: 0.42
      });
      expect(countdown(252)).toBe("4:12");
      expect(countdown(252, true)).toBe("04:12");
      expect(countdown(3852)).toBe("1:04:12");
   });

   it("says what's running, what was missed and what's next, or nothing", () => {
      const events = [
         ev({ kind: "timer", name: "Pasta", effectiveFireAt: NOW + 252, durationSec: 600 }),
         ev({ status: "missed", fireAt: at(9, 0) }),
         ev({ name: "Wake up", effectiveFireAt: at(7, 0, 10) })
      ];
      expect(clockLine(events, NOW, TZ)).toEqual({
         timer: { name: "Pasta", left: 252, fraction: 0.42 },
         missed: 1,
         next: { name: "Wake up", at: "7:00 AM tomorrow" }
      });
      expect(clockLine([], NOW, TZ)).toBeNull();
   });

   it("keeps timers off the Today timeline", () => {
      const items = todayItems(
         [
            ev({ kind: "timer", effectiveFireAt: NOW + 60 }),
            ev({ name: "Vet", effectiveFireAt: at(15, 30) })
         ],
         NOW,
         TZ
      );
      expect(items.map((e) => e.name)).toEqual(["Vet"]);
   });
});
