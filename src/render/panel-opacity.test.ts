import { expect, it } from "vitest";
import { OPACITY_STEPS, opacityAt, toOffset } from "./panel-opacity.ts";

it("keeps each panel's designed opacity at 0 and moves it in proportion toward clear or solid", () => {
   expect(opacityAt(0.34, 0)).toBeCloseTo(0.34);
   expect(opacityAt(0.72, 0)).toBeCloseTo(0.72);
   expect(opacityAt(0.34, -0.5)).toBeCloseTo(0.17);
   expect(opacityAt(0.72, -0.5)).toBeCloseTo(0.36); // a denser panel stays denser
   expect(opacityAt(0.34, 0.5)).toBeCloseTo(0.67);
   expect(opacityAt(0.34, -1)).toBe(0);
   expect(opacityAt(0.34, 1)).toBe(1);
   expect(opacityAt(0.34, 3)).toBe(1);
});

it("reads a saved offset, else 0", () => {
   expect(toOffset(-0.3)).toBe(-0.3);
   expect(toOffset(5)).toBe(1);
   expect(toOffset("0.5")).toBe(0);
   expect(toOffset(NaN)).toBe(0);
   expect(OPACITY_STEPS).toContain(0);
   expect(OPACITY_STEPS[0]).toBe(-1);
   expect(OPACITY_STEPS.at(-1)).toBe(1);
});
