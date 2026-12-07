// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { MemoryReactor } from "./memory-reactor.ts";
import { LinkKind, MemoryGraph, NodeKind } from "./memory-graph.ts";
import { scaledShape, standInGraphData } from "./graph-standin.ts";
import { RELAX, relax } from "./memory-layout.ts";
import { clientToDesign } from "./inspect-view.ts";

/* What the memory core draws for the graph's conversation links (no GPU: the batches' own arrays
   are what would be uploaded). */

type Inside = {
   links: { color: Float32Array; own: Float32Array };
   model: { ring: { label: string[] } };
};

function core(): { r: MemoryReactor; g: MemoryGraph; inside: Inside } {
   const r = new MemoryReactor(true);
   const g = new MemoryGraph(standInGraphData(scaledShape(80)));
   r.setGraph(g);
   return { r, g, inside: r as unknown as Inside };
}

function frames(r: MemoryReactor, n = 5): void {
   for (let i = 0; i < n; i++) {
      r.frame({
         dt: 1 / 60,
         motion: 0,
         mt: 0,
         bootGain: 1,
         lightGain: 1,
         dimCur: 1,
         parallax: new THREE.Vector2()
      });
   }
}

const alpha = (inside: Inside, l: number): number => inside.links.color[l * 4 + 3];

describe("conversation links", () => {
   it("at rest show only each node's one resting link", () => {
      const { r, g, inside } = core();
      frames(r);
      for (let l = 0; l < g.linkA.length; l++) {
         if (g.linkKind[l] !== LinkKind.Conversation) continue;
         expect(alpha(inside, l) > 0, `link ${l}`).toBe(g.restLink[l] === 1);
      }
   });

   it("rest on the lines the settled layout picks, once it arrives", () => {
      const { r, g, inside } = core();
      frames(r);
      g.setEntityPositions(relax(g.relaxInput(), RELAX));
      r.relaid();
      frames(r, 60); // past the glide
      for (let l = 0; l < g.linkA.length; l++) {
         if (g.linkKind[l] !== LinkKind.Conversation) continue;
         expect(alpha(inside, l) > 0, `link ${l}`).toBe(g.restLink[l] === 1);
      }
   });

   it("glide to the settled layout over 0.6 s, the lines' ends moving with their nodes", () => {
      const r = new MemoryReactor(false);
      const g = new MemoryGraph(standInGraphData(scaledShape(80)));
      r.setGraph(g);
      const drawn = r as unknown as {
         nodes: { pos: Float32Array };
         links: { a: Float32Array; b: Float32Array; count: number };
      };
      const before = g.pos.slice();
      g.setEntityPositions(relax(g.relaxInput(), RELAX));
      const after = g.pos.slice();
      const moved = [...Array(g.entityCount).keys()].find(
         (i) => i !== g.selfNode && Math.abs(after[i * 3] - before[i * 3]) > 0.01
      )!;
      /* Each line's ends sit on its two nodes, wherever they are drawn. */
      const endsOnNodes = (): void => {
         for (let l = 0; l < drawn.links.count; l++) {
            for (let c = 0; c < 3; c++) {
               expect(drawn.links.a[l * 3 + c]).toBe(drawn.nodes.pos[g.linkA[l] * 3 + c]);
               expect(drawn.links.b[l * 3 + c]).toBe(drawn.nodes.pos[g.linkB[l] * 3 + c]);
            }
         }
      };
      r.relaid();
      frames(r, 18); // 0.3 s: on the way
      const x = drawn.nodes.pos[moved * 3];
      expect(Math.abs(x - before[moved * 3])).toBeGreaterThan(1e-4);
      expect(Math.abs(x - after[moved * 3])).toBeGreaterThan(1e-4);
      expect(Math.min(before[moved * 3], after[moved * 3])).toBeLessThan(x);
      expect(Math.max(before[moved * 3], after[moved * 3])).toBeGreaterThan(x);
      endsOnNodes();
      frames(r, 30); // past 0.6 s: there
      for (let i = 0; i < g.count; i++) expect(drawn.nodes.pos[i * 3]).toBe(after[i * 3]);
      endsOnNodes();
   });

   it("show a recalled summary's whole fan", () => {
      const { r, g, inside } = core();
      let summary = -1;
      for (let i = 0; i < g.count && summary < 0; i++) {
         if (g.kind[i] !== NodeKind.Summary) continue;
         let fan = 0;
         for (let l = 0; l < g.linkA.length; l++)
            if (g.linkKind[l] === LinkKind.Conversation && g.linkA[l] === i) fan++;
         if (fan > 1) summary = i;
      }
      expect(summary).toBeGreaterThanOrEqual(0);
      r.setState("thinking");
      r.setRecall([{ itemId: g.ids[summary], score: 1 }]);
      frames(r);
      for (let l = 0; l < g.linkA.length; l++) {
         if (g.linkKind[l] !== LinkKind.Conversation || g.linkA[l] !== summary) continue;
         expect(alpha(inside, l), `fan link ${l}`).toBeGreaterThan(0);
         expect(inside.links.own[l]).toBe(1); // drawn hot
      }
   });

   it("show the whole fan of each summary linked to a recalled entity", () => {
      const { r, g, inside } = core();
      let entity = -1;
      let summary = -1;
      for (let l = 0; l < g.linkA.length && entity < 0; l++) {
         const a = g.linkA[l];
         if (g.linkKind[l] !== LinkKind.Conversation || g.kind[a] !== NodeKind.Summary) continue;
         const b = g.linkB[l];
         if (b === g.selfNode || g.kind[b] !== NodeKind.Entity) continue;
         let fan = 0;
         for (let x = 0; x < g.linkA.length; x++)
            if (g.linkKind[x] === LinkKind.Conversation && g.linkA[x] === a) fan++;
         if (fan > 1) {
            entity = b;
            summary = a;
         }
      }
      expect(entity).toBeGreaterThanOrEqual(0);
      r.setState("thinking");
      r.setRecall([{ itemId: g.ids[entity], score: 1 }]);
      frames(r);
      for (let l = 0; l < g.linkA.length; l++) {
         if (g.linkKind[l] !== LinkKind.Conversation || g.linkA[l] !== summary) continue;
         expect(alpha(inside, l), `fan link ${l}`).toBeGreaterThan(0);
      }
   });

   it("show a summary's whole fan when one of its entity-less facts is recalled", () => {
      const r = new MemoryReactor(true);
      const g = new MemoryGraph({
         entities: [{ id: "entity:1", self: true, factCount: 0, factIds: [] }],
         facts: [
            { id: "fact:1", conversationId: 9 },
            { id: "fact:2", conversationId: 9 },
            { id: "fact:3", conversationId: 9 }
         ],
         relations: [],
         summaries: [{ id: "summary:1", conversationId: 9 }],
         similar: []
      });
      r.setGraph(g);
      const inside = r as unknown as Inside;
      const summary = g.nodeOf("summary:1");
      const fan: number[] = [];
      for (let l = 0; l < g.linkA.length; l++)
         if (g.linkKind[l] === LinkKind.Conversation && g.linkA[l] === summary) fan.push(l);
      expect(fan.length).toBe(3);
      r.setState("thinking");
      r.setRecall([{ itemId: g.ids[g.linkB[fan[0]]], score: 1 }]);
      frames(r);
      for (const l of fan) expect(alpha(inside, l), `fan link ${l}`).toBeGreaterThan(0);
   });

   it("aren't fanned out for the user's own entity", () => {
      const { r, g, inside } = core();
      r.setState("thinking");
      r.setRecall([{ itemId: g.ids[g.selfNode], score: 1 }]);
      frames(r);
      let shown = 0;
      let rest = 0;
      for (let l = 0; l < g.linkA.length; l++) {
         if (g.linkKind[l] !== LinkKind.Conversation) continue;
         if (g.restLink[l]) rest++;
         else if (alpha(inside, l) > 0) shown++;
      }
      expect(rest).toBeGreaterThan(0);
      expect(shown).toBe(0);
   });
});

describe("the ID ring", () => {
   it("has labels before any recall when the graph has memories", () => {
      const { inside } = core();
      expect(inside.model.ring.label.filter(Boolean).length).toBeGreaterThan(0);
   });
});

describe("inspecting the graph", () => {
   type Mat = { uniforms: Record<string, { value: unknown }> };
   type Seen = {
      links: { mat: Mat };
      nodes: { mat: Mat };
      project(i: number, R: number): number[];
      graphR: number;
   };
   const uniform = (r: MemoryReactor, name: string): unknown =>
      (r as unknown as Seen).links.mat.uniforms[name].value;

   it("at rest, draws as before: no zoom, no pan, nothing dimmed", () => {
      const { r } = core();
      frames(r);
      expect(uniform(r, "uDim")).toBe(1);
      expect(uniform(r, "uFocus")).toBe(0);
      expect(uniform(r, "uGrow")).toBe(1);
      expect((uniform(r, "uOffset") as THREE.Vector2).length()).toBe(0);
   });

   it("zooms and pans the graph in its shaders", () => {
      const { r } = core();
      frames(r);
      const before = uniform(r, "uScale") as number;
      r.view.wheel(0, 0, -400);
      r.view.pan(20, -10);
      frames(r, 120);
      expect(before).toBeGreaterThan(0);
      /* Inspecting holds the breathing at its smallest (0.97 of the radius), times the zoom. */
      expect((uniform(r, "uScale") as number) / r.view.zoom).toBeCloseTo(150 * 0.97, 1);
      /* Dots and lines grow too, slower than the spacing. */
      const grow = (b: "nodes" | "links"): number =>
         (r as unknown as Seen)[b].mat.uniforms.uGrow.value as number;
      expect(grow("nodes")).toBeCloseTo(Math.sqrt(r.view.zoom), 5);
      expect(grow("links")).toBeCloseTo(Math.cbrt(r.view.zoom), 5);
      const o = uniform(r, "uOffset") as THREE.Vector2;
      expect(o.x).toBeCloseTo(r.view.panX, 5);
      expect(o.y).toBeCloseTo(r.view.panY, 5);
   });

   it("picks the memory drawn where the click lands, at any zoom and pan", () => {
      const { r, g } = core();
      const seen = r as unknown as Seen;
      for (const [wheel, dx, dy] of [
         [0, 0, 0],
         [-500, 30, -40]
      ]) {
         r.view.wheel(0, 0, wheel);
         r.view.pan(dx, dy);
         frames(r, 120);
         /* An entity far enough from every other one that the click can't be ambiguous. */
         let lone = -1;
         let room = 0;
         for (let i = 0; i < g.entityCount; i++) {
            if (i === g.selfNode) continue;
            const p = [...seen.project(i, seen.graphR)];
            let nearest = Infinity;
            for (let j = 0; j < g.count; j++) {
               if (j === i || g.kind[j] === NodeKind.Fact) continue;
               const q = seen.project(j, seen.graphR);
               nearest = Math.min(nearest, Math.hypot(q[0] - p[0], q[1] - p[1]));
            }
            if (nearest > room) {
               room = nearest;
               lone = i;
            }
         }
         const p = [...seen.project(lone, seen.graphR)];
         expect(r.pickAt(p[0] + 2, p[1] - 2)).toBe(lone);
         expect(r.pickAt(p[0] + 200, p[1] + 200)).not.toBe(lone);
      }
   });

   it("draws design y downward on screen, as a pointer's client y runs", () => {
      const { r } = core();
      frames(r);
      expect(r.root.scale.y).toBeLessThan(0); // Three's y up, flipped: design y points down
      expect(clientToDesign(500, 700, 1000, 800, 2)).toEqual([0, 150]); // below the centre: +y
      expect(clientToDesign(300, 100, 1000, 800, 2)).toEqual([-100, -150]);
   });
});

describe("focusing a memory", () => {
   type Styled = { nodes: { own: Float32Array }; links: { own: Float32Array } };

   it("brings its links forward, keeps it through a re-read, and lets go when it's gone", () => {
      const { r, g } = core();
      frames(r);
      const e = g.selfNode >= 0 ? g.selfNode : 0;
      r.setFocus(e);
      frames(r, 60);
      const seen = r as unknown as Styled;
      expect(seen.nodes.own[e]).toBe(3); // Own.Focus
      expect(r.focusDetails()?.heading).toContain("ENTITY");
      expect(r.focusMarks()[0]).toMatchObject({ focus: true, itemId: g.ids[e] });
      /* The same graph read again: still focused, on the same memory. */
      const id = g.ids[e];
      const again = new MemoryGraph(standInGraphData(scaledShape(80)));
      r.setGraph(again);
      frames(r);
      expect(again.ids[r.view.focus]).toBe(id);
      /* A graph without it: the focus lets go and nothing stays styled for it. */
      const small = new MemoryGraph(standInGraphData(scaledShape(20)));
      r.setGraph(small);
      frames(r);
      if (r.view.focus >= 0) expect(again.ids[r.view.focus]).toBe(id);
      else expect(r.focusDetails()?.heading).toBe("MEMORY"); // nothing focused: where to start
      r.resetView();
      frames(r);
      expect(r.view.focus).toBe(-1);
      expect(Array.from(seen.nodes.own.subarray(0, small.count)).includes(3)).toBe(false); // drawn ones
   });
});
