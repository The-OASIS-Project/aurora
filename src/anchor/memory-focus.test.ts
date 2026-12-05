import { describe, expect, it } from "vitest";
import { LinkKind, MemoryGraph, NodeKind } from "./memory-graph.ts";
import { scaledShape, standInGraphData } from "./graph-standin.ts";
import { focusInfo, labelled, neighboursOf, startInfo } from "./memory-focus.ts";

/* Every link touching node i (what the reactor keeps per node). */
const linksOf = (g: MemoryGraph, i: number): number[] => {
   const out: number[] = [];
   for (let l = 0; l < g.linkA.length; l++) if (g.linkA[l] === i || g.linkB[l] === i) out.push(l);
   return out;
};

describe("a focused memory", () => {
   const g = new MemoryGraph(standInGraphData(scaledShape(80)));

   it("lists an entity's facts, related entities and summaries from its own links", () => {
      let e = -1;
      for (let i = 0; i < g.entityCount; i++)
         if (i !== g.selfNode && linksOf(g, i).some((l) => g.linkKind[l] === LinkKind.Relation)) {
            e = i;
            break;
         }
      expect(e).toBeGreaterThanOrEqual(0);
      const links = linksOf(g, e);
      const info = focusInfo(g, links, e);
      expect(info.heading).toBe("ENTITY");
      const facts = links.filter(
         (l) => g.linkKind[l] === LinkKind.Tether && g.linkB[l] === e
      ).length;
      expect(info.stats.startsWith(`${facts} fact`)).toBe(true);
      const related = info.sections.find((s) => s.title === "Related");
      expect(related?.entries.length).toBeGreaterThan(0);
      for (const r of related?.entries ?? []) expect(g.kind[r.node]).toBe(NodeKind.Entity);
   });

   it("lists every link a summary has, whichever end it is", () => {
      let checked = 0;
      for (let i = 0; i < g.count; i++) {
         if (g.kind[i] !== NodeKind.Summary) continue;
         const links = linksOf(g, i);
         const others = new Set(
            links
               .filter((l) => g.linkKind[l] !== LinkKind.Tether)
               .map((l) => (g.linkA[l] === i ? g.linkB[l] : g.linkA[l]))
         );
         const about = focusInfo(g, links, i).sections.find((s) => s.title === "About");
         expect((about?.entries.length ?? 0) + (about?.more ?? 0)).toBe(others.size);
         checked++;
      }
      expect(checked).toBeGreaterThan(0);
   });

   it("offers where to start with nothing focused: You, then the most-connected entities", () => {
      const start = startInfo(g).sections[0].entries;
      expect(start[0].label).toBe("You");
      expect(start.length).toBeLessThanOrEqual(9);
      for (const e of start) expect(g.kind[e.node]).toBe(NodeKind.Entity);
      const linksOf1 = (n: number): number => linksOf(g, n).length;
      const rest = start.slice(1).map((e) => linksOf1(e.node));
      expect(rest).toEqual([...rest].sort((a, b) => b - a)); // the most links first
   });

   it("names a fact's entity first", () => {
      const f = g.entityCount; // facts follow the entities
      expect(g.kind[f]).toBe(NodeKind.Fact);
      const info = focusInfo(g, linksOf(g, f), f);
      expect(info.heading).toBe("FACT");
      if (g.entityOf[f] >= 0) expect(info.sections[0].entries[0].node).toBe(g.entityOf[f]);
   });

   it("labels at most 14 neighbours, entities before summaries, and never facts", () => {
      const self = g.selfNode >= 0 ? g.selfNode : 0;
      const near = neighboursOf(g, linksOf(g, self), self);
      expect(near).not.toContain(self);
      const lab = labelled(g, near);
      expect(lab.length).toBeLessThanOrEqual(14);
      for (const n of lab) expect(g.kind[n]).not.toBe(NodeKind.Fact);
      const firstSummary = lab.findIndex((n) => g.kind[n] === NodeKind.Summary);
      if (firstSummary >= 0)
         for (const n of lab.slice(firstSummary)) expect(g.kind[n]).toBe(NodeKind.Summary);
   });
});
