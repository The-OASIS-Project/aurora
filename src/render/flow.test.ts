// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureFlow, flowPass, registerFlow, type FlowMember } from "./flow.ts";

/* A 1280 x 720 screen, a 28 px edge, panels 300 wide. jsdom has no layout: every box is given. */
const W = 1280;
const H = 720;

type Spot = { left: number; top: number; homeless: boolean };
const views = new Set<HTMLElement>();
let keepOuts: DOMRect[] = [];
const unregister: Array<() => void> = [];

function boxed(left: number, top: number, w: number, h: number): HTMLElement {
   const el = document.createElement("div");
   document.body.appendChild(el);
   let box = { left, top, w, h, shown: true };
   el.getBoundingClientRect = () => new DOMRect(box.left, box.top, box.w, box.h);
   el.getClientRects = () =>
      (box.shown ? [el.getBoundingClientRect()] : []) as unknown as DOMRectList;
   Object.defineProperty(el, "offsetWidth", { get: () => (box.shown ? box.w : 0) });
   Object.defineProperty(el, "offsetHeight", { get: () => (box.shown ? box.h : 0) });
   (el as unknown as { setBox: (b: Partial<typeof box>) => void }).setBox = (b) => {
      box = { ...box, ...b };
   };
   views.add(el);
   return el;
}
const setBox = (el: HTMLElement, b: object): void =>
   (el as unknown as { setBox: (b: object) => void }).setBox(b);

/* Whether a panel is held right now, where a test changes it. */
const holds = new Map<HTMLElement, () => boolean>();
const setHeld = (el: HTMLElement, held: () => boolean): void => void holds.set(el, held);

/* A panel the flow lays out, `h` tall at rest (and `min` at its smallest, if it can shrink). */
function panel(
   order: number,
   h: number,
   o: { min?: number; held?: boolean; placed?: boolean } = {}
): { el: HTMLElement; spot: () => Spot | null; cap: () => number | null } {
   const el = boxed(0, 120, 300, h);
   let spot: Spot | null = null;
   let cap: number | null = 1; // set before: a pass that lifts it shows as null
   const m: FlowMember = {
      el,
      order,
      fit:
         o.min === undefined
            ? undefined
            : { resting: () => h, min: () => o.min!, cap: (px) => void (cap = px) },
      placed: () => o.placed === true,
      held: () => holds.get(el)?.() ?? o.held === true,
      moveTo: (left, top, homeless) => {
         spot = { left, top, homeless };
         setBox(el, { left, top });
         el.classList.toggle("movable-homeless", homeless); // as movable.ts does
      }
   };
   unregister.push(registerFlow(m));
   return { el, spot: () => spot, cap: () => cap };
}

beforeEach(() => {
   vi.stubGlobal("innerWidth", W);
   vi.stubGlobal("innerHeight", H);
   vi.stubGlobal("requestAnimationFrame", () => 1); // passes are run by hand
   configureFlow({
      views: () => views,
      keepOuts: () => keepOuts,
      edge: () => 28,
      columnWidth: () => 300
   });
});
afterEach(() => {
   for (const u of unregister.splice(0)) u();
   views.clear();
   holds.clear();
   keepOuts = [];
   document.body.replaceChildren();
   vi.unstubAllGlobals();
});

/* The four columns' x for a 300-wide panel: left edge, right edge, inside left, inside right. */
const LEFT = 28;
const RIGHT = W - 28 - 300;
const INNER_LEFT = 28 + 300 + 12;
const INNER_RIGHT = W - 28 - 300 - 12 - 300;

describe("laying out the panels the user hasn't placed", () => {
   it("fills down the left edge in order, under a keep-out, then the right edge", () => {
      keepOuts = [new DOMRect(40, 30, 280, 160)]; // the clock, to 190
      const c = panel(30, 300); // 202 + 90 + 12 = 304, to 604
      const a = panel(10, 90);
      const d = panel(40, 140); // no room left on the left (604 + 12 + 140 > 692)
      flowPass();
      expect(a.spot()).toEqual({ left: LEFT, top: 202, homeless: false }); // 190 + 12
      expect(c.spot()).toEqual({ left: LEFT, top: 304, homeless: false });
      expect(d.spot()).toEqual({ left: RIGHT, top: 120, homeless: false });
   });

   it("goes around what the user placed, and leaves it and hidden panels alone", () => {
      boxed(28, 120, 300, 200); // the user's own placement (not in the flow)
      const placed = panel(5, 100, { placed: true });
      const hidden = panel(15, 100);
      setBox(hidden.el, { shown: false });
      const cal = panel(10, 90);
      flowPass();
      expect(placed.spot()).toBeNull();
      expect(hidden.spot()).toBeNull();
      expect(cal.spot()).toMatchObject({ left: LEFT, top: 120 + 200 + 12 });
   });

   it("holds a hovered one where it is, counting it at its resting height", () => {
      const cal = panel(10, 90, { held: true, min: 60 });
      setBox(cal.el, { left: 28, top: 120, h: 400 }); // hover-expanded
      const ha = panel(20, 100);
      flowPass();
      expect(cal.spot()).toBeNull();
      expect(ha.spot()?.top).toBe(120 + 90 + 12); // not under the expanded 400
   });

   it("opens a column inside each edge, then squeezes, then waits in the middle", () => {
      keepOuts = [new DOMRect(W / 2 - 150, 24, 300, 60)]; // the menubar, to 84
      const tall = (order: number, min?: number) => panel(order, 560, { min }); // a column each
      const a = tall(10);
      const b = tall(20);
      const c = tall(30);
      const d = panel(40, 300); // the inside right column's top half
      const e = panel(50, 400, { min: 150 }); // 260 left there: squeezed
      const f = panel(60, 300, { min: 180 }); // no room anywhere
      const g = panel(70, 300, { min: 180 }); // nor this one
      flowPass();
      expect([a, b, c, d].map((p) => p.spot()?.left)).toEqual([
         LEFT,
         RIGHT,
         INNER_LEFT,
         INNER_RIGHT
      ]);
      expect(e.spot()).toEqual({ left: INNER_RIGHT, top: 432, homeless: false });
      expect(e.cap()).toBe(H - 28 - 432); // capped to the gap
      expect(f.spot()).toEqual({ left: (W - 300) / 2, top: 96, homeless: true });
      expect(f.cap()).toBe(180); // compact while it waits
      expect(g.spot()).toEqual({ left: (W - 300) / 2, top: 96 + 34, homeless: true });
   });

   it("leaves the columns and the waiting stack alone while a waiting panel is hovered", () => {
      const a = panel(10, 560);
      const b = panel(20, 560);
      const c = panel(30, 560);
      const d = panel(40, 560);
      let hovered = false;
      const w1 = panel(50, 300, { min: 300 }); // waits
      const w2 = panel(60, 300, { min: 300 }); // waits under it
      flowPass();
      const before = [a, b, c, d, w2].map((p) => p.spot());
      hovered = true; // the user points at the first one waiting
      setHeld(w1.el, () => hovered);
      flowPass();
      expect([a, b, c, d, w2].map((p) => p.spot())).toEqual(before);
   });

   it("squeezes into the first gap that holds it, in reading order, not the tallest", () => {
      /* Every column but the left edge is full; the left edge has a 150 px gap above the user's
         panel and a taller one below it. */
      boxed(RIGHT, 120, 300, 572);
      boxed(INNER_LEFT, 120, 300, 572);
      boxed(INNER_RIGHT, 120, 300, 572);
      boxed(LEFT, 120 + 150 + 12, 300, 100); // the user's, leaving 120..270 free above it
      const p = panel(10, 400, { min: 120 });
      flowPass();
      expect(p.spot()).toEqual({ left: LEFT, top: 120, homeless: false });
      expect(p.cap()).toBe(150);
   });

   it("counts a hovered, squeezed panel at the height it was given", () => {
      boxed(RIGHT, 120, 300, 572);
      boxed(INNER_LEFT, 120, 300, 572);
      boxed(INNER_RIGHT, 120, 300, 572);
      boxed(LEFT, 450, 300, 70); // the user's, mid-column: 450..520
      let hovered = false;
      panel(10, 180); // 120..300
      const b = panel(20, 400, { min: 100 }); // squeezed into 312..438
      setHeld(b.el, () => hovered);
      const c = panel(30, 100); // under the user's: 532..632
      flowPass();
      expect(b.cap()).toBe(450 - 12 - 312);
      expect(c.spot()).toEqual({ left: LEFT, top: 532, homeless: false });
      hovered = true; // the user points at the squeezed one
      flowPass();
      expect(c.spot()).toEqual({ left: LEFT, top: 532, homeless: false });
   });

   it("gives a panel its full height back once the user has placed it", () => {
      const placed = panel(10, 200, { min: 100, placed: true });
      panel(20, 90); // something to lay out, so the pass runs
      flowPass();
      expect(placed.cap()).toBeNull();
   });

   it("never moves a panel on a second pass with nothing changed", () => {
      const cal = panel(10, 90);
      flowPass();
      const first = cal.spot();
      flowPass();
      expect(cal.spot()).toEqual(first);
   });
});
