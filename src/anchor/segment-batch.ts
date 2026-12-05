/* A batch of line segments drawn as quads of exact pixel width, in one call. Each segment joins two
   3D points that the vertex shader rotates and projects onto the reactor's flat plane (design
   pixels), so a rotating graph or field costs one uniform per frame, not a re-upload. Segments can
   be dashed. Their brightness falls with depth, either through the graph's depth levels (back,
   middle, front, blended smoothly) or by the field's limb (a shell seen edge-on is brightest).

   Colours are given as the design's sRGB colour and alpha and turned into linear, premultiplied
   light in the shader, so they add like the design's canvas did. An item's alpha is its own
   (Own.Full: a hot item, coloured by the reactor), takes the core's intensity (Own.Intensity), or
   takes the depth's alpha and the intensity too (Own.None); the last two are pulled toward alert
   on error in the shader, so a quiet graph needs no re-upload to turn. That pull is one colour for
   every quiet item, coarser than the per-kind tint the reactor gives a hot one. Inspecting, the
   quiet items (Own.None, Own.Intensity) dim by uDim, and a focused memory's links and neighbours
   (Own.Focus) take uFocus, so they fade in and out with the focus without a restyle. */

import * as THREE from "three";
import type { Rgb } from "./core-palette.ts";

export const DepthMode = { None: 0, Bands: 1, Limb: 2 } as const;
export type DepthMode = (typeof DepthMode)[keyof typeof DepthMode];

export const Own = { None: 0, Full: 1, Intensity: 2, Focus: 3 } as const;
export type Own = (typeof Own)[keyof typeof Own];

/* Shared GLSL: an item's colour and alpha factor by its Own mode (see the header). */
export const OWN_GLSL = `
uniform float uIntensity;
uniform float uHue;     // 0 to 1: how far toward alert (error)
uniform vec3 uAlert;    // sRGB 0 to 1
uniform float uDim;     // quiet items, while a memory is focused (1: not dimmed)
uniform float uFocus;   // a focused memory's links and neighbours (its fade and the core's light)
vec3 ownColor(vec3 c, float own) {
   return (own > 0.5 && own < 1.5) || own > 2.5 ? c : mix(c, uAlert, uHue);
}
float ownAlpha(float own, float depthA) {
   if (own > 2.5) return max(uFocus, depthA * uIntensity * uDim); // eases in from its quiet alpha
   return own > 1.5 ? uIntensity * uDim : own > 0.5 ? 1.0 : depthA * uIntensity * uDim;
}`;

/* Shared uniforms for OWN_GLSL. */
export function ownUniforms(): Record<string, THREE.IUniform> {
   return {
      uIntensity: { value: 1 },
      uHue: { value: 0 },
      uAlert: { value: new THREE.Vector3() },
      uDim: { value: 1 },
      uFocus: { value: 0 }
   };
}

/* Upload the items in [lo, hi] of these attributes with the next draw (nothing if hi < lo). Ranges
   add up until three uploads them, so a whole upload and a restyle in one frame both land. */
export function uploadRange(attrs: THREE.BufferAttribute[], lo: number, hi: number): void {
   if (hi < lo) return;
   for (const a of attrs) {
      a.addUpdateRange(lo * a.itemSize, (hi - lo + 1) * a.itemSize);
      a.needsUpdate = true;
   }
}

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
uniform vec2 uOffset;   // design px: where the centre is drawn (the inspect view's pan)
uniform float uGrow;    // dots' and lines' sizes are multiplied by this (zoomed in, they grow)
vec3 project(vec3 p) {
   vec3 q = uRot * p;
   float s = 1.0 + q.z * uPersp;
   return vec3(q.xy * uScale * s + uOffset, q.z);
}
uniform int uDepthMode;
uniform vec3 uDepthA;  // band alphas (back, middle, front), or limb alphas (face-on .. edge-on)
float depthAlpha(float z) {
   /* Bands: back, middle and front levels, blended smoothly so nothing changes in a step as the
      graph turns. */
   if (uDepthMode == 1) {
      return z < 0.0
         ? mix(uDepthA.x, uDepthA.y, smoothstep(-1.0, 0.0, z))
         : mix(uDepthA.y, uDepthA.z, smoothstep(0.0, 1.0, z));
   }
   if (uDepthMode == 2) {
      float limb = 1.0 - abs(z);
      float a = mix(uDepthA.x, uDepthA.y, smoothstep(0.3, 0.5, limb));
      return mix(a, uDepthA.z, smoothstep(0.65, 0.85, limb));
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
attribute float iOwn;    // an Own mode
uniform float uDevPx; // device pixels per design pixel
${PROJECT_GLSL}
${SPEC_GLSL}
${OWN_GLSL}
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
   float w = iWidth * uGrow;
   float dev = w * uDevPx;
   float width = dev < 1.0 ? 1.0 / uDevPx : w;
   float coverage = min(dev, 1.0);
   vec2 p = mix(a.xy, b.xy, aT) + n * aSide * width * 0.5;
   float z = mix(a.z, b.z, 0.5);
   float alpha = iColor.a * coverage * ownAlpha(iOwn, depthAlpha(z));
   vColor = specColor(ownColor(iColor.rgb, iOwn), alpha);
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
   private readonly attrs: THREE.InstancedBufferAttribute[];
   private readonly styleAttrs: THREE.InstancedBufferAttribute[]; // colour, width, own
   private readonly endAttrs: THREE.InstancedBufferAttribute[]; // a, b
   private lo = Infinity; // the items restyled since the last upload
   private hi = -1;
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
      const attr = (
         name: string,
         arr: Float32Array,
         size: number
      ): THREE.InstancedBufferAttribute => {
         const a = new THREE.InstancedBufferAttribute(arr, size);
         a.setUsage(THREE.DynamicDrawUsage);
         this.geo.setAttribute(name, a);
         return a;
      };
      const width = attr("iWidth", this.width, 1);
      const color = attr("iColor", this.color, 4);
      const own = attr("iOwn", this.own, 1);
      this.styleAttrs = [width, color, own];
      this.endAttrs = [attr("iA", this.a, 3), attr("iB", this.b, 3)];
      this.attrs = [...this.endAttrs, attr("iDash", this.dash, 1), width, color, own];
      this.geo.instanceCount = 0;
      this.mat = new THREE.ShaderMaterial({
         uniforms: {
            uRot: { value: new THREE.Matrix3() },
            uScale: { value: 1 },
            uOffset: { value: new THREE.Vector2() },
            uGrow: { value: 1 },
            uPersp: { value: 0 },
            uDepthMode: { value: DepthMode.None },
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

   /* Segment i from a to b, `width` design px, colour c at `alpha` (see Own for how the depth and
      the intensity apply), dashed or not. */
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
      own: Own = Own.None
   ): void {
      this.a[i * 3] = a[ai];
      this.a[i * 3 + 1] = a[ai + 1];
      this.a[i * 3 + 2] = a[ai + 2];
      this.b[i * 3] = b[bi];
      this.b[i * 3 + 1] = b[bi + 1];
      this.b[i * 3 + 2] = b[bi + 2];
      this.dash[i] = dashed ? 1 : 0;
      this.style(i, width, c, alpha, own);
   }

   /* Restyle segment i (its ends and dash stay): uploaded with the next commitStyle(). */
   style(i: number, width: number, c: Rgb, alpha: number, own: Own): void {
      this.width[i] = width;
      this.own[i] = own;
      this.setColor(i, c, alpha);
   }

   /* Colours are sRGB 0 to 255 (core-palette's Rgb) and an alpha. */
   setColor(i: number, c: Rgb, alpha: number): void {
      if (i < this.lo) this.lo = i;
      if (i > this.hi) this.hi = i;
      this.color[i * 4] = c[0] / 255;
      this.color[i * 4 + 1] = c[1] / 255;
      this.color[i * 4 + 2] = c[2] / 255;
      this.color[i * 4 + 3] = alpha;
   }

   /* Draw the first n segments, uploading them whole (their ends changed). */
   commit(n: number): void {
      this.count = Math.min(n, this.capacity);
      this.geo.instanceCount = this.count;
      uploadRange(this.attrs, 0, this.count - 1);
      this.lo = Infinity;
      this.hi = -1;
   }

   /* Upload only the drawn segments' ends (they moved; nothing else did). */
   commitEnds(): void {
      uploadRange(this.endAttrs, 0, this.count - 1);
   }

   /* Upload only the segments restyled since the last upload. */
   commitStyle(): void {
      uploadRange(this.styleAttrs, this.lo, Math.min(this.hi, this.count - 1));
      this.lo = Infinity;
      this.hi = -1;
   }

   /* This frame's intensity and error tint (for the items that aren't Own.Full). */
   setLight(intensity: number, hue: number): void {
      this.mat.uniforms.uIntensity.value = intensity;
      this.mat.uniforms.uHue.value = hue;
   }

   setAlert(c: Rgb): void {
      (this.mat.uniforms.uAlert.value as THREE.Vector3).set(c[0] / 255, c[1] / 255, c[2] / 255);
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
