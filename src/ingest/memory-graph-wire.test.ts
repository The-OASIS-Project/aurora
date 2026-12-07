import { describe, expect, it } from "vitest";
import {
   parseContextItems,
   parseLearned,
   parseMemoryGraph,
   parseMemoryItem,
   parseRecall
} from "./memory-graph-wire.ts";

describe("the memory graph's wire", () => {
   it("reads DAWN's graph, leaving out what's absent", () => {
      const g = parseMemoryGraph({
         success: true,
         entities: [
            { item_id: "entity:1", self: true, fact_count: 3709, fact_ids: ["fact:8502"] },
            { item_id: "entity:90", fact_count: 0, fact_ids: [] }
         ],
         facts: [{ item_id: "fact:8502", conversation_id: 2162 }, { item_id: "fact:8503" }],
         relations: [
            { item_id: "relation:77", a: "entity:1", b: "entity:90", fact_id: "fact:8502" }
         ],
         summaries: [{ item_id: "summary:31", conversation_id: 2162 }],
         similar: [{ a: "fact:8503", b: "fact:8502" }]
      });
      expect(g.entities).toEqual([
         { id: "entity:1", self: true, factCount: 3709, factIds: ["fact:8502"] },
         { id: "entity:90", factCount: 0, factIds: [] }
      ]);
      expect(g.facts).toEqual([{ id: "fact:8502", conversationId: 2162 }, { id: "fact:8503" }]);
      expect(g.relations).toEqual([
         { id: "relation:77", a: "entity:1", b: "entity:90", factId: "fact:8502" }
      ]);
      expect(g.summaries).toEqual([{ id: "summary:31", conversationId: 2162 }]);
      expect(g.similar).toEqual([{ a: "fact:8503", b: "fact:8502" }]);
   });

   it("drops malformed rows instead of guessing", () => {
      const g = parseMemoryGraph({
         entities: [{ item_id: "entity:x" }, null, { item_id: 5 }],
         facts: "nope",
         relations: [{ item_id: "relation:1", a: "entity:1" }],
         similar: [{ a: "fact:1", b: "" }]
      });
      expect(g).toEqual({ entities: [], facts: [], relations: [], summaries: [], similar: [] });
   });

   it("recalls every item with an id, with its subject, and none without", () => {
      expect(
         parseRecall([
            { item_id: "fact:918", entity_id: "entity:412", score: 0.82 },
            { item_id: "calendar_occ:7", score: 0.4 },
            { item_id: "", score: 0.9 }
         ])
      ).toEqual([
         { itemId: "fact:918", score: 0.82, entityId: "entity:412" },
         { itemId: "calendar_occ:7", score: 0.4 }
      ]);
   });

   it("learns only from a batch just recorded: its applied added facts", () => {
      const ops = [
         { op: "added", status: "applied", fact_id: 9201, subject_entity_id: 412 },
         { op: "added", status: "applied", fact_id: 9202, subject_entity_id: null },
         { op: "added", status: "undone", fact_id: 9203 },
         { op: "merged", status: "applied", fact_id: 9204 },
         { op: "added", status: "applied", fact_id: null }
      ];
      expect(parseLearned({ change: "recorded", ops })).toEqual([
         { itemId: "fact:9201", entityId: "entity:412" },
         { itemId: "fact:9202" }
      ]);
      expect(parseLearned({ change: "undone", ops })).toEqual([]);
      expect(parseLearned({ ops })).toEqual([]); // an older DAWN says nothing of why
   });
});

describe("what the conversation's context carries", () => {
   it("reads context_items, and says nothing when the field is absent", () => {
      expect(parseContextItems(["fact:1", "", "entity:2", 3])).toEqual(["fact:1", "entity:2"]);
      expect(parseContextItems([])).toEqual([]);
      expect(parseContextItems(undefined)).toBeUndefined();
   });

   it("keeps each recalled item's state", () => {
      expect(parseRecall([{ item_id: "fact:1", score: 1, state: "in_context" }])).toEqual([
         { itemId: "fact:1", score: 1, state: "in_context" }
      ]);
   });

   it("keeps an entity's name when DAWN sends one (memory_items)", () => {
      const g = parseMemoryGraph({
         entities: [
            { item_id: "entity:1", self: true, name: "Owner", fact_count: 0, fact_ids: [] },
            { item_id: "entity:2", name: "  ", fact_count: 0, fact_ids: [] },
            { item_id: "entity:3", name: 7, fact_count: 0, fact_ids: [] }
         ]
      });
      expect(g.entities.map((e) => e.name)).toEqual(["Owner", undefined, undefined]);
   });

   it("reads each kind of memory item, and drops a malformed one", () => {
      expect(
         parseMemoryItem({
            item_id: "entity:412",
            kind: "entity",
            name: "Acme",
            canonical_name: "acme",
            entity_type: "organization",
            mention_count: 12,
            first_seen: 1_700_000_000,
            last_seen: 1_760_000_000
         })
      ).toEqual({
         kind: "entity",
         itemId: "entity:412",
         name: "Acme",
         entityType: "organization",
         mentions: 12,
         firstSeen: 1_700_000_000,
         lastSeen: 1_760_000_000
      });
      expect(
         parseMemoryItem({
            item_id: "fact:8502",
            kind: "fact",
            fact_text: "Prefers tea in the morning",
            source: "explicit",
            learned: "told",
            created_at: 1_760_000_000,
            conversation_id: 2162
         })
      ).toEqual({
         kind: "fact",
         itemId: "fact:8502",
         text: "Prefers tea in the morning",
         learned: "told",
         createdAt: 1_760_000_000
      });
      expect(
         parseMemoryItem({
            item_id: "summary:31",
            kind: "summary",
            summary: "Planned the trip.",
            topics: "travel, plans",
            message_count: 14,
            created_at: -5
         })
      ).toEqual({
         kind: "summary",
         itemId: "summary:31",
         text: "Planned the trip.",
         topics: "travel, plans",
         messages: 14
      });
      expect(
         parseMemoryItem({
            item_id: "relation:77",
            kind: "relation",
            relation: "works_at",
            a: "entity:1",
            b: "entity:412"
         })
      ).toEqual({
         kind: "relation",
         itemId: "relation:77",
         relation: "works_at",
         a: "entity:1",
         b: "entity:412"
      });
      for (const bad of [
         null,
         { item_id: "fact:1", kind: "fact" },
         { item_id: "x", kind: "entity", name: "A" },
         { item_id: "relation:1", kind: "relation", relation: "r", a: "entity:1" },
         { item_id: "entity:1", kind: "planet", name: "A" }
      ])
         expect(parseMemoryItem(bad)).toBeNull();
   });
});
