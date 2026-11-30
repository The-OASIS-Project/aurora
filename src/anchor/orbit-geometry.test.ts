import { describe, expect, it } from "vitest";
import {
   FIELD_RADIUS,
   GRAPH_EDGE_PX,
   GRAPH_RADIUS_PX,
   ORBITS,
   orbitPoint,
   orbitSpeed
} from "./orbit-geometry.ts";

/* The gauge orbits pass between the memory graph and the force field, at every point of the
   wobble, under the reactor's real camera (and the design's own). */

const GRAPH_EDGE = GRAPH_EDGE_PX;
const FIELD = FIELD_RADIUS;

function extremes(cameraDistance?: number): { min: number; max: number }[] {
   return ORBITS.map((o) => {
      let min = Infinity;
      let max = 0;
      for (const wx of [-0.1, 0, 0.1]) {
         for (const wy of [-0.22, 0, 0.22]) {
            for (let i = 0; i < 720; i++) {
               const p = orbitPoint(o, (i / 720) * Math.PI * 2, { x: wx, y: wy }, cameraDistance);
               const r = Math.hypot(p[0], p[1]);
               min = Math.min(min, r);
               max = Math.max(max, r);
            }
         }
      }
      return { min, max };
   });
}

describe("the gauge orbits", () => {
   it("measure the graph edge from the graph's own radius", () => {
      expect(GRAPH_EDGE_PX).toBeGreaterThan(GRAPH_RADIUS_PX * 1.01); // its perspective bulge
   });

   it("never cross the memory graph or leave the field, under the reactor's camera", () => {
      for (const { min, max } of extremes()) {
         expect(min).toBeGreaterThan(GRAPH_EDGE);
         expect(max).toBeLessThan(FIELD);
      }
   });

   it("match the design's measurements under its own perspective", () => {
      const [a, b] = extremes(1400);
      expect(a.min).toBeGreaterThan(GRAPH_EDGE);
      expect(b.min).toBeGreaterThan(GRAPH_EDGE);
      expect(a.max).toBeLessThan(FIELD);
      expect(b.max).toBeLessThan(FIELD);
   });

   it("run faster as the gauge reads busier, each its own way round", () => {
      expect(orbitSpeed(ORBITS[0], 1)).toBeGreaterThan(orbitSpeed(ORBITS[0], 0));
      expect(orbitSpeed(ORBITS[1], 1)).toBeLessThan(orbitSpeed(ORBITS[1], 0));
   });
});
