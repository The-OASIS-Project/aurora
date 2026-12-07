/* What a focused memory brings forward, while inspecting the memory core: its links, its
   neighbours, which of them are labelled, and what the detail panel lists. Plain functions over the
   graph (no Three, no DOM); the reactor styles and draws from them, the inspect panel shows the
   info. Ids only: names and text come from DAWN separately. */

import { LinkKind, NodeKind, type MemoryGraph } from "./memory-graph.ts";
import { ringLabel } from "./id-ring.ts";

/* One entry in a panel list: a memory to focus next. */
export interface FocusEntry {
   label: string;
   node: number;
   itemId: string;
   /* Related entries: the relation linking it to the focus (the lowest id, so it's stable). */
   relationId?: string;
}

export interface FocusSection {
   title: string;
   entries: FocusEntry[];
   more: number; // listed beyond the cap
}

/* A label to draw while a memory is focused: where, in the units of whoever filled it. */
export interface FocusMark {
   label: string;
   itemId: string; // the memory it labels
   x: number;
   y: number;
   focus: boolean;
}

export interface FocusInfo {
   kind: "entity" | "fact" | "summary" | "start";
   itemId: string; // the focused memory ("" with nothing focused)
   idLabel: string; // its id as the ring shows it ("" with nothing focused)
   heading: string; // ENTITY, ENTITY · YOU, SUMMARY, FACT
   title: string; // its id, as the ring shows it
   stats: string;
   sections: FocusSection[];
}

const LABELS_MAX = 14;

/* An item id's number ("relation:77" -> 77). */
const idNum = (id: string): number => Number(id.slice(id.indexOf(":") + 1));

/* A memory as the panel and labels name it: You, an entity's name, or its id. */
export function focusLabel(g: MemoryGraph, n: number): string {
   return n === g.selfNode ? "You" : (g.names[n] ?? ringLabel(g.ids[n]));
}

/* Its neighbours: the other end of every link it has (once each). */
export function neighboursOf(g: MemoryGraph, links: ArrayLike<number>, i: number): number[] {
   const seen = new Set<number>();
   for (let t = 0; t < links.length; t++) {
      const l = links[t];
      const other = g.linkA[l] === i ? g.linkB[l] : g.linkA[l];
      if (other !== i) seen.add(other);
   }
   return [...seen];
}

/* The neighbours to label: entities and summaries, the heaviest entities first (then by id), at
   most LABELS_MAX. */
export function labelled(g: MemoryGraph, neighbours: readonly number[]): number[] {
   const num = (n: number): number => Number(g.ids[n].slice(g.ids[n].indexOf(":") + 1));
   return neighbours
      .filter((n) => g.kind[n] !== NodeKind.Fact)
      .sort(
         (a, b) =>
            Number(g.kind[a] === NodeKind.Summary) - Number(g.kind[b] === NodeKind.Summary) ||
            g.weight[b] - g.weight[a] ||
            num(a) - num(b)
      )
      .slice(0, LABELS_MAX);
}

/* The panel with nothing focused: the whole memory, and where to start (You, then the
   most-connected entities): a way in that needs no pointer. */
export function startInfo(g: MemoryGraph): FocusInfo {
   const count = (k: number): number => {
      let n = 0;
      for (let i = 0; i < g.count; i++) if (g.kind[i] === k) n++;
      return n;
   };
   /* By links, not weight: weight is capped, so a big memory's hubs would tie. */
   const links = new Uint32Array(g.entityCount);
   for (let l = 0; l < g.linkA.length; l++) {
      if (g.linkA[l] < g.entityCount) links[g.linkA[l]]++;
      if (g.linkB[l] < g.entityCount) links[g.linkB[l]]++;
   }
   const heaviest: number[] = [];
   for (let i = 0; i < g.entityCount; i++) if (i !== g.selfNode) heaviest.push(i);
   heaviest.sort((a, b) => links[b] - links[a]);
   const start = [...(g.selfNode >= 0 ? [g.selfNode] : []), ...heaviest.slice(0, 8)];
   return {
      kind: "start",
      itemId: "",
      idLabel: "",
      heading: "MEMORY",
      title: "Explore",
      stats: `${count(NodeKind.Entity)} entities · ${count(NodeKind.Fact)} facts · ${count(NodeKind.Summary)} summaries`,
      sections: start.length
         ? [
              {
                 title: "Start from",
                 entries: start.map((n) => ({
                    label: focusLabel(g, n),
                    node: n,
                    itemId: g.ids[n]
                 })),
                 more: 0
              }
           ]
         : []
   };
}

/* What the detail panel shows for node i (its links: `links`, the reactor's per-node list). */
export function focusInfo(g: MemoryGraph, links: ArrayLike<number>, i: number): FocusInfo {
   const num = (n: number): number => Number(g.ids[n].slice(g.ids[n].indexOf(":") + 1));
   const entry = (n: number): FocusEntry => ({
      label: focusLabel(g, n),
      node: n,
      itemId: g.ids[n]
   });
   const base = { itemId: g.ids[i], idLabel: ringLabel(g.ids[i]) };
   const section = (title: string, nodes: number[], cap: number): FocusSection => ({
      title,
      entries: nodes.slice(0, cap).map(entry),
      more: Math.max(0, nodes.length - cap)
   });
   const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
   const conv = g.conversationOf(i);
   const all = Array.from(links);

   if (g.kind[i] === NodeKind.Entity) {
      const facts: number[] = [];
      const related = new Map<number, number>(); // other entity -> relations with it
      const firstRelation = new Map<number, string>(); // other entity -> its lowest relation id
      const summaries: number[] = [];
      for (const l of all) {
         const a = g.linkA[l];
         const b = g.linkB[l];
         const k = g.linkKind[l];
         if (k === LinkKind.Tether && b === i) facts.push(a);
         else if (k === LinkKind.Relation) {
            const other = a === i ? b : a;
            related.set(other, (related.get(other) ?? 0) + 1);
            const id = g.linkId[l];
            const was = firstRelation.get(other);
            if (id && (was === undefined || idNum(id) < idNum(was))) firstRelation.set(other, id);
         } else if (k === LinkKind.Conversation && b === i && g.kind[a] === NodeKind.Summary)
            summaries.push(a);
      }
      const byRelations = [...related.keys()].sort(
         (a, b) =>
            (related.get(b) ?? 0) - (related.get(a) ?? 0) ||
            g.weight[b] - g.weight[a] ||
            num(a) - num(b)
      );
      const relatedEntries = byRelations.slice(0, 9).map((n) => {
         const rel = firstRelation.get(n);
         return rel ? { ...entry(n), relationId: rel } : entry(n);
      });
      return {
         kind: "entity",
         ...base,
         heading: i === g.selfNode ? "ENTITY · YOU" : "ENTITY",
         /* Named: the name ("You" for the user's own); unnamed (an older DAWN): the id, as ever. */
         title: g.names[i] ? focusLabel(g, i) : ringLabel(g.ids[i]),
         stats: [
            plural(facts.length, "fact", "facts"),
            plural(related.size, "related entity", "related entities"),
            plural(summaries.length, "summary", "summaries")
         ].join(" · "),
         sections: [
            {
               title: "Related",
               entries: relatedEntries,
               more: Math.max(0, byRelations.length - 9)
            },
            section(
               "Summaries",
               summaries.sort((a, b) => num(b) - num(a)),
               4
            ),
            section(
               "Newest facts",
               facts.sort((a, b) => num(b) - num(a)),
               8
            )
         ].filter((s) => s.entries.length > 0)
      };
   }

   /* What its conversation (or meaning) links it to, from either end. */
   const targets = [
      ...new Set(
         all
            .filter((l) => g.linkKind[l] !== LinkKind.Tether)
            .map((l) => (g.linkA[l] === i ? g.linkB[l] : g.linkA[l]))
      )
   ];
   if (g.kind[i] === NodeKind.Summary) {
      return {
         kind: "summary",
         ...base,
         heading: "SUMMARY",
         title: ringLabel(g.ids[i]),
         stats: conv ? `Summary of conversation ${conv}` : "Summary of an untracked conversation",
         sections: [section("About", targets, 9)].filter((s) => s.entries.length > 0)
      };
   }
   const entity = g.entityOf[i];
   const linked = entity >= 0 ? [entity, ...targets.filter((t) => t !== entity)] : targets;
   return {
      kind: "fact",
      ...base,
      heading: "FACT",
      title: ringLabel(g.ids[i]),
      stats:
         entity >= 0
            ? `About ${focusLabel(g, entity)}${conv ? ` · conversation ${conv}` : ""}`
            : "No entity (stored by remember)",
      sections: [section("Linked", linked, 9)].filter((s) => s.entries.length > 0)
   };
}
