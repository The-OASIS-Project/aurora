/* The calendar panel's Month tab against a fake DAWN with a calendar (tests/fake-dawn/calendar.ts):
   the month's grid with today's marks, a day's agenda, an event's details, and the next month read
   from DAWN. The fake's events sit around today, so a day near a month's end puts some in the next
   month: the checks keep to today's. */

import { SCENARIOS } from "../fake-dawn/scenarios.ts";
import { expect, expectSignedInShell, test } from "./fixture.ts";

test.use({ launchOptions: { args: ["--disable-webgl"] } });

test("the Month tab: today's marks, a day's agenda, an event's details, the next month", async ({
   page,
   dawn
}) => {
   const fake = await dawn.boot(SCENARIOS.withCalendar);
   await page.addInitScript(() => {
      localStorage.setItem("dawn.hero.watchesShown", "false");
      localStorage.setItem("dawn.hero.haShown", "false");
   });
   await page.reload();
   await expectSignedInShell(page, false);
   const notice = page.locator(".notice-card .notice-close");
   if (await notice.count()) await notice.first().click(); // the no-WebGL notice

   /* Today, the default tab: today's events, the cancelled one left out; one opens its details. */
   const panel = page.locator("#calendar");
   await expect(panel.locator(".calendar-event", { hasText: "Design review" })).toBeVisible();
   await expect(panel.getByText("Standup")).toHaveCount(0);
   await panel.locator(".calendar-event", { hasText: "Design review" }).click();
   const details = page.getByRole("dialog", { name: "Design review: details" });
   await expect(details).toContainText("Work");
   await expect(details).toContainText("When");
   await page.keyboard.press("Escape");
   await expect(details).toHaveCount(0);

   /* Month: the grid, today filled and marked with its two calendars. */
   const asked = () => fake.requests.filter((r) => r === "calendar_upcoming_events").length;
   const before = asked();
   await page.locator("#calendar-tab-month").click();
   await expect.poll(asked).toBe(before + 1); // the month's window, read as the tab opens
   await expect(panel.locator(".cal-day")).toHaveCount(42);
   const today = panel.locator(".cal-day.today");
   await expect(today.locator(".cal-marks i")).toHaveCount(2);
   await expect(panel.locator(".cal-day-head").first()).toHaveText("Today");

   /* Today picked: its agenda alone; an event's details; back to the rest of the month. */
   await today.click();
   await expect(today).toHaveAttribute("aria-pressed", "true");
   const rows = panel.locator(".cal-agenda .calendar-event");
   await expect(rows).toHaveText([/School holiday/, /Design review/]);
   await rows.filter({ hasText: "Design review" }).click();
   await expect(details).toContainText("Work");
   await page.keyboard.press("Escape");
   await panel.getByRole("button", { name: "Rest of month" }).click();
   await expect(today).toHaveAttribute("aria-pressed", "false");

   /* The next month: its own window from DAWN; the month's name brings today back. */
   const name = panel.locator(".cal-mname");
   const thisMonth = await name.textContent();
   await panel.getByRole("button", { name: "Next month" }).click();
   await expect(name).not.toHaveText(thisMonth!);
   await expect.poll(asked).toBe(before + 2);
   await expect(panel.locator(".cal-day.today")).toHaveCount(0);
   await name.click();
   await expect(name).toHaveText(thisMonth!);
   await expect(panel.locator(".cal-day.today")).toHaveCount(1);
});
