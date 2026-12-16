/* A reply that links another conversation (DAWN's conversation_refs): the list under it, following
   one to its message, and the way back with the unsent words set aside and brought back. */

import { SCENARIOS, TRANSCRIPT } from "../fake-dawn/scenarios.ts";
import { expect, expectSignedInShell, test } from "./fixture.ts";

test.use({ launchOptions: { args: ["--disable-webgl"] } });

test("a linked conversation: opened at its message, and back with the draft", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.withLinks);
   await expectSignedInShell(page, false);
   const convo = page.locator("#convo");
   const reply = convo.locator(".convo-msg.assistant").first();

   /* The links in the text are words; the list under the reply says where each goes. */
   await expect(reply.locator(".convo-body")).toContainText("We planned it in the garden chat");
   await expect(reply.locator(".convo-body a")).toHaveText(["release notes"]); // a web link stays
   const items = reply.locator(".convo-ref");
   await expect(items).toHaveText([
      "the garden chatChat: Garden plans",
      "where we picked the tomatoesChat: Garden plans · at a message"
   ]);

   /* Following one sets the unsent words aside and opens it at the message, marked. */
   const input = page.locator("#composer-input");
   await input.fill("half a thought");
   await items.nth(1).click();
   await expect(convo.locator(".convo-marked")).toContainText("Which tomatoes?");
   await expect(input).toHaveValue("");
   const back = convo.locator(".convo-back");
   await expect(back).toHaveText(`Back to ${TRANSCRIPT.title}`);

   /* Back: the conversation it was in, its words in the composer again, and no bar. */
   await back.click();
   await expect(reply.locator(".convo-ref")).toHaveCount(2);
   await expect(input).toHaveValue("half a thought");
   await expect(back).toBeHidden();
});
