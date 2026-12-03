/* A generated memory graph shaped like a real DAWN store, for tests and development only (the
   reactor draws DAWN's own graph from get_memory_graph). A real store is hub-shaped: the user's
   own entity holds most of the facts, most other entities hold none or a few, the facts the
   `remember` tool stores have no entity, and some memories predate conversation tracking. Real
   memories cluster (work, family, a project), so each entity other than the user's belongs to a
   topic, and most relations and conversations stay inside one: random links would look like a
   tangle no layout could organize.
   The defaults follow one real store's counts. Like DAWN, it adds a meaning link only for a node
   nothing else links.

   Never imported statically outside tests (lint enforces it): development reaches it with a
   dynamic import() behind import.meta.env.DEV, so a production build never contains it. */

import { MemoryGraph, hashRandom, type MemoryGraphData } from "./memory-graph.ts";

export interface StandInShape {
   entities: number;
   selfFacts: number;
   otherFacts: number;
   factlessShare: number; // of the non-self entities
   orphanFacts: number; // facts with no entity
   relations: number; // entity to entity
   summaries: number;
   conversations: number;
   untrackedShare: number; // memories with no conversation
   seed: string;
}

export const REAL_SHAPE: StandInShape = {
   entities: 775,
   selfFacts: 3709,
   otherFacts: 2098,
   factlessShare: 0.6,
   orphanFacts: 268,
   relations: 1215,
   summaries: 433,
   conversations: 1220,
   untrackedShare: 0.22,
   seed: "aurora"
};

/* The same store at another size (entities, with everything else scaled to match). */
export function scaledShape(entities: number, seed = "aurora"): StandInShape {
   const k = entities / REAL_SHAPE.entities;
   const r = (v: number): number => Math.max(1, Math.round(v * k));
   return {
      ...REAL_SHAPE,
      entities,
      selfFacts: r(REAL_SHAPE.selfFacts),
      otherFacts: r(REAL_SHAPE.otherFacts),
      orphanFacts: r(REAL_SHAPE.orphanFacts),
      relations: r(REAL_SHAPE.relations),
      summaries: r(REAL_SHAPE.summaries),
      conversations: r(REAL_SHAPE.conversations),
      seed
   };
}

export function standInGraphData(shape: StandInShape = REAL_SHAPE): MemoryGraphData {
   const rnd = hashRandom(shape.seed);
   let factId = 1000;
   /* Topics, and each topic's own conversations (-1: any topic). */
   const topics = Math.max(4, Math.round(shape.entities / 30));
   const topicOf = (i: number): number =>
      i === 0 ? -1 : Math.floor(hashRandom(`topic:${i}`)() * topics);
   const perTopic = Math.max(1, Math.floor(shape.conversations / topics));
   const conv = (topic: number): number | undefined => {
      if (rnd() < shape.untrackedShare) return undefined;
      const t = topic < 0 ? Math.floor(rnd() * topics) : topic;
      return 1 + t * perTopic + Math.floor(rnd() * perTopic);
   };
   const members: number[][] = Array.from({ length: topics }, () => []);
   for (let i = 1; i < shape.entities; i++) members[topicOf(i)].push(i);

   const facts: { id: string; conversationId?: number }[] = [];
   const newFact = (topic: number): string => {
      const id = `fact:${factId++}`;
      facts.push({ id, conversationId: conv(topic) });
      return id;
   };
   const entities: { id: string; self?: boolean; factCount: number; factIds: string[] }[] = [];
   const selfIds: string[] = [];
   for (let i = 0; i < shape.selfFacts; i++) selfIds.push(newFact(-1));
   entities.push({ id: "entity:1", self: true, factCount: shape.selfFacts, factIds: selfIds });

   /* Other entities: a share hold nothing; the rest share the facts on a long tail. */
   const holders: number[] = [];
   for (let i = 1; i < shape.entities; i++) {
      entities.push({ id: `entity:${i + 1}`, factCount: 0, factIds: [] });
      if (rnd() >= shape.factlessShare) holders.push(i);
   }
   if (holders.length) {
      for (let f = 0; f < shape.otherFacts; f++) {
         const pick = holders[Math.floor(Math.pow(rnd(), 2.2) * holders.length)];
         entities[pick].factIds.push(newFact(topicOf(pick)));
         entities[pick].factCount++;
      }
   }
   /* Entity-less facts (the `remember` tool's) come with no conversation more often. */
   for (let i = 0; i < shape.orphanFacts; i++) newFact(-1);
   const orphanStart = facts.length - shape.orphanFacts;

   const relations: {
      id: string;
      a: string;
      b: string;
      factId?: string;
      conversationId?: number;
   }[] = [];
   for (let i = 0; i < shape.relations; i++) {
      /* Most relations involve the user; most others stay inside the topic. */
      const a = rnd() < 0.55 ? 0 : 1 + Math.floor(rnd() * (shape.entities - 1));
      const mates = a === 0 ? [] : members[topicOf(a)];
      const b =
         mates.length > 1 && rnd() < 0.85
            ? mates[Math.floor(rnd() * mates.length)]
            : 1 + Math.floor(rnd() * (shape.entities - 1));
      if (a === b) continue;
      const owner = entities[a];
      relations.push({
         id: `relation:${500 + i}`,
         a: owner.id,
         b: entities[b].id,
         factId: owner.factIds.length
            ? owner.factIds[Math.floor(rnd() * owner.factIds.length)]
            : undefined,
         conversationId: conv(topicOf(a === 0 ? b : a))
      });
   }
   const summaries: { id: string; conversationId?: number }[] = [];
   for (let i = 0; i < shape.summaries; i++) {
      summaries.push({ id: `summary:${100 + i}`, conversationId: conv(-1) });
   }
   for (let i = orphanStart; i < facts.length; i++) {
      if (rnd() < 0.5) facts[i].conversationId = undefined;
   }

   /* Meaning links for whatever the structure leaves unlinked: one nearest neighbour each, picked
      here among the sent nodes as DAWN does. */
   const base: MemoryGraphData = { entities, facts, relations, summaries, similar: [] };
   const g = new MemoryGraph(base);
   const linked = new Uint8Array(g.count);
   for (let l = 0; l < g.linkA.length; l++) {
      linked[g.linkA[l]] = 1;
      linked[g.linkB[l]] = 1;
   }
   const similar: { a: string; b: string }[] = [];
   for (let i = 0; i < g.count; i++) {
      if (linked[i]) continue;
      let j = Math.floor(rnd() * g.count);
      if (j === i) j = (j + 1) % g.count;
      similar.push({ a: g.ids[i], b: g.ids[j] });
   }
   return { ...base, similar };
}
