/* A batch of annular segments drawn in one call: each instance is a piece of a ring (a centre, an
   angle span, an inner and outer radius, a colour), in design pixels on the reactor's flat plane.
   The context gauge's segments, the voice ring's blocks, the frame's dashes and ticks, the query
   wave and the field's ripples are all these, with exact pixel widths (WebGL lines are always one
   pixel wide). Colours are linear and premultiplied (core-palette's specColor), added to the
   scene. An optional clip radius drops whatever falls outside a circle around the reactor (the
   ripples stay inside the force field). */

import * as THREE from "three";
import type { Rgb } from "./core-palette.ts";

const STEPS = 12; // subdivisions along each segment's arc

const VERT = `
uniform float uDevPx;
attribute float aT;
attribute float aSide;
attribute vec2 iCenter;
attribute vec2 iAngles;
attribute vec2 iRadii;
attribute vec3 iColor;
varying vec3 vColor;
varying vec2 vPos;
void main() {
   /* Never thinner or shorter than a device pixel: a smaller piece is drawn at that size with its
      light scaled by the share it covers. */
   float minLen = 1.0 / uDevPx;
   float rMid = 0.5 * (iRadii.x + iRadii.y);
   float thick = iRadii.y - iRadii.x;
   float t = max(thick, minLen);
   float aMid = 0.5 * (iAngles.x + iAngles.y);
   float span = iAngles.y - iAngles.x;
   float arcLen = abs(span) * max(rMid, 1e-3);
   float s = arcLen < minLen ? sign(span) * minLen / max(rMid, 1e-3) : span;
   float cover = min(thick / t, 1.0) * min(arcLen / max(abs(s) * max(rMid, 1e-3), 1e-6), 1.0);
   float a = aMid + (aT - 0.5) * s;
   float r = rMid + (aSide - 0.5) * t;
   vec2 p = iCenter + vec2(cos(a), sin(a)) * r;
   vPos = p;
   vColor = iColor * cover;
   gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
}`;

const FRAG = `
uniform float uClip;
varying vec3 vColor;
varying vec2 vPos;
void main() {
   if (uClip > 0.0 && length(vPos) > uClip) discard;
   gl_FragColor = vec4(vColor, 1.0);
}`;

export class ArcBatch {
   readonly mesh: THREE.Mesh;
   private readonly geo: THREE.InstancedBufferGeometry;
   private readonly center: Float32Array;
   private readonly angles: Float32Array;
   private readonly radii: Float32Array;
   private readonly color: Float32Array;
   private readonly attrs: THREE.InstancedBufferAttribute[];
   private count = 0;

   constructor(
      readonly capacity: number,
      clip = 0
   ) {
      const t: number[] = [];
      const side: number[] = [];
      const index: number[] = [];
      for (let i = 0; i <= STEPS; i++) {
         t.push(i / STEPS, i / STEPS);
         side.push(0, 1);
         if (i < STEPS) {
            const v = i * 2;
            index.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
         }
      }
      this.geo = new THREE.InstancedBufferGeometry();
      this.geo.setAttribute("aT", new THREE.Float32BufferAttribute(t, 1));
      this.geo.setAttribute("aSide", new THREE.Float32BufferAttribute(side, 1));
      /* Three.js needs a position attribute to draw; the shader builds the real one. */
      this.geo.setAttribute(
         "position",
         new THREE.Float32BufferAttribute(new Array<number>(t.length * 3).fill(0), 3)
      );
      this.geo.setIndex(index);
      this.center = new Float32Array(capacity * 2);
      this.angles = new Float32Array(capacity * 2);
      this.radii = new Float32Array(capacity * 2);
      this.color = new Float32Array(capacity * 3);
      this.attrs = [
         new THREE.InstancedBufferAttribute(this.center, 2),
         new THREE.InstancedBufferAttribute(this.angles, 2),
         new THREE.InstancedBufferAttribute(this.radii, 2),
         new THREE.InstancedBufferAttribute(this.color, 3)
      ];
      for (const a of this.attrs) a.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute("iCenter", this.attrs[0]);
      this.geo.setAttribute("iAngles", this.attrs[1]);
      this.geo.setAttribute("iRadii", this.attrs[2]);
      this.geo.setAttribute("iColor", this.attrs[3]);
      this.geo.instanceCount = 0;
      const mat = new THREE.ShaderMaterial({
         uniforms: { uClip: { value: clip }, uDevPx: { value: 1 } },
         vertexShader: VERT,
         fragmentShader: FRAG,
         transparent: true,
         blending: THREE.AdditiveBlending,
         depthWrite: false,
         depthTest: false,
         side: THREE.DoubleSide, // flat quads: their winding mustn't hide them
         fog: false
      });
      this.mesh = new THREE.Mesh(this.geo, mat);
      this.mesh.frustumCulled = false;
   }

   /* Start a frame's segments. */
   begin(): void {
      this.count = 0;
   }

   /* One segment: centre (cx, cy), from angle a0 to a1, radii r0 to r1, in a linear colour. */
   add(cx: number, cy: number, a0: number, a1: number, r0: number, r1: number, c: Rgb): void {
      if (this.count >= this.capacity) return;
      const i = this.count++;
      this.center[i * 2] = cx;
      this.center[i * 2 + 1] = cy;
      this.angles[i * 2] = a0;
      this.angles[i * 2 + 1] = a1;
      this.radii[i * 2] = r0;
      this.radii[i * 2 + 1] = r1;
      this.color[i * 3] = c[0];
      this.color[i * 3 + 1] = c[1];
      this.color[i * 3 + 2] = c[2];
   }

   /* Upload the frame's segments. */
   end(): void {
      this.geo.instanceCount = this.count;
      for (const a of this.attrs) {
         a.clearUpdateRanges();
         a.addUpdateRange(0, this.count * a.itemSize);
         a.needsUpdate = true;
      }
   }

   setDevicePx(k: number): void {
      (this.mesh.material as THREE.ShaderMaterial).uniforms.uDevPx.value = k;
   }

   dispose(): void {
      this.geo.dispose();
      (this.mesh.material as THREE.Material).dispose();
   }
}
