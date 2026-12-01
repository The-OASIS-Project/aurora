/* The fake's memory graph (DAWN's `memory_graph` flag; WEBSOCKET_PROTOCOL.md, Memory graph),
   answered to get_memory_graph as DAWN shapes it: the user's own entity first with many facts, a
   dozen other entities with a few each, relations between them, and summaries. Big enough that
   the memory core visibly draws it; or an empty store, for comparison. */

const OTHERS = 12;

function store(): Record<string, unknown> {
   let fact = 0;
   const facts: Array<{ item_id: string; conversation_id: number }> = [];
   const factsOf = (n: number): string[] =>
      Array.from({ length: n }, () => {
         const item_id = `fact:${++fact}`;
         facts.push({ item_id, conversation_id: 1 + (fact % 5) });
         return item_id;
      });
   const self = factsOf(120);
   const entities = [
      { item_id: "entity:1", self: true, fact_count: self.length, fact_ids: self },
      ...Array.from({ length: OTHERS }, (_, i) => {
         const ids = factsOf(8);
         return { item_id: `entity:${i + 2}`, fact_count: ids.length, fact_ids: ids };
      })
   ];
   const relations = Array.from({ length: OTHERS }, (_, i) => ({
      item_id: `relation:${i + 1}`,
      a: "entity:1",
      b: `entity:${i + 2}`
   }));
   const summaries = Array.from({ length: 5 }, (_, i) => ({
      item_id: `summary:${i + 1}`,
      conversation_id: i + 1
   }));
   return { entities, facts, relations, summaries, similar: [] };
}

export function memoryGraphReply(payload: Record<string, unknown>, empty = false): object {
   return {
      type: "get_memory_graph_response",
      payload: {
         success: true,
         ...(typeof payload.req === "string" ? { req: payload.req } : {}),
         version: empty ? "fake-empty" : "fake-1",
         truncated: false,
         ...(empty
            ? { entities: [], facts: [], relations: [], summaries: [], similar: [] }
            : store())
      }
   };
}
