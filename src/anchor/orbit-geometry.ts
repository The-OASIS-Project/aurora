/* The two gimbal gauge orbits (throughput, time to first token): tilted rings between the voice
   ring and the force field. Their tilts keep them clear of the memory graph at their closest and
   inside the field at their widest, whatever the reactor's slow wobble; the bounds are checked
   under the reactor's real camera. Design pixels at the 1280x880 design size; z is toward the
   viewer. */

/* The reactor's radii, in design pixels at the 1280x880 design size. */
export const GRAPH_RADIUS_PX = 150; // the memory graph's sphere (graph units x this)
export const GRAPH_EDGE_PX = 165; // the graph's sphere seen in perspective, with its glow
export const FIELD_RADIUS = 300; // the force field
export const LEARN_START_RADIUS = 313; // where a learned memory starts, between the field and the ID ring

export interface Orbit {
   radius: number;
   tilt: readonly [number, number, number]; // radians about x, then y, then z
   spin: number; // radians per second at rest
}

export const ORBITS: readonly Orbit[] = [
   { radius: 262, tilt: [0.58, 0.1, 0], spin: 0.5 }, // throughput
   { radius: 284, tilt: [0.55, -0.15, 0.9], spin: -0.3 } // time to first token
];

/* The reactor's slow wobble, which the orbits and the graph share. */
export const WOBBLE = { x: 0.1, y: 0.22, rateX: 0.07, rateY: 0.11 } as const;

export function wobbleAt(t: number): { x: number; y: number } {
   return { x: Math.sin(t * WOBBLE.rateX) * WOBBLE.x, y: Math.sin(t * WOBBLE.rateY) * WOBBLE.y };
}

/* The camera's distance in design pixels: the reactor's perspective camera (fov 38 degrees, 11.5
   units back) seen at the 880px design height. */
export const CAMERA_DISTANCE_PX = 880 / (2 * Math.tan((19 * Math.PI) / 180));

/* Rotate p about x, then y, then z, in place. */
export function rotate(p: [number, number, number], rx: number, ry: number, rz: number): void {
   let c = Math.cos(rx);
   let s = Math.sin(rx);
   let y = p[1] * c - p[2] * s;
   let z = p[1] * s + p[2] * c;
   p[1] = y;
   p[2] = z;
   c = Math.cos(ry);
   s = Math.sin(ry);
   const x = p[0] * c + p[2] * s;
   z = -p[0] * s + p[2] * c;
   p[0] = x;
   p[2] = z;
   c = Math.cos(rz);
   s = Math.sin(rz);
   const x2 = p[0] * c - p[1] * s;
   y = p[0] * s + p[1] * c;
   p[0] = x2;
   p[1] = y;
}

/* A point on an orbit at angle theta, after the wobble, projected: [x, y] on screen (design
   pixels from the reactor's center) and z. */
export function orbitPoint(
   o: Orbit,
   theta: number,
   wobble: { x: number; y: number },
   cameraDistance = CAMERA_DISTANCE_PX,
   out: [number, number, number] = [0, 0, 0]
): [number, number, number] {
   out[0] = Math.cos(theta) * o.radius;
   out[1] = Math.sin(theta) * o.radius;
   out[2] = 0;
   rotate(out, o.tilt[0], o.tilt[1], o.tilt[2]);
   rotate(out, wobble.x, wobble.y, 0);
   const s = cameraDistance / (cameraDistance - out[2]);
   out[0] *= s;
   out[1] *= s;
   return out;
}

/* An orbit's speed: faster as the gauge reads busier (0 to 1). */
export function orbitSpeed(o: Orbit, gauge: number): number {
   return o.spin * (0.7 + gauge * 0.95);
}
