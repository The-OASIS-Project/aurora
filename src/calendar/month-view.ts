/* The calendar panel's Month tab: a month grid (each day's marks: its calendars' colours and DAWN's
   own items, then +N), arrows to change month and the month's name to go back to today, and below
   it the rest of the month from today, or the day picked. It asks for each month's window as it's
   shown and draws what DAWN sends for it; the keyboard keeps its place across every redraw. */

import type { CalendarEvent, ScheduleEvent } from "../ingest/ingest.ts";
import { dawnMark } from "./dawn-mark.ts";
import { dawnRow, eventRow, safeColour } from "./calendar-rows.ts";
import {
   agenda,
   dayLabel,
   gridWindow,
   isDawn,
   itemsByDay,
   type DayItem,
   marks,
   monthGrid,
   type GridDay
} from "./month-model.ts";
import { keepFocus } from "./schedule-view.ts";
import { isoDate } from "../util/time.ts";

export interface MonthHooks {
   /* The window to keep read (null: the tab closed). */
   onRange(range: { start: number; end: number } | null): void;
   openEvent(ev: CalendarEvent, row: HTMLElement): void;
   openSchedule(): void;
   colourOf(calendarId: number): string;
   redraw(): void;
}

export class MonthView {
   private y = 0;
   private m = 0; // 1..12; 0: not shown yet
   private picked: string | null = null;
   private events: CalendarEvent[] = [];
   private truncated = false;
   private answered = false; // the shown window's events have come
   private focusKey = ""; // the day the keyboard sits on in the grid
   private days: GridDay[] = [];
   /* The shown month is the current one, as the user left it: a new month brings it along. */
   private current = true;

   constructor(
      private readonly hooks: MonthHooks,
      private readonly firstDay: number
   ) {}

   /* The tab opened (or the zone changed while it shows): this month, unless another is shown. */
   enter(now: number, tz: string): void {
      const [y, m] = isoDate(now, tz).split("-").map(Number);
      if (!this.m || (this.current && !this.picked)) [this.y, this.m] = [y, m];
      this.ask(tz);
   }

   /* The day turned. Showing the month that was current (and no day picked), a new month brings
      the view along; one the user paged to stays. */
   rollover(now: number, tz: string): void {
      const [y, m] = isoDate(now, tz).split("-").map(Number);
      if (this.m && this.current && !this.picked && (y !== this.y || m !== this.m)) {
         [this.y, this.m] = [y, m];
         this.ask(tz);
      }
   }

   /* The tab closed. */
   leave(): void {
      this.hooks.onRange(null);
   }

   /* DAWN's events for the window shown. */
   setRange(events: CalendarEvent[], truncated: boolean): void {
      this.events = events;
      this.truncated = truncated;
      this.answered = true;
   }

   /* The calendar went away (this DAWN has none). */
   clear(): void {
      this.events = [];
      this.truncated = false;
   }

   private ask(tz: string): void {
      this.days = monthGrid(this.y, this.m, tz, this.firstDay);
      this.answered = false;
      this.hooks.onRange(gridWindow(this.days));
   }

   /* Show month m of y (overflow is fine: m 13 is next January), with `pick` picked. */
   private go(y: number, m: number, tz: string, pick: string | null = null): void {
      const t = new Date(Date.UTC(y, m - 1, 1));
      [this.y, this.m] = [t.getUTCFullYear(), t.getUTCMonth() + 1];
      this.picked = pick;
      this.current = isoDate(Math.floor(Date.now() / 1000), tz).startsWith(
         `${this.y}-${String(this.m).padStart(2, "0")}`
      );
      this.ask(tz);
      this.hooks.redraw();
   }

   render(list: HTMLElement, now: number, tz: string, dawn: ScheduleEvent[]): void {
      if (!this.m) this.enter(now, tz);
      if (!this.days.length) this.days = monthGrid(this.y, this.m, tz, this.firstDay);
      const today = isoDate(now, tz);
      const by = itemsByDay(this.days, this.events, dawn);
      if (!this.days.some((d) => d.key === this.focusKey))
         this.focusKey =
            this.picked ??
            (this.days.some((d) => d.key === today && d.inMonth)
               ? today
               : this.days.find((d) => d.inMonth)!.key);
      keepFocus(list, () => {
         list.replaceChildren(this.header(now, tz), this.weekdays(), this.grid(by, today, tz));
         list.append(...this.agendaEls(by, now, tz));
      });
   }

   private header(now: number, tz: string): HTMLElement {
      const head = el("div", "cal-mhead");
      const nav = (label: string, text: string, step: number, key: string): HTMLButtonElement => {
         const b = button("cal-mnav", text, key);
         b.setAttribute("aria-label", label);
         b.addEventListener("click", () => this.go(this.y, this.m + step, tz));
         return b;
      };
      const title = new Date(Date.UTC(this.y, this.m - 1, 1)).toLocaleDateString([], {
         month: "long",
         year: "numeric",
         timeZone: "UTC",
         calendar: "gregory" // the grid's calendar, whatever the locale's own
      });
      const name = button("cal-mname", title, "m:name");
      name.setAttribute("aria-label", `${title}, back to today`);
      name.setAttribute("aria-live", "polite");
      name.addEventListener("click", () => {
         const [y, m] = isoDate(now, tz).split("-").map(Number);
         this.focusKey = isoDate(now, tz);
         if (y === this.y && m === this.m) {
            this.picked = null;
            this.hooks.redraw();
         } else this.go(y, m, tz);
      });
      head.append(
         nav("Previous month", "‹", -1, "m:prev"),
         name,
         nav("Next month", "›", 1, "m:next")
      );
      return head;
   }

   private weekdays(): HTMLElement {
      const row = el("div", "cal-wk");
      row.setAttribute("aria-hidden", "true");
      for (let i = 0; i < 7; i++) {
         const d = new Date(Date.UTC(2023, 0, 1 + ((this.firstDay + i) % 7))); // 2023-01-01: a Sunday
         row.appendChild(
            el("span", "", d.toLocaleDateString([], { weekday: "narrow", timeZone: "UTC" }))
         );
      }
      return row;
   }

   private grid(by: Map<string, DayItem[]>, today: string, tz: string): HTMLElement {
      const grid = el("div", "cal-grid");
      grid.setAttribute("role", "group");
      grid.setAttribute("aria-label", "Days of the month");
      for (const day of this.days) {
         const items = by.get(day.key) ?? [];
         const b = button("cal-day", "", day.key);
         if (!day.inMonth) b.classList.add("out");
         if (day.key < today) b.classList.add("past");
         if (day.key === today) b.classList.add("today");
         if (day.key === this.picked) b.classList.add("picked");
         b.setAttribute("aria-pressed", String(day.key === this.picked));
         b.tabIndex = day.key === this.focusKey ? 0 : -1;
         b.appendChild(el("span", "cal-n", String(day.d)));
         const mk = marks(items, (id) => this.hooks.colourOf(id));
         const dots = el("span", "cal-marks");
         dots.setAttribute("aria-hidden", "true");
         for (const c of mk.colours) {
            const dot = el("i", "");
            const colour = safeColour(c);
            if (colour) dot.style.setProperty("--dot", colour);
            dots.appendChild(dot);
         }
         if (mk.dawn) dots.appendChild(dawnMark("cal-dawn"));
         if (mk.more) dots.appendChild(el("b", "", `+${mk.more}`));
         b.appendChild(dots);
         const date = new Date(Date.UTC(day.y, day.m - 1, day.d)).toLocaleDateString([], {
            weekday: "long",
            month: "long",
            day: "numeric",
            timeZone: "UTC",
            calendar: "gregory"
         });
         const cal = items.filter((x) => !isDawn(x)).length;
         b.setAttribute(
            "aria-label",
            [
               day.key === today ? `Today, ${date}` : date,
               cal ? `${cal} event${cal === 1 ? "" : "s"}` : "",
               mk.dawn ? "DAWN's items" : ""
            ]
               .filter(Boolean)
               .join(", ")
         );
         b.addEventListener("click", () => {
            this.focusKey = day.key;
            if (!day.inMonth) return this.go(day.y, day.m, tz, day.key); // a day of the month beside
            this.picked = this.picked === day.key ? null : day.key; // again: back to the rest of the month
            this.hooks.redraw();
         });
         b.addEventListener("keydown", (e) => this.arrow(e, day, tz));
         grid.appendChild(b);
      }
      return grid;
   }

   /* Arrows move the keyboard a day or a week, into the next or previous month past its edge. */
   private arrow(e: KeyboardEvent, day: GridDay, tz: string): void {
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (!step) return;
      e.preventDefault();
      const t = new Date(Date.UTC(day.y, day.m - 1, day.d + step));
      const key = t.toISOString().slice(0, 10);
      this.focusKey = key;
      if (t.getUTCMonth() + 1 !== this.m) this.go(t.getUTCFullYear(), t.getUTCMonth() + 1, tz);
      else this.hooks.redraw();
      /* The day's button is new after the redraw: give it the keyboard. */
      document.querySelector<HTMLElement>(`.cal-day[data-key="${key}"]`)?.focus();
   }

   private agendaEls(by: Map<string, DayItem[]>, now: number, tz: string): HTMLElement[] {
      const box = el("div", "cal-agenda");
      const groups = agenda(this.days, by, now, tz, this.picked);
      if (this.picked) {
         const g = groups[0];
         const head = el("div", "cal-day-head", g ? dayLabel(g.day, now, tz) : "");
         const back = button("cal-rest", "Rest of month", "a:rest");
         back.addEventListener("click", () => {
            this.picked = null;
            this.hooks.redraw();
            /* The button is gone: the keyboard goes back to the grid's day. */
            document.querySelector<HTMLElement>(`.cal-day[data-key="${this.focusKey}"]`)?.focus();
         });
         head.appendChild(back);
         box.appendChild(head);
      }
      if (!this.answered) return [box];
      for (const g of groups) {
         if (!this.picked) box.appendChild(el("div", "cal-day-head", dayLabel(g.day, now, tz)));
         g.items.forEach((item, i) => {
            if (i > 0) box.appendChild(el("div", "calendar-divider"));
            box.appendChild(
               isDawn(item)
                  ? dawnRow(item, {
                       tz,
                       key: `${g.day.key}:d${item.id}`,
                       onOpen: () => this.hooks.openSchedule()
                    })
                  : eventRow(item, {
                       tz,
                       colour: this.hooks.colourOf(item.calendarId),
                       key: `${g.day.key}:${item.id}`,
                       day: g.day,
                       onOpen: (ev, row) => this.hooks.openEvent(ev, row)
                    })
            );
         });
      }
      if (!groups.some((g) => g.items.length))
         box.appendChild(
            el(
               "div",
               "calendar-empty",
               this.picked ? "Nothing on this day" : "Nothing else this month"
            )
         );
      if (this.truncated)
         box.appendChild(el("div", "calendar-more", "Some events in this month aren't shown"));
      return [box];
   }
}

function el(tag: string, cls: string, text?: string): HTMLElement {
   const e = document.createElement(tag);
   if (cls) e.className = cls;
   if (text !== undefined) e.textContent = text;
   return e;
}

function button(cls: string, text: string, key: string): HTMLButtonElement {
   const b = document.createElement("button");
   b.type = "button";
   b.className = cls;
   b.textContent = text;
   b.dataset.key = key;
   return b;
}
