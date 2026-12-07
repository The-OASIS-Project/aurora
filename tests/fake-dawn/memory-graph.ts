/* The fake's memory graph (DAWN's `memory_graph` flag; WEBSOCKET_PROTOCOL.md, Memory graph),
   answered to get_memory_graph as DAWN shapes it: the user's own entity first with many facts, a
   dozen other entities with a few each, relations between them, and summaries. Big enough that
   the memory core visibly draws it; or an empty store, for comparison. With `memory_items` the
   entities carry names, and get_memory_items says what each memory holds (placeholder text). */

const OTHERS = 12;
/* Placeholder names (no real people): the user's own stored name, then the others. */
const NAMES = [
   "Owner",
   "Acme",
   "Northwind",
   "Harbor Library",
   "Maple Street",
   "Robin",
   "Avery",
   "Lakeside Clinic",
   "Project Atlas",
   "Juniper",
   "Quinn",
   "Riverside Gym",
   "Sage"
];
const nameOf = (entity: number): string => NAMES[entity - 1] ?? `Entity ${entity}`;
const PREDICATES = ["knows", "works_at", "lives_near"];

function store(withNames = false): Record<string, unknown> {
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
   ].map((e) => (withNames ? { ...e, name: nameOf(idNum(e.item_id)), entity_type: "thing" } : e));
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

const idNum = (id: string): number => Number(id.slice(id.indexOf(":") + 1));

export function memoryGraphReply(
   payload: Record<string, unknown>,
   empty: boolean,
   version: string,
   withNames = false
): object {
   return {
      type: "get_memory_graph_response",
      payload: {
         success: true,
         ...(typeof payload.req === "string" ? { req: payload.req } : {}),
         version,
         truncated: false,
         ...(empty
            ? { entities: [], facts: [], relations: [], summaries: [], similar: [] }
            : store(withNames))
      }
   };
}

/* get_memory_items: what each asked-for memory of the store holds, in request order; an id the
   store doesn't have is left out. DAWN takes 1 to 50 ids, else INVALID_PARAM. */
export function memoryItemsReply(payload: Record<string, unknown>, empty: boolean): object {
   const req = typeof payload.req === "string" ? { req: payload.req } : {};
   const ids = Array.isArray(payload.item_ids) ? payload.item_ids : null;
   if (!ids || ids.length < 1 || ids.length > 50)
      return {
         type: "get_memory_items_response",
         payload: {
            success: false,
            error_code: "INVALID_PARAM",
            error: "item_ids: 1 to 50",
            ...req
         }
      };
   const g = store(true) as {
      entities: Array<{ item_id: string; fact_ids: string[] }>;
      facts: Array<{ item_id: string; conversation_id: number }>;
      relations: Array<{ item_id: string; a: string; b: string }>;
      summaries: Array<{ item_id: string; conversation_id: number }>;
   };
   const subjectOf = (fact: string): string | undefined =>
      g.entities.find((e) => e.fact_ids.includes(fact))?.item_id;
   const items: object[] = [];
   for (const id of empty
      ? []
      : [...new Set(ids.filter((x): x is string => typeof x === "string"))]) {
      const n = idNum(id);
      if (id.startsWith("entity:") && g.entities.some((e) => e.item_id === id))
         items.push({
            item_id: id,
            kind: "entity",
            name: nameOf(n),
            canonical_name: nameOf(n).toLowerCase(),
            entity_type: "thing",
            is_user_self: n === 1,
            mention_count: 3 + n,
            first_seen: 1_750_000_000,
            last_seen: 1_760_000_000,
            alias_count: 0
         });
      else if (id.startsWith("fact:")) {
         const f = g.facts.find((x) => x.item_id === id);
         const subject = subjectOf(id);
         if (f)
            items.push({
               item_id: id,
               kind: "fact",
               fact_text: `Placeholder fact ${n} about ${subject ? nameOf(idNum(subject)) : "nothing in particular"}.`,
               confidence: 0.9,
               source: "explicit",
               learned: "told",
               created_at: 1_760_000_000 - n * 3600,
               last_accessed: 1_760_000_000,
               access_count: 1,
               conversation_id: f.conversation_id,
               ...(subject ? { subject } : {})
            });
      } else if (id.startsWith("summary:")) {
         const s = g.summaries.find((x) => x.item_id === id);
         if (s)
            items.push({
               item_id: id,
               kind: "summary",
               summary: `Placeholder summary ${n}: a conversation about plans and notes.`,
               topics: "plans, notes",
               created_at: 1_760_000_000,
               message_count: 6,
               conversation_id: s.conversation_id
            });
      } else if (id.startsWith("relation:")) {
         const r = g.relations.find((x) => x.item_id === id);
         if (r)
            items.push({
               item_id: id,
               kind: "relation",
               relation: PREDICATES[n % PREDICATES.length],
               a: r.a,
               b: r.b,
               confidence: 0.8,
               mention_count: 2
            });
      }
   }
   return { type: "get_memory_items_response", payload: { success: true, ...req, items } };
}
