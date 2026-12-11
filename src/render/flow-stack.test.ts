// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flowPass } from "./flow.ts";
import { makeMovable } from "./movable.ts";

/* Panels waiting in the middle, through the real movable.ts: each one lower in the stack sits over
   the one above it, so every header can be grabbed. jsdom has no layout: a view's box follows its
   inline left/top. */

const disposers: Array<() => void> = [];

beforeEach(() => {
   vi.stubGlobal("innerWidth", 1280);
   vi.stubGlobal("innerHeight", 300); // no room in any column for a 200-tall panel
   vi.stubGlobal("requestAnimationFrame", () => 1); // passes are run by hand
   vi.stubGlobal(
      "ResizeObserver",
      class {
         observe(): void {}
         disconnect(): void {}
      }
   );
   vi.stubGlobal("matchMedia", () => ({ matches: false }));
});
afterEach(() => {
   for (const d of disposers.splice(0)) d();
   document.body.replaceChildren();
   localStorage.clear();
   vi.unstubAllGlobals();
});

function panel(order: number): HTMLElement {
   const el = document.body.appendChild(document.createElement("div"));
   const box = (): DOMRect =>
      new DOMRect(parseFloat(el.style.left) || 0, parseFloat(el.style.top) || 0, 300, 200);
   el.getBoundingClientRect = box;
   el.getClientRects = () => [box()] as unknown as DOMRectList;
   Object.defineProperty(el, "offsetWidth", { get: () => 300 });
   Object.defineProperty(el, "offsetHeight", { get: () => 200 });
   disposers.push(makeMovable(el, { storageKey: `test.pos.${order}`, flow: { order } }));
   return el;
}
const z = (el: HTMLElement): number => Number(el.style.zIndex);

it("puts a panel joining the waiting stack above one under it, so every header shows", () => {
   const memory = panel(60);
   flowPass();
   expect(memory.classList.contains("movable-homeless")).toBe(true);
   const context = panel(40); // earlier in the order: it takes the top slot
   flowPass();
   expect(parseFloat(context.style.top)).toBeLessThan(parseFloat(memory.style.top));
   expect(z(memory)).toBeGreaterThan(z(context)); // the lower one in front: both headers show
   /* A pass that moves nothing leaves the stacking as the user left it (click-to-front). */
   context.dispatchEvent(new Event("pointerdown")); // the user brings Context to the front
   flowPass();
   expect(z(context)).toBeGreaterThan(z(memory));
});
