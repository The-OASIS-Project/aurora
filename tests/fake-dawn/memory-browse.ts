/* The fake's memory as DAWN's memory reads show it (WEBSOCKET_PROTOCOL.md, Memory Management):
   get_memory_stats, list_memory_facts / _preferences / _summaries / _entities (paged, `has_more`
   when the page was full), search_memory (with `truncated`) and get_memory_fact_source; and the
   forgets that change it (delete_memory_preference / _summary / _entity, and a fact's details for
   delete_memory_fact). Enough facts to page (25), a few of each other kind, placeholder names
   only. One store per fake, so a forget lasts for its test. */

const DAY = 86_400;
const NOW = 1_798_000_000;

const FACT_TEXTS = [
   "Prefers metric units for weather, but miles for driving",
   "Keeps the workshop cool in winter",
   "Is planning a spring trip with two friends",
   "Has a resin printer and a filament printer",
   "Reads the news briefing at 7:30 on weekdays",
   "Uses dark mode everywhere it can"
];
const KINDS = ["told", "inferred", "imported", "noted"];

const FACTS = Array.from({ length: 25 }, (_, i) => ({
   id: i + 1,
   fact_text: i < FACT_TEXTS.length ? FACT_TEXTS[i] : `Placeholder fact number ${i + 1}`,
   confidence: Math.round((0.99 - i * 0.02) * 100) / 100,
   source: "explicit",
   kind: KINDS[i % KINDS.length],
   created_at: NOW - i * DAY,
   last_accessed: NOW - DAY,
   access_count: 25 - i,
   ...(i === 2 ? { source_conversation_id: 42, source_msg_id_start: 1, source_msg_id_end: 4 } : {})
}));

const PREFERENCES = [
   {
      id: 1,
      category: "units",
      value: "Metric for weather",
      confidence: 0.9,
      reinforcement_count: 3
   },
   {
      id: 2,
      category: "briefing",
      value: "Short and plain",
      confidence: 0.8,
      reinforcement_count: 1
   }
].map((p) => ({ ...p, source: "explicit", created_at: NOW - 9 * DAY, updated_at: NOW - DAY }));

const SUMMARIES = [
   {
      id: 1,
      session_id: "s1",
      summary: "Compared places to stay for the spring trip and settled on one near the river.",
      topics: "travel, hotels",
      sentiment: "positive",
      created_at: NOW - 3 * DAY,
      message_count: 42,
      duration_seconds: 900
   },
   {
      id: 2,
      session_id: "s2",
      summary: "Tuned the resin printer's exposure settings.",
      topics: "printing",
      sentiment: "neutral",
      created_at: NOW - 6 * DAY,
      message_count: 18,
      duration_seconds: 400
   }
];

const ENTITIES = [
   {
      id: 1,
      name: "Owner",
      canonical_name: "Owner",
      entity_type: "person",
      mention_count: 312,
      alias_count: 0,
      is_user_self: true,
      first_seen: NOW - 300 * DAY,
      last_seen: NOW,
      relations: [
         {
            relation: "knows",
            object_name: "Robin",
            object_entity_id: 2,
            direction: "out",
            confidence: 0.9,
            mention_count: 4
         }
      ],
      relations_total: 1
   },
   {
      id: 2,
      name: "Robin",
      canonical_name: "Robin",
      entity_type: "person",
      mention_count: 41,
      alias_count: 1,
      is_user_self: false,
      first_seen: NOW - 90 * DAY,
      last_seen: NOW - DAY,
      relations: [
         {
            relation: "works_at",
            object_name: "Acme",
            object_entity_id: 3,
            direction: "out",
            confidence: 0.8,
            mention_count: 2,
            valid_from: NOW - 60 * DAY
         },
         {
            relation: "knows",
            object_name: "Owner",
            object_entity_id: 1,
            direction: "in",
            confidence: 0.9,
            mention_count: 4
         },
         {
            relation: "lives_near",
            object_name: "Maple Street",
            object_entity_id: 4,
            direction: "out",
            confidence: 0.7,
            mention_count: 1
         },
         {
            relation: "knows",
            object_name: "Quinn",
            object_entity_id: 5,
            direction: "out",
            confidence: 0.6,
            mention_count: 1
         }
      ],
      relations_total: 6
   },
   {
      id: 3,
      name: "Acme",
      canonical_name: "Acme",
      entity_type: "organization",
      mention_count: 9,
      alias_count: 0,
      is_user_self: false,
      first_seen: NOW - 60 * DAY,
      last_seen: NOW - 2 * DAY,
      relations: [],
      relations_total: 0
   }
];

const page = (items: object[], field: string, p: Record<string, unknown>): object => {
   const limit = Math.min(50, Math.max(1, Number(p.limit) || 20));
   const offset = Math.max(0, Number(p.offset) || 0);
   const slice = items.slice(offset, offset + limit);
   return { success: true, [field]: slice, count: slice.length, has_more: slice.length === limit };
};

/* The request types this answers. */
export const MEMORY_BROWSE = new Set([
   "delete_memory_preference",
   "delete_memory_summary",
   "delete_memory_entity",
   "get_memory_stats",
   "list_memory_facts",
   "list_memory_preferences",
   "list_memory_summaries",
   "list_memory_entities",
   "search_memory",
   "get_memory_fact_source"
]);

export class MemoryBrowseStore {
   private facts = structuredClone(FACTS);
   private preferences = structuredClone(PREFERENCES);
   private summaries = structuredClone(SUMMARIES);
   private entities = structuredClone(ENTITIES);

   /* A fact's forget, for delete_memory_fact's reply: fact 1 has a copy in the same words (25),
      had replaced an older value (now current again) and has two similar memories kept. */
   forgetFact(p: Record<string, unknown>): Record<string, unknown> {
      const id = Number(p.fact_id);
      const copies = id === 1 ? [25] : [];
      this.facts = this.facts.filter((f) => f.id !== id && !copies.includes(f.id));
      if (id !== 1) return { copies: 0, copy_ids: [], restored_count: 0, restored: [] };
      return {
         copies: copies.length,
         copy_ids: copies,
         restored_count: 1,
         restored: ["Prefers miles everywhere"],
         ...(p.no_near
            ? {}
            : {
                 near: [
                    { id: 2, text: FACTS[1].fact_text, kind: "inferred" },
                    { id: 4, text: FACTS[3].fact_text, kind: "told" }
                 ],
                 near_more: 0
              })
      };
   }

   reply(type: string, p: Record<string, unknown>): object {
      const reply = (payload: object): object => ({ type: `${type}_response`, payload });
      const MEMORY_FACTS = this.facts;
      const PREFERENCES = this.preferences;
      const SUMMARIES = this.summaries;
      const ENTITIES = this.entities;
      switch (type) {
         case "delete_memory_preference": {
            const before = this.preferences.length;
            this.preferences = this.preferences.filter((x) => x.category !== p.category);
            return reply(
               this.preferences.length < before
                  ? { success: true, message: "Preference deleted" }
                  : { success: false, error: "Preference not found" }
            );
         }
         case "delete_memory_summary":
            this.summaries = this.summaries.filter((x) => x.id !== Number(p.summary_id));
            return reply({ success: true, message: "Summary deleted" });
         case "delete_memory_entity":
            this.entities = this.entities.filter((x) => x.id !== Number(p.entity_id));
            return reply({ success: true, message: "Entity deleted" });
         case "get_memory_stats":
            return reply({
               success: true,
               fact_count: MEMORY_FACTS.length,
               pref_count: PREFERENCES.length,
               summary_count: SUMMARIES.length,
               entity_count: ENTITIES.length,
               contact_count: 0,
               oldest_fact: NOW - 24 * DAY,
               newest_fact: NOW
            });
         case "list_memory_facts": {
            const sorted = [...MEMORY_FACTS];
            if (p.sort === "created_asc") sorted.reverse();
            return reply(page(sorted, "facts", p));
         }
         case "list_memory_preferences":
            return reply(page(PREFERENCES, "preferences", p));
         case "list_memory_summaries":
            return reply(page(SUMMARIES, "summaries", p));
         case "list_memory_entities":
            return reply(page(ENTITIES, "entities", p));
         case "search_memory": {
            const q = (typeof p.query === "string" ? p.query : "").toLowerCase();
            const facts = MEMORY_FACTS.filter((f) => f.fact_text.toLowerCase().includes(q));
            const summaries = SUMMARIES.filter((s) => s.summary.toLowerCase().includes(q));
            const entities = ENTITIES.filter((e) => e.name.toLowerCase().includes(q));
            const preferences = PREFERENCES.filter((x) => x.value.toLowerCase().includes(q));
            /* At most 3 facts here, so a common word shows the "more than shown" note. */
            return reply({
               success: true,
               facts: facts.slice(0, 3),
               summaries,
               preferences,
               entities,
               fact_count: Math.min(3, facts.length),
               summary_count: summaries.length,
               pref_count: preferences.length,
               entity_count: entities.length,
               truncated: {
                  facts: facts.length > 3,
                  summaries: false,
                  preferences: false,
                  entities: false
               }
            });
         }
         default: {
            const id = Number(p.fact_id);
            if (id !== 3) return reply({ fact_id: id, success: false, reason: "not_available" });
            return reply({
               fact_id: id,
               success: true,
               conversation_id: 42,
               msg_id_start: 1,
               msg_id_end: 4,
               messages: [
                  {
                     id: 1,
                     role: "user",
                     content: "We're planning a **spring trip** with two friends.",
                     created_at: NOW - 3 * DAY
                  },
                  {
                     id: 2,
                     role: "assistant",
                     content: "Sounds good. Where are you thinking of going?",
                     created_at: NOW - 3 * DAY
                  }
               ]
            });
         }
      }
   }
}
