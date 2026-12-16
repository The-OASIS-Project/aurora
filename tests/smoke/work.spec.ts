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

test("a coding run's requests: a permission allowed from its card, a question answered", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.withJobs);
   await expectSignedInShell(page, false);
   const notice = page.locator(".notice-card", { hasText: "WebGL" }).locator(".notice-close");
   if (await notice.count()) await notice.first().click(); // the no-WebGL notice

   const asks = page.locator(".notice-card", { hasText: "Fix the login redirect" });
   await expect(asks).toHaveCount(2);
   const permission = asks.filter({ hasText: "wants to reach the host" });
   const question = asks.filter({ hasText: "Keep the old redirect" });
   const allow = permission.getByRole("button", { name: "Always in aurora" });
   const allowIt = async (): Promise<void> => {
      await allow.click();
      await expect(permission).toHaveCount(0);
   };
   /* The question: its card's Answer opens the Work panel on it, ready to type. */
   const answerIt = async (): Promise<void> => {
      await question.getByRole("button", { name: "Answer" }).click();
      const box = page.locator("#work .work-answer");
      await expect(box).toBeFocused();
      await box.fill("Yes, for one release");
      await box.press("Enter");
      await expect(question).toHaveCount(0);
   };
   /* On a small screen the two cards may sit one over the other: the front one first. */
   const allowInFront = await allow.click({ trial: true, timeout: 2000 }).then(
      () => true,
      () => false
   );
   if (allowInFront) {
      await allowIt();
      await answerIt();
   } else {
      await answerIt();
      await allowIt();
   }
   await expect(page.locator("#work .work-ask")).toHaveCount(0);
});

test("a coding run's changes: its files, a file's diff, one commit, and closed again", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.withJobs);
   await expectSignedInShell(page, false);
   const notice = page.locator(".notice-card", { hasText: "WebGL" }).locator(".notice-close");
   if (await notice.count()) await notice.first().click(); // the no-WebGL notice

   const work = page.locator("#work");
   const row = work.locator(".work-row", { hasText: "Fix the login redirect" });
   await press(row, "Changes");
   const changes = page.locator("#changes");
   await expect(changes).toBeVisible();
   await expect(changes.locator(".changes-title")).toHaveText("Fix the login redirect");
   await expect(changes.locator(".changes-state")).toHaveText(
      "Running: publish or close when it stops"
   );
   const files = changes.locator(".changes-file");
   await expect(files).toHaveCount(2);
   await expect(files.first()).toContainText("check");

   /* A file: its diff, then its new text. */
   /* By keyboard: a "needs you" card of the run may sit over the panel on a small screen. */
   await files.first().press("Enter");
   await expect(changes.locator(".chg-plus")).toHaveCount(3);
   /* The code can be selected to copy (the movable panel turns selection off around it). */
   expect(
      await changes.locator(".changes-code").evaluate((e) => getComputedStyle(e).userSelect)
   ).toBe("text");
   await changes.getByRole("button", { name: "New", exact: true }).press("Enter");
   await expect(changes.locator(".chg-row")).toHaveCount(3);

   /* One commit: only its files. */
   await changes.locator(".changes-scope", { hasText: "Test the redirect" }).press("Enter");
   await expect(files).toHaveCount(1);
   await expect(changes.locator(".changes-label", { hasText: "Files" })).toContainText(
      "commit 7be03d1a"
   );

   /* Escape closes it, from wherever the keyboard is in the panel. */
   await page.keyboard.press("Escape");
   await expect(changes).toBeHidden();
});

test("publishing and closing a run: what would be lost, the preview, your own title", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.withJobs);
   await expectSignedInShell(page, false);
   const notice = page.locator(".notice-card", { hasText: "WebGL" }).locator(".notice-close");
   if (await notice.count()) await notice.first().click(); // the no-WebGL notice

   const row = page.locator("#work .work-row", { hasText: "Tidy the menu labels" });
   await press(row, "Changes");
   const changes = page.locator("#changes");
   const foot = changes.locator(".changes-foot");
   await expect(foot.locator(".changes-state")).toHaveText("Not published");

   /* Close with unpublished commits: it arms, then DAWN says what would be lost. */
   const act = (name: string) => foot.getByRole("button", { name, exact: true }).press("Enter");
   await act("Close job");
   await act("Close it?");
   await expect(page.locator(".dialog-title")).toHaveText("Close this run?");
   await expect(page.locator(".dialog-body")).toContainText("2 unpublished commits");
   await page.locator(".dialog-card").getByRole("button", { name: "Publish instead" }).click();

   /* The preview is the confirm; the title can be the user's own. */
   const sheet = changes.locator(".changes-sheet");
   await expect(sheet).toContainText("menu: shorter labels");
   await sheet.getByRole("button", { name: "Edit title and description" }).press("Enter");
   await sheet.getByLabel("Pull request title").fill("menu: shorter Panels labels");
   await sheet.getByRole("button", { name: "Publish", exact: true }).press("Enter");
   await expect(sheet.locator(".changes-sheet-title")).toHaveText("Published");
   await expect(sheet.getByRole("link", { name: "Open pull request #43 ↗" })).toBeVisible();
   await sheet.getByRole("button", { name: "Done" }).press("Enter");
   await expect(foot.locator(".changes-state")).toHaveText("Published");

   /* Nothing to lose now: Close, "Close it?", closed. */
   await act("Close job");
   await act("Close it?");
   await expect(sheet.locator(".changes-sheet-title")).toHaveText("Closed");
   await sheet.getByRole("button", { name: "Done" }).press("Enter");
   await expect(changes).toBeHidden();
});
