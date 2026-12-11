// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./visual.ts", async (orig) => ({
   ...(await orig<typeof import("./visual.ts")>()),
   createVisualFrame: () => document.createElement("div")
}));

const { mountConversation } = await import("./conversation.ts");

/* A followed job's trail in the conversation: a replayed step by time among the saved rows and by
   seq among steps already drawn; a live one at the end. And a coding run's locked composer. */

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

function mount() {
   document.body.innerHTML = `<div id="stage"><div id="console"><div id="convo"></div>
      <form id="composer"><div class="composer-row"><button id="composer-attach" type="button"></button>
      <textarea id="composer-input" placeholder="Ask DAWN"></textarea><button class="composer-hint" type="submit"></button></div></form></div></div>`;
   const view = mountConversation(document.getElementById("stage")!, {
      onSubmit: () => {},
      canSubmit: () => true
   });
   destroy = () => view.destroy();
   return view;
}
const step = (seq: number, createdAt: number, live = false) => ({
   seq,
   kind: "agent_step",
   payload: { gw: "progress", text: `step ${seq}` },
   createdAt,
   live
});
const order = (): string[] =>
   [...document.querySelectorAll(".convo-scroll > *")].map((e) =>
      e.classList.contains("convo-trail") ? (e.textContent ?? "") : "row"
   );

describe("a followed job's trail", () => {
   it("places replayed steps by time among the rows and by seq among drawn steps", () => {
      const view = mount();
      view.loadHistory([
         { role: "user", text: "Fix it", at: 100 },
         { role: "assistant", text: "Done", at: 200 }
      ]);
      view.jobEvent(step(1, 110));
      view.jobEvent(step(2, 120));
      expect(order()).toEqual(["row", "step 1", "step 2", "row"]);
   });

   it("puts replayed steps before a later one that raced the replay (a run still going)", () => {
      const view = mount();
      view.loadHistory([{ role: "user", text: "Fix it", at: 100 }]);
      view.jobEvent(step(3, 150, true));
      view.jobEvent(step(1, 110));
      view.jobEvent(step(2, 120));
      expect(order()).toEqual(["row", "step 1", "step 2", "step 3"]);
   });

   it("locks the composer for a coding run and gives it back as it was", () => {
      const view = mount();
      const input = document.querySelector<HTMLTextAreaElement>("#composer-input")!;
      const attach = document.querySelector<HTMLButtonElement>("#composer-attach")!;
      attach.disabled = true; // its own rule (say, a model without vision)
      view.setLocked("A coding run works on its own.");
      expect(input.disabled).toBe(true);
      expect(input.placeholder).toBe("A coding run works on its own.");
      view.setLinked(false);
      expect(input.placeholder).toBe("A coding run works on its own.");
      view.setLocked(null);
      expect(input.disabled).toBe(false);
      expect(input.placeholder).toBe("Not connected to DAWN");
      expect(attach.disabled).toBe(true);
      expect(attach.inert).toBe(false);
   });
});
