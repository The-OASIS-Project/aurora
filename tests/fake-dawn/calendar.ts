/* The user's calendar, for a fake DAWN built with it (the withCalendar scenario): three calendars
   and a few events around today, answered as DAWN's webui_calendar.c does.
   calendar_list_my_calendars → {success, calendars:[{id, account_id, name, color}]};
   calendar_upcoming_events {start, end} (or {days}) → {success, start, end, truncated, events[]},
   each event {id, calendar_id, uid, summary, location, start, end, all_day, start_date, end_date,
   cancelled, is_override}, end_date the iCal-exclusive DTEND. The fake user's zone is UTC. */

const DAY = 86400;
const CALENDARS = [
   { id: 1, account_id: 1, name: "Family", color: "#7fa2ff" },
   { id: 2, account_id: 1, name: "Work", color: "#a88bff" },
   { id: 3, account_id: 1, name: "Home", color: "#e6a1d3" }
];

/* "YYYY-MM-DD" of a UTC day start. */
const key = (t: number): string => new Date(t * 1000).toISOString().slice(0, 10);

interface Wire {
   id: number;
   calendar_id: number;
   uid: string;
   summary: string;
   location: string;
   start: number;
   end: number;
   all_day: boolean;
   start_date: string;
   end_date: string;
   cancelled: boolean;
   is_override: boolean;
}

export class CalendarStore {
   private readonly events: Wire[];

   constructor(nowSec = Math.floor(Date.now() / 1000)) {
      const today = nowSec - (nowSec % DAY);
      const timed = (
         id: number,
         cal: number,
         summary: string,
         at: number,
         hours: number,
         location = ""
      ): Wire => ({
         id,
         calendar_id: cal,
         uid: `uid-${id}`,
         summary,
         location,
         start: at,
         end: at + hours * 3600,
         all_day: false,
         start_date: "",
         end_date: "",
         cancelled: false,
         is_override: false
      });
      const allDay = (
         id: number,
         cal: number,
         summary: string,
         from: number,
         days: number
      ): Wire => ({
         ...timed(id, cal, summary, from, days * 24),
         all_day: true,
         start_date: key(from),
         end_date: key(from + days * DAY)
      });
      this.events = [
         allDay(1, 1, "School holiday", today, 1),
         timed(2, 2, "Design review", today + 14 * 3600, 1),
         timed(3, 3, "Farmers market", today + DAY + 10 * 3600, 2, "Old Fourth Ward, Atlanta"),
         allDay(4, 2, "Conference", today + 3 * DAY, 3),
         timed(
            5,
            2,
            "Quarterly review",
            today + 7 * DAY + 15 * 3600,
            1,
            "Ponce City Market, 675 Ponce de Leon Ave NE"
         ),
         { ...timed(6, 2, "Standup", today + 2 * DAY + 9 * 3600, 0.25), cancelled: true },
         timed(7, 1, "Dentist", today + 35 * DAY + 11 * 3600, 1)
      ];
   }

   handle(type: string, payload: Record<string, unknown>): object {
      if (type === "calendar_list_my_calendars")
         return {
            type: "calendar_list_my_calendars_response",
            payload: { success: true, calendars: CALENDARS }
         };
      const now = Math.floor(Date.now() / 1000);
      const ranged = typeof payload.start === "number" && typeof payload.end === "number";
      const start = ranged ? (payload.start as number) : now;
      const end = ranged
         ? (payload.end as number)
         : now + Math.min(90, Math.max(1, Number(payload.days) || 7)) * DAY;
      if (!(start > 0 && start < end && end - start <= 366 * DAY))
         return {
            type: "calendar_upcoming_events_response",
            payload: { success: false, error: "Invalid range" }
         };
      const events = this.events
         .filter((e) => e.start < end && (e.end > start || (e.end === e.start && e.start >= start)))
         .sort((a, b) => a.start - b.start);
      return {
         type: "calendar_upcoming_events_response",
         payload: { success: true, start, end, truncated: false, events }
      };
   }
}
