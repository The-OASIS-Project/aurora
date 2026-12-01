/* The fake's memory graph (DAWN's `memory_graph` flag; WEBSOCKET_PROTOCOL.md, Memory graph): a
   small store, the user's own entity first, answered to get_memory_graph as DAWN shapes it. */

const SELF_FACTS = ["fact:1", "fact:2", "fact:3", "fact:4", "fact:5", "fact:6"];

export function memoryGraphReply(payload: Record<string, unknown>): object {
   return {
      type: "get_memory_graph_response",
      payload: {
         success: true,
         ...(typeof payload.req === "string" ? { req: payload.req } : {}),
         version: "fake-1",
         truncated: false,
         entities: [
            { item_id: "entity:1", self: true, fact_count: 6, fact_ids: SELF_FACTS },
            { item_id: "entity:2", fact_count: 2, fact_ids: ["fact:7", "fact:8"] }
         ],
         facts: [...SELF_FACTS, "fact:7", "fact:8"].map((item_id) => ({
            item_id,
            conversation_id: 1
         })),
         relations: [{ item_id: "relation:1", a: "entity:1", b: "entity:2", fact_id: "fact:7" }],
         summaries: [{ item_id: "summary:1", conversation_id: 1 }],
         similar: []
      }
   };
}
