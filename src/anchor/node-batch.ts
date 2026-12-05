/* The memory graph's nodes, drawn in one call: each a small disc (or a square outline: a summary
   that's lit, cited or carried)
   at its graph position, rotated and projected in the vertex shader like the graph's links. A quiet
   node takes the graph's depth-band alpha and the core's intensity; a hot one (recalled, cited,
   just learned) carries its own colour, alpha and size, written by the reactor each frame. */

import * as THREE from "three";
import {
   OWN_GLSL,
   PROJECT_GLSL,
   SPEC_GLSL,
   ownUniforms,
   uploadRange,
   type Own
} from "./segment-batch.ts";
import type { Rgb } from "./core-palette.ts";

const VERT = `
attribute vec2 aCorner;
attribute vec3 iPos;
attribute float iSize;    // radius, design px
attribute vec4 iColor;    // sRGB colour, alpha
attribute float iShape;   // 0 disc, 1 square outline
attribute float iOwn;     // an Own mode (segment-batch.ts)
uniform float uDevPx;
${PROJECT_GLSL}
${SPEC_GLSL}
${OWN_GLSL}
varying vec2 vLocal;
varying vec3 vColor;
varying float vShape;
varying float vSize;
varying float vEdge;
void main() {
   vEdge = 0.5 / uDevPx;
   vec3 c = project(iPos);
   /* Never smaller than a device pixel across: a smaller dot is drawn at that size with its light
      scaled by its area. */
   float minR = 0.5 / uDevPx;
   float s = iSize * uGrow;
   float size = max(s, minR);
   float area = s < minR ? (s * s) / (minR * minR) : 1.0;
   float alpha = iColor.a * area * ownAlpha(iOwn, depthAlpha(c.z));
   vColor = specColor(ownColor(iColor.rgb, iOwn), alpha);
   float r = size + 0.5 + 1.0 / uDevPx; // room for the outline's stroke and the soft edge
   vLocal = aCorner * r;
   vShape = iShape;
   vSize = size;
   gl_Position = projectionMatrix * modelViewMatrix * vec4(c.xy + aCorner * r, 0.0, 1.0);
}`;

const FRAG = `
varying vec2 vLocal;
varying vec3 vColor;
varying float vShape;
varying float vSize;
varying float vEdge;
void main() {
   float k;
   if (vShape > 0.5) {
      float d = max(abs(vLocal.x), abs(vLocal.y));
      k = 1.0 - smoothstep(0.5 - vEdge, 0.5 + vEdge, abs(d - vSize)); // a 1 px stroke
   } else {
      k = 1.0 - smoothstep(vSize - vEdge, vSize + vEdge, length(vLocal));
   }
   if (k <= 0.0) discard;
   gl_FragColor = vec4(vColor * k, 1.0);
}`;

export class NodeBatch {
   readonly mesh: THREE.Mesh;
   readonly mat: THREE.ShaderMaterial;
   private readonly geo: THREE.InstancedBufferGeometry;
   readonly pos: Float32Array;
   readonly size: Float32Array;
   readonly color: Float32Array;
   readonly shape: Float32Array;
   readonly own: Float32Array;
   private readonly dynamic: THREE.InstancedBufferAttribute[];
   private readonly fixed: THREE.InstancedBufferAttribute[];
   private count = 0;
   private lo = Infinity; // the nodes restyled since the last upload
   private hi = -1;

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
      this.pos = new Float32Array(capacity * 3);
      this.size = new Float32Array(capacity);
      this.color = new Float32Array(capacity * 4);
      this.shape = new Float32Array(capacity);
      this.own = new Float32Array(capacity);
      const pos = new THREE.InstancedBufferAttribute(this.pos, 3);
      const shape = new THREE.InstancedBufferAttribute(this.shape, 1);
      const size = new THREE.InstancedBufferAttribute(this.size, 1);
      const color = new THREE.InstancedBufferAttribute(this.color, 4);
      const own = new THREE.InstancedBufferAttribute(this.own, 1);
      for (const a of [size, color, own, shape]) a.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute("iPos", pos);
      this.geo.setAttribute("iShape", shape);
      this.geo.setAttribute("iSize", size);
      this.geo.setAttribute("iColor", color);
      this.geo.setAttribute("iOwn", own);
      this.fixed = [pos];
      this.dynamic = [size, color, own, shape];
      this.geo.instanceCount = 0;
      this.mat = new THREE.ShaderMaterial({
         uniforms: {
            uRot: { value: new THREE.Matrix3() },
            uScale: { value: 1 },
            uOffset: { value: new THREE.Vector2() },
            uGrow: { value: 1 },
            uPersp: { value: 0 },
            uDepthMode: { value: 1 },
            uDepthA: { value: new THREE.Vector3(1, 1, 1) },
            uDevPx: { value: 1 },
            ...ownUniforms()
         },
         vertexShader: VERT,
         fragmentShader: FRAG,
         transparent: true,
         blending: THREE.AdditiveBlending,
         depthWrite: false,
         depthTest: false,
         side: THREE.DoubleSide, // flat quads: their winding mustn't hide them
         fog: false
      });
      this.mesh = new THREE.Mesh(this.geo, this.mat);
      this.mesh.frustumCulled = false;
   }

   /* Node i's size, colour, alpha and Own mode: uploaded with the next commitState(). */
   style(i: number, size: number, c: Rgb, alpha: number, own: Own, square = false): void {
      if (i < this.lo) this.lo = i;
      if (i > this.hi) this.hi = i;
      this.shape[i] = square ? 1 : 0;
      this.size[i] = size;
      this.own[i] = own;
      this.color[i * 4] = c[0] / 255;
      this.color[i * 4 + 1] = c[1] / 255;
      this.color[i * 4 + 2] = c[2] / 255;
      this.color[i * 4 + 3] = alpha;
   }

   /* After positions and shapes changed (a new graph): draw n nodes. */
   commitLayout(n: number): void {
      this.count = Math.min(n, this.capacity);
      this.geo.instanceCount = this.count;
      uploadRange(this.fixed, 0, this.count - 1);
      uploadRange(this.dynamic, 0, this.count - 1);
      this.lo = Infinity;
      this.hi = -1;
   }

   /* Upload only the drawn nodes' positions (they moved; nothing else did). */
   commitPositions(): void {
      uploadRange(this.fixed, 0, this.count - 1);
   }

   /* Upload only the nodes restyled since the last upload. */
   commitState(): void {
      uploadRange(this.dynamic, this.lo, Math.min(this.hi, this.count - 1));
      this.lo = Infinity;
      this.hi = -1;
   }

   /* This frame's intensity and error tint (for the nodes that aren't Own.Full). */
   setLight(intensity: number, hue: number): void {
      this.mat.uniforms.uIntensity.value = intensity;
      this.mat.uniforms.uHue.value = hue;
   }

   setAlert(c: Rgb): void {
      (this.mat.uniforms.uAlert.value as THREE.Vector3).set(c[0] / 255, c[1] / 255, c[2] / 255);
   }

   setDevicePx(k: number): void {
      this.mat.uniforms.uDevPx.value = k;
   }

   dispose(): void {
      this.geo.dispose();
      this.mat.dispose();
   }
}
