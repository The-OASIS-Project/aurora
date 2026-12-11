/* A calendar event's details, for the pop-over beside the calendar panel: its name, its calendar
   (colour and name), when, and where. Read-only, as DAWN's own page. Every string from DAWN is
   drawn as text. */

import type { CalendarEvent } from "../ingest/ingest.ts";
import { fmtTime, safeColour } from "./calendar-rows.ts";
import { isoDate } from "../util/time.ts";

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/* "Friday, December 18" for a date key (already the user's day). */
function longDate(key: string): string {
   const [y, m, d] = key.split("-").map(Number);
   return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString([], {
      weekday: "long",
      month: "long",
      day: "numeric",
      timeZone: "UTC", // the date is already the user's; UTC only reads it back as it is
      calendar: "gregory" // the grid's calendar, whatever the locale's own
   });
}

/* When it is, in words. All day: its date, or its first and last dates (iCal's end_date is the
   day after the last). Timed: the day and both times, naming the second day if it ends on one. */
export function whenText(ev: CalendarEvent, tz: string): string {
   if (ev.allDay) {
      const first = DATE_KEY.test(ev.startDate) ? ev.startDate : isoDate(ev.start, tz);
      let last = first;
      if (DATE_KEY.test(ev.endDate) && ev.endDate > first) {
         const [y, m, d] = ev.endDate.split("-").map(Number);
         last = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
      }
      return last === first
         ? `All day, ${longDate(first)}`
         : `All day, ${longDate(first)} to ${longDate(last)}`;
   }
   const startDay = isoDate(ev.start, tz);
   const from = `${longDate(startDay)}, ${fmtTime(ev.start, tz)}`;
   if (ev.end <= ev.start) return from;
   const endDay = isoDate(ev.end, tz);
   return endDay === startDay
      ? `${from} to ${fmtTime(ev.end, tz)}`
      : `${from} to ${longDate(endDay)}, ${fmtTime(ev.end, tz)}`;
}

/* The pop-over's content. */
export function eventDetails(
   ev: CalendarEvent,
   calendar: { name: string; colour: string } | undefined,
   tz: string
): HTMLElement[] {
   const el = (cls: string, text: string): HTMLElement => {
      const e = document.createElement("div");
      e.className = cls;
      e.textContent = text;
      return e;
   };
   const out = [el("sched-pop-title", ev.summary || "(untitled)")];
   if (calendar?.name) {
      const line = el("cal-pop-cal", calendar.name);
      const dot = document.createElement("span");
      dot.className = "calendar-dot";
      const colour = safeColour(calendar.colour);
      if (colour) dot.style.setProperty("--dot", colour);
      line.prepend(dot);
      out.push(line);
   }
   out.push(el("sched-pop-label", "When"), el("cal-pop-val", whenText(ev, tz)));
   if (ev.location) out.push(el("sched-pop-label", "Where"), el("cal-pop-val", ev.location));
   return out;
}
