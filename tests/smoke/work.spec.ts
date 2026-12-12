/* The Work panel against a fake DAWN with background jobs (tests/fake-dawn/jobs.ts): what's running
   and what's finished, a cancel through its confirm, a resume, and a delete through its confirm. */

import { SCENARIOS } from "../fake-dawn/scenarios.ts";
import { expect, expectSignedInShell, test } from "./fixture.ts";
import type { Locator, Page } from "@playwright/test";

test.use({ launchOptions: { args: ["--disable-webgl"] } });

/* Point at a row and press one of its buttons (they show while it's pointed at). */
async function press(row: Locator, name: string): Promise<void> {
   await expect(async () => {
      await row.hover();
      await row.getByRole("button", { name, exact: true }).click({ timeout: 1000 });
   }).toPass();
}
const confirm = (page: Page, name: string) =>
   page.locator(".dialog-card").getByRole("button", { name, exact: true }).click();

test("the Work panel: running and finished jobs, cancel, resume and delete", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.withJobs);
   await expectSignedInShell(page, false);
   const notice = page.locator(".notice-card .notice-close");
   if (await notice.count()) await notice.first().click(); // the no-WebGL notice

   const work = page.locator("#work");
   await expect(work.locator(".work-count")).toHaveText("2 running");
   const row = (title: string) => work.locator(".work-row", { hasText: title });
   await expect(row("Fix the login redirect")).toContainText("Coding");
   await expect(row("Summarize this week's email")).toContainText("done");

   /* Cancel: asked first, then stopping, then among the finished. */
   await press(row("Research solar installers near me"), "Cancel");
   await expect(page.locator(".dialog-title")).toHaveText("Stop this background job?");
   await confirm(page, "Stop job");
   await expect(work.locator(".work-count")).toHaveText("1 running");
   await expect(row("Research solar installers near me")).toContainText("cancelled");

   /* Resume an interrupted one: running again. */
   await press(row("Price check: standing desks"), "Resume");
   await expect(work.locator(".work-count")).toHaveText("2 running");

   /* Delete a finished one, through its confirm. */
   await press(row("Draft the newsletter"), "Delete");
   await expect(page.locator(".dialog-body")).toContainText("cannot be undone");
   await confirm(page, "Delete");
   await expect(row("Draft the newsletter")).toHaveCount(0);
});

test("following a coding run: its trail in the conversation, the composer locked", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.withJobs);
   await expectSignedInShell(page, false);
   const notice = page.locator(".notice-card .notice-close");
   if (await notice.count()) await notice.first().click(); // the no-WebGL notice

   const work = page.locator("#work");
   const row = (title: string) => work.locator(".work-row", { hasText: title });
   await press(row("Fix the login redirect"), "Follow");

   const convo = page.locator("#convo");
   await expect(convo.locator(".convo-trail")).toHaveText([
      "Looking at how the login redirect is built",
      "Read src/auth/redirect.ts",
      "Edit src/auth/redirect.ts"
   ]);
   const input = page.locator("#composer-input");
   await expect(input).toBeDisabled();
   await expect(input).toHaveAttribute("placeholder", /coding run works on its own/);

   /* A finished job opens unlocked, its answer after its trail. */
   await press(row("Summarize this week's email"), "Open");
   await expect(convo.locator(".convo-trail")).toHaveText(["Background job completed"]);
   await expect(convo).toContainText("Three threads need a reply");
   const trailFirst = await convo.locator(".convo-trail").evaluate((t) => {
      const answer = [...document.querySelectorAll("#convo .convo-msg")].find((m) =>
         m.textContent?.includes("Three threads")
      );
      return !!answer && !!(t.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING);
   });
   expect(trailFirst).toBe(true);
   await expect(input).toBeEnabled();
});
