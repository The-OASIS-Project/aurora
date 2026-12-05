import { describe, expect, it } from "vitest";
import { InspectView, nearestPoint } from "./inspect-view.ts";

/* The camera rules, against a stand-in projection: a graph point (in design px at 1x) is drawn at
   point * zoom + pan, turned by the view's rotation about the centre. */
const drawn = (v: InspectView, p: readonly number[]): number[] => {
   const c = Math.cos(v.rotY);
   const s = Math.sin(v.rotY);
   const x = p[0] * c - p[1] * s;
   const y = p[0] * s + p[1] * c;
   return [x * v.zoom + v.panX, y * v.zoom + v.panY];
};
/* Frames at 60 fps, keeping a locked focus centred as the reactor does. */
const settle = (v: InspectView, focusPoint?: readonly number[], frames = 120): void => {
   for (let i = 0; i < frames; i++) {
      if (focusPoint) v.lockStep(drawn(v, focusPoint));
      v.tick(1 / 60, 1 / 60, false);
   }
};
const off = (p: readonly number[]): number => Math.hypot(p[0], p[1]);

describe("the inspect view", () => {
   it("turns by itself at rest, by motion time, and not at all when motion stops", () => {
      const v = new InspectView();
      for (let i = 0; i < 100; i++) v.tick(1 / 60, 1 / 60, false);
      expect(v.rotX).toBeCloseTo(0.06 * (100 / 60), 6);
      expect(v.rotY).toBeCloseTo(0.11 * (100 / 60), 6);
      const still = new InspectView();
      for (let i = 0; i < 100; i++) still.tick(1 / 60, 0, false); // reduced motion's frozen time
      expect(still.rotX).toBe(0);
      expect(still.rotY).toBe(0);
   });

   it("holds still while inspecting, and calms", () => {
      const v = new InspectView();
      v.wheel(0, 0, -200);
      settle(v);
      const r = v.rotY;
      settle(v);
      expect(v.rotY).toBe(r);
      expect(v.calm).toBeGreaterThan(0.99);
   });

   it("brings a focused memory to the centre, zoomed in, and keeps it there", () => {
      const v = new InspectView();
      const p = [80, -45];
      v.focusOn(3, drawn(v, p));
      settle(v, p);
      expect(off(drawn(v, p))).toBeLessThan(3);
      expect(v.zoom).toBeGreaterThanOrEqual(2.59);
      expect(v.focusAmt).toBeGreaterThan(0.99);
      /* Wheel in and out with the cursor anywhere: it stays centred. */
      for (const [x, y, d] of [
         [200, -100, -300],
         [-150, 90, 500],
         [0, 0, -800]
      ]) {
         v.wheel(x, y, d, drawn(v, p));
         settle(v, p);
         expect(off(drawn(v, p))).toBeLessThan(3);
      }
      /* Turning orbits about it. */
      v.turn(40, 0);
      settle(v, p);
      expect(off(drawn(v, p))).toBeLessThan(3);
   });

   it("keeps a locked focus centred on every frame of a turning drag", () => {
      const v = new InspectView();
      const p = [120, 0];
      v.focusOn(1, drawn(v, p));
      settle(v, p);
      v.drag = true;
      let worst = 0;
      for (let i = 0; i < 30; i++) {
         v.turn(4, 0); // half a second, 4 design px a frame
         v.lockStep(drawn(v, p)); // as the reactor does, before drawing the frame
         worst = Math.max(worst, off(drawn(v, p)));
         v.tick(1 / 60, 1 / 60, false);
      }
      expect(worst).toBeLessThan(1);
   });

   it("pans by exactly the drag, without turning, and lets the focus move with it", () => {
      const v = new InspectView();
      const p = [60, 30];
      v.focusOn(1, drawn(v, p));
      settle(v, p);
      const before = drawn(v, p);
      const rot = v.rotY;
      v.pan(25, -10);
      const after = drawn(v, p);
      expect(after[0] - before[0]).toBeCloseTo(25, 6);
      expect(after[1] - before[1]).toBeCloseTo(-10, 6);
      expect(v.rotY).toBe(rot);
      expect(v.focus).toBe(1);
      expect(v.lock).toBe(false);
      settle(v, p); // unlocked: it stays where the pan put it
      expect(drawn(v, p)[0]).toBeCloseTo(after[0], 3);
   });

   it("zooms about the cursor when nothing is focused", () => {
      const v = new InspectView();
      const cursor = [120, -60];
      const under = [120, -60]; // the graph point under the cursor at 1x
      v.wheel(cursor[0], cursor[1], -400);
      settle(v);
      const p = drawn(v, under);
      expect(Math.hypot(p[0] - cursor[0], p[1] - cursor[1])).toBeLessThan(0.5);
      expect(v.zoom).toBeGreaterThan(1.5);
   });

   it("clears a focus, and resets to the whole graph", () => {
      const v = new InspectView();
      v.focusOn(2, [40, 40]);
      v.clearFocus();
      expect(v.focus).toBe(-1);
      v.wheel(0, 0, -500);
      v.pan(30, 30);
      v.reset();
      settle(v);
      expect(v.zoom).toBeCloseTo(1, 3);
      expect(Math.abs(v.panX) + Math.abs(v.panY)).toBeLessThan(0.01);
      expect(v.inspecting).toBe(false);
   });

   it("fades the instruments as it zooms in", () => {
      const v = new InspectView();
      expect(v.instA).toBe(1);
      v.wheel(0, 0, -400);
      settle(v);
      expect(v.instA).toBeLessThan(1);
      v.wheel(0, 0, -2000);
      settle(v);
      expect(v.instA).toBe(0);
   });

   it("snaps under reduced motion", () => {
      const v = new InspectView();
      v.focusOn(0, [50, 0]);
      v.tick(1 / 60, 0, true);
      expect(v.zoom).toBe(v.tz);
      expect(v.focusAmt).toBe(1);
   });
});

describe("picking the nearest point", () => {
   const pts = [
      [0, 0],
      [10, 0],
      [100, 100]
   ];
   it("takes the nearest within its reach, and nothing beyond", () => {
      const at = (i: number): number[] => pts[i];
      expect(nearestPoint(3, at, () => 9, 7, 0)).toBe(1);
      expect(nearestPoint(3, at, () => 9, 2, 1)).toBe(0);
      expect(nearestPoint(3, at, () => 9, 50, 50)).toBe(-1);
      expect(
         nearestPoint(
            3,
            (i) => (i === 1 ? null : pts[i]),
            () => 9,
            7,
            0
         )
      ).toBe(0); // the one skipped: the next nearest
   });
});
