import { describe, expect, it } from "vitest";
import {
   parseContextItems,
   parseLearned,
   parseMemoryGraph,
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
});
