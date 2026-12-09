// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/* A visual's frame is a sandboxed iframe, which jsdom can't build (no iframe.sandbox): a plain
   element with the frame's class stands in, which is all these tests look at. */
vi.mock("./visual.ts", async (orig) => ({
   ...(await orig<typeof import("./visual.ts")>()),
   createVisualFrame: () => {
      const el = document.createElement("div");
      el.className = "convo-visual";
      return el;
   }
}));

const { mountConversation } = await import("./conversation.ts");

/* Where the model's reasoning goes: above the reply this turn is streaming (reasoning after its
   text started), but never above an older reply a lost link left open. */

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

function mount(): ReturnType<typeof mountConversation> {
   document.body.innerHTML = `<div id="stage"><div id="console"><div id="convo"></div>
      <form id="composer"><div class="composer-row"><button id="composer-attach" type="button"></button>
      <textarea id="composer-input"></textarea><button class="composer-hint" type="submit"></button></div></form></div></div>`;
   const view = mountConversation(document.getElementById("stage")!, {
      onSubmit: () => {},
      canSubmit: () => true
   });
   destroy = () => view.destroy();
   return view;
}

const order = (): string[] =>
   [...document.querySelectorAll(".convo-scroll > *")].map((el) =>
      el.classList.contains("convo-thought")
         ? "thought"
         : el.classList.contains("user")
           ? "user"
           : el.classList.contains("assistant")
             ? "reply"
             : el.className
   );

describe("reasoning placement", () => {
   it("goes above the streaming reply even with a follow-up queued below it", () => {
      const view = mount();
      view.showUser("first question");
      view.startReply();
      view.appendDelta("Some text, ");
      view.showUser("a follow-up, queued with Enter");
      view.reasoningTokens(512); // a count with no block: a pill of its own
      expect(order()).toEqual(["user", "thought", "reply", "user"]);
   });

   it("goes above the reply this turn is streaming", () => {
      const view = mount();
      view.showUser("first question");
      view.startReply();
      view.appendDelta("Some text, ");
      view.thoughtStart(); // more reasoning after the text began
      expect(order()).toEqual(["user", "thought", "reply"]);
   });

   it("never above a reply its turn left open (a provider error, a lost link)", () => {
      const view = mount();
      view.setTurnActive(true);
      view.showUser("first question");
      view.startReply();
      view.appendDelta("Cut off");
      view.setTurnActive(false); // the turn is over here, with no end for this reply
      view.showUser("next question");
      view.setTurnActive(true);
      view.thoughtStart();
      expect(order()).toEqual(["user", "reply", "user", "thought"]);
   });

   it("still above the reply when only a heartbeat was missed", () => {
      const view = mount();
      view.setTurnActive(true);
      view.showUser("first question");
      view.startReply();
      view.appendDelta("Still going, ");
      view.setLinked(false); // a missed heartbeat: the same reply carries on
      view.setLinked(true);
      view.thoughtStart();
      expect(order()).toEqual(["user", "thought", "reply"]);
   });
});
