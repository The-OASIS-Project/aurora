import { describe, expect, it } from "vitest";
import {
   FIXED,
   coreShades,
   eqBandColor,
   hexToRgb,
   luminance,
   luminanceCap,
   rgbToHsl,
   specColor
} from "./core-palette.ts";
import { PALETTE } from "../design/tokens.ts";

/* The reactor's colours from its one core colour, and design alphas carried into linear light. */

const hue = (c: [number, number, number]): number => rgbToHsl(c)[0];
const encode = (v: number): number =>
   v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;

describe("the core colour's shades", () => {
   it("derives entity, relation and field shades from the core", () => {
      const s = coreShades();
      expect(s.body).toEqual(hexToRgb(PALETTE.reactorCore));
      expect(hue(s.relation)).toBeCloseTo(s.hsl[0] + 28, 0);
      expect(rgbToHsl(s.relation)[2]).toBeLessThanOrEqual(0.7 + 1e-9);
      /* Entities and the field are the core lifted toward the recalled white. */
      expect(s.entity[2]).toBeGreaterThan(s.body[2]);
      expect(s.field[2]).toBeGreaterThan(s.entity[2]);
   });

   it("keeps a warm core's shades on the side away from the alert red-orange", () => {
      const s = coreShades();
      const alertHue = hue(FIXED.alert);
      for (let b = 0; b < 72; b++) {
         for (const t of [0, 3, 10]) {
            const h = hue(eqBandColor(s.hsl, b, 72, t));
            expect(h).toBeGreaterThanOrEqual(s.hsl[0] - 10 - 0.5);
            expect(h).toBeLessThanOrEqual(s.hsl[0] + 30 + 0.5);
            expect(h - alertHue).toBeGreaterThan(20);
         }
      }
      expect(hue(s.relation) - alertHue).toBeGreaterThan(30);
   });
});

describe("design colours in linear light", () => {
   it("adds the same light as the design's canvas did", () => {
      for (const alpha of [0.04, 0.022, 0.3, 0.75, 1]) {
         const c = specColor(FIXED.recalled, alpha);
         expect(encode(c[0])).toBeCloseTo((FIXED.recalled[0] / 255) * alpha, 5);
         expect(encode(c[2])).toBeCloseTo((FIXED.recalled[2] / 255) * alpha, 5);
      }
   });

   it("keeps a faint layer faint (a straight alpha would be about six times brighter)", () => {
      const c = specColor(FIXED.recalled, 0.04);
      expect(c[1]).toBeLessThan(0.005);
   });

   it("clamps alpha", () => {
      expect(specColor(FIXED.recalled, -1)).toEqual([0, 0, 0]);
      expect(specColor(FIXED.recalled, 2)).toEqual(specColor(FIXED.recalled, 1));
   });
});

describe("the brightness cap behind a panel", () => {
   it("keeps text at 4.5:1 against the panel over the brightest the reactor may be", () => {
      const text = hexToRgb(PALETTE.text);
      const panel = hexToRgb(PALETTE.groundRaise);
      const cap = luminanceCap(text, panel, 0.6);
      const bg = 0.6 * luminance(panel) + 0.4 * cap;
      expect((luminance(text) + 0.05) / (bg + 0.05)).toBeCloseTo(4.5, 3);
      expect(cap).toBeGreaterThan(0.2); // recall can still show as a bloom behind the text
   });

   it("is none at all when the text can't reach the ratio even over black", () => {
      expect(luminanceCap(hexToRgb(PALETTE.textFaint), hexToRgb(PALETTE.groundRaise), 0.6)).toBe(0);
   });
});
