/* The calendar panel's Month tab, as data: the 42 days a month grid shows, which events fall on
   each day, the marks a day shows, and the agenda below the grid. Pure functions of their inputs;
   every date is a day in the user's zone (DAWN's), never the browser box's. */

import type { CalendarEvent, ScheduleEvent } from "../ingest/ingest.ts";
import { dayStart, isoDate } from "../util/time.ts";
import { safeTimeZone } from "../util/tz.ts";

export interface GridDay {
   key: string; // "YYYY-MM-DD"
   y: number;
   m: number; // 1..12
   d: number;
   start: number; // its first instant, epoch seconds
   end: number; // the next day's first instant
   inMonth: boolean;
}

export type DayItem = CalendarEvent | ScheduleEvent;
export const isDawn = (x: DayItem): x is ScheduleEvent => "effectiveFireAt" in x;

/* The first day of the week for a locale, 0 (Sunday) to 6, as the locale's calendar has it
   (Intl's week info, where the browser has it); Sunday otherwise, as in DAWN's own page. */
export function weekStart(locale?: string): number {
   try {
      const loc = new Intl.Locale(locale ?? navigator.language) as Intl.Locale & {
         getWeekInfo?: () => { firstDay?: number };
         weekInfo?: { firstDay?: number };
      };
      const first = (loc.getWeekInfo?.() ?? loc.weekInfo)?.firstDay;
      if (typeof first === "number" && first >= 1 && first <= 7) return first % 7;
   } catch {
      /* an unknown locale: the default */
   }
   return 0;
}

/* The six weeks a grid shows for month `m` (1..12) of `y`, from the week holding its 1st. */
export function monthGrid(y: number, m: number, tz: string, firstDay: number): GridDay[] {
   const zone = safeTimeZone(tz);
   const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() - firstDay + 7) % 7;
   const days: GridDay[] = [];
   for (let i = 0; i < 42; i++) {
      const at = new Date(Date.UTC(y, m - 1, 1 - lead + i));
      const [dy, dm, dd] = [at.getUTCFullYear(), at.getUTCMonth() + 1, at.getUTCDate()];
      days.push({
         key: `${dy}-${String(dm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`,
         y: dy,
         m: dm,
         d: dd,
         start: dayStart(dy, dm, dd, zone),
         end: dayStart(dy, dm, dd + 1, zone),
         inMonth: dm === m
      });
   }
   return days;
}

/* The window to ask DAWN for: the grid's first instant to its last day's end. */
export const gridWindow = (days: GridDay[]): { start: number; end: number } => ({
   start: days[0].start,
   end: days[days.length - 1].end
});

/* A date key ("YYYY-MM-DD") plus n days. */
const addDays = (key: string, n: number): string => {
   const [y, m, d] = key.split("-").map(Number);
   const t = new Date(Date.UTC(y, m - 1, d + n));
   return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
};
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/* The days of the grid each item falls on. A timed event: every day it overlaps (one with no
   length, its start's day). An all-day event: its dates, from start_date up to the iCal-exclusive
   end_date (a missing or not-later end_date: one day). DAWN's own items: the day they next fire.
   Cancelled occurrences are left out, as in DAWN's own page. */
export function itemsByDay(
   days: GridDay[],
   events: CalendarEvent[],
   dawn: ScheduleEvent[]
): Map<string, DayItem[]> {
   const by = new Map<string, DayItem[]>(days.map((d) => [d.key, []]));
   const put = (key: string, item: DayItem): void => void by.get(key)?.push(item);
   for (const e of events) {
      if (e.cancelled) continue;
      if (e.allDay && DATE_KEY.test(e.startDate)) {
         const last =
            DATE_KEY.test(e.endDate) && e.endDate > e.startDate
               ? addDays(e.endDate, -1)
               : e.startDate;
         const first = e.startDate > days[0].key ? e.startDate : days[0].key;
         const end = last < days[days.length - 1].key ? last : days[days.length - 1].key;
         for (let k = first; k <= end; k = addDays(k, 1)) put(k, e);
         continue;
      }
      for (const day of days) {
         const overlaps =
            e.end > e.start
               ? e.start < day.end && e.end > day.start
               : e.start >= day.start && e.start < day.end;
         if (overlaps) put(day.key, e);
      }
   }
   for (const s of dawn) {
      if (s.status === "missed") continue;
      const day = days.find((d) => s.effectiveFireAt >= d.start && s.effectiveFireAt < d.end);
      if (day) put(day.key, s);
   }
   for (const list of by.values()) list.sort(byTime);
   return by;
}

/* All-day first, then by time (the Today tab's order). */
function byTime(a: DayItem, b: DayItem): number {
   const allDay = (x: DayItem): boolean => !isDawn(x) && x.allDay;
   const at = (x: DayItem): number => (isDawn(x) ? x.effectiveFireAt : x.start);
   if (allDay(a) !== allDay(b)) return allDay(a) ? -1 : 1;
   return at(a) - at(b);
}

/* What a day's cell shows: DAWN's mark if any of its items are DAWN's (one of three), then the
   colours of its calendars in time order, each once, and how many items that leaves unshown. */
export function marks(
   items: DayItem[],
   colourOf: (calendarId: number) => string
): { dawn: boolean; colours: string[]; more: number } {
   const dawn = items.some(isDawn);
   const room = dawn ? 2 : 3;
   const colours: string[] = [];
   let shown = 0;
   for (const x of items) {
      if (isDawn(x)) continue;
      const c = colourOf(x.calendarId);
      if (colours.length < room && !colours.includes(c)) colours.push(c);
      if (colours.includes(c)) shown++;
   }
   const cal = items.filter((x) => !isDawn(x)).length;
   return { dawn, colours, more: Math.max(0, cal - shown) };
}

/* The agenda's day heading: "Today", "Tomorrow", else "Mon, Dec 14" (in the user's zone). */
export function dayLabel(day: GridDay, now: number, tz: string): string {
   const today = isoDate(now, tz);
   if (day.key === today) return "Today";
   if (day.key === addDays(today, 1)) return "Tomorrow";
   return new Date(Date.UTC(day.y, day.m - 1, day.d)).toLocaleDateString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      timeZone: "UTC", // the date is already the user's; UTC only reads it back as it is
      calendar: "gregory" // the grid's calendar, whatever the locale's own
   });
}

/* The agenda below the grid: the picked day alone, else every day of the month with something on
   it, from today on in today's month. */
export function agenda(
   days: GridDay[],
   by: Map<string, DayItem[]>,
   now: number,
   tz: string,
   picked: string | null
): Array<{ day: GridDay; items: DayItem[] }> {
   const today = isoDate(now, tz);
   const from = days.some((d) => d.inMonth && d.key === today) ? today : "";
   return days
      .filter((d) => (picked ? d.key === picked : d.inMonth && d.key >= from))
      .map((day) => ({ day, items: by.get(day.key) ?? [] }))
      .filter((g) => picked !== null || g.items.length > 0);
}
