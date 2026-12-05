/*
 * The center anchor: the one place real 3D earns its keep, pure glow and geometry with no text.
 * This is the reactor's shell: the WebGL renderer, the bloom pass, the drifting nebula and haze
 * behind everything, the boot power-on ramp, ambient standby, and losing and regaining the GPU
 * context. A core draws the reactor itself inside it (classic-core.ts today). Colours come from
 * tokens.ts. Three.js lives ONLY in src/anchor/.
 */

import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { MsaaRenderPass } from "./msaa-render-pass.ts";

import { CONVO_PANEL, PALETTE } from "../design/tokens.ts";
import type { CoreState, ReactorCore } from "./reactor-core.ts";
import { ClassicCore } from "./classic-core.ts";
import { CORE_SCALE, MemoryReactor } from "./memory-reactor.ts";
import type { FocusInfo, FocusMark } from "./memory-focus.ts";
import { clientToDesign } from "./inspect-view.ts";
import { MemoryGraph, type MemoryGraphData } from "./memory-graph.ts";
import { LayoutDrift, RELAX, type LayoutJob, type LayoutResult } from "./memory-layout.ts";
import type { LearnedItem, RecallItem } from "./memory-core.ts";
import { hexToRgb, luminanceCap } from "./core-palette.ts";

/* The brightness cap behind the conversation panel (display colours in, display colours out):
   inside the panel's rectangle (feathered over its blur), the reactor is dimmed to the luminance
   that keeps the panel's body text at 4.5:1. */
const CAP_FRAG = `
uniform sampler2D tDiffuse;
uniform vec4 uRect;      // x0, y0, x1, y1 in device px (origin bottom-left)
uniform float uFeather;  // device px
uniform float uMaxLum;   // relative luminance
uniform float uActive;
varying vec2 vUv;
vec3 decode(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 encode(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
   vec4 c = texture2D(tDiffuse, vUv);
   if (uActive < 0.5) { gl_FragColor = c; return; }
   vec2 p = gl_FragCoord.xy;
   vec2 d = max(max(uRect.xy - p, p - uRect.zw), 0.0);
   float w = 1.0 - smoothstep(0.0, uFeather, length(d));
   vec3 lin = decode(clamp(c.rgb, 0.0, 1.0));
   float lum = dot(lin, vec3(0.2126, 0.7152, 0.0722));
   float f = lum > uMaxLum ? uMaxLum / lum : 1.0;
   gl_FragColor = vec4(encode(lin * mix(1.0, f, w)), c.a);
}`;
const CAP_VERT = `
varying vec2 vUv;
void main() {
   vUv = uv;
   gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

/* Boot power-on ramp duration (seconds): the cold->warm cinematic cold open on load. */
const BOOT_DUR = 1.8;

/* The reactor's conversation state (matches DAWN's state machine). Drives which
   elements are active, so the reactor always shows what DAWN is doing now. */
export type ReactorState = CoreState;
export type ReactorStyle = "classic" | "memory";

/* Exploring the memory core (the inspect mode, src/inspect/): its gestures in client px. */
export interface MemoryInspect {
   /* Entering or leaving: holds the pointer parallax and the conversation panel's dimming of the
      reactor off while exploring; leaving resets the view. */
   setActive(on: boolean): void;
   /* Within the frame's circle (a double-click there enters). */
   insideFrame(clientX: number, clientY: number): boolean;
   wheel(clientX: number, clientY: number, deltaY: number): void;
   /* A drag's step in client px: turn, or (pan) move the view. */
   drag(dx: number, dy: number, pan: boolean): void;
   setDragging(on: boolean): void;
   reset(): void;
   /* Client px per design px (a drag's 4 design px threshold). */
   pxPerDesign(): number;
   /* The memory drawn at a client point, or -1. */
   pick(clientX: number, clientY: number): number;
   /* Focus a memory (-1: let go). */
   focus(node: number): void;
   focused(): boolean;
   /* Changes whenever the focus or its details do. */
   focusVersion(): number;
   focusDetails(): FocusInfo | null;
   /* This frame's labels, in client px (written into `out`, which is returned). */
   marks(out: FocusMark[]): FocusMark[];
}

/* What the composition root drives: the Anchor, or reactor.ts's stand-in when the browser has no
   WebGL2. */
export interface Reactor {
   resize(): void;
   setState(state: ReactorState): void;
   startBoot(): void;
   setStarfield(on: boolean): void;
   setClouds(on: boolean): void;
   setBloom(on: boolean): void;
   setStandby(on: boolean): void;
   frame(time: number): void;
   dispose(): void;
   setLevels(bins: Float32Array | null): void;
   setStrain(load: number): void;
   setHesitation(load: number): void;
   /* Called when the reactor stops or starts drawing at runtime: false when the browser takes its
      WebGL context away (a GPU reset, a driver update), true when it gives it back. */
   onLiveChange(listener: (live: boolean) => void): void;
   /* Which reactor to draw: the classic one, or the memory core. */
   setStyle(style: ReactorStyle): void;
   /* The memory core's colour (sRGB hex, from core-palette.ts's coreColorAt). */
   setCoreColor(hex: string): void;
   /* The memory graph the memory core draws (null: none yet). */
   setMemoryGraph(data: MemoryGraphData | null): void;
   /* The memory core's inspect controls, while it shows (null otherwise). */
   inspect(): MemoryInspect | null;
   /* What DAWN's turns do to memory, for the memory core while it shows: this turn's recall, the
      reply's citations, memories just learned, the context window in use, another conversation
      opening, and the reply's size so far. */
   setRecall(items: readonly RecallItem[], memoryTokens?: number): void;
   setCitations(itemIds: readonly string[]): void;
   /* Every memory the conversation's context holds (DAWN's context_items; [] = none). Kept, and
      given to the memory core whether it shows or not: it's state, not an event. */
   setCarried(itemIds: readonly string[]): void;
   noteLearned(items: readonly LearnedItem[]): void;
   setContextReading(current: number | undefined, max: number | undefined): void;
   conversationChanged(): void;
   setReplyTokens(tokens: number): void;
   /* The conversation panel's rectangle in CSS px while it's raised over the reactor (null when
      it isn't): the memory core is kept dim enough behind it for its text to stay readable. */
   setOcclusion(rect: { left: number; top: number; right: number; bottom: number } | null): void;
}

export class Anchor implements Reactor {
   private canvas: HTMLCanvasElement;
   private renderer: THREE.WebGLRenderer;
   /* The browser has taken the WebGL context away. Three.js skips rendering until it's restored
      (and rebuilds its GPU state then); meanwhile frame() skips its CPU work too. */
   private contextLost = false;
   private liveListener: ((live: boolean) => void) | null = null;
   private scene: THREE.Scene;
   private camera: THREE.PerspectiveCamera;
   private composer: EffectComposer;
   private readonly scenePass: RenderPass;
   private readonly msaaPass: MsaaRenderPass; // in the scene pass's place while the memory core shows
   private bloom: UnrealBloomPass;
   private core: ReactorCore;
   private readonly classic: ReactorCore;
   private memory: MemoryReactor | null = null; // made on first use
   private memoryGraph: MemoryGraph | null = null;
   /* The memory graph's layout is relaxed in a worker (memory-layout.ts), made on first use; each
      job is numbered so a result for a graph since replaced is dropped. The entities' settled
      places, by id, are where a re-read starts them. */
   private layoutWorker: Worker | null = null;
   private layoutSeq = 0;
   private layoutPosted = 0; // the last job sent to the worker
   private settled = new Map<string, Float32Array>();
   private readonly drift = new LayoutDrift();
   private style: ReactorStyle = "classic";
   private state: ReactorState = "idle";
   private levels: Float32Array | null = null;
   private strain = 0;
   private hesitation = 0;
   /* Design pixels (the 1280x880 design size) to world units, and to device pixels. */
   private worldPerPx = 0.009;
   private devicePxPerPx = 1;
   private fit = 1; // the core's design px to CSS px, before its own scale
   private inspecting = false;
   private inspectControls: MemoryInspect | null = null;
   private coreColor: string | null = null; // null: the core's default
   private replyTokens = 0; // the reply so far (or the last one), replayed with the reading
   private carried: readonly string[] = [];
   private reading: { current: number | undefined; max: number | undefined } = {
      current: undefined,
      max: undefined
   };
   private readonly cap: ShaderPass;
   private occlusion: { left: number; top: number; right: number; bottom: number } | null = null;
   private driftX = 0;
   private driftY = 0;

   private parallaxTarget = new THREE.Vector2(0, 0);
   private parallax = new THREE.Vector2(0, 0);

   /* The nebula's hues. */
   private cAccent = new THREE.Color(PALETTE.accent);
   private cCool = new THREE.Color(PALETTE.cool);

   private reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

   private lastTime = 0;
   /* Boot power-on ramp (the cinematic cold open). A one-shot cold->warm envelope:
      bootGain scales the reactor's light/bars/gauges up from black and the assembly up
      into place; bootSpin (computed in frame) whips the gauge heads fast then settles them
      to their normal orbit. The reactor is held fully dark (bootGain 0) until startBoot()
      is called, so the composition root can let the background nebula linger first and let
      the reactor's shaders compile behind the dark reactor before it ignites (crisp). Under
      reduced motion frame() forces bootGain to 1 (starts fully on, no ramp). */
   private bootT = 0;
   private booting = false;

   /* Ambient standby dim/slow (the screensaver). `dimCur` multiplies alongside bootGain at
      the LIGHT sites (a low ember at ~0.1), `motCur` scales the motion clock to a resting
      heartbeat (~0.25). Both ease toward their targets - slow into standby, fast out (bloom).
      They default to 1 so the boot ramp and normal running are byte-for-byte unchanged until
      standby first drives them down. `reactorClock` is an always-on accumulator (dt*motCur)
      used as the motion time, so slowing/restoring has no phase discontinuity. */
   private dimTarget = 1;
   private dimCur = 1;
   private motTarget = 1;
   private motCur = 1;
   private reactorClock = 0;
   private readonly ember = 0.06; // standby brightness floor (below the bloom threshold)
   /* Standby burn-in drift: the reactor canvas slowly translates while dimmed so the bright
      core/ring never sits on fixed pixels (the clock + nebula already move; the reactor is the
      one static lit element). `canvasDrifted` tracks whether a transform is currently applied so
      it can be cleared exactly once on wake; hop* is the reduced-motion discrete offset. */
   private canvasDrifted = false;
   private hopT = 0;
   private hopX = 0;
   private hopY = 0;

   /* Ambient background: a dim drifting particle field plus a few large, very
      faint haze clouds behind the reactor, in the same scene so the full-screen
      canvas has no compositing seam. */
   private nebula!: THREE.Points;
   private clouds = new THREE.Group();
   private softTex!: THREE.Texture;

   constructor(canvas: HTMLCanvasElement) {
      this.canvas = canvas;
      this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
      /* After the renderer's own handlers (it keeps the context restorable): only track it. */
      canvas.addEventListener("webglcontextlost", this.onContextLost);
      canvas.addEventListener("webglcontextrestored", this.onContextRestored);
      /* Clear/fog color come from the ground token so a palette pivot moves them
         too (they only happen to be black today). */
      const ground = new THREE.Color(PALETTE.ground);
      this.renderer.setClearColor(ground, 0);

      this.scene = new THREE.Scene();
      /* Depth fog: geometry farther from the camera fades toward black. With
         additive materials this dims the far side of rings and bars, which is
         what makes them read as 3D hoops rather than flat ellipses. Range brackets
         the reactor (~2-unit radius) at the camera distance below. The nebula
         opts out of fog so it stays visible at all depths. */
      this.scene.fog = new THREE.Fog(ground, 9, 16);

      this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 120);
      /* Pulled back so the reactor holds a calm centre in the full-screen canvas
         (the rest of the frame is the nebula). */
      this.camera.position.set(0, 0, 11.5);

      this.createNebula();
      this.classic = new ClassicCore(this.softTex, this.reducedMotion);
      this.core = this.classic;
      this.scene.add(this.core.root);

      this.composer = new EffectComposer(this.renderer);
      this.scenePass = new RenderPass(this.scene, this.camera);
      this.msaaPass = new MsaaRenderPass(this.scene, this.camera);
      this.msaaPass.enabled = false;
      this.composer.addPass(this.scenePass);
      this.composer.addPass(this.msaaPass);
      this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.2, 0.32, 0.16);
      this.composer.addPass(this.bloom);
      /* Final pass so that disabling bloom (the kill switch) still renders to
         screen; also does the correct tone-map / colour-space conversion. */
      this.composer.addPass(new OutputPass());
      this.cap = new ShaderPass(
         new THREE.ShaderMaterial({
            uniforms: {
               tDiffuse: { value: null },
               uRect: { value: new THREE.Vector4() },
               uFeather: { value: 1 },
               uMaxLum: {
                  value: luminanceCap(
                     hexToRgb(PALETTE.text),
                     hexToRgb(PALETTE.groundRaise),
                     CONVO_PANEL.alpha
                  )
               },
               uActive: { value: 0 }
            },
            vertexShader: CAP_VERT,
            fragmentShader: CAP_FRAG
         })
      );
      this.cap.enabled = false;
      this.composer.addPass(this.cap);

      if (!this.reducedMotion) {
         window.addEventListener("pointermove", this.onPointerMove);
      }
      this.resize();
   }

   private onPointerMove = (e: PointerEvent): void => {
      if (this.inspecting) return; // the background holds still while exploring
      this.parallaxTarget.set(
         (e.clientX / window.innerWidth) * 2 - 1,
         (e.clientY / window.innerHeight) * 2 - 1
      );
   };

   /* A soft round radial-gradient texture (generated, no asset) so points read as
      glows not squares and clouds read as soft haze. */
   private makeSoftTexture(): THREE.Texture {
      const s = 64;
      const cv = document.createElement("canvas");
      cv.width = cv.height = s;
      const ctx = cv.getContext("2d")!;
      const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      /* color-ok: a white alpha sprite, tinted by the material's color (the palette) where drawn */
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.4, "rgba(255,255,255,0.35)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, s, s);
      return new THREE.CanvasTexture(cv);
   }

   /* Build the background: a dim drifting particle field (soft glows) plus a few
      large, very faint haze clouds, so the frame reads as living space, not void.
      Additive + a touch of bloom gives it atmosphere. */
   private createNebula(): void {
      this.softTex = this.makeSoftTexture();
      const hues = [this.cAccent, this.cCool, new THREE.Color(0x2a3b55)];

      const N = 1400;
      const pos = new Float32Array(N * 3);
      const col = new Float32Array(N * 3);
      for (let i = 0; i < N; i++) {
         pos[i * 3] = (Math.random() * 2 - 1) * 64;
         pos[i * 3 + 1] = (Math.random() * 2 - 1) * 40;
         pos[i * 3 + 2] = -6 - Math.random() * 46;
         const c = hues[Math.random() < 0.16 ? 0 : Math.random() < 0.5 ? 1 : 2];
         const b = 0.1 + Math.random() * 0.34; // dim, but the stars still register
         col[i * 3] = c.r * b;
         col[i * 3 + 1] = c.g * b;
         col[i * 3 + 2] = c.b * b;
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
      this.nebula = new THREE.Points(
         geo,
         new THREE.PointsMaterial({
            size: 0.5,
            map: this.softTex,
            sizeAttenuation: true,
            vertexColors: true,
            transparent: true,
            opacity: 0.9,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false
         })
      );
      /* Never cull: the field rotates, and a stale bounding sphere was making the
         whole cloud vanish once it swung past the frustum test. */
      this.nebula.frustumCulled = false;
      this.scene.add(this.nebula);

      /* Haze clouds: big, VERY dim additive sprites drifting behind everything.
         Dark, desaturated hues with complementary variation (deep teal + indigo
         plus muted violet/rose) so the void has colour without competing with the
         teal-and-gold foreground. */
      const tints = [
         new THREE.Color(0x2c7068), // muted teal
         new THREE.Color(0x303e86), // muted indigo
         new THREE.Color(0x4a3078), // muted violet
         new THREE.Color(0x6a3a58) // dusty rose (complement side)
      ];
      for (let i = 0; i < 9; i++) {
         const sprite = new THREE.Sprite(
            new THREE.SpriteMaterial({
               map: this.softTex,
               color: tints[i % tints.length],
               transparent: true,
               opacity: 0.05 + Math.random() * 0.045,
               blending: THREE.AdditiveBlending,
               depthWrite: false,
               fog: false
            })
         );
         sprite.position.set(
            (Math.random() * 2 - 1) * 34,
            (Math.random() * 2 - 1) * 20,
            -12 - Math.random() * 28
         );
         const sc = 14 + Math.random() * 22;
         sprite.scale.set(sc, sc, 1);
         sprite.frustumCulled = false;
         this.clouds.add(sprite);
      }
      this.scene.add(this.clouds);
   }

   resize(): void {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false);
      this.composer.setPixelRatio(dpr);
      this.composer.setSize(w, h);
      this.bloom.setSize(w, h);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      /* The memory core is drawn in design pixels, scaled with the smaller window dimension (the
         camera's view height is fixed in world units). */
      const viewHeight =
         2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.position.z;
      const fit = Math.min(w, h) / 880;
      this.fit = fit;
      this.worldPerPx = (viewHeight / h) * fit;
      this.devicePxPerPx = fit * dpr;
      this.memory?.setScale(this.worldPerPx, this.devicePxPerPx);
   }

   setStyle(style: ReactorStyle): void {
      if (style === this.style) return;
      this.style = style;
      if (style !== "memory" && this.inspecting) {
         this.inspecting = false; // the mode leaves with the memory core (src/inspect/)
         this.memory?.resetView();
      }
      this.scene.remove(this.core.root);
      if (style === "memory") {
         if (!this.memory) {
            this.memory = new MemoryReactor(this.reducedMotion);
            this.memory.setScale(this.worldPerPx, this.devicePxPerPx);
            if (this.coreColor) this.memory.setCoreColor(this.coreColor);
            this.memory.setCarried(this.carried);
            if (this.memoryGraph) this.memory.setGraph(this.memoryGraph);
         }
         this.core = this.memory;
         this.memory.setContextReading(this.reading.current, this.reading.max);
         this.memory.setReplyTokens(this.replyTokens);
      } else {
         this.core = this.classic;
      }
      /* 4x MSAA while the memory core shows: its hairlines need it. The classic core keeps the plain
         render it was built on (with MSAA, bloom made its core flicker). */
      this.msaaPass.enabled = style === "memory";
      this.scenePass.enabled = !this.msaaPass.enabled;
      this.core.setState(this.state);
      this.core.setLevels(this.levels);
      this.core.setStrain(this.strain);
      this.core.setHesitation(this.hesitation);
      this.scene.add(this.core.root);
   }

   setOcclusion(rect: { left: number; top: number; right: number; bottom: number } | null): void {
      this.occlusion = rect
         ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
         : null;
   }

   /* The cap applies while the memory core shows and the panel is raised. Device px, origin at the
      bottom left; the canvas's standby drift moves the reactor under a panel that stays put. */
   private updateCap(): void {
      const r = this.occlusion;
      /* Not while exploring: the conversation panel is hidden then, so a turn raising it must not
         dim the graph behind nothing. */
      const on = this.style === "memory" && r !== null && !this.inspecting;
      this.cap.enabled = on;
      if (!on || !r) return;
      const dpr = this.renderer.getPixelRatio();
      const h = window.innerHeight;
      const u = this.cap.uniforms;
      (u.uRect.value as THREE.Vector4).set(
         (r.left - this.driftX) * dpr,
         (h - r.bottom + this.driftY) * dpr,
         (r.right - this.driftX) * dpr,
         (h - r.top + this.driftY) * dpr
      );
      u.uFeather.value = CONVO_PANEL.blurPx * dpr;
      u.uActive.value = 1;
   }

   inspect(): MemoryInspect | null {
      if (this.style !== "memory" || !this.memory) return null;
      this.inspectControls ??= this.makeInspect();
      return this.inspectControls;
   }

   private makeInspect(): MemoryInspect {
      const core = (): MemoryReactor | null => (this.style === "memory" ? this.memory : null);
      const px = (): number => this.fit * CORE_SCALE;
      const at = (x: number, y: number): [number, number] =>
         clientToDesign(x, y, window.innerWidth, window.innerHeight, px());
      return {
         setActive: (on) => {
            this.inspecting = on;
            if (on) this.parallaxTarget.set(0, 0);
            else core()?.resetView();
         },
         insideFrame: (x, y) => core()?.insideFrame(...at(x, y)) ?? false,
         wheel: (x, y, deltaY) => core()?.wheelAt(...at(x, y), deltaY),
         drag: (dx, dy, pan) => core()?.dragBy(dx / px(), dy / px(), pan),
         setDragging: (on) => core()?.setDragging(on),
         reset: () => core()?.resetView(),
         pxPerDesign: px,
         pick: (x, y) => core()?.pickAt(...at(x, y)) ?? -1,
         focus: (node) => core()?.setFocus(node),
         focused: () => (core()?.view.focus ?? -1) >= 0,
         focusVersion: () => core()?.focusVersion ?? 0,
         focusDetails: () => core()?.focusDetails() ?? null,
         marks: (out) => {
            const src = core()?.focusMarks() ?? [];
            const k = px();
            out.length = src.length;
            for (let j = 0; j < src.length; j++) {
               const m = (out[j] ??= { label: "", x: 0, y: 0, focus: false });
               m.label = src[j].label;
               m.x = window.innerWidth / 2 + src[j].x * k;
               m.y = window.innerHeight / 2 + src[j].y * k;
               m.focus = src[j].focus;
            }
            return out;
         }
      };
   }

   setCoreColor(hex: string): void {
      this.coreColor = hex;
      this.memory?.setCoreColor(hex);
   }

   /* DAWN's turns reach the memory core only while it shows; the context reading and the reply's
      size are kept, so the gauge is right whenever it's switched on. */
   private get shownMemory(): MemoryReactor | null {
      return this.style === "memory" ? this.memory : null;
   }
   setRecall(items: readonly RecallItem[], memoryTokens?: number): void {
      this.shownMemory?.setRecall(items, memoryTokens);
   }
   setCitations(itemIds: readonly string[]): void {
      this.shownMemory?.setCitations(itemIds);
   }
   setCarried(itemIds: readonly string[]): void {
      this.carried = [...itemIds];
      this.memory?.setCarried(this.carried);
   }
   noteLearned(items: readonly LearnedItem[]): void {
      this.shownMemory?.noteLearned(items);
   }
   setContextReading(current: number | undefined, max: number | undefined): void {
      this.reading = { current, max };
      this.shownMemory?.setContextReading(current, max);
   }
   conversationChanged(): void {
      this.memory?.conversationChanged(); // hidden too: the last conversation's recall is no more
      this.replyTokens = 0;
   }
   setReplyTokens(tokens: number): void {
      this.replyTokens = tokens;
      this.shownMemory?.setReplyTokens(tokens);
   }

   setMemoryGraph(data: MemoryGraphData | null): void {
      const g = data ? new MemoryGraph(data, this.settled) : null;
      this.memoryGraph = g;
      this.memory?.setGraph(g);
      const seq = ++this.layoutSeq;
      if (!g) {
         this.settled.clear();
         return;
      }
      /* Enough new entities since the last full relaxation: re-tighten them all this time. */
      const full = this.drift.note(this.settled.size === 0, g.newEntities, g.entityCount);
      if (full) g.freeAll();
      if (!g.needsRelax) this.keepPlaces(g);
      else this.relaxLayout(g, seq, full);
   }

   /* Relax g's entities off the main thread; until it answers, the graph shows where they start.
      With no worker (it couldn't start), that start stays. */
   private relaxLayout(g: MemoryGraph, seq: number, full: boolean): void {
      try {
         if (!this.layoutWorker) {
            const w = new Worker(new URL("./memory-layout.worker.ts", import.meta.url), {
               type: "module"
            });
            /* It failed to load or to run: the graph keeps where it started. Say so once. */
            let told = false;
            w.onerror = (e: Event): void => {
               w.onmessage = null;
               const why = e instanceof ErrorEvent ? e.message : "it couldn't load";
               if (!told) console.warn("[memory core] layout worker failed:", why);
               told = true;
            };
            this.layoutWorker = w;
         }
      } catch (e) {
         console.warn("[memory core] layout worker couldn't start:", e);
         return;
      }
      this.layoutWorker.onmessage = (e: MessageEvent<LayoutResult>): void => {
         /* The last job sent has answered: let go of g (until the next job). */
         if (e.data.seq === this.layoutPosted && this.layoutWorker)
            this.layoutWorker.onmessage = null;
         if (e.data.seq !== this.layoutSeq || this.memoryGraph !== g) return; // replaced since
         g.setEntityPositions(e.data.pos);
         this.keepPlaces(g);
         if (full) this.drift.tightened();
         this.memory?.relaid();
      };
      const input = g.relaxInput();
      const job: LayoutJob = { seq, input, options: RELAX };
      this.layoutPosted = seq;
      this.layoutWorker.postMessage(job, [
         input.pos.buffer,
         input.order.buffer,
         input.free.buffer,
         input.springs.buffer,
         input.outer.buffer
      ]);
   }

   /* Where g's entities are now, for the next read to start from. */
   private keepPlaces(g: MemoryGraph): void {
      this.settled = new Map();
      for (let i = 0; i < g.entityCount; i++)
         this.settled.set(g.ids[i], g.pos.slice(i * 3, i * 3 + 3));
   }

   /* Set the reactor's conversation state (idle/listening/thinking/speaking/
      error). Params ease toward the new state so transitions breathe. */
   setState(state: ReactorState): void {
      this.state = state;
      this.core.setState(state);
      /* A hidden memory core still hears that a turn started, so the last turn's recall and
         citations can't come back as current when it's shown again. */
      if (this.memory && this.memory !== this.core) this.memory.setState(state);
   }

   /* Ignite the reactor: run the boot power-on ramp from cold. The composition root calls
      this after letting the background linger (and the shaders warm); calling it again is a
      scripted demo re-trigger (the cold open) without a full page reload. No-op under
      reduced motion (the reactor is already fully on there). */
   startBoot(): void {
      if (this.reducedMotion) return;
      this.bootT = 0;
      this.booting = true;
   }

   /* Display kill switches (menu / profiling). Bloom is the real GPU cost; the
      star field and clouds are cheap but exposed for comparison. */
   setStarfield(on: boolean): void {
      this.nebula.visible = on;
   }
   setClouds(on: boolean): void {
      this.clouds.visible = on;
   }
   setBloom(on: boolean): void {
      this.bloom.enabled = on;
   }

   /* Ambient standby: dim the reactor to a low ember and slow it to a resting heartbeat (on),
      or bloom back to full (off). Only sets targets - frame() eases them. */
   setStandby(on: boolean): void {
      this.dimTarget = on ? this.ember : 1;
      this.motTarget = on ? 0.25 : 1;
   }

   private onContextLost = (): void => {
      this.contextLost = true;
      this.liveListener?.(false);
   };

   private onContextRestored = (): void => {
      this.contextLost = false;
      this.liveListener?.(true);
   };

   onLiveChange(listener: (live: boolean) => void): void {
      this.liveListener = listener;
   }

   frame(time: number): void {
      /* Nothing can be drawn: skip the work, keeping the clock so dt doesn't jump on restore. */
      if (this.contextLost) {
         this.lastTime = time;
         return;
      }
      const dt = Math.min(Math.max(time - this.lastTime, 0), 0.05);
      this.lastTime = time;
      /* Reduced motion: freeze to a static representative frame. `motion` gates
         accumulation and `mt` (frozen at 0) gates every time-based oscillation,
         so nothing animates rather than merely slowing. */
      const motion = this.reducedMotion ? 0 : 1;
      /* Ambient-standby easing: dim/slow toward their targets - slow INTO standby (~0.4/s),
         fast OUT (~3.5/s) so waking blooms. Under reduced motion, snap (dimming is not motion). */
      const dimRate = this.dimTarget < this.dimCur ? 0.4 : 3.5;
      const motRate = this.motTarget < this.motCur ? 0.4 : 3.5;
      const kdim = this.reducedMotion ? 1 : 1 - Math.exp(-dimRate * dt);
      const kmot = this.reducedMotion ? 1 : 1 - Math.exp(-motRate * dt);
      this.dimCur += (this.dimTarget - this.dimCur) * kdim;
      this.motCur += (this.motTarget - this.motCur) * kmot;
      /* Motion time: an accumulator scaled by motCur, so slowing to a resting heartbeat and
         restoring never jumps phase (unlike switching between two absolute clocks). */
      this.reactorClock += dt * this.motCur;
      const mt = this.reducedMotion ? 0 : this.reactorClock;

      /* Standby burn-in drift: slowly translate the whole reactor canvas while dimmed, so the
         bright core/ring never sits on fixed pixels. Scaled by how-asleep it is (eases in with
         the dim, eases back to center on wake). Reduced motion hops discretely instead of
         drifting. Compositor-only (a canvas transform); the exposed edge shows the black ground. */
      const standbyAmt = Math.min(1, Math.max(0, (1 - this.dimCur) / (1 - this.ember)));
      if (standbyAmt > 0.002) {
         const amp = 0.05 * Math.min(window.innerWidth, window.innerHeight);
         let dx: number;
         let dy: number;
         if (this.reducedMotion) {
            this.hopT += dt;
            if (this.hopT >= 45) {
               this.hopT = 0;
               this.hopX = Math.random() * 2 - 1;
               this.hopY = Math.random() * 2 - 1;
            }
            dx = amp * standbyAmt * this.hopX;
            dy = amp * standbyAmt * this.hopY;
         } else {
            dx = amp * standbyAmt * Math.sin(this.reactorClock * 0.19);
            dy = amp * standbyAmt * Math.sin(this.reactorClock * 0.12 + 1.1);
         }
         this.renderer.domElement.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
         this.canvasDrifted = true;
         this.driftX = dx;
         this.driftY = dy;
      } else if (this.canvasDrifted) {
         this.renderer.domElement.style.transform = "";
         this.canvasDrifted = false;
         this.driftX = 0;
         this.driftY = 0;
      }

      /* Boot power-on: a one-shot cold->warm ramp on load. bootGain fades the core, bars,
         and gauges up from black; bootSpin whips the gauge heads fast then settles; the
         assembly scales up into place (below). Reduced motion appears fully on. */
      if (this.booting && !this.reducedMotion) {
         this.bootT = Math.min(this.bootT + dt, BOOT_DUR);
         if (this.bootT >= BOOT_DUR) this.booting = false;
      }
      const bootGain = this.reducedMotion ? 1 : easeOutCubic(this.bootT / BOOT_DUR);
      /* Combined light scalar: boot ramp x standby dim. Substituted for bootGain at the LIGHT
         sites only (gauge/head/glow opacity, spark rate, core intensity, bar colour) - NOT at
         bootSpin or assembly scale, which are geometry/boot concerns, so standby darkens the
         reactor to an ember without shrinking or spinning it. */
      const lightGain = bootGain * this.dimCur;

      /* Drift is a slow swirl around the VIEW axis (z) only: that keeps every
         point at a constant depth, so nothing ever rotates behind the camera and
         vanishes. Y is bounded pointer parallax, never a growing rotation. */
      this.nebula.rotation.z = mt * 0.006;
      this.nebula.rotation.y = this.parallax.x * 0.05;
      this.clouds.rotation.z = mt * -0.004;
      this.clouds.rotation.y = this.parallax.x * 0.07;

      if (!this.reducedMotion) this.parallax.lerp(this.parallaxTarget, 0.05);

      this.core.frame({
         dt,
         motion,
         mt,
         bootGain,
         lightGain,
         dimCur: this.dimCur,
         parallax: this.parallax
      });

      this.updateCap();
      this.composer.render();
   }

   /* Free GPU resources and listeners (HMR / teardown). */
   dispose(): void {
      window.removeEventListener("pointermove", this.onPointerMove);
      this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
      this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
      this.liveListener = null;
      this.classic.dispose();
      this.memory?.dispose();
      this.layoutWorker?.terminate();
      this.nebula.geometry.dispose();
      (this.nebula.material as THREE.Material).dispose();
      for (const s of this.clouds.children) {
         (s as THREE.Sprite).material.dispose();
      }
      this.softTex.dispose();
      this.cap.dispose();
      this.bloom.dispose();
      this.msaaPass.dispose();
      this.composer.dispose();
      this.renderer.dispose();
   }

   /* --- Signal hooks (driven live by DAWN via the reactor sink) -------------- */

   setLevels(bins: Float32Array | null): void {
      this.levels = bins;
      this.core.setLevels(bins);
   }

   setStrain(load: number): void {
      this.strain = load;
      this.core.setStrain(load);
   }

   setHesitation(load: number): void {
      this.hesitation = load;
      this.core.setHesitation(load);
   }
}

function clamp01(v: number): number {
   return v < 0 ? 0 : v > 1 ? 1 : v;
}

/* Ease-out cubic on a clamped 0..1 input: fast rise settling gently into place, the
   envelope shape for the boot power-on ramp. */
function easeOutCubic(t: number): number {
   const c = clamp01(t);
   return 1 - Math.pow(1 - c, 3);
}
