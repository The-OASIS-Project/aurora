/* The Calendar card's feed: the calendar map (names, colors), today's events in the user's zone,
   and, while the Month tab shows, its month's: read on connect, every 15 minutes (which also rolls
   the day over), when the zone changes, and shortly after DAWN says a sync changed something. A
   reply is matched to its window by the start and end DAWN echoes, so one for a month already left
   (or an old today) is dropped. */

import type { CalendarInfo, IngestSinks } from "./ingest.ts";
import { toCalendarEvent } from "./feeds-wire.ts";
import { todayWindow } from "../util/time.ts";
import { str } from "./wire.ts";

/* The view it drives. */
type Sinks = Pick<IngestSinks, "calendar">;

export class CalendarFeed {
   private calendarTimer = 0; // slow refetch of today's events (also handles midnight rollover)
   private calendarDebounce = 0; // debounce a burst of calendar_events_changed pushes
   private today: { start: number; end: number } | null = null; // today's window, as last asked
   private range: { start: number; end: number } | null = null; // the Month tab's, while open

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly getSinks: () => Sinks,
      private readonly getUserTz: () => string
   ) {}

   private get sinks(): Sinks {
      return this.getSinks();
   }

   /* The user's IANA zone ("" = browser-local until DAWN names one). */
   private get userTz(): string {
      return this.getUserTz();
   }

   /* As the socket opens. */
   linkUp(): void {
      /* Calendar: the id->{name,color} map plus today's occurrences, for the
         calendar card. A slow refetch keeps it live between calendar_events_changed
         pushes and rolls the window over at midnight. Both reads, no writes. */
      this.requestCalendar();
      window.clearInterval(this.calendarTimer);
      this.calendarTimer = window.setInterval(() => this.requestCalendar(), 15 * 60 * 1000);
   }

   /* Its frames (the core lists them in its switch). */
   onFrame(type: string, p: Record<string, unknown>): void {
      switch (type) {
         case "calendar_list_my_calendars_response": {
            /* The id->{name,color} map for the calendar card's color dots. */
            if (p.success === false) break;
            const cals = (p.calendars ?? []) as Array<Record<string, unknown>>;
            const map: CalendarInfo[] = cals.map((c) => ({
               id: Number(c.id ?? 0),
               name: str(c.name),
               color: str(c.color)
            }));
            this.sinks.calendar.setCalendars(map);
            break;
         }

         case "calendar_upcoming_events_response": {
            /* A window's occurrences. success:true with an empty array covers both an
               empty window and a transient read error (same contract as the LLM tool);
               the panel renders "Nothing scheduled" and the next changed-push heals. */
            if (p.success === false) break;
            const evs = ((p.events ?? []) as Array<Record<string, unknown>>).map(toCalendarEvent);
            const is = (w: { start: number; end: number } | null): boolean =>
               w !== null && p.start === w.start && p.end === w.end;
            if (is(this.range)) this.sinks.calendar.setRange(evs, p.truncated === true);
            else if (is(this.today)) this.sinks.calendar.setEvents(evs, p.truncated === true);
            break;
         }

         case "calendar_events_changed":
            /* A background CalDAV sync changed something. Refetch (debounced, since a
               multi-calendar sync can fire several in a burst). */
            this.scheduleCalendarRefetch();
            break;
      }
   }

   /* Request the calendar map + today's occurrences (both reads). Called on connect,
      on the slow interval, and after a debounced calendar_events_changed. */
   requestCalendar(): void {
      this.today = todayWindow(this.userTz);
      this.send({ type: "calendar_list_my_calendars" });
      this.send({ type: "calendar_upcoming_events", payload: { ...this.today } });
      if (this.range) this.send({ type: "calendar_upcoming_events", payload: { ...this.range } });
   }

   /* The Month tab's window: read it now (if the link is up), and with every refetch until it
      closes (null). */
   setRange(range: { start: number; end: number } | null): void {
      this.range = range && { start: range.start, end: range.end };
      if (this.range) this.send({ type: "calendar_upcoming_events", payload: { ...this.range } });
   }

   /* Coalesce a burst of calendar_events_changed pushes into one refetch. */
   private scheduleCalendarRefetch(): void {
      window.clearTimeout(this.calendarDebounce);
      this.calendarDebounce = window.setTimeout(() => this.requestCalendar(), 500);
   }

   /* The socket closed, or this DAWN has no calendar. */
   stopPolling(): void {
      window.clearInterval(this.calendarTimer);
      window.clearTimeout(this.calendarDebounce);
   }
}
