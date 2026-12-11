import { describe, expect, it } from "vitest";
import type { CalendarEvent, ScheduleEvent } from "../ingest/ingest.ts";
import {
   agenda,
   dayLabel,
   gridWindow,
   itemsByDay,
   marks,
   monthGrid,
   weekStart
} from "./month-model.ts";
import { whenText } from "./event-details.ts";

const NY = "America/New_York";
const ev = (o: Partial<CalendarEvent>): CalendarEvent => ({
   id: 1,
   calendarId: 1,
   summary: "Thing",
   location: "",
   start: 0,
   end: 0,
   allDay: false,
   startDate: "",
   endDate: "",
   cancelled: false,
   isOverride: false,
   ...o
});
const dawn = (o: Partial<ScheduleEvent>): ScheduleEvent => ({
   id: 9,
   kind: "alarm",
   status: "pending",
   name: "Wake up",
   message: "",
   fireAt: 0,
   effectiveFireAt: 0,
   durationSec: 0,
   recurrence: "weekdays",
   recurrenceDays: [],
   instructions: "",
   runs: [],
   deliverTo: "",
   sayAloud: "",
   ...o
});
/* An instant in New York (EST, UTC-5, in December). */
const nyAt = (y: number, m: number, d: number, h = 0, mi = 0): number =>
   Date.UTC(y, m - 1, d, h + 5, mi) / 1000;

describe("the month grid", () => {
   it("is six weeks from the week holding the 1st, starting on the locale's first day", () => {
      const sun = monthGrid(2026, 12, NY, 0);
      expect(sun).toHaveLength(42);
      expect([sun[0].key, sun[2].key, sun[41].key]).toEqual([
         "2026-11-29",
         "2026-12-01",
         "2027-01-09"
      ]);
      expect(sun[2].inMonth && !sun[0].inMonth).toBe(true);
      const mon = monthGrid(2026, 12, NY, 1);
      expect(mon[0].key).toBe("2026-11-30");
      expect(weekStart("en-US")).toBe(0);
   });

   it("knows each day's midnights in the user's zone, across a clock change", () => {
      const nov = monthGrid(2026, 11, NY, 0); // clocks go back on Sunday, November 1
      const d = nov.find((x) => x.key === "2026-11-01")!;
      expect(d.end - d.start).toBe(25 * 3600);
      expect(gridWindow(nov)).toEqual({ start: nov[0].start, end: nov[41].end });
   });
});

describe("what falls on each day", () => {
   const days = monthGrid(2026, 12, NY, 0);

   it("a timed event on every day it overlaps; an all-day one up to its iCal end date", () => {
      const late = ev({ id: 1, start: nyAt(2026, 12, 18, 22), end: nyAt(2026, 12, 19, 1) });
      const conf = ev({ id: 2, allDay: true, startDate: "2026-12-14", endDate: "2026-12-17" });
      const single = ev({ id: 3, allDay: true, startDate: "2026-12-24", endDate: "" });
      const by = itemsByDay(days, [late, conf, single], []);
      expect(by.get("2026-12-18")).toEqual([late]);
      expect(by.get("2026-12-19")).toEqual([late]);
      expect(["14", "15", "16", "17"].map((d) => by.get(`2026-12-${d}`)!.length)).toEqual([
         1, 1, 1, 0
      ]);
      expect(by.get("2026-12-24")).toEqual([single]);
   });

   it("leaves cancelled ones out, puts DAWN's on the day they next fire, all-day first", () => {
      const at9 = ev({ id: 1, start: nyAt(2026, 12, 18, 9), end: nyAt(2026, 12, 18, 10) });
      const off = ev({
         id: 2,
         start: nyAt(2026, 12, 18, 8),
         end: nyAt(2026, 12, 18, 9),
         cancelled: true
      });
      const hol = ev({ id: 3, allDay: true, startDate: "2026-12-18", endDate: "2026-12-19" });
      const wake = dawn({ effectiveFireAt: nyAt(2026, 12, 18, 7) });
      const missed = dawn({ id: 10, status: "missed", effectiveFireAt: nyAt(2026, 12, 18, 6) });
      expect(itemsByDay(days, [at9, off, hol], [wake, missed]).get("2026-12-18")).toEqual([
         hol,
         wake,
         at9
      ]);
   });

   it("marks up to three: DAWN's takes one, then calendar colours, then how many more", () => {
      const colour = (id: number): string => ["", "#111111", "#222222", "#333333"][id];
      const four = [1, 2, 3, 1].map((c, i) => ev({ id: i, calendarId: c, start: i }));
      expect(marks(four, colour)).toEqual({
         dawn: false,
         colours: ["#111111", "#222222", "#333333"],
         more: 0
      });
      expect(marks([...four, dawn({})], colour)).toEqual({
         dawn: true,
         colours: ["#111111", "#222222"],
         more: 1
      });
   });
});

describe("the agenda", () => {
   const days = monthGrid(2026, 12, NY, 0);
   const now = nyAt(2026, 12, 11, 12);

   it("is the rest of this month from today, by day, or the day picked", () => {
      const a = ev({ id: 1, start: nyAt(2026, 12, 4, 9), end: nyAt(2026, 12, 4, 10) });
      const b = ev({ id: 2, start: nyAt(2026, 12, 12, 9), end: nyAt(2026, 12, 12, 10) });
      const by = itemsByDay(days, [a, b], []);
      expect(agenda(days, by, now, NY, null).map((g) => g.day.key)).toEqual(["2026-12-12"]);
      expect(agenda(days, by, now, NY, "2026-12-04").map((g) => g.items)).toEqual([[a]]);
      expect(
         dayLabel(
            days.find((d) => d.key === "2026-12-12")!,
            now,
            NY
         )
      ).toBe("Tomorrow");
      expect(
         dayLabel(
            days.find((d) => d.key === "2026-12-14")!,
            now,
            NY
         )
      ).toBe("Mon, Dec 14");
   });

   it("is the whole month when another month is shown", () => {
      const jan = monthGrid(2027, 1, NY, 0);
      const e = ev({ start: nyAt(2027, 1, 2, 9), end: nyAt(2027, 1, 2, 10) });
      expect(agenda(jan, itemsByDay(jan, [e], []), now, NY, null)).toHaveLength(1);
   });
});

describe("an event's details", () => {
   it("say when, in words: one day, a range of days, or times on one or two days", () => {
      expect(
         whenText(ev({ allDay: true, startDate: "2026-12-18", endDate: "2026-12-19" }), NY)
      ).toBe("All day, Friday, December 18");
      expect(
         whenText(ev({ allDay: true, startDate: "2027-03-15", endDate: "2027-03-20" }), NY)
      ).toBe("All day, Monday, March 15 to Friday, March 19");
      const lunch = ev({ start: nyAt(2026, 12, 18, 12, 30), end: nyAt(2026, 12, 18, 13, 30) });
      expect(whenText(lunch, NY)).toMatch(/^Friday, December 18, 12:30\sPM to 1:30\sPM$/);
      const late = ev({ start: nyAt(2026, 12, 18, 22), end: nyAt(2026, 12, 19, 1) });
      expect(whenText(late, NY)).toMatch(/to Saturday, December 19, 1:00\sAM$/);
   });
});
