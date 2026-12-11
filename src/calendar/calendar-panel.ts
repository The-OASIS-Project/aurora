/*
 * The calendar panel (brief: a calm "today" agenda, not a full planner). A
 * standalone movable card like the music player: it renders itself in the
 * machined phosphor language, shows the day's occurrences from DAWN's calendar
 * cache, and is grab-to-move with a persisted position. Read-only (no mutation
 * surface); it reflects `calendar_upcoming_events` and refreshes on the ingest's
 * `calendar_events_changed`-driven refetch.
 *
 * Colors: everything is phosphor tokens EXCEPT a small per-event dot, which uses
 * the owning calendar's real CalDAV color so a multi-calendar day reads at a
 * glance. That color is server data, so it is validated as a hex literal before it
 * touches CSS; anything else falls back to the accent token.
 */

import type {
   CalendarEvent,
   CalendarInfo,
   CalendarSink,
   ScheduleEvent,
   ScheduleSink
} from "../ingest/ingest.ts";
import { dawnMark } from "./dawn-mark.ts";
import { groupSchedule, kindText, todayItems } from "./schedule-model.ts";
import { ScheduleView, type ScheduleControls } from "./schedule-view.ts";
import { makeMovable } from "../render/movable.ts";
import { makeListCard } from "../render/list-card.ts";
import { addCorners } from "../render/corners.ts";
import { makeVisibility } from "../render/visibility.ts";
import { safeTimeZone } from "../util/tz.ts";

export interface CalendarPanelController extends CalendarSink {
   /* The Schedule tab's feed (DAWN's scheduler list). */
   schedule: ScheduleSink;
   /* User show/hide (Panels menu), independent of whether the day has events. */
   isVisible(): boolean;
   setVisible(on: boolean): void;
   /* Show the panel on its Schedule tab (the clock's line asks). */
   showSchedule(): void;
   /* DAWN's schedule as last listed, for the clock's line. */
   scheduleEvents(): ScheduleEvent[];
   destroy(): void;
}

const VISIBLE_KEY = "dawn.hero.calendarShown";
const LIST_H_KEY = "dawn.hero.calendarListH"; // persisted list max-height (grip resize)
const TAB_KEY = "dawn.hero.calendarTab"; // the tab last shown, per browser
type Tab = "today" | "schedule";
/* CalDAV colors are server strings; only accept a plain hex literal before using
   one as a color, so a malformed/hostile value can never inject into the style. */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/* Format in the user's tz (from DAWN) so times match the clock, not the browser box's
   zone. An empty tz falls back to the browser's local zone. */
function fmtTime(epochSec: number, tz: string): string {
   return new Date(epochSec * 1000).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      timeZone: tz || undefined
   });
}

function fmtDay(d: Date, tz: string): string {
   return d.toLocaleDateString([], {
      weekday: "long",
      month: "short",
      day: "numeric",
      timeZone: tz || undefined
   });
}

export function mountCalendarPanel(
   root: HTMLElement,
   controls: ScheduleControls
): CalendarPanelController {
   const el = document.createElement("div");
   el.id = "calendar";
   el.className = "calendar";
   addCorners(el);

   const head = document.createElement("div");
   head.className = "calendar-head";
   /* Two tabs: Today (the calendar and DAWN's own items in one timeline) and Schedule (DAWN's
      whole schedule, to act on). Arrow keys move between them. */
   const tabs = document.createElement("div");
   tabs.className = "calendar-tabs";
   tabs.setAttribute("role", "tablist");
   const tabBtn = (label: string): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "calendar-tab";
      b.setAttribute("role", "tab");
      b.textContent = label;
      b.id = `calendar-tab-${label.toLowerCase()}`;
      b.setAttribute("aria-controls", "calendar-list");
      tabs.appendChild(b);
      return b;
   };
   const todayTab = tabBtn("Today");
   const scheduleTab = tabBtn("Schedule");
   const badge = document.createElement("span");
   badge.className = "calendar-badge";
   badge.hidden = true;
   scheduleTab.appendChild(badge);
   const dateEl = document.createElement("div");
   dateEl.className = "calendar-date";
   head.append(tabs, dateEl);

   const list = document.createElement("div");
   list.className = "calendar-list";
   list.id = "calendar-list";
   list.setAttribute("role", "tabpanel");

   el.append(head, list);
   root.appendChild(el);

   /* Sizing / overflow-fade / grip-resize / hover-expand are shared across the movable
      ambient cards (see list-card.ts): it owns the bottom grip and toggles the
      `lcard-resized` class the CSS keys the full-text (wrapped location) reveal off. */
   const card = makeListCard(el, list, { storageKey: LIST_H_KEY });

   /* Grab-and-move: user-arrangeable like the music player. The whole card is a drag
      handle EXCEPT the resize grip; position is persisted. */
   const disposeMovable = makeMovable(el, {
      storageKey: "dawn.hero.calendarPos",
      ignore: "button, .lcard-grip", // a shaky press on a tab or a row's button presses it
      flow: { order: 10, fit: card.fit }
   });

   /* User visibility (Panels menu), persisted. Always shown by default; when shown
      the card stays put even on an empty day ("Nothing scheduled"). */
   const vis = makeVisibility(el, { storageKey: VISIBLE_KEY, offClass: "calendar-off" });

   /* --- state ------------------------------------------------------------- */
   const colors = new Map<number, string>(); // calendarId -> raw CalDAV color
   let events: CalendarEvent[] = [];
   let truncated = false;
   let tz = ""; // user's IANA tz from DAWN; "" => browser-local fallback
   let unsupported = false; // this DAWN has no calendar (UNKNOWN_TYPE)
   let schedule: ScheduleEvent[] = [];
   let staleAt = 0; // when the shown schedule was listed, while it's out of date (0: fresh)
   let listedAt = 0;
   let tab: Tab = ((): Tab => {
      try {
         return localStorage.getItem(TAB_KEY) === "schedule" ? "schedule" : "today";
      } catch {
         return "today";
      }
   })();
   const nowSec = (): number => Math.floor(Date.now() / 1000);
   const view = new ScheduleView(controls, () => render());

   const selectTab = (t: Tab, focus = false): void => {
      if (t !== "schedule") view.hidden();
      tab = t;
      try {
         localStorage.setItem(TAB_KEY, t);
      } catch {
         /* a per-browser nicety: fine without */
      }
      render();
      if (focus) (t === "today" ? todayTab : scheduleTab).focus();
   };
   todayTab.addEventListener("click", () => selectTab("today"));
   scheduleTab.addEventListener("click", () => selectTab("schedule"));
   tabs.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      selectTab(tab === "today" ? "schedule" : "today", true);
   });

   /* One of DAWN's own items on the Today timeline: its mark, time and name. A click opens the
      Schedule tab, where it can be acted on. */
   const dawnRow = (item: ScheduleEvent): HTMLElement => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "calendar-event calendar-dawn";
      row.title = `${kindText(item)}: open in Schedule`;
      const when = document.createElement("span");
      when.className = "calendar-when";
      when.textContent = fmtTime(item.effectiveFireAt, tz);
      const summary = document.createElement("span");
      summary.className = "calendar-summary";
      summary.textContent = item.name || "(untitled)";
      row.append(dawnMark("calendar-mark"), when, summary);
      row.addEventListener("click", () => selectTab("schedule", true)); // the row goes: focus follows
      return row;
   };

   const render = (): void => {
      dateEl.textContent = fmtDay(new Date(), tz);
      for (const [b, t] of [
         [todayTab, "today"],
         [scheduleTab, "schedule"]
      ] as const) {
         b.setAttribute("aria-selected", String(tab === t));
         b.tabIndex = tab === t ? 0 : -1;
         b.classList.toggle("on", tab === t);
      }
      list.setAttribute("aria-labelledby", tab === "today" ? todayTab.id : scheduleTab.id);
      /* How many need the user, on the Schedule tab: it never switches tabs by itself. */
      const needs = groupSchedule(schedule, nowSec(), tz).needsYou.length;
      badge.hidden = needs === 0;
      badge.textContent = String(needs);
      scheduleTab.setAttribute(
         "aria-label",
         needs ? `Schedule, ${needs} need${needs === 1 ? "s" : ""} you` : "Schedule"
      );
      if (tab === "schedule") {
         view.render(list, schedule, nowSec(), tz, staleAt ? { at: staleAt } : null);
         card.refresh();
         return;
      }
      list.replaceChildren();
      const dawnItems = todayItems(schedule, nowSec(), tz);

      if (events.length === 0 && dawnItems.length === 0) {
         const empty = document.createElement("div");
         empty.className = "calendar-empty";
         empty.textContent = unsupported
            ? "Calendar isn't available on this DAWN"
            : "Nothing scheduled";
         list.appendChild(empty);
         card.refresh();
         return;
      }

      /* All-day events first, then the timed ones and DAWN's own items by time. */
      const timeline: Array<CalendarEvent | ScheduleEvent> = [...events, ...dawnItems];
      const at = (x: CalendarEvent | ScheduleEvent): number =>
         "effectiveFireAt" in x ? x.effectiveFireAt : x.start;
      const allDay = (x: CalendarEvent | ScheduleEvent): boolean => "allDay" in x && x.allDay;
      timeline.sort((a, b) => (allDay(a) === allDay(b) ? at(a) - at(b) : allDay(a) ? -1 : 1));
      timeline.forEach((item, i) => {
         if (i > 0) {
            const divider = document.createElement("div");
            divider.className = "calendar-divider";
            list.appendChild(divider);
         }
         if ("effectiveFireAt" in item) {
            list.appendChild(dawnRow(item));
            return;
         }
         const ev = item;
         const row = document.createElement("div");
         row.className = "calendar-event";
         if (ev.cancelled) row.classList.add("cancelled");

         const dot = document.createElement("span");
         dot.className = "calendar-dot";
         const color = colors.get(ev.calendarId);
         if (color && HEX_COLOR.test(color)) dot.style.setProperty("--dot", color);

         const when = document.createElement("span");
         when.className = "calendar-when";
         when.textContent = ev.allDay ? "All day" : fmtTime(ev.start, tz);

         const summary = document.createElement("span");
         summary.className = "calendar-summary";
         summary.textContent = ev.summary || "(untitled)";

         row.append(dot, when, summary);
         if (ev.location) {
            const loc = document.createElement("div");
            loc.className = "calendar-loc";
            /* Split on commas into non-breaking segments so the address wraps AFTER a
               comma ("... Forsyth 12," / "350 Peachtree Pkwy," / ...) rather than mid
               phrase. The comma stays with its segment; the space between segments is
               the only break opportunity. */
            const parts = ev.location
               .split(",")
               .map((s) => s.trim())
               .filter(Boolean);
            parts.forEach((part, i) => {
               const seg = document.createElement("span");
               seg.className = "calendar-loc-seg";
               seg.textContent = i < parts.length - 1 ? `${part},` : part;
               loc.appendChild(seg);
               if (i < parts.length - 1) loc.appendChild(document.createTextNode(" "));
            });
            row.appendChild(loc);
         }
         list.appendChild(row);
      });

      if (truncated) {
         const more = document.createElement("div");
         more.className = "calendar-more";
         more.textContent = "More events not shown";
         list.appendChild(more);
      }
      card.refresh();
   };
   render();

   /* A running timer counts down each second; the minute the clock turns, the groups and the
      Today timeline are drawn again (a day rolls over at midnight). Only while the panel shows. */
   let lastMinute = Math.floor(nowSec() / 60);
   const ticker = window.setInterval(() => {
      if (!vis.isVisible() || document.hidden) return;
      const now = nowSec();
      if (Math.floor(now / 60) !== lastMinute) {
         lastMinute = Math.floor(now / 60);
         render();
      } else if (tab === "schedule") view.tick(list, schedule, now);
   }, 1000);

   const controller: CalendarPanelController = {
      setUnsupported: (on) => {
         if (on === unsupported) return;
         unsupported = on;
         if (on) events = []; // a calendar this DAWN doesn't have: nothing left from before stays up
         render();
      },
      setCalendars: (calendars: CalendarInfo[]) => {
         colors.clear();
         for (const c of calendars) colors.set(c.id, c.color);
         render();
      },
      setEvents: (evs, trunc) => {
         events = evs;
         truncated = trunc;
         render();
      },
      setTimezone: (zone) => {
         /* Validate before use: an invalid IANA zone makes toLocaleString throw, which
            would break the render. safeTimeZone falls back to browser-local ("" here). */
         tz = safeTimeZone(zone) ?? "";
         render();
      },
      schedule: {
         setEvents: (evs) => {
            schedule = evs;
            listedAt = nowSec();
            staleAt = 0;
            view.listArrived(evs);
            render();
         },
         setStale: (on) => {
            staleAt = on ? listedAt || nowSec() : 0;
            render();
         },
         writeFailed: (eventId) => {
            view.writeFailed(eventId);
            render();
         }
      },
      showSchedule: () => {
         vis.setVisible(true);
         selectTab("schedule");
      },
      scheduleEvents: () => schedule,
      isVisible: vis.isVisible,
      setVisible: (on: boolean) => {
         if (!on) view.hidden();
         vis.setVisible(on);
      },
      destroy: () => {
         window.clearInterval(ticker);
         view.destroy();
         card.destroy();
         disposeMovable();
         el.remove();
      }
   };
   return controller;
}
