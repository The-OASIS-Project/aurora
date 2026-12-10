/* The user's schedule as the calendar panel and the clock show it: grouped by what needs doing
   and when, worded for people, in DAWN's user zone. Pure: `now` is passed in (epoch seconds). */

import type { ScheduleEvent } from "../ingest/ingest.ts";
import { dayOffset } from "../util/time.ts";
import { safeTimeZone } from "../util/tz.ts";

export interface ScheduleGroups {
   needsYou: ScheduleEvent[]; // a ringing alarm, timer or reminder first, then missed
   running: ScheduleEvent[]; // timers counting down, and a task or briefing running now
   today: ScheduleEvent[];
   tomorrow: ScheduleEvent[];
   later: ScheduleEvent[];
}

const upcoming = (e: ScheduleEvent): boolean => e.status === "pending" || e.status === "snoozed";
const isRunningTimer = (e: ScheduleEvent): boolean => e.kind === "timer" && upcoming(e);
/* DAWN marks a task or briefing "ringing" while it runs: it needs nothing from the user. */
const isRunningJob = (e: ScheduleEvent): boolean =>
   e.status === "ringing" && (e.kind === "task" || e.kind === "briefing");
const bySoonest = (a: ScheduleEvent, b: ScheduleEvent): number =>
   a.effectiveFireAt - b.effectiveFireAt;

export function groupSchedule(
   events: ScheduleEvent[],
   now: number,
   tz?: string | null
): ScheduleGroups {
   const g: ScheduleGroups = { needsYou: [], running: [], today: [], tomorrow: [], later: [] };
   for (const e of events) {
      if (isRunningJob(e) || isRunningTimer(e)) g.running.push(e);
      else if (e.status === "ringing" || e.status === "missed") g.needsYou.push(e);
      else {
         const d = dayOffset(e.effectiveFireAt, now, tz);
         (d <= 0 ? g.today : d === 1 ? g.tomorrow : g.later).push(e);
      }
   }
   /* Ringing before missed; missed keep DAWN's order (newest first). */
   g.needsYou.sort((a, b) => Number(b.status === "ringing") - Number(a.status === "ringing"));
   g.running.sort(bySoonest);
   g.today.sort(bySoonest);
   g.tomorrow.sort(bySoonest);
   g.later.sort(bySoonest);
   return g;
}

export function timeOf(epochSec: number, tz?: string | null): string {
   return new Date(epochSec * 1000).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      timeZone: safeTimeZone(tz)
   });
}

/* "Tue" within the coming or past week, else "12 Dec". */
function dayOf(epochSec: number, now: number, tz?: string | null): string {
   const d = Math.abs(dayOffset(epochSec, now, tz));
   return new Date(epochSec * 1000).toLocaleDateString(
      [],
      d < 7
         ? { weekday: "short", timeZone: safeTimeZone(tz) }
         : { weekday: "short", day: "numeric", month: "short", timeZone: safeTimeZone(tz) }
   );
}

/* A row's time: the main line, and a quieter second one when it helps. */
export function whenText(
   e: ScheduleEvent,
   now: number,
   tz?: string | null
): { main: string; sub?: string } {
   const at = timeOf(e.effectiveFireAt, tz);
   if (e.status === "missed") {
      const d = dayOffset(e.fireAt, now, tz);
      return {
         main:
            d === 0
               ? `Missed at ${timeOf(e.fireAt, tz)}`
               : `Missed ${dayOf(e.fireAt, now, tz)} ${timeOf(e.fireAt, tz)}`
      };
   }
   if (e.status === "ringing")
      return { main: e.kind === "task" || e.kind === "briefing" ? "Running now" : "Ringing" };
   if (e.status === "snoozed") return { main: `Snoozed until ${at}` };
   /* Absolute times only: "in 31 min" would go stale on a screen left open. */
   const d = dayOffset(e.effectiveFireAt, now, tz);
   return d >= 2 ? { main: dayOf(e.effectiveFireAt, now, tz), sub: at } : { main: at };
}

const KIND_NAMES: Record<ScheduleEvent["kind"], string> = {
   timer: "Timer",
   alarm: "Alarm",
   reminder: "Reminder",
   task: "Task",
   briefing: "Briefing"
};

/* "Alarm, weekdays", "Task, every day", "Reminder", "Alarm, Mon, Wed". */
export function kindText(e: ScheduleEvent): string {
   const days = e.recurrenceDays.map((d) => d.charAt(0).toUpperCase() + d.slice(1)).join(", ");
   const rec: Record<string, string> = {
      daily: "every day",
      weekdays: "weekdays",
      weekends: "weekends",
      weekly: "every week",
      custom: days
   };
   const r = rec[e.recurrence] ?? "";
   return r ? `${KIND_NAMES[e.kind]}, ${r}` : KIND_NAMES[e.kind];
}

export const repeats = (e: ScheduleEvent): boolean =>
   e.recurrence !== "" && e.recurrence !== "once";

/* A running timer: seconds left and the share of its length still to go (0..1). */
export function timerLeft(e: ScheduleEvent, now: number): { left: number; fraction: number } {
   const left = Math.max(0, Math.round(e.effectiveFireAt - now));
   const fraction = e.durationSec > 0 ? Math.min(1, left / e.durationSec) : 0;
   return { left, fraction };
}

/* "4:12", "1:04:12"; padded ("04:12") for the clock. */
export function countdown(sec: number, pad = false): string {
   const h = Math.floor(sec / 3600);
   const m = Math.floor((sec % 3600) / 60);
   const s = sec % 60;
   const two = (n: number): string => String(n).padStart(2, "0");
   if (h > 0) return `${pad ? two(h) : h}:${two(m)}:${two(s)}`;
   return `${pad ? two(m) : m}:${two(s)}`;
}

export interface ClockLine {
   timer?: { name: string; left: number; fraction: number };
   missed: number;
   next?: { name: string; at: string };
}

/* The line under the clock: the soonest running timer, how many were missed, and the next thing
   coming up. Null when there is nothing to say. */
export function clockLine(
   events: ScheduleEvent[],
   now: number,
   tz?: string | null
): ClockLine | null {
   const g = groupSchedule(events, now, tz);
   const missed = g.needsYou.filter((e) => e.status === "missed").length;
   const t = g.running.find((e) => e.kind === "timer");
   const n = g.today[0] ?? g.tomorrow[0] ?? g.later[0];
   const line: ClockLine = { missed };
   if (t) line.timer = { name: t.name, ...timerLeft(t, now) };
   if (n) {
      const d = dayOffset(n.effectiveFireAt, now, tz);
      const at = timeOf(n.effectiveFireAt, tz);
      line.next = {
         name: n.name,
         at: d <= 0 ? at : d === 1 ? `${at} tomorrow` : `${dayOf(n.effectiveFireAt, now, tz)} ${at}`
      };
   }
   return line.timer || line.next || missed ? line : null;
}

/* DAWN's own items for the Today timeline: today's alarms, reminders, tasks and briefings still to
   come (a timer is a countdown, not a point in the day). */
export function todayItems(
   events: ScheduleEvent[],
   now: number,
   tz?: string | null
): ScheduleEvent[] {
   return groupSchedule(events, now, tz).today;
}
