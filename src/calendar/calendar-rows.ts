/* How the calendar panel draws one item, in Today and Month alike: a calendar event (its
   calendar's colour, time, name and location; pressed, its details) and one of DAWN's own items
   (DAWN's mark; pressed, the Schedule tab). Every string from DAWN is drawn as text. */

import type { CalendarEvent, ScheduleEvent } from "../ingest/ingest.ts";
import { dawnMark } from "./dawn-mark.ts";
import { kindText } from "./schedule-model.ts";

/* CalDAV colors are server strings; only a plain hex literal is used as a colour, so a malformed
   or hostile value can never reach the style. */
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export const safeColour = (c: string | undefined): string | null =>
   c && HEX_COLOR.test(c) ? c : null;

/* A time in the user's zone (from DAWN), so it matches the clock; "" falls back to the browser's. */
export function fmtTime(epochSec: number, tz: string): string {
   return new Date(epochSec * 1000).toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
      timeZone: tz || undefined
   });
}

function pressable(key: string, cls: string): HTMLButtonElement {
   const row = document.createElement("button");
   row.type = "button";
   row.className = `calendar-event calendar-press ${cls}`.trim();
   row.dataset.key = key;
   return row;
}

const span = (cls: string, text: string): HTMLSpanElement => {
   const s = document.createElement("span");
   s.className = cls;
   s.textContent = text;
   return s;
};

/* A calendar event. `key` identifies the row across redraws (a day's key with the event's id: a
   multi-day event is listed under each of its days). */
export function eventRow(
   ev: CalendarEvent,
   o: {
      tz: string;
      colour?: string;
      key: string;
      onOpen: (ev: CalendarEvent, row: HTMLElement) => void;
   }
): HTMLButtonElement {
   const row = pressable(o.key, "");
   const dot = document.createElement("span");
   dot.className = "calendar-dot";
   const colour = safeColour(o.colour);
   if (colour) dot.style.setProperty("--dot", colour);
   row.append(
      dot,
      span("calendar-when", ev.allDay ? "All day" : fmtTime(ev.start, o.tz)),
      span("calendar-summary", ev.summary || "(untitled)")
   );
   if (ev.location) {
      const loc = document.createElement("span");
      loc.className = "calendar-loc";
      /* Split on commas into non-breaking segments so the address wraps AFTER a comma
         ("... Forsyth 12," / "350 Peachtree Pkwy," / ...) rather than mid phrase. */
      const parts = ev.location
         .split(",")
         .map((s) => s.trim())
         .filter(Boolean);
      parts.forEach((part, i) => {
         loc.appendChild(span("calendar-loc-seg", i < parts.length - 1 ? `${part},` : part));
         if (i < parts.length - 1) loc.appendChild(document.createTextNode(" "));
      });
      row.appendChild(loc);
   }
   row.setAttribute("aria-haspopup", "dialog");
   row.addEventListener("click", () => o.onOpen(ev, row));
   return row;
}

/* One of DAWN's own items: its mark where a calendar event has its dot. */
export function dawnRow(
   item: ScheduleEvent,
   o: { tz: string; key: string; onOpen: () => void }
): HTMLButtonElement {
   const row = pressable(o.key, "calendar-dawn");
   row.title = `${kindText(item)}: open in Schedule`;
   row.append(
      dawnMark("calendar-mark"),
      span("calendar-when", fmtTime(item.effectiveFireAt, o.tz)),
      span("calendar-summary", item.name || "(untitled)")
   );
   row.addEventListener("click", o.onOpen);
   return row;
}
