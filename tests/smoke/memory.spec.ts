/* The Memory panel against the fake DAWN: its browser (tests/fake-dawn/memory-browse.ts), offered
   to anyone signed in, and its Learned list (tests/fake-dawn/memory-batches.ts), only on a DAWN
   that records batches, where an Undo, a Keep, a Forget and an Undo all each change what it shows.
   WebGL off, as in smoke.spec.ts (none of this is about the reactor). */

import { SCENARIOS, TRANSCRIPT, type Scenario } from "../fake-dawn/scenarios.ts";
import { expect, expectSignedInShell, test } from "./fixture.ts";

test.use({ launchOptions: { args: ["--disable-webgl"] } });

/* A returning user who left the Memory panel open on this tab. */
const withPanel = (s: Scenario, tab = "learned"): Scenario => ({
   ...s,
   storage: { ...s.storage, "dawn.hero.memoryShown": "true", "dawn.hero.memoryTab": tab }
});

test("an older DAWN: the browser, but no Learned list, and no batches asked", async ({
   page,
   dawn
}) => {
   const fake = await dawn.boot(withPanel(SCENARIOS.legacyDawn));
   await expectSignedInShell(page, false);
   const panel = page.locator("#memory");
   await expect(panel.locator(".mbrowse-text").first()).toHaveText(
      "Prefers metric units for weather, but miles for driving"
   );
   await expect(panel.locator(".memory-tab", { hasText: "Learned" })).toHaveCount(0);
   expect(fake.transcript()).not.toContain("list_memory_batches");
});

test("the browser: a page and more, a kind, search, and where a fact was learned", async ({
   page,
   dawn
}) => {
   test.setTimeout(120_000);
   await dawn.boot(withPanel(SCENARIOS.signedIn, "facts"));
   await expectSignedInShell(page, false);
   const panel = page.locator("#memory");
   await expect(panel.locator(".memory-sum")).toHaveText("25 facts");
   const rows = panel.locator(".mbrowse-list > .mbrowse-row");
   await expect(rows).toHaveCount(20);
   await expect(panel.locator(".mbrowse-count")).toHaveText("Showing 20 of 25");
   await panel.getByRole("button", { name: "Show more" }).click();
   await expect(rows).toHaveCount(25);
   /* A fact opens to where it was learned. */
   await panel.locator(".mbrowse-head", { hasText: "Is planning a spring trip" }).click();
   await panel.getByRole("button", { name: "Show where it was learned" }).click();
   await expect(panel.locator(".mbrowse-msg-text strong")).toHaveText("spring trip");
   /* People & things: relations, and the ones not sent. */
   await panel.getByRole("tab", { name: "People & things" }).click();
   await panel.locator(".mbrowse-head", { hasText: "Robin" }).click();
   await expect(panel.locator(".mbrowse-rel")).toHaveCount(3);
   await expect(panel.getByText("2 more relations not loaded.")).toBeVisible();
   /* Search: the kind on screen, and one that had more; another tab shows its own matches. */
   await panel.getByRole("searchbox", { name: "Search your memory" }).fill("placeholder");
   await expect(panel.getByText("No people & things match “placeholder”.")).toBeVisible();
   await panel.getByRole("tab", { name: "Facts" }).click();
   await expect(panel.locator(".mbrowse-list > .mbrowse-row")).toHaveCount(3);
   await expect(
      panel.getByText("More facts than shown. Add a word to narrow it down.")
   ).toBeVisible();
   /* Collapsed, it rests at its summary. */
   await panel.locator(".memory-toggle").click();
   await expect(panel.locator(".memory-body")).toBeHidden();
   await expect(panel.locator(".memory-sum")).toBeVisible();
});

test("forgetting from the browser: a fact, what went with it, and a similar one", async ({
   page,
   dawn
}) => {
   test.setTimeout(120_000);
   await dawn.boot(withPanel(SCENARIOS.signedIn, "facts"));
   await expectSignedInShell(page, false);
   const panel = page.locator("#memory");
   const rows = panel.locator(".mbrowse-list > .mbrowse-row");
   await expect(rows).toHaveCount(20);
   await panel.locator(".mbrowse-head", { hasText: "Prefers metric units" }).click();
   await panel.getByRole("button", { name: "Forget", exact: true }).click();
   await page.locator(".dialog-card").getByRole("button", { name: "Forget" }).click();
   await expect(panel.locator(".mbrowse-after")).toContainText(
      "Forgotten, with 1 copy in the same words. “Prefers miles everywhere” is current again. 2 similar memories are still stored."
   );
   await expect(panel.locator(".mbrowse-head", { hasText: "Prefers metric units" })).toHaveCount(0);
   await panel.getByRole("button", { name: "Review them" }).click();
   await panel.locator(".mbrowse-after").getByRole("button", { name: "Forget" }).first().click();
   await expect(panel.locator(".mbrowse-after")).toContainText("Forgotten");
   /* A preference, by its category. */
   await panel.getByRole("tab", { name: "Preferences" }).click();
   await panel.locator(".mbrowse-head", { hasText: "Short and plain" }).click();
   await panel.getByRole("button", { name: "Forget", exact: true }).click();
   await page.locator(".dialog-card").getByRole("button", { name: "Forget" }).click();
   await expect(panel.locator(".mbrowse-head", { hasText: "Short and plain" })).toHaveCount(0);
});

test("the Learned list: undo, keep, forget and undo all", async ({ page, dawn }) => {
   test.setTimeout(120_000);
   const fake = await dawn.boot(withPanel(SCENARIOS.signedIn));
   await expectSignedInShell(page, false);
   const panel = page.locator("#memory");
   await expect(panel).toBeVisible();
   const batches = panel.locator(".memory-batch");
   await expect(batches).toHaveCount(3);
   await expect(batches.nth(0).locator(".memory-batch-summary")).toHaveText(
      "2 learned, 1 updated, 1 not kept"
   );
   await expect(panel.locator(".memory-tag")).toHaveCount(0); // tags show once a batch is open

   /* Each batch is headed by its conversation, and the title opens it. */
   const title = batches.nth(0).locator(".memory-batch-conv");
   await expect(title).toHaveText(TRANSCRIPT.title);
   const loads = (): number => fake.transcript().split('"type":"load_conversation"').length;
   const before = loads();
   await title.click();
   await expect.poll(loads).toBeGreaterThan(before);

   /* Open the newest batch: its changes, each with the one action DAWN allows. */
   const newest = batches.nth(0);
   await newest.locator(".memory-batch-head").click();
   const ops = newest.locator(".memory-op");
   await expect(ops).toHaveCount(4);
   await expect(ops.nth(2).locator(".memory-op-reason")).toHaveText(
      "Model's reason: The same preference, said two ways"
   );

   /* A single Undo goes at once. */
   await ops
      .nth(1)
      .getByRole("button", { name: /^Undo:/ })
      .click();
   await expect(ops.nth(1).locator(".memory-tag")).toHaveText("Undone");
   await expect(newest.locator(".memory-batch-tags")).toContainText("Partly undone");

   /* Keep stores the candidate: it reads Kept, and the stored fact joins the batch. */
   await ops
      .nth(3)
      .getByRole("button", { name: /^Keep:/ })
      .click();
   await expect(ops.nth(3).locator(".memory-tag")).toHaveText("Kept");
   await expect(ops).toHaveCount(5);
   await expect(ops.nth(4).locator(".memory-op-text")).toHaveText(
      "Said the weather was nice today"
   );

   /* Undo all asks first, then undoes what's left. */
   await newest.getByRole("button", { name: /^Undo all:/ }).click();
   const dialog = page.locator(".dialog-card");
   await expect(dialog.locator(".dialog-title")).toHaveText("Undo 3 changes?");
   await dialog.getByRole("button", { name: "Undo all", exact: true }).click();
   await expect(newest.locator(".memory-action")).toHaveCount(0);

   /* Forget a suggestion: confirmed, and its row leaves the batch. */
   const older = batches.nth(1);
   await older.locator(".memory-batch-head").click();
   await expect(older.locator(".memory-batch-tags")).toHaveText("Read outside text: an email");
   await expect(older.locator(".memory-op")).toHaveCount(2);
   await older.getByRole("button", { name: /^Forget:/ }).click();
   await expect(dialog.locator(".dialog-title")).toHaveText("Forget this memory?");
   await dialog.getByRole("button", { name: "Forget", exact: true }).click();
   await expect(older.locator(".memory-op")).toHaveCount(1);
});

test("the conversation shows what memory learned from it; a mark opens that batch", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.signedIn); // the Memory panel hidden
   await expectSignedInShell(page, false);
   /* One mark per batch, after the reply each read up to, oldest first. */
   const marks = page.locator(".convo-scroll > .convo-memory");
   await expect(marks).toHaveCount(3);
   await expect(marks.nth(2)).toContainText("2 learned, 1 updated, 1 not kept");
   expect(
      await page
         .locator(".convo-scroll > *")
         .evaluateAll((els: Element[]) => els.map((e) => e.className.split(" ")[0]))
   ).toEqual(["convo-msg", "convo-msg", "convo-memory", "convo-memory", "convo-memory"]);
   /* Clicked: the Memory panel comes up with that batch open and pointed out. */
   await marks.nth(1).click();
   const panel = page.locator("#memory");
   await expect(panel).toBeVisible();
   const asked = panel.locator(".memory-batch.open");
   await expect(asked).toHaveCount(1);
   await expect(asked.locator(".memory-batch-summary")).toHaveText("1 learned, 1 to review");
});
