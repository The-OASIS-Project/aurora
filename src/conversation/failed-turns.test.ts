// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./visual.ts", async (orig) => ({
   ...(await orig<typeof import("./visual.ts")>()),
   createVisualFrame: () => document.createElement("div")
}));

const { mountConversation } = await import("./conversation.ts");

/* A question whose turn ended with no reply (failed_turns_marked): a line under it, its wordless
   ending's thinking where the reply would have been, and the turn's stand-ins (its error, DAWN's
   empty-reply notice) giving way to the line when turn_failed comes. */

beforeAll(() => {
   if (!window.matchMedia) {
      Object.assign(window, {
         matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      });
   }
   Element.prototype.scrollTo = function () {};
   class NoopObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
   }
   Object.assign(globalThis, { ResizeObserver: NoopObserver, IntersectionObserver: NoopObserver });
});

let destroy: (() => void) | null = null;
afterEach(() => {
   destroy?.();
   destroy = null;
   document.body.replaceChildren();
});

function mount(sent: Array<{ ref?: string }> = []) {
   document.body.innerHTML = `<div id="stage"><div id="console"><div id="convo"></div>
      <form id="composer"><div class="composer-row"><button id="composer-attach" type="button"></button>
      <textarea id="composer-input"></textarea><button class="composer-hint" type="submit"></button></div></form></div></div>`;
   const view = mountConversation(document.getElementById("stage")!, {
      onSubmit: (_t, o) => sent.push({ ref: o?.turnRef }),
      canSubmit: () => true
   });
   destroy = () => view.destroy();
   view.setAssistantName("Friday");
   return view;
}
const order = (): string[] =>
   [...document.querySelectorAll(".convo-scroll > *")].map((e) =>
      e.classList.contains("convo-thought")
         ? "thought"
         : e.classList.contains("user")
           ? "user"
           : e.classList.contains("system")
             ? "error"
             : "reply"
   );

describe("failed turns", () => {
   it("marks a reloaded question, its wordless ending's thinking after it", () => {
      const view = mount();
      view.loadHistory([
         {
            role: "user",
            text: "What's the weather?",
            id: 1,
            failed: { reason: "no_reply", reasoning: { content: "Hmm." } }
         },
         { role: "user", text: "Hello?", id: 3, failed: { reason: "unavailable" } }
      ]);
      const lines = [...document.querySelectorAll(".convo-failed")].map((e) => e.textContent);
      expect(lines).toEqual([
         "No reply: Friday ended without answering",
         "No reply: couldn't reach the model"
      ]);
      expect(order()).toEqual(["user", "thought", "user"]);
   });

   it("puts the line under the words, above the question's chips", () => {
      const view = mount();
      view.loadHistory([
         {
            role: "user",
            text: "About this email",
            id: 1,
            email: { accountId: 1, messageId: "m", sender: "a@b", subject: "Hi" },
            failed: { reason: "error" }
         }
      ]);
      const body = document.querySelector(".convo-msg.user .convo-body")!;
      expect([...body.children].map((c) => c.className.split(" ")[0])).toEqual([
         "convo-user-text",
         "convo-failed",
         "convo-doc-chip"
      ]);
   });

   it("replaces the turn's stand-ins with the line when turn_failed comes, by the turn's ref", () => {
      const sent: Array<{ ref?: string }> = [];
      const view = mount(sent);
      const input = document.querySelector<HTMLTextAreaElement>("#composer-input")!;
      input.value = "Summarize my inbox";
      document.querySelector<HTMLFormElement>("#composer")!.requestSubmit();
      view.showError("Unrelated notice"); // not a turn's failure: it stays
      view.showError("Invalid API key", true);
      view.showReply("The model didn't generate a response.", 0, true);
      const gone = view.turnFailed(0, "error", sent[0].ref);
      expect(gone).toEqual(["Invalid API key"]);
      expect(order()).toEqual(["user", "error"]);
      expect(document.querySelector(".convo-failed")!.textContent).toBe(
         "No reply: the request failed"
      );
      expect(document.querySelector(".convo-msg.user")!.getAttribute("data-message-id")).toBeNull();
   });

   it("clears the turn's own stand-in even when a queued question landed before it", () => {
      const sent: Array<{ ref?: string }> = [];
      const view = mount(sent);
      const input = document.querySelector<HTMLTextAreaElement>("#composer-input")!;
      const form = document.querySelector<HTMLFormElement>("#composer")!;
      input.value = "First";
      form.requestSubmit();
      input.value = "Second, sent while the first still waits";
      form.requestSubmit();
      view.showError("Timed out", true, sent[0].ref); // the first turn's, after the second question
      expect(view.turnFailed(0, "unavailable", sent[0].ref)).toEqual(["Timed out"]);
      expect(document.querySelector(".convo-msg.system")).toBeNull();
      expect(document.querySelectorAll(".convo-failed")).toHaveLength(1);
   });

   it("finds the question by its saved id when no ref came, and stamps it", () => {
      const view = mount();
      view.loadHistory([{ role: "user", text: "Hi", id: 41 }]);
      view.showError("Timed out", true);
      expect(view.turnFailed(41, "unavailable")).toEqual(["Timed out"]);
      expect(document.querySelectorAll(".convo-failed")).toHaveLength(1);
      expect(view.turnFailed(99, "error")).toEqual([]); // not on screen: nothing
   });
});
