/* A batch of line segments drawn as quads of exact pixel width, in one call. Each segment joins two
   3D points that the vertex shader rotates and projects onto the reactor's flat plane (design
   pixels), so a rotating graph or field costs one uniform per frame, not a re-upload. Segments can
   be dashed. Their brightness falls with depth, either through the graph's three depth bands or by
   the field's limb (a shell seen edge-on is brightest).

   Colours are given as the design's sRGB colour and alpha and turned into linear, premultiplied
   light in the shader, so they add like the design's canvas did. */

import * as THREE from "three";
import type { Rgb } from "./core-palette.ts";

export const DepthMode = { None: 0, Bands: 1, Limb: 2 } as const;
export type DepthMode = (typeof DepthMode)[keyof typeof DepthMode];

/* Shared GLSL: sRGB (0 to 1) times alpha to linear light. */
export const SPEC_GLSL = `
vec3 specColor(vec3 c, float a) {
   vec3 v = clamp(c * a, 0.0, 1.0);
   return mix(v / 12.92, pow((v + 0.055) / 1.055, vec3(2.4)), step(0.04045, v));
}`;

/* Shared GLSL: rotate and project a point (graph or shell units) to design pixels on the plane. */
export const PROJECT_GLSL = `
uniform mat3 uRot;
uniform float uScale;   // design px per unit
uniform float uPersp;   // perspective: scale = 1 + z * uPersp
vec3 project(vec3 p) {
   vec3 q = uRot * p;
   float s = 1.0 + q.z * uPersp;
   return vec3(q.xy * uScale * s, q.z);
}
uniform int uDepthMode;
uniform vec3 uDepthA;  // band alphas (back, middle, front), or limb alphas (face-on .. edge-on)
float depthAlpha(float z) {
   if (uDepthMode == 1) return z < -0.33 ? uDepthA.x : z < 0.33 ? uDepthA.y : uDepthA.z;
   if (uDepthMode == 2) {
      float limb = 1.0 - abs(z);
      return limb > 0.75 ? uDepthA.z : limb > 0.4 ? uDepthA.y : uDepthA.x;
   }
   return 1.0;
}`;

const VERT = `
attribute float aT;
attribute float aSide;
attribute vec3 iA;
attribute vec3 iB;
attribute float iWidth;
attribute vec4 iColor;   // sRGB colour, alpha
attribute float iDash;
attribute float iOwn;    // 1 = its own alpha, not the depth's
uniform float uIntensity;
uniform float uDevPx; // device pixels per design pixel
${PROJECT_GLSL}
${SPEC_GLSL}
varying vec3 vColor;
varying float vAlong;
varying float vDash;
void main() {
   vec3 a = project(iA);
   vec3 b = project(iB);
   vec2 d = b.xy - a.xy;
   float len = max(length(d), 1e-4);
   vec2 n = vec2(-d.y, d.x) / len;
   /* Never thinner than a device pixel (a thinner line would fall between pixels): draw it one
      pixel wide with its light scaled by the share of the pixel it covers. */
   float dev = iWidth * uDevPx;
   float width = dev < 1.0 ? 1.0 / uDevPx : iWidth;
   float coverage = min(dev, 1.0);
   vec2 p = mix(a.xy, b.xy, aT) + n * aSide * width * 0.5;
   float z = mix(a.z, b.z, 0.5);
   float alpha = iColor.a * coverage * (iOwn > 0.5 ? 1.0 : depthAlpha(z) * uIntensity);
   vColor = specColor(iColor.rgb, alpha);
   vAlong = aT * len;
   vDash = iDash;
   gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
}`;

const FRAG = `
varying vec3 vColor;
varying float vAlong;
varying float vDash;
void main() {
   if (vDash > 0.5 && mod(vAlong, 5.0) > 2.0) discard;
   gl_FragColor = vec4(vColor, 1.0);
}`;

export class SegmentBatch {
   readonly mesh: THREE.Mesh;
   readonly mat: THREE.ShaderMaterial;
   private readonly geo: THREE.InstancedBufferGeometry;
   readonly a: Float32Array;
   readonly b: Float32Array;
   readonly width: Float32Array;
   readonly color: Float32Array;
   readonly dash: Float32Array;
   readonly own: Float32Array;
   private readonly attrs: Record<string, THREE.InstancedBufferAttribute>;
   count = 0;

   constructor(readonly capacity: number) {
      this.geo = new THREE.InstancedBufferGeometry();
      this.geo.setAttribute("aT", new THREE.Float32BufferAttribute([0, 0, 1, 1], 1));
      this.geo.setAttribute("aSide", new THREE.Float32BufferAttribute([-1, 1, -1, 1], 1));
      this.geo.setAttribute(
         "position",
         new THREE.Float32BufferAttribute(new Array<number>(12).fill(0), 3)
      );
      this.geo.setIndex([0, 1, 2, 1, 3, 2]);
      this.a = new Float32Array(capacity * 3);
      this.b = new Float32Array(capacity * 3);
      this.width = new Float32Array(capacity);
      this.color = new Float32Array(capacity * 4);
      this.dash = new Float32Array(capacity);
      this.own = new Float32Array(capacity);
      this.attrs = {
         iA: new THREE.InstancedBufferAttribute(this.a, 3),
         iB: new THREE.InstancedBufferAttribute(this.b, 3),
         iWidth: new THREE.InstancedBufferAttribute(this.width, 1),
         iColor: new THREE.InstancedBufferAttribute(this.color, 4),
         iDash: new THREE.InstancedBufferAttribute(this.dash, 1),
         iOwn: new THREE.InstancedBufferAttribute(this.own, 1)
      };
      for (const [name, attr] of Object.entries(this.attrs)) {
         attr.setUsage(THREE.DynamicDrawUsage);
         this.geo.setAttribute(name, attr);
      }
      this.geo.instanceCount = 0;
      this.mat = new THREE.ShaderMaterial({
         uniforms: {
            uRot: { value: new THREE.Matrix3() },
            uScale: { value: 1 },
            uPersp: { value: 0 },
            uDepthMode: { value: DepthMode.None },
            uDepthA: { value: new THREE.Vector3(1, 1, 1) },
            uIntensity: { value: 1 },
            uDevPx: { value: 1 }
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

   /* Segment i from a to b, `width` design px, colour c at `alpha` (multiplied by the depth's alpha
      and the intensity unless `ownAlpha`), dashed or not. */
   set(
      i: number,
      a: ArrayLike<number>,
      ai: number,
      b: ArrayLike<number>,
      bi: number,
      width: number,
      c: Rgb,
      alpha: number,
      dashed = false,
      ownAlpha = false
   ): void {
      this.a[i * 3] = a[ai];
      this.a[i * 3 + 1] = a[ai + 1];
      this.a[i * 3 + 2] = a[ai + 2];
      this.b[i * 3] = b[bi];
      this.b[i * 3 + 1] = b[bi + 1];
      this.b[i * 3 + 2] = b[bi + 2];
      this.width[i] = width;
      this.setColor(i, c, alpha);
      this.dash[i] = dashed ? 1 : 0;
      this.own[i] = ownAlpha ? 1 : 0;
   }

   /* Colours are sRGB 0 to 255 (core-palette's Rgb) and an alpha. */
   setColor(i: number, c: Rgb, alpha: number): void {
      this.color[i * 4] = c[0] / 255;
      this.color[i * 4 + 1] = c[1] / 255;
      this.color[i * 4 + 2] = c[2] / 255;
      this.color[i * 4 + 3] = alpha;
   }

   /* Draw the first n segments, uploading everything (geometry changed) or only colours. */
   commit(n: number, colorsOnly = false): void {
      this.count = Math.min(n, this.capacity);
      this.geo.instanceCount = this.count;
      for (const [name, attr] of Object.entries(this.attrs)) {
         if (colorsOnly && name !== "iColor" && name !== "iWidth") continue;
         attr.needsUpdate = true;
      }
   }

   /* Device pixels per design pixel (the screen's scale), for the minimum width. */
   setDevicePx(k: number): void {
      this.mat.uniforms.uDevPx.value = k;
   }

   dispose(): void {
      this.geo.dispose();
      this.mat.dispose();
   }
}
