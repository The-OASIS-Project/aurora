/* The schedule: DAWN's alarms, timers, reminders and briefings in the calendar panel's Today and
   Schedule tabs, and the line under the clock (the fake's `withSchedule` schedule: a missed alarm,
   a running timer, a reminder, an alarm on weekdays and a daily briefing; schedule.ts). */

import { SCENARIOS } from "../fake-dawn/scenarios.ts";
import { expect, expectSignedInShell, test } from "./fixture.ts";
import type { Locator, Page } from "@playwright/test";

test.use({ launchOptions: { args: ["--disable-webgl"] } });

/* Point at a row and press one of its buttons. A row's buttons show while it's pointed at; a new
   list redraws the rows, and the browser only notices the pointer over the new row when it moves,
   so this points again until the press lands. */
async function press(row: Locator, name: string): Promise<void> {
   await expect(async () => {
      await row.hover();
      await row.getByRole("button", { name, exact: true }).click({ timeout: 1000 });
   }).toPass();
}

/* The left column's other panels share the calendar's default spot, and the no-WebGL notice
   overlaps it: out of the way, so the clicks land on the calendar panel. */
async function open(
   page: Page,
   dawn: { boot: (s: typeof SCENARIOS.withSchedule) => Promise<unknown> }
) {
   await page.addInitScript(() => {
      localStorage.setItem("dawn.hero.watchesShown", "false");
      localStorage.setItem("dawn.hero.haShown", "false");
   });
   const fake = await dawn.boot(SCENARIOS.withSchedule);
   await expectSignedInShell(page, false);
   await page.locator(".notice-card .notice-close").first().click();
   return fake;
}

test("the clock's line and the Schedule tab: act on what needs you, cancel, skip, edit", async ({
   page,
   dawn
}) => {
   test.setTimeout(60_000);
   await open(page, dawn);
   const line = page.locator(".clk-sched");
   await expect(line.locator(".clk-sched-left")).toHaveText(/^0\d:\d\d$/); // the timer, counting down
   await expect(line).toContainText("Pasta");
   await expect(line).toContainText("1 missed");
   await expect(line).toContainText("Next: Call the vet at");

   /* Today, the default tab: DAWN's reminder on the timeline, with DAWN's mark. The fake sets it
      half an hour ahead, so from 23:30 (the fake user's UTC) it is tomorrow's, and not on it. */
   const today = page.locator(".calendar-dawn", { hasText: "Call the vet" });
   const dueToday = new Date(Date.now() + 1800_000).getUTCDate() === new Date().getUTCDate();
   if (dueToday) {
      await expect(today).toBeVisible();
      await expect(today.locator(".calendar-mark")).toBeVisible();
   } else {
      await expect(page.locator(".calendar-tabs")).toBeVisible();
      await expect(today).toHaveCount(0);
   }

   /* The line opens the Schedule tab, whose count says one thing needs you. */
   await line.click();
   const tab = page.locator("#calendar-tab-schedule");
   await expect(tab).toHaveAttribute("aria-selected", "true");
   await expect(tab.locator(".calendar-badge")).toHaveText("1");

   /* Got it: the missed alarm goes, with the count and the clock's "missed". */
   const missed = page.locator(".sched-row", { hasText: "Take medication" });
   await missed.getByRole("button", { name: "Got it" }).click();
   await expect(missed).toHaveCount(0);
   await expect(tab.locator(".calendar-badge")).toBeHidden();
   await expect(line).not.toContainText("missed");

   /* A one-off cancels on the second click. */
   const vet = page.locator(".sched-row", { hasText: "Call the vet" });
   const still = (await vet.boundingBox())!;
   await vet.hover();
   expect((await vet.boundingBox())!.height).toBe(still.height); // its buttons take its time's place
   await vet.getByRole("button", { name: "Cancel", exact: true }).click();
   await vet.getByRole("button", { name: "Cancel it?" }).click();
   await expect(vet).toHaveCount(0);

   /* A repeating one: skip tomorrow's, and the next one is there instead. */
   const wake = page.locator(".sched-row", { hasText: "Wake up" });
   await press(wake, "Cancel");
   await page.getByRole("menuitem", { name: "Skip tomorrow's only" }).click(); // in a pop-over
   await expect(page.locator(".sched-row", { hasText: "Wake up" })).toHaveCount(1);
   await expect(page.locator(".sched-group", { hasText: "Later" })).toBeVisible();

   /* A briefing's details: what it runs, and its instructions, saved. */
   const brief = page.locator(".sched-row", { hasText: "Morning briefing" });
   await press(brief, "Details");
   const pop = page.getByRole("dialog", { name: "Morning briefing: details" });
   await expect(pop.locator(".sched-step")).toHaveCount(3);
   await expect(pop.locator(".sched-step").first()).toContainText("Atlanta");
   const area = pop.getByLabel("How it should sound");
   await expect(area).toHaveValue("Keep it short.");
   await area.fill("Lead with the weather.");
   await pop.getByRole("button", { name: "Save" }).click();
   await expect(pop.getByRole("button", { name: "Save" })).toBeDisabled(); // saved: nothing to save
   await expect(area).toHaveValue("Lead with the weather.");
   await page.keyboard.press("Escape");
   await expect(pop).toHaveCount(0);
   await expect(brief.getByRole("button", { name: "Details" })).toBeFocused(); // back where it was
});
