/* Dots and soft glows on the reactor's flat plane, in one call: each a centre (design px), a radius
   and a linear, premultiplied colour, either a soft radial glow fading to nothing or a hard disc. The
   glows around hot memories, the signal dots on lit relations, the gauge orbits' comet heads and the
   learned memories flying in are these. */

import * as THREE from "three";
import type { Rgb } from "./core-palette.ts";
import { uploadRange } from "./segment-batch.ts";

const VERT = `
attribute vec2 aCorner;
attribute vec3 iCenter;   // x, y, hard (0 soft glow, 1 disc)
attribute float iRadius;
attribute vec3 iColor;
varying vec2 vLocal;
varying vec3 vColor;
varying float vHard;
void main() {
   vLocal = aCorner;
   vColor = iColor;
   vHard = iCenter.z;
   gl_Position = projectionMatrix * modelViewMatrix * vec4(iCenter.xy + aCorner * iRadius, 0.0, 1.0);
}`;

const FRAG = `
varying vec2 vLocal;
varying vec3 vColor;
varying float vHard;
void main() {
   float r = length(vLocal);
   if (r > 1.0) discard;
   float k = vHard > 0.5 ? 1.0 - smoothstep(0.8, 1.0, r) : (1.0 - r) * (1.0 - r);
   gl_FragColor = vec4(vColor * k, 1.0);
}`;

export class GlowBatch {
   readonly mesh: THREE.Mesh;
   private readonly geo: THREE.InstancedBufferGeometry;
   private readonly center: Float32Array;
   private readonly radius: Float32Array;
   private readonly color: Float32Array;
   private readonly attrs: THREE.InstancedBufferAttribute[];
   private count = 0;

   constructor(readonly capacity: number) {
      this.geo = new THREE.InstancedBufferGeometry();
      this.geo.setAttribute(
         "aCorner",
         new THREE.Float32BufferAttribute([-1, -1, 1, -1, 1, 1, -1, 1], 2)
      );
      this.geo.setAttribute(
         "position",
         new THREE.Float32BufferAttribute(new Array<number>(12).fill(0), 3)
      );
      this.geo.setIndex([0, 1, 2, 0, 2, 3]);
      this.center = new Float32Array(capacity * 3);
      this.radius = new Float32Array(capacity);
      this.color = new Float32Array(capacity * 3);
      this.attrs = [
         new THREE.InstancedBufferAttribute(this.center, 3),
         new THREE.InstancedBufferAttribute(this.radius, 1),
         new THREE.InstancedBufferAttribute(this.color, 3)
      ];
      for (const a of this.attrs) a.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute("iCenter", this.attrs[0]);
      this.geo.setAttribute("iRadius", this.attrs[1]);
      this.geo.setAttribute("iColor", this.attrs[2]);
      this.geo.instanceCount = 0;
      const mat = new THREE.ShaderMaterial({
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

   begin(): void {
      this.count = 0;
   }

   add(x: number, y: number, radius: number, c: Rgb, hard = false): void {
      if (this.count >= this.capacity) return;
      const i = this.count++;
      this.center[i * 3] = x;
      this.center[i * 3 + 1] = y;
      this.center[i * 3 + 2] = hard ? 1 : 0;
      this.radius[i] = radius;
      this.color[i * 3] = c[0];
      this.color[i * 3 + 1] = c[1];
      this.color[i * 3 + 2] = c[2];
   }

   end(): void {
      this.geo.instanceCount = this.count;
      uploadRange(this.attrs, 0, this.count - 1);
   }

   dispose(): void {
      this.geo.dispose();
      (this.mesh.material as THREE.Material).dispose();
   }
}
