// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from "vitest";

vi.mock("./visual.ts", async (orig) => ({
   ...(await orig<typeof import("./visual.ts")>()),
   createVisualFrame: () => document.createElement("div")
}));

const { mountConversation } = await import("./conversation.ts");

/* DAWN ends a coding run's report with "View changes for job #N" (#coding-job-N): it opens that
   run's changes, never the page again. */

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

it("a run's View changes link opens its changes", () => {
   document.body.innerHTML = `<div id="stage"><div id="console"><div id="convo"></div>
      <form id="composer"><div class="composer-row"><button id="composer-attach" type="button"></button>
      <textarea id="composer-input"></textarea><button class="composer-hint" type="submit"></button></div></form></div></div>`;
   const opened: number[] = [];
   const view = mountConversation(document.getElementById("stage")!, {
      onSubmit: () => {},
      canSubmit: () => true,
      onOpenChanges: (id) => opened.push(id)
   });
   destroy = () => view.destroy();
   view.showReply("Done.\n\n[View changes for job #2251](#coding-job-2251)", 7);
   const link = document.querySelector<HTMLAnchorElement>('a[href="#coding-job-2251"]')!;
   const click = new MouseEvent("click", { bubbles: true, cancelable: true });
   link.dispatchEvent(click);
   expect(opened).toEqual([2251]);
   expect(click.defaultPrevented).toBe(true);
});
