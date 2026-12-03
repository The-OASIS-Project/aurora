// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { MemoryReactor } from "./memory-reactor.ts";
import { LinkKind, MemoryGraph, NodeKind } from "./memory-graph.ts";
import { scaledShape, standInGraphData } from "./graph-standin.ts";
import { RELAX, relax } from "./memory-layout.ts";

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
