// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CalendarFeed } from "./calendar-feed.ts";
import { todayWindow } from "../util/time.ts";

const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
const calendar = {
   setCalendars: vi.fn(),
   setEvents: vi.fn(),
   setRange: vi.fn(),
   setTimezone: vi.fn()
};
const feed = (): CalendarFeed =>
   new CalendarFeed(
      (m) => (sent.push(m as (typeof sent)[number]), true),
      () => ({ calendar }),
      () => "UTC"
   );
const reply = (start: unknown, end: unknown) => ({
   success: true,
   start,
   end,
   truncated: false,
   events: [{ id: 1, calendar_id: 2, summary: "Lunch", start: 10, end: 20 }]
});

beforeEach(() => {
   sent.length = 0;
   vi.clearAllMocks();
});

describe("the calendar feed", () => {
   it("matches each reply to its window: today's, the month's, or one already left", () => {
      const f = feed();
      f.requestCalendar();
      const today = todayWindow("UTC");
      const month = { start: today.start - 10 * 86400, end: today.start + 32 * 86400 };
      f.setRange(month);
      f.onFrame("calendar_upcoming_events_response", reply(month.start, month.end));
      expect(calendar.setRange).toHaveBeenCalledOnce();
      expect(calendar.setEvents).not.toHaveBeenCalled();
      f.onFrame("calendar_upcoming_events_response", reply(today.start, today.end));
      expect(calendar.setEvents).toHaveBeenCalledOnce();
      /* The user moved on to another month: the first one's late reply is dropped. */
      f.setRange({ start: month.end, end: month.end + 42 * 86400 });
      f.onFrame("calendar_upcoming_events_response", reply(month.start, month.end));
      expect(calendar.setRange).toHaveBeenCalledOnce();
   });

   it("reads the month's window with every refetch while it's open, and not after", () => {
      const f = feed();
      const month = { start: 1000, end: 5000 };
      f.setRange(month);
      expect(sent.map((m) => m.payload)).toEqual([month]);
      sent.length = 0;
      f.requestCalendar(); // the connect, the timer, a change push, a new zone
      expect(sent.map((m) => m.type)).toEqual([
         "calendar_list_my_calendars",
         "calendar_upcoming_events",
         "calendar_upcoming_events"
      ]);
      expect(sent[2].payload).toEqual(month);
      f.setRange(null);
      sent.length = 0;
      f.requestCalendar();
      expect(sent).toHaveLength(2);
   });
});
