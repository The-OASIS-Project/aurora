/* The memory-ID ring's text: up to 32 short labels around a circle, each set tangentially and
   rotating with the ring, drawn from one glyph atlas (IBM Plex Mono) in a single call. The atlas is
   baked at the size the text is actually shown at (design size x reactor scale x pixel ratio), so
   it stays crisp, and baked again when that changes. A label is rebuilt only when it changes; its
   colour may change every frame. Colours are linear and premultiplied. */

import * as THREE from "three";
import { FONT_MONO } from "../design/tokens.ts";
import type { Rgb } from "./core-palette.ts";

/* The characters a label can hold: an id's kind letter, the separator, digits, the ellipsis; and a
   blank, for an empty cell (or a character outside the set). */
const GLYPHS = " 0123456789·…ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const BLANK = 0;
const FONT_PX = 9; // design pixels
const ADVANCE = 0.6; // a monospace glyph's width, as a share of the font size
const MAX_CHARS = 10;

const VERT = `
attribute vec2 iSlot;   // the slot's angle (radians), the glyph's offset along it (design px)
attribute vec2 iUv;     // the glyph's column in the atlas (u0, u1)
attribute vec3 iColor;
uniform float uRadius;
uniform float uRotation;
uniform vec2 uGlyph;    // a glyph's atlas cell, in design px
varying vec2 vUv;
varying vec3 vColor;
void main() {
   float a = iSlot.x + uRotation;
   vec2 tangent = vec2(-sin(a), cos(a));
   vec2 normal = vec2(cos(a), sin(a));
   vec2 p = normal * uRadius
      + tangent * (iSlot.y + position.x * uGlyph.x)
      - normal * (position.y * uGlyph.y);
   vUv = vec2(mix(iUv.x, iUv.y, position.x + 0.5), 0.5 - position.y);
   vColor = iColor;
   gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 0.0, 1.0);
}`;

const FRAG = `
uniform sampler2D uAtlas;
varying vec2 vUv;
varying vec3 vColor;
void main() {
   float a = texture2D(uAtlas, vUv).a;
   if (a < 0.01) discard;
   gl_FragColor = vec4(vColor * a, 1.0);
}`;

export class RingText {
   readonly mesh: THREE.Mesh;
   private readonly geo: THREE.InstancedBufferGeometry;
   private readonly slot: Float32Array;
   private readonly uv: Float32Array;
   private readonly color: Float32Array;
   private readonly slotAttr: THREE.InstancedBufferAttribute;
   private readonly uvAttr: THREE.InstancedBufferAttribute;
   private readonly colorAttr: THREE.InstancedBufferAttribute;
   private readonly mat: THREE.ShaderMaterial;
   private readonly canvas = document.createElement("canvas");
   private readonly texture: THREE.CanvasTexture;
   private readonly labels: string[];
   /* Which glyph instances belong to each slot. */
   private readonly first: Int32Array;
   private readonly count: Int32Array;
   private bakedAt = 0;
   private cellU = 1 / GLYPHS.length; // one glyph cell's width in the atlas (texture units)
   private readonly slotAngle: Float64Array; // as given, so an unchanged label compares equal

   constructor(
      private readonly slots: number,
      radius: number
   ) {
      const capacity = slots * MAX_CHARS;
      this.labels = new Array<string>(slots).fill("");
      this.first = new Int32Array(slots).map((_, i) => i * MAX_CHARS);
      this.count = new Int32Array(slots);
      this.slotAngle = new Float64Array(slots);
      this.slot = new Float32Array(capacity * 2);
      this.uv = new Float32Array(capacity * 2);
      this.color = new Float32Array(capacity * 3);
      this.geo = new THREE.InstancedBufferGeometry();
      this.geo.setAttribute(
         "position",
         new THREE.Float32BufferAttribute(
            [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
            3
         )
      );
      this.geo.setIndex([0, 1, 2, 0, 2, 3]);
      this.slotAttr = new THREE.InstancedBufferAttribute(this.slot, 2);
      this.uvAttr = new THREE.InstancedBufferAttribute(this.uv, 2);
      this.colorAttr = new THREE.InstancedBufferAttribute(this.color, 3);
      this.colorAttr.setUsage(THREE.DynamicDrawUsage);
      this.geo.setAttribute("iSlot", this.slotAttr);
      this.geo.setAttribute("iUv", this.uvAttr);
      this.geo.setAttribute("iColor", this.colorAttr);
      this.geo.instanceCount = capacity;
      this.texture = new THREE.CanvasTexture(this.canvas);
      this.texture.minFilter = THREE.LinearFilter;
      this.texture.generateMipmaps = false;
      this.mat = new THREE.ShaderMaterial({
         uniforms: {
            uAtlas: { value: this.texture },
            uRadius: { value: radius },
            uRotation: { value: 0 },
            uGlyph: { value: new THREE.Vector2(FONT_PX * ADVANCE, FONT_PX * 1.3) }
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
      this.bake(1);
   }

   /* Bake the atlas for text shown at `scale` device pixels per design pixel (once per change). */
   bake(scale: number): void {
      const s = Math.max(1, Math.round(scale * 4) / 4);
      if (s === this.bakedAt) return;
      this.bakedAt = s;
      const px = Math.ceil(FONT_PX * s);
      const cell = Math.ceil(px * ADVANCE) + 2;
      const h = Math.ceil(px * 1.3);
      this.canvas.width = cell * GLYPHS.length;
      this.canvas.height = h;
      const ctx = this.canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, this.canvas.width, h);
      ctx.font = `400 ${px}px ${FONT_MONO}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      /* color-ok: an alpha-only glyph mask, tinted per label in the shader */
      ctx.fillStyle = "#ffffff";
      for (let i = 0; i < GLYPHS.length; i++) ctx.fillText(GLYPHS[i], cell * i + cell / 2, h / 2);
      this.texture.needsUpdate = true;
      this.cellU = cell / this.canvas.width;
      /* The quad is the whole cell, padding included, so the glyph keeps its shape (the advance
         along the ring stays the font's). */
      (this.mat.uniforms.uGlyph.value as THREE.Vector2).set(cell / s, h / s);
      for (let s2 = 0; s2 < this.slots; s2++) this.layout(s2, this.labels[s2]);
   }

   /* Slot s's label at angle `angle` (radians, before the ring's rotation). */
   setLabel(s: number, label: string, angle: number): void {
      if (this.labels[s] === label && this.slotAngle[s] === angle) return;
      this.labels[s] = label;
      this.slotAngle[s] = angle;
      this.layout(s, label);
   }

   private layout(s: number, label: string): void {
      const chars = [...label].slice(0, MAX_CHARS);
      const base = this.first[s];
      const w = FONT_PX * ADVANCE;
      for (let k = 0; k < MAX_CHARS; k++) {
         const i = base + k;
         const found = k < chars.length ? GLYPHS.indexOf(chars[k]) : -1;
         const g = found >= 0 ? found : BLANK;
         this.slot[i * 2] = this.slotAngle[s];
         this.slot[i * 2 + 1] = (k - (chars.length - 1) / 2) * w;
         this.uv[i * 2] = g * this.cellU;
         this.uv[i * 2 + 1] = (g + 1) * this.cellU;
      }
      this.count[s] = chars.length;
      this.slotAttr.needsUpdate = true;
      this.uvAttr.needsUpdate = true;
   }

   /* Slot s's colour this frame (linear, premultiplied). */
   setColor(s: number, c: Rgb): void {
      const base = this.first[s];
      for (let k = 0; k < MAX_CHARS; k++) {
         const i = (base + k) * 3;
         this.color[i] = c[0];
         this.color[i + 1] = c[1];
         this.color[i + 2] = c[2];
      }
   }

   setRotation(r: number): void {
      this.mat.uniforms.uRotation.value = r;
      this.colorAttr.needsUpdate = true;
   }

   dispose(): void {
      this.geo.dispose();
      this.mat.dispose();
      this.texture.dispose();
   }
}
