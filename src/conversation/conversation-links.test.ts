// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./visual.ts", async (orig) => ({
   ...(await orig<typeof import("./visual.ts")>()),
   createVisualFrame: () => document.createElement("div")
}));

const { mountConversation } = await import("./conversation.ts");

/* The conversations a reply links, in the view: the list under it (also when its message_appended
   brings it after the bubble is drawn), the mark, the bar back, and the words set aside. */

beforeAll(() => {
   if (!window.matchMedia) {
      Object.assign(window, {
         matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      });
   }
   Element.prototype.scrollTo = function () {};
   Element.prototype.scrollIntoView ??= () => {};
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

function mount(opened: unknown[] = []) {
   document.body.innerHTML = `<div id="stage"><div id="console"><div id="convo"></div>
      <form id="composer"><div class="composer-row"><button id="composer-attach" type="button"></button>
      <textarea id="composer-input"></textarea><button class="composer-hint" type="submit"></button></div></form></div></div>`;
   const view = mountConversation(document.getElementById("stage")!, {
      onSubmit: () => {},
      canSubmit: () => true,
      onOpenConversation: (r) => opened.push(r)
   });
   destroy = () => view.destroy();
   return view;
}

describe("conversation links in the view", () => {
   it("lists a reply's links once its row brings them, words over where each goes", () => {
      const opened: unknown[] = [];
      const view = mount(opened);
      view.showReply("See [the chat](conversation:7).", 30);
      const ref = { conversationId: 7, msgId: 12, title: "", words: "the chat" };
      view.setRefs(30, [ref, { conversationId: 7, msgId: 0, title: "Garden", words: "" }]);
      const items = [...document.querySelectorAll<HTMLButtonElement>(".convo-ref")];
      expect(items.map((b) => b.textContent)).toEqual([
         "the chatChat: Untitled conversation · at a message",
         "GardenWhole conversation"
      ]);
      items[0].click();
      expect(opened).toEqual([ref]);
   });

   it("marks the message a link named, or the next one shown, one at a time", () => {
      const view = mount();
      view.loadHistory([
         { role: "user", text: "a", id: 10 },
         { role: "assistant", text: "b", id: 14 },
         { role: "user", text: "c", id: 15 }
      ]);
      view.markMessage(12);
      const marked = (): string[] =>
         [...document.querySelectorAll(".convo-marked")].map((e) =>
            e.getAttribute("data-message-id")!
         );
      expect(marked()).toEqual(["14"]);
      view.markMessage(15);
      expect(marked()).toEqual(["15"]);
   });

   it("sets the unsent words aside and brings them back only into an empty composer", () => {
      const view = mount();
      const input = document.querySelector<HTMLTextAreaElement>("#composer-input")!;
      input.value = "half a thought";
      view.setDraftAside(42);
      expect(input.value).toBe("");
      input.value = "typed meanwhile";
      view.bringDraftBack(42);
      expect(input.value).toBe("typed meanwhile"); // never over the user's words
      input.value = "";
      view.bringDraftBack(42);
      expect(input.value).toBe("half a thought");
      /* Set aside again before it came back: both are kept. */
      input.value = "one";
      view.setDraftAside(42);
      input.value = "two";
      view.setDraftAside(42);
      view.bringDraftBack(42);
      expect(input.value).toBe("one\n\ntwo");
      view.setBack("Garden plans");
      expect(document.querySelector(".convo-back")!.textContent).toBe("Back to Garden plans");
      view.setBack(null);
      expect(document.querySelector<HTMLElement>(".convo-back")!.hidden).toBe(true);
   });
});
