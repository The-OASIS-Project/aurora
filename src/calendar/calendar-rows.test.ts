// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "../ingest/ingest.ts";
import { eventRow, rowEvent } from "./calendar-rows.ts";

const UTC = "UTC";
const t = (d: number, h: number): number => Date.UTC(2026, 11, d, h) / 1000;
const ev = (start: number, end: number): CalendarEvent => ({
   id: 1,
   calendarId: 1,
   summary: "Late show",
   location: "",
   start,
   end,
   allDay: false,
   startDate: "",
   endDate: "",
   cancelled: false,
   isOverride: false
});
const when = (e: CalendarEvent, day?: { start: number; end: number }): string =>
   eventRow(e, { tz: UTC, key: "k", day, onOpen: () => {} }).querySelector(".calendar-when")!
      .textContent ?? "";

describe("an event's row", () => {
   it("shows its start, or under a later day, when it ends there or that it runs all day", () => {
      const late = ev(t(18, 22), t(19, 1));
      expect(when(late, { start: t(18, 0), end: t(19, 0) })).toMatch(/^10:00\sPM$/);
      expect(when(late, { start: t(19, 0), end: t(20, 0) })).toMatch(/^→ 1:00\sAM$/);
      const long = ev(t(18, 22), t(20, 9));
      expect(when(long, { start: t(19, 0), end: t(20, 0) })).toBe("All day");
      expect(when(late)).toMatch(/^10:00\sPM$/); // Today's rows name no day
   });

   it("remembers its event, so its details can follow it", () => {
      const e = ev(t(18, 9), t(18, 10));
      const row = eventRow(e, { tz: UTC, key: "k", onOpen: () => {} });
      expect(rowEvent.get(row)).toBe(e);
   });
});
