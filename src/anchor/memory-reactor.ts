/* The memory core: the reactor drawn as a live picture of DAWN's memory. Inside out:
   - a nucleus glow;
   - the memory graph (entities, facts, relations, summaries), slowly rotating, where recall lights
     the memories pulled into context, citations turn them gold, and new memories fly in and dock;
   - the context window gauge;
   - the voice ring (quiet, in hues from the core colour);
   - two gimbal gauge orbits (throughput, time to first token);
   - the force field, whose grid grows finer as memory grows and ripples when something touches it;
   - the ring of real memory ids, and the outer frame.
   No text floats over the art except the ids; numbers belong in panels.

   It draws in the Anchor's shell on the reactor's flat plane, in design pixels (the 1280x880
   design size) scaled to the window; the model (memory-core.ts) decides what's lit and when. */

import * as THREE from "three";

import { PALETTE } from "../design/tokens.ts";
import type { CoreFrame, CoreState, ReactorCore } from "./reactor-core.ts";
import { MemoryCore, type LearnedItem, type RecallItem } from "./memory-core.ts";
import { LinkKind, NodeKind, type MemoryGraph } from "./memory-graph.ts";
import { IdRing, SLOTS, SlotKind } from "./id-ring.ts";
import { SEGMENTS, SegmentKind } from "./context-gauge.ts";
import {
   FIELD_RADIUS,
   GRAPH_RADIUS_PX,
   LEARN_START_RADIUS,
   ORBITS,
   orbitPoint,
   orbitSpeed,
   wobbleAt
} from "./orbit-geometry.ts";
import {
   FIXED,
   coreShades,
   eqBandColor,
   hexToRgb,
   mix,
   specColor,
   type Rgb
} from "./core-palette.ts";
import { ArcBatch } from "./arc-batch.ts";
import { RadialGlow } from "./radial-glow.ts";
import { RingText } from "./ring-text.ts";
import { DepthMode, Own, SegmentBatch } from "./segment-batch.ts";
import { NodeBatch } from "./node-batch.ts";
import { GlowBatch } from "./glow-batch.ts";
import { InspectView, nearestPoint } from "./inspect-view.ts";
import {
   focusInfo,
   startInfo,
   focusLabel,
   labelled,
   neighboursOf,
   type FocusInfo,
   type FocusMark
} from "./memory-focus.ts";

const TAU = Math.PI * 2;
/* The whole core is drawn at this share of the design's size, and its outer band (the ID ring and
   the frame) pulled in further, to 80% of the design's radii on screen. */
export const CORE_SCALE = 0.85;

const ID_RING_R = 326; // x 0.85: 0.8 of the design's 346
const FRAME_R = 350; // x 0.85: 0.8 of the design's 372
const GAUGE_R = 172;
const EQ_R = 194;
const EQ_BANDS = 72;
const EQ_BLOCKS = 6;
/* The graph's depth levels, back to front: what's behind dims; nothing is brighter for being in
   front (a bright near side reads as dots coming at you). */
const BAND_ALPHA = new THREE.Vector3(0.22, 0.45, 0.45);
const GRID_ALPHA = new THREE.Vector3(0.022, 0.05, 0.12); // the field grid, face-on to edge-on
const RING_ARCS = 96; // a full circle drawn as this many arcs
const MAX_LINKS = 40_000;
/* A memory the conversation carries, at rest: about half of recall's brightness once the core's
   intensity (about 0.55 at rest) scales it, and no glow. */
const CARRIED_ALPHA = 0.8;
const CARRIED_LINK_ALPHA = 0.25;
const EASE_S = 0.6; // seconds the graph takes to glide to its settled layout
/* A summary at rest: a small dim point. */
const SUMMARY_REST_SIZE = 0.9;
const SUMMARY_REST_ALPHA = 0.45;
const MAX_NODES = 12_000;

export class MemoryReactor implements ReactorCore {
   readonly root = new THREE.Group();
   private readonly model: MemoryCore;
   private levels: Float32Array | null = null;
   private strain = 0;
   private hesitation = 0;
   private hesitationTarget = 0;
   private orbitAngle = [0, 2.1];
   private lastMt = -1; // the last frame's motion time (none yet)
   private graph: MemoryGraph | null = null;

   /* Colours: the core's shades (sRGB 0 to 255), and this frame's (tinted toward alert on error). */
   private shades = coreShades();
   private readonly teal = hexToRgb(PALETTE.accent);
   private readonly frameTeal = FIXED.frame; // accent-soft, also the conversation links' colour
   private readonly cBody: Rgb = [0, 0, 0];
   private readonly cEntity: Rgb = [0, 0, 0];
   private readonly cRelation: Rgb = [0, 0, 0];
   private readonly cField: Rgb = [0, 0, 0];
   private readonly cFieldB: Rgb = [0, 0, 0];
   private readonly cWhite: Rgb = [0, 0, 0];
   private readonly cGold: Rgb = [0, 0, 0];
   private readonly cPeak: Rgb = [0, 0, 0];
   private readonly cTeal: Rgb = [0, 0, 0];
   private readonly cOrbit2Glow: Rgb = [0, 0, 0];
   private readonly s1: Rgb = [0, 0, 0];
   private readonly s2: Rgb = [0, 0, 0];
   private readonly lin: Rgb = [0, 0, 0];

   /* Layers. */
   private readonly flat = new ArcBatch(1600); // frame, gauge, voice ring, outline, wave, rim arcs
   private readonly ripples = new ArcBatch(32 * 3 * 24, FIELD_RADIUS);
   private readonly nucleus = new RadialGlow(75);
   private readonly rim = new RadialGlow(FIELD_RADIUS);
   private readonly ring = new RingText(SLOTS, ID_RING_R);
   private readonly links = new SegmentBatch(MAX_LINKS);
   private readonly nodes = new NodeBatch(MAX_NODES);
   private readonly glows = new GlowBatch(1200);
   private readonly grid = new SegmentBatch(4000);
   private readonly gridOld = new SegmentBatch(4000);
   private readonly orbitLines = new SegmentBatch(2 * (120 + 44));
   private readonly gauge = new Uint8Array(SEGMENTS);

   /* Graph bookkeeping. */
   private baseSize = new Float32Array(0);
   private baseAlpha = new Float32Array(0);
   private nodeLinks: Int32Array[] = []; // links touching each node
   private linkAlpha = new Float32Array(0); // a quiet link's own alpha (before depth and intensity)
   /* Where each memory is drawn: the graph's places, or on the way to them after the layout
      settled (relaid). */
   private at = new Float32Array(0);
   private easeFrom: Float32Array | null = null;
   private easeT = 0;
   private linkWidth = new Float32Array(0);
   /* The links restyled hot this frame (each once), to go quiet next frame. */
   private linkHot = new Uint8Array(0);
   private hotLinks = new Int32Array(0);
   private hotLinkCount = 0;
   private graphR = GRAPH_RADIUS_PX; // this frame's graph radius (it breathes, and zooms)
   /* Zoom, pan, rotation and focus (the inspect mode feeds it; at rest it only turns the graph). */
   readonly view = new InspectView();
   private wob = { x: 0, y: 0 }; // this frame's wobble, stilled while inspecting
   /* The focus as styled: per node 1 = the focus, 2 = a neighbour; per link 1 = one of its own. */
   private focusMask = new Uint8Array(0);
   private focusLinkMask = new Uint8Array(0);
   private styledFocus = -1;
   private focusId: string | null = null; // kept across a graph re-read
   private focusNear: number[] = [];
   private focusLabelled: number[] = []; // the focus, then its labelled neighbours
   private focusTexts: string[] = []; // their labels
   private info: FocusInfo | null = null;
   /* A hub's links and facts light less, so thousands of them stay lines rather than a blaze. */
   private focusFade = 1;
   private readonly marks: FocusMark[] = [];
   /* Bumped when a focus is styled and its details are ready (the inspect panel redraws on it). */
   focusVersion = 0;
   private styledCarried = -1; // the carried set the quiet style was drawn for
   private prevHot = new Int32Array(0);
   private prevHotCount = 0;
   private readonly rot = new THREE.Matrix3();
   private readonly fieldRot = new THREE.Matrix3();
   private readonly mA = new THREE.Matrix3();
   private readonly mB = new THREE.Matrix3();
   private gridLatitudes = 0;
   private gridFade = 1; // the newest grid's opacity while the old one fades
   private readonly scratchP = [0, 0, 0];
   private readonly orbitP: [number, number, number] = [0, 0, 0];
   private readonly orbitQ: [number, number, number] = [0, 0, 0];

   constructor(private readonly reduced: boolean) {
      this.model = new MemoryCore();
      for (const m of [
         this.rim.mesh,
         this.gridOld.mesh,
         this.grid.mesh,
         this.flat.mesh,
         this.ring.mesh,
         this.nucleus.mesh,
         this.links.mesh,
         this.nodes.mesh,
         this.orbitLines.mesh,
         this.glows.mesh,
         this.ripples.mesh
      ]) {
         this.root.add(m);
      }
      for (const b of [this.grid, this.gridOld]) {
         b.mat.uniforms.uDepthMode.value = DepthMode.Limb;
         (b.mat.uniforms.uDepthA.value as THREE.Vector3).copy(GRID_ALPHA);
         b.mat.uniforms.uScale.value = FIELD_RADIUS;
      }
      for (const b of [this.links, this.nodes]) {
         b.mat.uniforms.uDepthMode.value = DepthMode.Bands;
         (b.mat.uniforms.uDepthA.value as THREE.Vector3).copy(BAND_ALPHA);
         b.mat.uniforms.uPersp.value = 0.14;
      }
      for (const b of [this.links, this.nodes, this.grid, this.gridOld]) b.setAlert(FIXED.alert);
   }

   /* --- Inputs ------------------------------------------------------------------------------ */

   setState(state: CoreState): void {
      this.model.setState(state);
   }
   setLevels(bins: Float32Array | null): void {
      this.levels = bins;
   }
   setStrain(load: number): void {
      this.strain = clamp01(load);
   }
   setHesitation(load: number): void {
      this.hesitationTarget = clamp01(load);
   }

   /* The graph to draw (null: none, until the next one). */
   setGraph(g: MemoryGraph | null): void {
      this.graph = g;
      this.easeFrom = null;
      /* A focus stays on its memory through a re-read, or lets go when the memory is gone. */
      const kept = g && this.focusId ? g.nodeOf(this.focusId) : -1;
      if (kept >= 0 && kept < MAX_NODES) this.view.focus = kept;
      else this.setFocus(-1);
      this.focusMask = new Uint8Array(g ? Math.min(g.count, MAX_NODES) : 0);
      this.focusLinkMask = new Uint8Array(g ? g.linkA.length : 0);
      this.styledFocus = -2; // restyled (and the panel redrawn) on the next frame, focus or not
      this.focusNear = [];
      this.focusLabelled = [];
      this.info = null; // the panel keeps showing the last details until applyFocus rebuilds them
      if (!g) {
         this.nodes.commitLayout(0);
         this.links.commit(0);
         return;
      }
      this.model.setGraph(g);
      this.layoutGraph(g);
   }

   /* The graph's places changed (its layout settled): glide there from where things are drawn. */
   relaid(): void {
      const g = this.graph;
      if (!g) return;
      this.restyleQuiet(); // the resting lines moved with it
      this.easeFrom = this.at.slice();
      this.easeT = 0;
      if (this.reduced) this.stepEase(1);
   }
   setRecall(items: readonly RecallItem[], memoryTokens?: number): void {
      this.model.setRecall(items, memoryTokens);
   }
   setCitations(itemIds: readonly string[]): void {
      this.model.setCitations(itemIds);
   }
   setCarried(itemIds: readonly string[]): void {
      this.model.setCarried(itemIds);
   }
   noteLearned(items: readonly LearnedItem[]): void {
      this.model.noteLearned(items);
   }
   setContextReading(current: number | undefined, max: number | undefined): void {
      this.model.gauge.setReading(current, max);
   }
   /* Another conversation opened. */
   conversationChanged(): void {
      this.model.conversationChanged();
   }
   setReplyTokens(tokens: number): void {
      this.model.gauge.setReplyTokens(tokens);
   }

   /* The core colour (sRGB hex): every derived shade, the quiet graph and the field grid follow it
      at once; lit items take it from the next frame. */
   setCoreColor(hex: string): void {
      this.shades = coreShades(hex);
      this.restyleQuiet();
      if (this.gridLatitudes > 0) this.buildGrid(this.gridLatitudes);
   }

   /* Every node and link in its quiet style again (the colour or the carried set changed). This
      frame's hot ones are drawn hot over it, as every frame. */
   private restyleQuiet(): void {
      const g = this.graph;
      if (!g) return;
      for (let i = 0; i < this.baseSize.length; i++) this.quietNode(i, g.kind[i]);
      for (let l = 0; l < this.linkHot.length; l++) this.quietLink(l, g.linkKind[l]);
      this.styledCarried = this.model.carriedVersion;
   }

   /* Design pixels to world units, and the text's device pixels per design pixel. */
   setScale(worldPerPx: number, devicePxPerPx: number): void {
      this.root.userData.unit = worldPerPx * CORE_SCALE;
      devicePxPerPx *= CORE_SCALE;
      this.ring.bake(devicePxPerPx);
      for (const b of [
         this.flat,
         this.ripples,
         this.links,
         this.grid,
         this.gridOld,
         this.orbitLines,
         this.nodes
      ]) {
         b.setDevicePx(devicePxPerPx);
      }
   }

   /* --- The frame -------------------------------------------------------------------------- */

   frame(f: CoreFrame): void {
      const { dt, mt, bootGain, lightGain } = f;
      if (this.easeFrom) this.stepEase(dt);
      const unit = (this.root.userData.unit as number | undefined) ?? 0.009;
      /* y flipped: the design's maths is a canvas's, y pointing down. */
      const sc = unit * (0.72 + 0.28 * bootGain);
      this.root.scale.set(sc, -sc, sc);

      /* The voice ring first: its mean level drives the core and the field. */
      const energy = this.voiceEnergy(mt);
      const dmt = this.lastMt < 0 ? 0 : Math.max(0, mt - this.lastMt);
      this.model.tick(dt, energy, this.reduced, dmt);
      this.lastMt = mt;
      const v = this.view;
      v.tick(dt, dmt, this.reduced);
      /* Inspecting, nothing drifts (the graph and the orbits share the wobble), and the instruments
         fade as the graph is zoomed. */
      const still = 1 - v.calm;
      const w = wobbleAt(mt);
      this.wob.x = w.x * still;
      this.wob.y = w.y * still;
      const inst = lightGain * v.instA;
      const p = this.model.p;
      this.hesitation +=
         (this.hesitationTarget - this.hesitation) * (this.reduced ? 1 : 1 - Math.exp(-2.6 * dt));
      this.tint(p.hue);

      const breath = (0.5 + 0.5 * Math.sin(mt * 0.9)) * still;
      const pulse = 0.5 + 0.5 * Math.sin(mt * p.rate);
      const I = (p.core + p.pulse * pulse + 0.1 * energy + p.attend * 0.12 * energy) * lightGain;

      this.flat.begin();
      this.glows.begin();
      this.ripples.begin();
      this.drawFrame(inst);
      this.drawIdRing(inst);
      this.drawGauge(inst);
      this.drawVoiceRing(mt, p.bar, p.hue, inst);
      this.drawNucleus(I);
      this.drawWave(p.recall, lightGain);
      this.drawGraph(mt, breath, I, p.hue, lightGain);
      this.drawLearning(lightGain);
      this.drawField(dt, mt, energy, inst);
      this.drawOrbits(dt, mt, inst);
      this.flat.end();
      this.glows.end();
      this.ripples.end();
   }

   dispose(): void {
      for (const b of [
         this.flat,
         this.ripples,
         this.links,
         this.nodes,
         this.glows,
         this.grid,
         this.gridOld,
         this.orbitLines
      ]) {
         b.dispose();
      }
      this.nucleus.dispose();
      this.rim.dispose();
      this.ring.dispose();
   }

   /* --- Layers ------------------------------------------------------------------------------ */

   /* This frame's colours: the core's shades, all tinted toward alert on error. */
   private tint(hue: number): void {
      const s = this.shades;
      mix(s.body, FIXED.alert, hue, this.cBody);
      mix(s.entity, FIXED.alertGlow, hue, this.cEntity);
      mix(s.relation, FIXED.alert, hue * 0.6, this.cRelation);
      mix(s.field, FIXED.alert, hue, this.cField);
      mix(s.body, FIXED.alert, hue, this.cFieldB);
      mix(FIXED.recalled, FIXED.alertGlow, hue, this.cWhite);
      mix(FIXED.cited, FIXED.alertGlow, hue, this.cGold);
      mix(FIXED.peak, FIXED.alertGlow, hue, this.cPeak);
      mix(this.teal, FIXED.alert, hue, this.cTeal);
      mix(this.cRelation, FIXED.recalled, 0.45, this.cOrbit2Glow);
   }

   private ringArcs(
      batch: ArcBatch,
      cx: number,
      cy: number,
      r: number,
      width: number,
      c: Rgb,
      arcs = RING_ARCS
   ): void {
      const span = TAU / arcs;
      for (let i = 0; i < arcs; i++)
         batch.add(cx, cy, i * span, (i + 1) * span, r - width / 2, r + width / 2, c);
   }

   private drawFrame(light: number): void {
      const dash = specColor(this.frameTeal, 0.35 * light, this.lin);
      const period = 8 / FRAME_R;
      for (let a = 0; a < TAU; a += period)
         this.flat.add(0, 0, a, a + 2 / FRAME_R, FRAME_R - 0.5, FRAME_R + 0.5, dash);
      const tick = specColor(this.frameTeal, 0.6 * light, this.lin);
      for (let q = 0; q < 4; q++) {
         const a = (q * Math.PI) / 2;
         const mid = FRAME_R + 4;
         this.flat.add(0, 0, a - 0.5 / mid, a + 0.5 / mid, FRAME_R - 6, FRAME_R + 14, tick);
      }
   }

   private drawIdRing(light: number): void {
      const ring = this.model.ring;
      this.ring.setRotation(IdRing.rotation(this.model.clock)); // the clock learned ids land on
      for (let s = 0; s < SLOTS; s++) {
         this.ring.setLabel(s, ring.label[s], (s / SLOTS) * TAU);
         const k = ring.kind[s];
         let c: Rgb;
         let a: number;
         if (k === SlotKind.Recall) {
            const on = ring.recallOn(s);
            c = mix(this.cTeal, this.cWhite, on, this.s1);
            a = 0.25 + 0.65 * on;
         } else if (k === SlotKind.Cited) {
            c = this.cGold;
            a = 0.9;
         } else if (k === SlotKind.New) {
            c = this.cGold;
            a = 0.95 - Math.min(0.6, ring.age[s] * 0.15);
         } else {
            c = this.cTeal;
            a = 0.3;
         }
         this.ring.setColor(s, specColor(c, a * light, this.lin));
      }
   }

   private drawGauge(light: number): void {
      this.model.gauge.segments(this.gauge);
      const w = TAU / SEGMENTS;
      for (let i = 0; i < SEGMENTS; i++) {
         const a0 = -Math.PI / 2 + i * w + 0.006;
         const a1 = -Math.PI / 2 + (i + 1) * w - 0.012;
         const k = this.gauge[i];
         if (k === SegmentKind.Cited) {
            this.flat.add(
               0,
               0,
               a0,
               a1,
               GAUGE_R + 3 - 5,
               GAUGE_R + 3 + 5,
               specColor(this.cGold, 0.95 * light, this.lin)
            );
            continue;
         }
         const c =
            k === SegmentKind.Recalled
               ? this.cWhite
               : k === SegmentKind.Reply
                 ? this.cEntity
                 : this.cBody;
         const a =
            k === SegmentKind.Conversation
               ? 0.75
               : k === SegmentKind.Recalled
                 ? 0.85
                 : k === SegmentKind.Reply
                   ? 0.6
                   : 0.08;
         this.flat.add(
            0,
            0,
            a0,
            a1,
            GAUGE_R - 2.5,
            GAUGE_R + 2.5,
            specColor(c, a * light, this.lin)
         );
      }
      const mark = specColor(this.frameTeal, 0.7 * light, this.lin);
      for (let q = 0; q < 4; q++) {
         const a = -Math.PI / 2 + (q * TAU) / 4;
         this.flat.add(0, 0, a - 0.5 / 180, a + 0.5 / 180, GAUGE_R + 5, GAUGE_R + 11, mark);
      }
   }

   /* The voice ring's mean level (0 to 1): the live spectrum, or an idle shimmer. */
   private voiceEnergy(mt: number): number {
      let sum = 0;
      for (let b = 0; b < EQ_BANDS; b++) sum += this.bandLevel(b, mt);
      return sum / EQ_BANDS;
   }

   private bandLevel(b: number, mt: number): number {
      if (this.levels && this.levels.length)
         return clamp01(this.levels[b % this.levels.length] ?? 0);
      const a = mt * 0.05 + (b / EQ_BANDS) * TAU;
      const s1 = 0.5 + 0.5 * Math.sin(mt * 2.3 + b * 0.55);
      const s2 = 0.5 + 0.5 * Math.sin(mt * 1.4 - b * 0.37 + 1.3);
      const s3 = 0.5 + 0.5 * Math.sin(mt * 3.1 + b * 0.9);
      const band = Math.pow(0.5 + 0.5 * Math.sin(mt * 1.1 - a * 3), 6);
      return Math.min(1, (0.35 * s1 + 0.35 * s2 + 0.3 * s3) * 0.8 + band * 0.6);
   }

   private drawVoiceRing(mt: number, bar: number, hue: number, light: number): void {
      const litA = (0.22 + 0.42 * bar) * light;
      for (let b = 0; b < EQ_BANDS; b++) {
         const sh = this.bandLevel(b, mt);
         const lit = sh * bar * 6 + 0.3;
         const a = mt * 0.05 + (b / EQ_BANDS) * TAU;
         const hueC = mix(
            eqBandColor(this.shades.hsl, b, EQ_BANDS, mt, this.s1),
            FIXED.alert,
            hue,
            this.s1
         );
         for (let k = 0; k < EQ_BLOCKS; k++) {
            const r0 = EQ_R + k * 8;
            const on = k < lit;
            const c = on
               ? k === 5 && sh > 0.82
                  ? this.cPeak
                  : mix(hueC, this.cWhite, k * 0.09, this.s2)
               : hueC;
            const half = 1 / (r0 + 2.5);
            this.flat.add(
               0,
               0,
               a - half,
               a + half,
               r0,
               r0 + 5,
               specColor(c, on ? litA : 0.04 * light, this.lin)
            );
         }
      }
   }

   private drawNucleus(I: number): void {
      /* It zooms and pans with the graph it sits in. */
      const v = this.view;
      this.nucleus.mesh.position.set(v.panX, v.panY, this.nucleus.mesh.position.z);
      this.nucleus.mesh.scale.set(v.zoom, v.zoom, 1);
      const s = this.cEntity;
      this.nucleus.setStop(0, 0, specColor(s, 0.42 * I, this.lin));
      this.nucleus.setStop(1, 37.5, specColor(this.cBody, 0.1 * I, this.lin));
      this.nucleus.setStop(2, 75, specColor(this.cBody, 0, this.lin));
      this.nucleus.setStop(3, 75, specColor(this.cBody, 0, this.lin));
   }

   private drawWave(recall: number, light: number): void {
      const w = this.model.wave;
      if (w < 0) return;
      const a = 0.55 * Math.pow(1 - w, 1.5) * recall * light;
      const v = this.view; // from the graph's centre, at its zoom
      this.ringArcs(
         this.flat,
         v.panX,
         v.panY,
         w * FIELD_RADIUS * v.zoom,
         1.5,
         specColor(this.cWhite, a, this.lin)
      );
   }

   /* --- The graph --------------------------------------------------------------------------- */

   private layoutGraph(g: MemoryGraph): void {
      const n = Math.min(g.count, MAX_NODES);
      this.baseSize = new Float32Array(n);
      this.baseAlpha = new Float32Array(n);
      this.at = g.pos.slice();
      this.nodes.pos.set(this.at.subarray(0, n * 3));
      for (let i = 0; i < n; i++) {
         const k = g.kind[i];
         this.baseSize[i] = k === NodeKind.Entity ? g.weight[i] : k === NodeKind.Fact ? 0.75 : 2.5;
         this.baseAlpha[i] = k === NodeKind.Entity ? 1 : k === NodeKind.Fact ? 0.75 : 0.6;
         this.quietNode(i, k);
      }
      this.nodes.commitLayout(n);
      this.prevHot = new Int32Array(n);
      this.prevHotCount = 0;

      const links = Math.min(g.linkA.length, MAX_LINKS);
      this.linkAlpha = new Float32Array(links);
      this.linkWidth = new Float32Array(links);
      const touching: number[][] = Array.from({ length: n }, () => []);
      for (let l = 0; l < links; l++) {
         const a = g.linkA[l];
         const b = g.linkB[l];
         if (a >= n || b >= n) continue;
         touching[a].push(l);
         touching[b].push(l);
         const k = g.linkKind[l];
         /* Quiet at rest, so the structure reads: the user's own relations (spokes from the
            center to most of the graph) quietest of all. */
         this.linkAlpha[l] =
            k === LinkKind.Relation
               ? a === g.selfNode || b === g.selfNode
                  ? 0.08
                  : 0.24
               : k === LinkKind.Tether
                 ? 0.045
                 : k === LinkKind.Conversation
                   ? 0.22
                   : 0.07;
         this.linkWidth[l] = k === LinkKind.Relation ? 0.8 : k === LinkKind.Conversation ? 1 : 0.6;
         this.links.set(
            l,
            this.at,
            a * 3,
            this.at,
            b * 3,
            0,
            this.frameTeal,
            0,
            k === LinkKind.Conversation
         );
         this.quietLink(l, k);
      }
      this.nodeLinks = touching.map((t) => Int32Array.from(t));
      this.links.commit(links);
      this.styledCarried = this.model.carriedVersion; // the layout drew the carried set
      this.linkHot = new Uint8Array(links);
      this.hotLinks = new Int32Array(links);
      this.hotLinkCount = 0;
   }

   /* Part of the glide to the graph's settled places (0.6 s, eased), uploading only positions. */
   private stepEase(dt: number): void {
      const g = this.graph;
      const from = this.easeFrom;
      if (!g || !from) return;
      this.easeT = Math.min(1, this.easeT + dt / EASE_S);
      const t = this.easeT;
      const k = t * t * (3 - 2 * t);
      for (let i = 0; i < this.at.length; i++) this.at[i] = from[i] + (g.pos[i] - from[i]) * k;
      const n = Math.min(g.count, MAX_NODES);
      this.nodes.pos.set(this.at.subarray(0, n * 3));
      for (let l = 0; l < this.links.count; l++) {
         const a = g.linkA[l] * 3;
         const b = g.linkB[l] * 3;
         if (a >= n * 3 || b >= n * 3) continue; // past the drawn nodes
         for (let c = 0; c < 3; c++) {
            this.links.a[l * 3 + c] = this.at[a + c];
            this.links.b[l * 3 + c] = this.at[b + c];
         }
      }
      this.nodes.commitPositions();
      this.links.commitEnds();
      if (t >= 1) this.easeFrom = null;
   }

   private kindColor(k: number): Rgb {
      return k === NodeKind.Fact ? this.shades.body : this.shades.entity;
   }

   /* A summary and a conversation link take the core's intensity but not the depth's alpha. A
      memory the conversation carries is a soft white dot at any depth, with no glow. */
   private quietNode(i: number, k: number): void {
      const summary = k === NodeKind.Summary;
      const f = this.focusMask[i];
      if (f) {
         const size = Math.max(this.baseSize[i], k === NodeKind.Fact ? 2.4 : 3.5);
         if (f === 1) this.nodes.style(i, size * 1.6 + 2, FIXED.recalled, 1, Own.Focus, summary);
         else
            this.nodes.style(
               i,
               size,
               this.kindColor(k),
               k === NodeKind.Fact ? 0.85 * this.focusFade : 0.85,
               Own.Focus,
               summary
            );
         return;
      }
      if (this.model.carried[i]) {
         const size = k === NodeKind.Fact ? 1.6 : this.baseSize[i];
         this.nodes.style(i, size, FIXED.recalled, CARRIED_ALPHA, Own.Intensity, summary);
         return;
      }
      /* A summary at rest is a small dim point; its square is for when it's lit, cited or
         carried. */
      this.nodes.style(
         i,
         summary ? SUMMARY_REST_SIZE : this.baseSize[i],
         this.kindColor(k),
         summary ? SUMMARY_REST_ALPHA : this.baseAlpha[i],
         summary ? Own.Intensity : Own.None
      );
   }

   /* A carried fact's line to its entity, and a carried relation, are faint white (no signal dot:
      that's for recall). */
   private quietLink(l: number, k: number): void {
      const g = this.graph;
      const m = this.model;
      if (this.focusLinkMask[l]) {
         const c = k === LinkKind.Tether ? this.shades.body : this.shades.relation;
         this.links.style(l, this.linkWidth[l] * 1.4 + 0.4, c, 0.7 * this.focusFade, Own.Focus);
         return;
      }
      if (
         g &&
         (k === LinkKind.Relation
            ? m.edgeCarried[l]
            : k === LinkKind.Tether && m.carried[g.linkA[l]]) // from its fact: an entity doesn't light all its lines
      ) {
         this.links.style(l, this.linkWidth[l], FIXED.recalled, CARRIED_LINK_ALPHA, Own.Intensity);
         return;
      }
      const c =
         k === LinkKind.Relation || k === LinkKind.Similar
            ? this.shades.relation
            : k === LinkKind.Conversation
              ? this.frameTeal
              : this.shades.body;
      /* Only a node's one resting conversation link shows at rest; the rest of its fan waits until
         it, or a target, is hot. */
      const hidden = k === LinkKind.Conversation && g !== null && !g.restLink[l];
      this.links.style(
         l,
         this.linkWidth[l],
         c,
         hidden ? 0 : this.linkAlpha[l],
         k === LinkKind.Conversation ? Own.Intensity : Own.None
      );
   }

   /* --- Inspecting: the inspect mode's gestures, in design px from the centre -------------------- */

   /* Inside the frame's circle (where a double-click enters the mode). */
   insideFrame(x: number, y: number): boolean {
      return Math.hypot(x, y) <= FRAME_R;
   }

   wheelAt(x: number, y: number, deltaY: number): void {
      const v = this.view;
      const at = v.focus >= 0 && this.graph ? [...this.project(v.focus, this.graphR)] : undefined;
      v.wheel(x, y, deltaY, at);
   }

   /* A drag's step: turns the graph, or (pan) moves the view. */
   dragBy(dx: number, dy: number, pan: boolean): void {
      if (pan) this.view.pan(dx, dy);
      else this.view.turn(dx, dy);
   }

   setDragging(on: boolean): void {
      this.view.drag = on;
   }

   resetView(): void {
      this.setFocus(-1);
      this.view.reset();
   }

   /* Focus node i (or, -1, let go): it glides to the centre, its links and neighbours come
      forward and the rest dims. */
   setFocus(i: number): void {
      const g = this.graph;
      const v = this.view;
      if (i < 0 || !g || i >= Math.min(g.count, MAX_NODES)) {
         v.clearFocus();
         this.focusId = null;
      } else {
         v.focusOn(i, [...this.project(i, this.graphR)]);
         this.focusId = g.ids[i];
      }
   }

   /* The focused memory's details for the panel, or with nothing focused where to start (null
      while a focus is being styled, or with no graph). */
   focusDetails(): FocusInfo | null {
      const v = this.view;
      if (v.focus !== this.styledFocus || !this.graph) return null;
      if (v.focus < 0) this.info ??= startInfo(this.graph); // built when the panel first asks
      return this.info;
   }

   /* What to label this frame, in design px: the focus, then its labelled neighbours. Shown once
      the focus has mostly come in. The array is reused frame to frame. */
   focusMarks(): readonly FocusMark[] {
      const g = this.graph;
      const v = this.view;
      const out = this.marks;
      if (!g || v.focus < 0 || v.focus !== this.styledFocus || v.focusAmt < 0.5) {
         out.length = 0;
         return out;
      }
      const all = this.focusLabelled;
      out.length = all.length;
      for (let j = 0; j < all.length; j++) {
         const p = this.project(all[j], this.graphR);
         const m = (out[j] ??= { label: "", itemId: "", x: 0, y: 0, focus: false });
         m.label = this.focusTexts[j];
         m.itemId = g.ids[all[j]];
         m.x = p[0];
         m.y = p[1];
         m.focus = j === 0;
      }
      return out;
   }

   /* Style the focus the view holds now, putting the last one back to quiet. */
   private applyFocus(g: MemoryGraph): void {
      const restyle = (): void => {
         for (const n of [this.styledFocus, ...this.focusNear])
            if (n >= 0) this.quietNode(n, g.kind[n]);
         if (this.styledFocus >= 0)
            for (const l of this.nodeLinks[this.styledFocus] ?? [])
               this.quietLink(l, g.linkKind[l]);
      };
      this.focusMask.fill(0);
      this.focusLinkMask.fill(0);
      restyle();
      const i = this.view.focus;
      this.styledFocus = i;
      this.focusNear = [];
      this.focusLabelled = [];
      this.info = null;
      if (i >= 0) {
         const links = this.nodeLinks[i] ?? new Int32Array(0);
         this.focusFade = Math.max(0.12, Math.min(1, Math.sqrt(60 / Math.max(1, links.length))));
         this.focusNear = neighboursOf(g, links, i).filter((n) => n < this.focusMask.length);
         this.focusLabelled = [i, ...labelled(g, this.focusNear)];
         this.focusTexts = this.focusLabelled.map((n) => focusLabel(g, n));
         for (const n of this.focusNear) this.focusMask[n] = 2;
         this.focusMask[i] = 1;
         for (const l of links) this.focusLinkMask[l] = 1;
         this.info = focusInfo(g, links, i);
         restyle();
      }
      this.focusVersion++;
   }

   /* The memory drawn nearest a point (design px, as drawn this frame) within reach: entities and
      summaries, facts too once zoomed in 3x (before that they're too dense to click); or -1. */
   pickAt(x: number, y: number): number {
      const g = this.graph;
      if (!g) return -1;
      const facts = this.view.zoom >= 3;
      const R = this.graphR;
      return nearestPoint(
         Math.min(g.count, MAX_NODES),
         (i) => (!facts && g.kind[i] === NodeKind.Fact ? null : this.project(i, R)),
         /* As drawn (a focus and its neighbours are bigger), a square to its corner. */
         (i) =>
            Math.max(
               9,
               this.nodes.size[i] *
                  (this.nodes.shape[i] ? Math.SQRT2 : 1) *
                  Math.sqrt(this.view.zoom) +
                  5
            ),
         x,
         y
      );
   }

   /* A point of the graph on screen (design px), through this frame's rotation and perspective. */
   private project(i: number, R: number): number[] {
      const e = this.rot.elements;
      const x = this.at[i * 3];
      const y = this.at[i * 3 + 1];
      const z = this.at[i * 3 + 2];
      const qx = e[0] * x + e[3] * y + e[6] * z;
      const qy = e[1] * x + e[4] * y + e[7] * z;
      const qz = e[2] * x + e[5] * y + e[8] * z;
      const s = 1 + qz * 0.14;
      this.scratchP[0] = qx * R * s + this.view.panX;
      this.scratchP[1] = qy * R * s + this.view.panY;
      this.scratchP[2] = qz;
      return this.scratchP;
   }

   private drawGraph(mt: number, breath: number, I: number, hue: number, light: number): void {
      const g = this.graph;
      const m = this.model;
      const v = this.view;
      const rx = v.rotX + this.wob.x;
      const ry = v.rotY + this.wob.y;
      this.mA.set(1, 0, 0, 0, Math.cos(rx), -Math.sin(rx), 0, Math.sin(rx), Math.cos(rx));
      this.mB.set(Math.cos(ry), 0, Math.sin(ry), 0, 1, 0, -Math.sin(ry), 0, Math.cos(ry));
      this.rot.multiplyMatrices(this.mB, this.mA);
      const R = GRAPH_RADIUS_PX * (0.97 + 0.03 * breath) * v.zoom;
      this.graphR = R;
      /* A locked focus moves the pan before it reaches the shaders (it reads `project` at once). */
      if (g && v.focus >= 0) v.lockStep(this.project(v.focus, R));
      this.orient(this.links.mat, R);
      this.orient(this.nodes.mat, R);
      this.links.setLight(I, hue);
      this.nodes.setLight(I, hue);
      /* A focus dims what's quiet and brings in its own links and neighbours (Own.Focus). */
      const dim = 1 - 0.82 * v.focusAmt;
      const focusA = v.focusAmt * light;
      this.links.mat.uniforms.uDim.value = dim;
      this.nodes.mat.uniforms.uDim.value = dim;
      this.links.mat.uniforms.uFocus.value = focusA;
      this.nodes.mat.uniforms.uFocus.value = focusA;
      /* Zoomed in, dots and lines grow, slower than the spacing so a cluster still comes apart. */
      this.nodes.mat.uniforms.uGrow.value = Math.sqrt(v.zoom);
      this.links.mat.uniforms.uGrow.value = Math.cbrt(v.zoom);
      if (!g) return;
      if (m.carriedVersion !== this.styledCarried) this.restyleQuiet();
      if (v.focus !== this.styledFocus) this.applyFocus(g);

      /* Last frame's hot nodes and their links go quiet again; this frame's are drawn hot. Only
         what changed is uploaded. */
      for (let j = 0; j < this.prevHotCount; j++) {
         const i = this.prevHot[j];
         this.quietNode(i, g.kind[i]);
      }
      for (let j = 0; j < this.hotLinkCount; j++) {
         const l = this.hotLinks[j];
         this.linkHot[l] = 0;
         this.quietLink(l, g.linkKind[l]);
      }
      this.hotLinkCount = 0;

      const n = Math.min(m.hotCount, this.prevHot.length);
      for (let j = 0; j < n; j++) {
         const i = m.hot[j];
         this.prevHot[j] = i;
         const k = g.kind[i];
         const lit = m.lit[i];
         const cite = m.cite[i];
         const heat = m.heat[i];
         const lift = Math.max(lit, heat, m.lift[i]);
         /* An entity also glows, less, from its recalled facts; the user's own entity is already
            the bright center. */
         const fromFacts = i === g.selfNode || k !== NodeKind.Entity ? 0 : m.lift[i] * 0.6;
         const glowAmt = Math.max(lit, cite, heat, fromFacts);
         const sp = this.project(i, R);
         const sx = sp[0];
         const sy = sp[1];
         let size: number;
         if (k === NodeKind.Fact) {
            /* DAWN recalls facts, not whole entities, so a recalled or cited fact carries the
               light itself: a larger dot and a soft glow of its own. */
            const born = m.born[i];
            size = 1.2 + glowAmt * 1.0 + (1 - born) * 3;
            const fc = mix(
               mix(this.cBody, this.cWhite, lit * 0.85, this.s1),
               this.cGold,
               cite,
               this.s1
            );
            this.nodes.style(
               i,
               size,
               fc,
               (0.4 + lift * 0.6) * Math.max(0.3, born) * light,
               Own.Full
            );
            if (glowAmt > 0.02) {
               const hc = cite > lit * 0.6 ? this.cGold : this.cWhite;
               this.glows.add(sx, sy, 13, specColor(hc, 0.7 * glowAmt * light, this.lin));
            }
         } else {
            size = this.baseSize[i] + 0.6 + lit * 1.6 + heat * 3;
            const ec = mix(
               mix(this.cEntity, this.cWhite, lift, this.s1),
               this.cGold,
               cite,
               this.s1
            );
            this.nodes.style(
               i,
               size,
               ec,
               (0.5 + glowAmt * 0.5) * light,
               Own.Full,
               k === NodeKind.Summary
            );
            if (glowAmt > 0.02) {
               const hc = cite > lit * 0.6 ? this.cGold : this.cWhite;
               this.glows.add(sx, sy, 16, specColor(hc, 0.5 * glowAmt * light, this.lin));
            }
         }
         /* Anything the reply cited wears a gold ring (a reply cites only a few). */
         if (cite > 0.3) {
            const rr = size + 4 + (1 - cite) * 6;
            this.ringArcs(
               this.flat,
               sx,
               sy,
               rr,
               1,
               specColor(this.cGold, cite * 0.9 * light, this.lin),
               24
            );
         }
         /* Its links light with it, except an entity raised only by its recalled facts (each
            fact lights its own line) and the user's own entity, whose thousands of lines would
            white out the center. */
         const ownLight =
            k !== NodeKind.Entity || (i !== g.selfNode && Math.max(lit, cite, heat) > 0.02);
         const touching = ownLight ? this.nodeLinks[i] : NO_LINKS;
         for (let t = 0; t < touching.length; t++) {
            const l = touching[t];
            this.hotLink(g, l, R, mt, light);
            /* A hot entity, or a hot entity-less fact a summary links to (a conversation without
               entities), brings out that summary's (or fact's) whole fan, not just the link to
               itself. Not every fact linking to a fact: those chain across the conversation. */
            if (
               g.linkKind[l] === LinkKind.Conversation &&
               g.linkB[l] === i &&
               (k === NodeKind.Entity || g.kind[g.linkA[l]] === NodeKind.Summary)
            ) {
               const fan = this.nodeLinks[g.linkA[l]];
               for (let f = 0; f < fan.length; f++) {
                  if (g.linkKind[fan[f]] === LinkKind.Conversation)
                     this.hotLink(g, fan[f], R, mt, light);
               }
            }
         }
      }
      this.prevHotCount = n;
      /* A relation lit or cited by itself (injected as a relation), even if neither end is hot. */
      for (let l = 0; l < m.edgeLit.length; l++) {
         if (m.edgeLit[l] > 0.04 || m.edgeCite[l] > 0.04) this.hotLink(g, l, R, mt, light);
      }
      this.nodes.commitState();
      this.links.commitStyle();
   }

   /* The graph's rotation and radius on one of its materials. */
   private orient(mat: THREE.ShaderMaterial, R: number): void {
      (mat.uniforms.uRot.value as THREE.Matrix3).copy(this.rot);
      mat.uniforms.uScale.value = R;
      (mat.uniforms.uOffset.value as THREE.Vector2).set(this.view.panX, this.view.panY);
   }

   /* One field grid at this frame's rotation, brightness and tint (hidden when it has faded out). */
   private shell(b: SegmentBatch, intensity: number, hue: number): void {
      (b.mat.uniforms.uRot.value as THREE.Matrix3).copy(this.fieldRot);
      b.setLight(intensity, hue);
      b.mesh.visible = intensity > 0.0005;
   }

   private hotLink(g: MemoryGraph, l: number, R: number, mt: number, light: number): void {
      if (l >= this.linkHot.length || this.linkHot[l]) return;
      const m = this.model;
      const a = g.linkA[l];
      const b = g.linkB[l];
      const k = g.linkKind[l];
      this.linkHot[l] = 1;
      this.hotLinks[this.hotLinkCount++] = l;
      if (k === LinkKind.Relation) {
         const on = Math.max(m.edgeLit[l], Math.min(m.lit[a], m.lit[b]));
         const cit = Math.max(m.edgeCite[l], Math.min(m.cite[a], m.cite[b]));
         if (on < 0.04 && cit < 0.04) return;
         const c = mix(mix(this.cRelation, this.cWhite, on, this.s1), this.cPeak, cit, this.s1);
         this.links.style(l, 1 + on * 0.6, c, (0.2 + on * 0.65) * light, Own.Full);
         /* A signal dot runs along it. */
         const f = (mt * 0.9 + l * 0.37) % 1;
         const pa = this.project(a, R);
         const ax = pa[0];
         const ay = pa[1];
         const pb = this.project(b, R);
         this.glows.add(
            ax + (pb[0] - ax) * f,
            ay + (pb[1] - ay) * f,
            1.6,
            specColor(cit > 0.3 ? this.cGold : this.cWhite, on * light, this.lin),
            true
         );
         return;
      }
      /* A tether, conversation or meaning link brightens with the hot node it touches. */
      const node = m.lit[a] + m.cite[a] + m.heat[a] >= m.lit[b] + m.cite[b] + m.heat[b] ? a : b;
      const lift = Math.max(m.lit[node], m.heat[node], m.lift[node]);
      const fc = mix(
         mix(this.cBody, this.cWhite, m.lit[node] * 0.85, this.s1),
         this.cGold,
         m.cite[node],
         this.s1
      );
      /* A recalled or cited fact's line to its entity is brighter: the fact itself was reached. */
      const reached = g.kind[node] === NodeKind.Fact ? Math.max(m.lit[node], m.cite[node]) : 0;
      const width = k === LinkKind.Tether ? 0.8 + reached * 0.4 : this.linkWidth[l];
      this.links.style(l, width, fc, (0.12 + lift * 0.4 + reached * 0.25) * light, Own.Full);
   }

   /* Learned memories flying in: from outside the field to where they dock, with a gold trail. */
   private drawLearning(light: number): void {
      const g = this.graph;
      const R = this.graphR; // where its node is drawn this frame
      for (const inc of this.model.incoming) {
         if (!inc.active) continue;
         const sx = Math.cos(inc.angle) * LEARN_START_RADIUS;
         const sy = Math.sin(inc.angle) * LEARN_START_RADIUS;
         let tx = 0;
         let ty = 0;
         if (g && inc.target >= 0) {
            const p = this.project(inc.target, R);
            tx = p[0];
            ty = p[1];
         }
         for (let k = 15; k >= 0; k--) {
            const t = Math.max(0, inc.t - k / 60 / 1.1);
            const e = 1 - Math.pow(1 - t, 3);
            const ff = (16 - k) / 16;
            this.glows.add(
               sx + (tx - sx) * e,
               sy + (ty - sy) * e,
               1 + (15 - k) * 0.12,
               specColor(this.cGold, ff * 0.6 * light, this.lin),
               true
            );
         }
      }
   }

   /* --- The force field --------------------------------------------------------------------- */

   private drawField(dt: number, mt: number, energy: number, light: number): void {
      const m = this.model;
      const p = m.p;
      const flicker = this.reduced ? 0 : Math.random();
      const Ib =
         (0.55 + 0.35 * energy * p.bar + 0.25 * m.flash + 0.15 * p.recall) *
         (1 - p.hue * 0.3 * flicker) *
         light;
      const R = FIELD_RADIUS;
      /* The design's gradient runs from 0.55 R to R, with its stops at 0, 0.75, 0.95 and 1. */
      this.rim.setStop(0, R * 0.55, specColor(this.cFieldB, 0, this.lin));
      this.rim.setStop(1, R * (0.55 + 0.45 * 0.75), specColor(this.cFieldB, 0.035 * Ib, this.lin));
      this.rim.setStop(2, R * (0.55 + 0.45 * 0.95), specColor(this.cField, 0.16 * Ib, this.lin));
      this.rim.setStop(3, R, specColor(this.cField, 0, this.lin));
      this.ringArcs(this.flat, 0, 0, R, 1, specColor(this.cField, 0.3 * Ib, this.lin));

      /* The grid: rebuilt when its density steps, the old one fading out. */
      const lat = Math.round(m.gridLatitudes);
      if (lat !== this.gridLatitudes) {
         this.swapGrids();
         this.buildGrid(lat);
         this.gridLatitudes = lat;
         this.gridFade = this.reduced ? 1 : 0;
      }
      this.gridFade = Math.min(1, this.gridFade + (this.reduced ? 1 : dt)); // about a second
      const bry = mt * 0.05;
      const brx = 0.35;
      this.mA.set(1, 0, 0, 0, Math.cos(brx), -Math.sin(brx), 0, Math.sin(brx), Math.cos(brx));
      this.mB.set(Math.cos(bry), 0, Math.sin(bry), 0, 1, 0, -Math.sin(bry), 0, Math.cos(bry));
      this.fieldRot.multiplyMatrices(this.mB, this.mA);
      this.shell(this.grid, Ib * this.gridFade, p.hue);
      this.shell(this.gridOld, Ib * (1 - this.gridFade), p.hue);

      /* Ripples where something touched the field. */
      for (const h of m.hits) {
         if (h.age >= 1 || h.age < 0) continue;
         const f = 1 - h.age;
         const c = h.k >= 1 ? FIXED.alertGlow : this.cWhite;
         const spread = 0.12 + h.age * 0.45;
         this.flat.add(
            0,
            0,
            h.angle - spread,
            h.angle + spread,
            R - 1,
            R + 1,
            specColor(c, f * 0.7 * h.k * light, this.lin)
         );
         const hx = Math.cos(h.angle) * R;
         const hy = Math.sin(h.angle) * R;
         for (let r = 0; r < 3; r++) {
            const rad = 8 + h.age * 90 - r * 14;
            if (rad <= 0) continue;
            const w = 1.4 - r * 0.3;
            this.ringArcs(
               this.ripples,
               hx,
               hy,
               rad,
               w,
               specColor(c, f * f * 0.5 * h.k * (1 - r * 0.3) * light, this.lin),
               24
            );
         }
      }
   }

   private swapGrids(): void {
      const old = this.gridOld;
      old.commit(0);
      /* Move the current grid's segments to the old batch. */
      const cur = this.grid;
      const n = cur.count;
      old.a.set(cur.a.subarray(0, n * 3));
      old.b.set(cur.b.subarray(0, n * 3));
      old.width.set(cur.width.subarray(0, n));
      old.color.set(cur.color.subarray(0, n * 4));
      old.dash.fill(0, 0, n);
      old.own.fill(0, 0, n);
      old.commit(n);
   }

   /* Latitudes from -72 to +72 degrees and meridians from -77 to +77, so they never bunch at the
      poles; meridians are 2.6 per latitude. Unit sphere; the shader scales it to the field. */
   private buildGrid(lat: number): void {
      const b = this.grid;
      const c = this.shades.field;
      let i = 0;
      const pt = [0, 0, 0, 0, 0, 0];
      for (let la = 0; la < lat; la++) {
         const ph = (-0.4 + (0.8 * la) / Math.max(1, lat - 1)) * Math.PI;
         const y = Math.sin(ph);
         const rr = Math.cos(ph);
         for (let lo = 0; lo < 64; lo++) {
            const t0 = (lo / 64) * TAU;
            const t1 = ((lo + 1) / 64) * TAU;
            pt[0] = Math.cos(t0) * rr;
            pt[1] = y;
            pt[2] = Math.sin(t0) * rr;
            pt[3] = Math.cos(t1) * rr;
            pt[4] = y;
            pt[5] = Math.sin(t1) * rr;
            if (i < b.capacity) b.set(i++, pt, 0, pt, 3, 0.8, c, 1);
         }
      }
      const mer = Math.round(lat * 2.6);
      for (let mr = 0; mr < mer; mr++) {
         const th = (mr / mer) * TAU;
         for (let mi = 0; mi < 24; mi++) {
            const l0 = (-0.43 + (0.86 * mi) / 24) * Math.PI;
            const l1 = (-0.43 + (0.86 * (mi + 1)) / 24) * Math.PI;
            pt[0] = Math.cos(l0) * Math.cos(th);
            pt[1] = Math.sin(l0);
            pt[2] = Math.cos(l0) * Math.sin(th);
            pt[3] = Math.cos(l1) * Math.cos(th);
            pt[4] = Math.sin(l1);
            pt[5] = Math.cos(l1) * Math.sin(th);
            if (i < b.capacity) b.set(i++, pt, 0, pt, 3, 0.8, c, 1);
         }
      }
      b.commit(i);
   }

   /* --- The gauge orbits -------------------------------------------------------------------- */

   private drawOrbits(dt: number, mt: number, light: number): void {
      const gauge = Math.max(this.model.p.gauge, this.strain);
      const wob = this.wob;
      const lines = this.orbitLines;
      let n = 0;
      const surgeDepth = Math.min(0.85, 1.4 * Math.max(0, gauge - 0.4) * this.hesitation);
      const surge = 1 + surgeDepth * Math.sin(mt * 5);
      for (let o = 0; o < ORBITS.length; o++) {
         const orbit = ORBITS[o];
         const c = o === 0 ? this.cBody : this.cRelation;
         const glow = o === 0 ? this.cEntity : this.cOrbit2Glow;
         if (!this.reduced)
            this.orbitAngle[o] += dt * orbitSpeed(orbit, gauge) * (o === 1 ? surge : 1);
         /* The faint full track. */
         let prev = orbitPoint(orbit, 0, wob, undefined, this.orbitP);
         let px = prev[0];
         let py = prev[1];
         for (let s = 1; s <= 120; s++) {
            const cur = orbitPoint(orbit, (s / 120) * TAU, wob, undefined, this.orbitQ);
            const z = cur[2] / orbit.radius;
            if (n < lines.capacity) {
               setFlat(
                  lines,
                  n++,
                  px,
                  py,
                  cur[0],
                  cur[1],
                  1,
                  c,
                  (0.05 + (0.1 * (z + 1)) / 2) * light
               );
            }
            px = cur[0];
            py = cur[1];
         }
         /* The comet's trail and head. */
         const head = this.orbitAngle[o];
         const dir = orbit.spin >= 0 ? -1 : 1;
         prev = orbitPoint(orbit, head, wob, undefined, this.orbitP);
         px = prev[0];
         py = prev[1];
         const hx = px;
         const hy = py;
         for (let j = 1; j <= 44; j++) {
            const ff = 1 - j / 44;
            const cur = orbitPoint(orbit, head + dir * j * 0.032, wob, undefined, this.orbitQ);
            const z = cur[2] / orbit.radius;
            const a =
               Math.pow(ff, 1.5) * (0.35 + 0.55 * gauge) * (0.6 + (0.4 * (z + 1)) / 2) * light;
            if (n < lines.capacity)
               setFlat(
                  lines,
                  n++,
                  px,
                  py,
                  cur[0],
                  cur[1],
                  0.6 + 2.6 * ff,
                  mix(c, glow, ff, this.s1),
                  a
               );
            px = cur[0];
            py = cur[1];
         }
         this.glows.add(hx, hy, 16, specColor(glow, 0.9 * light, this.lin));
         this.glows.add(hx, hy, 3, specColor(glow, light, this.lin), true);
      }
      lines.commit(n);
   }
}

/* A segment on the flat plane (z 0), drawn with its own alpha. */
function setFlat(
   b: SegmentBatch,
   i: number,
   x0: number,
   y0: number,
   x1: number,
   y1: number,
   width: number,
   c: Rgb,
   alpha: number
): void {
   const p = FLAT;
   p[0] = x0;
   p[1] = y0;
   p[2] = 0;
   p[3] = x1;
   p[4] = y1;
   p[5] = 0;
   b.set(i, p, 0, p, 3, width, c, alpha, false, Own.Full);
}
const FLAT = [0, 0, 0, 0, 0, 0];
const NO_LINKS = new Int32Array(0);

function clamp01(v: number): number {
   return v <= 0 ? 0 : v >= 1 ? 1 : v;
}
