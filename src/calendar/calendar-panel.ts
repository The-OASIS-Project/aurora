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
import { groupSchedule, todayItems } from "./schedule-model.ts";
import { keepFocus, ScheduleView, type ScheduleControls } from "./schedule-view.ts";
import { dawnRow, eventRow, rowEvent } from "./calendar-rows.ts";
import { eventDetails } from "./event-details.ts";
import { MonthView } from "./month-view.ts";
import { weekStart } from "./month-model.ts";
import { openPopover, type Popover } from "./schedule-popover.ts";
import { makeMovable } from "../render/movable.ts";
import { makeListCard } from "../render/list-card.ts";
import { addCorners } from "../render/corners.ts";
import { makeVisibility } from "../render/visibility.ts";
import { safeTimeZone } from "../util/tz.ts";
import { isoDate } from "../util/time.ts";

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
type Tab = "today" | "month" | "schedule";
const TABS: Tab[] = ["today", "month", "schedule"];

function fmtDay(d: Date, tz: string): string {
   return d.toLocaleDateString([], {
      weekday: "long",
      month: "short",
      day: "numeric",
      timeZone: tz || undefined
   });
}

const empty = (text: string, cls = "calendar-empty"): HTMLElement => {
   const e = document.createElement("div");
   e.className = cls;
   e.textContent = text;
   return e;
};

export function mountCalendarPanel(
   root: HTMLElement,
   controls: ScheduleControls,
   /* The window the Month tab shows, to keep read (null: none). */
   calendarRange: (range: { start: number; end: number } | null) => void
): CalendarPanelController {
   const el = document.createElement("div");
   el.id = "calendar";
   el.className = "calendar";
   addCorners(el);

   const head = document.createElement("div");
   head.className = "calendar-head";
   /* Three tabs: Today (the calendar and DAWN's own items in one timeline), Month (the month ahead)
      and Schedule (DAWN's whole schedule, to act on). Arrow keys move between them. */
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
   const monthTab = tabBtn("Month");
   const scheduleTab = tabBtn("Schedule");
   const tabEl: Record<Tab, HTMLButtonElement> = {
      today: todayTab,
      month: monthTab,
      schedule: scheduleTab
   };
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
   const calendars = new Map<number, CalendarInfo>(); // calendarId -> name and raw CalDAV color
   let events: CalendarEvent[] = [];
   let truncated = false;
   let tz = ""; // user's IANA tz from DAWN; "" => browser-local fallback
   let unsupported = false; // this DAWN has no calendar (UNKNOWN_TYPE)
   let schedule: ScheduleEvent[] = [];
   let staleAt = 0; // when the shown schedule was listed, while it's out of date (0: fresh)
   let listedAt = 0;
   let tab: Tab = ((): Tab => {
      try {
         const t = localStorage.getItem(TAB_KEY) as Tab;
         return TABS.includes(t) ? t : "today";
      } catch {
         return "today";
      }
   })();
   const nowSec = (): number => Math.floor(Date.now() / 1000);
   const view = new ScheduleView(controls, () => render());

   /* An event's details, beside the panel; it follows its row across redraws, and goes with it. */
   let details: { key: string; pop: Popover; body: HTMLElement } | null = null;
   const fillDetails = (body: HTMLElement, ev: CalendarEvent): void => {
      const cal = calendars.get(ev.calendarId);
      body.replaceChildren(...eventDetails(ev, cal && { name: cal.name, colour: cal.color }, tz));
   };
   const openDetails = (ev: CalendarEvent, row: HTMLElement): void => {
      const key = row.dataset.key ?? "";
      const again = details?.key === key;
      details?.pop.close();
      if (again) return;
      const body = document.createElement("div");
      body.className = "sched-pop-body";
      fillDetails(body, ev);
      const pop = openPopover({
         anchor: row,
         place: "beside",
         beside: el,
         label: `${ev.summary || "Untitled"}: details`,
         content: body,
         onClose: () => {
            if (details?.pop === pop) details = null;
            if (!document.activeElement || document.activeElement === document.body)
               list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
         }
      });
      details = { key, pop, body };
   };
   const followDetails = (): void => {
      if (!details) return;
      const row = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(details.key)}"]`);
      if (!row) return details.pop.close();
      /* The latest of it: a sync may have moved it or changed where it is. */
      const ev = rowEvent.get(row);
      if (ev) fillDetails(details.body, ev);
      details.pop.follow(row);
   };

   const month = new MonthView(
      {
         onRange: (r) => calendarRange(r && vis.isVisible() ? r : null),
         openEvent: openDetails,
         openSchedule: () => selectTab("schedule", true), // the row goes: focus follows
         colourOf: (id) => calendars.get(id)?.color ?? "",
         redraw: () => render()
      },
      weekStart()
   );

   const selectTab = (t: Tab, focus = false): void => {
      if (t !== "schedule") view.hidden();
      details?.pop.close();
      if (t !== tab && tab === "month") month.leave();
      const entering = t === "month" && tab !== "month";
      tab = t;
      try {
         localStorage.setItem(TAB_KEY, t);
      } catch {
         /* a per-browser nicety: fine without */
      }
      if (entering) month.enter(nowSec(), tz);
      render();
      if (focus) tabEl[t].focus();
   };
   for (const t of TABS) tabEl[t].addEventListener("click", () => selectTab(t));
   tabs.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const i = TABS.indexOf(tab) + (e.key === "ArrowRight" ? 1 : -1);
      selectTab(TABS[(i + TABS.length) % TABS.length], true);
   });

   const render = (): void => {
      dateEl.textContent = fmtDay(new Date(), tz);
      for (const t of TABS) {
         tabEl[t].setAttribute("aria-selected", String(tab === t));
         tabEl[t].tabIndex = tab === t ? 0 : -1;
         tabEl[t].classList.toggle("on", tab === t);
      }
      list.setAttribute("aria-labelledby", tabEl[tab].id);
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
      if (tab === "month") {
         if (unsupported) {
            list.replaceChildren(empty("Calendar isn't available on this DAWN"));
         } else month.render(list, nowSec(), tz, schedule);
         followDetails();
         card.refresh();
         return;
      }
      const dawnItems = todayItems(schedule, nowSec(), tz);
      /* Cancelled occurrences are left out, as in DAWN's own page (and the Month tab). */
      const shown = events.filter((e) => !e.cancelled);
      if (shown.length === 0 && dawnItems.length === 0) {
         list.replaceChildren(
            empty(unsupported ? "Calendar isn't available on this DAWN" : "Nothing scheduled")
         );
         details?.pop.close();
         card.refresh();
         return;
      }

      /* All-day events first, then the timed ones and DAWN's own items by time. */
      const timeline: Array<CalendarEvent | ScheduleEvent> = [...shown, ...dawnItems];
      const at = (x: CalendarEvent | ScheduleEvent): number =>
         "effectiveFireAt" in x ? x.effectiveFireAt : x.start;
      const allDay = (x: CalendarEvent | ScheduleEvent): boolean => "allDay" in x && x.allDay;
      timeline.sort((a, b) => (allDay(a) === allDay(b) ? at(a) - at(b) : allDay(a) ? -1 : 1));
      keepFocus(list, () => {
         list.replaceChildren();
         timeline.forEach((item, i) => {
            if (i > 0) {
               const divider = document.createElement("div");
               divider.className = "calendar-divider";
               list.appendChild(divider);
            }
            list.appendChild(
               "effectiveFireAt" in item
                  ? dawnRow(item, {
                       tz,
                       key: `t:d${item.id}`,
                       onOpen: () => selectTab("schedule", true) // the row goes: focus follows
                    })
                  : eventRow(item, {
                       tz,
                       colour: calendars.get(item.calendarId)?.color,
                       key: `t:${item.id}`,
                       onOpen: openDetails
                    })
            );
         });
         if (truncated) list.appendChild(empty("More events not shown", "calendar-more"));
      });
      followDetails();
      card.refresh();
   };
   render();

   /* A running timer counts down each second; the minute the clock turns, the groups and the
      Today timeline are drawn again (a day rolls over at midnight). Only while the panel shows. */
   let lastMinute = Math.floor(nowSec() / 60);
   let lastDay = isoDate(nowSec(), tz);
   const ticker = window.setInterval(() => {
      if (!vis.isVisible() || document.hidden) return;
      const now = nowSec();
      if (Math.floor(now / 60) !== lastMinute) {
         lastMinute = Math.floor(now / 60);
         const day = isoDate(now, tz);
         /* The month changes only with the day (today's mark moves at midnight; a new month comes
            in if the current one was shown). */
         if (tab === "month" && day !== lastDay) month.rollover(now, tz);
         if (tab !== "month" || day !== lastDay) render();
         lastDay = day;
      } else if (tab === "schedule") view.tick(list, schedule, now);
   }, 1000);

   const controller: CalendarPanelController = {
      setUnsupported: (on) => {
         if (on === unsupported) return;
         unsupported = on;
         if (on) {
            events = []; // a calendar this DAWN doesn't have: nothing left from before stays up
            month.clear();
            details?.pop.close();
         }
         render();
      },
      setCalendars: (list: CalendarInfo[]) => {
         calendars.clear();
         for (const c of list) calendars.set(c.id, c);
         render();
      },
      setRange: (evs, trunc) => {
         month.setRange(evs, trunc);
         if (tab === "month") render();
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
         if (tab === "month") month.enter(nowSec(), tz); // the grid's days, in the zone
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
         if (!on) {
            view.hidden();
            details?.pop.close();
         }
         vis.setVisible(on);
         /* The Month tab's window is read only while it shows. */
         if (tab === "month") {
            if (on) month.enter(nowSec(), tz);
            else month.leave();
         }
      },
      destroy: () => {
         window.clearInterval(ticker);
         details?.pop.close();
         month.leave();
         view.destroy();
         card.destroy();
         disposeMovable();
         el.remove();
      }
   };
   return controller;
}
