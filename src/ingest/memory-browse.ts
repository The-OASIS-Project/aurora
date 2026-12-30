/* The memory browser's reads (the Memory panel's Facts, Preferences, Summaries and People &
   things views, and search): DAWN's list_memory_*, search_memory, get_memory_stats and
   get_memory_fact_source, as the panel sees them, and their parsing. Everything here is untrusted
   wire data: a field of the wrong type is dropped, never trusted. */

export type MemoryKind = "facts" | "preferences" | "summaries" | "entities";

export interface MemoryFact {
   id: number;
   text: string;
   confidence: number; // 0..1
   /* How it was learned: told, inferred, imported or noted (absent when none applies). */
   kind?: string;
   createdAt: number; // epoch s
   lastAccessed?: number;
   accessCount?: number;
   sourceConversationId?: number;
}

export interface MemoryPreference {
   id: number;
   category: string;
   value: string;
   confidence: number;
   updatedAt: number;
   reinforcements: number;
}

export interface MemorySummary {
   id: number;
   text: string;
   topics: string[];
   createdAt: number;
   messageCount?: number;
}

export interface MemoryRelation {
   relation: string;
   object: string;
   objectId: number;
   out: boolean;
   validFrom?: number;
   validTo?: number;
   mentions: number;
}

export interface MemoryEntity {
   id: number;
   name: string;
   type: string;
   mentions: number;
   aliases: number;
   isSelf: boolean;
   firstSeen?: number;
   relations: MemoryRelation[];
   relationsTotal: number;
}

export type MemoryRecord = MemoryFact | MemoryPreference | MemorySummary | MemoryEntity;

/* One page of a list. `taken` is how far it moves the offset (DAWN's `count`: for entities it
   counts alias rows, so it can exceed items.length). */
export interface MemoryPage<T = MemoryRecord> {
   items: T[];
   taken: number;
   hasMore: boolean;
   error?: string;
}

export interface MemoryStats {
   facts: number;
   preferences: number;
   summaries: number;
   entities: number;
}

export interface MemorySearch {
   facts: MemoryFact[];
   preferences: MemoryPreference[];
   summaries: MemorySummary[];
   entities: MemoryEntity[];
   /* A list had more matches than were sent. */
   truncated: Record<MemoryKind, boolean>;
   error?: string;
}

export interface MemorySourceMessage {
   id: number;
   role: "user" | "assistant";
   text: string;
   at: number;
}

export interface MemorySource {
   conversationId?: number;
   messages: MemorySourceMessage[];
   /* Why there's none: not_available, forbidden, invalid_range or error. */
   reason?: string;
}

/* A memory similar to one just forgotten, which was kept. */
export interface MemoryNear {
   id: number;
   text: string;
   kind?: string;
}

/* What a forget did. `key` is the fact, summary or entity id, or the preference's category. */
export interface MemoryForgotten {
   kind: MemoryKind;
   key: number | string;
   ok: boolean;
   error?: string;
   /* A fact's only: facts that went with it for their words, and older values current again. */
   copies: number;
   copyIds: number[];
   restoredCount: number;
   restored: string[];
   near: MemoryNear[];
   nearMore: number;
}

/* What the panel is told. Each reply names the request it answers (Ingest's returned id). */
export interface MemoryBrowseSink {
   /* Signed in: the browser can be offered (its reads need no flag). */
   setBrowsable(on: boolean): void;
   stats(id: number, stats: MemoryStats | null): void;
   page(id: number, kind: MemoryKind, page: MemoryPage): void;
   searched(id: number, result: MemorySearch): void;
   source(id: number, source: MemorySource): void;
   /* A forget the browser asked for was answered. */
   forgotten(result: MemoryForgotten): void;
   /* Memory changed somewhere (a push): what's shown may be out of date. */
   changed(): void;
   /* The socket dropped: nothing in flight will be answered. */
   linkDown(): void;
}

/* --- parsing ----------------------------------------------------------------------------------- */

const num = (v: unknown): number | undefined =>
   typeof v === "number" && Number.isFinite(v) ? v : undefined;
const pos = (v: unknown): number | undefined => {
   const n = num(v);
   return n !== undefined && n > 0 ? n : undefined;
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Record<string, unknown>[] =>
   Array.isArray(v)
      ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      : [];

export function parseFact(o: Record<string, unknown>): MemoryFact | null {
   const id = pos(o.id);
   const text = str(o.fact_text);
   if (!id || !text) return null;
   const f: MemoryFact = {
      id,
      text,
      confidence: Math.min(1, Math.max(0, num(o.confidence) ?? 0)),
      createdAt: num(o.created_at) ?? 0
   };
   if (str(o.kind)) f.kind = str(o.kind);
   const last = pos(o.last_accessed);
   if (last) f.lastAccessed = last;
   const used = num(o.access_count);
   if (used !== undefined) f.accessCount = used;
   const conv = pos(o.source_conversation_id);
   if (conv) f.sourceConversationId = conv;
   return f;
}

export function parsePreference(o: Record<string, unknown>): MemoryPreference | null {
   const id = pos(o.id);
   const category = str(o.category);
   if (!id || !category) return null;
   return {
      id,
      category,
      value: str(o.value),
      confidence: Math.min(1, Math.max(0, num(o.confidence) ?? 0)),
      updatedAt: num(o.updated_at) ?? num(o.created_at) ?? 0,
      reinforcements: num(o.reinforcement_count) ?? 0
   };
}

export function parseSummary(o: Record<string, unknown>): MemorySummary | null {
   const id = pos(o.id);
   const text = str(o.summary);
   if (!id || !text) return null;
   const s: MemorySummary = {
      id,
      text,
      topics: str(o.topics)
         .split(",")
         .map((t) => t.trim())
         .filter(Boolean)
         .slice(0, 5),
      createdAt: num(o.created_at) ?? 0
   };
   const n = num(o.message_count);
   if (n !== undefined) s.messageCount = n;
   return s;
}

export function parseEntity(o: Record<string, unknown>): MemoryEntity | null {
   const id = pos(o.id);
   /* The display name; canonical_name is DAWN's matching key (as DAWN's WebUI shows `name`). */
   const name = str(o.name) || str(o.canonical_name);
   if (!id || !name) return null;
   const relations = list(o.relations)
      .map((r): MemoryRelation | null => {
         const relation = str(r.relation);
         const object = str(r.object_name);
         if (!relation || !object) return null;
         const rel: MemoryRelation = {
            relation,
            object,
            objectId: pos(r.object_entity_id) ?? 0,
            out: r.direction !== "in",
            mentions: num(r.mention_count) ?? 1
         };
         const from = pos(r.valid_from);
         const to = pos(r.valid_to);
         if (from) rel.validFrom = from;
         if (to) rel.validTo = to;
         return rel;
      })
      .filter((r): r is MemoryRelation => r !== null);
   const e: MemoryEntity = {
      id,
      name,
      type: str(o.entity_type),
      mentions: num(o.mention_count) ?? 0,
      aliases: num(o.alias_count) ?? 0,
      isSelf: o.is_user_self === true,
      relations,
      relationsTotal: Math.max(relations.length, num(o.relations_total) ?? 0)
   };
   const first = pos(o.first_seen);
   if (first) e.firstSeen = first;
   return e;
}

const PARSERS: Record<
   MemoryKind,
   { field: string; parse: (o: Record<string, unknown>) => MemoryRecord | null }
> = {
   facts: { field: "facts", parse: parseFact },
   preferences: { field: "preferences", parse: parsePreference },
   summaries: { field: "summaries", parse: parseSummary },
   entities: { field: "entities", parse: parseEntity }
};

const failure = (p: Record<string, unknown>): string | undefined =>
   p.success === false ? str(p.error) || "Couldn't read your memory." : undefined;

export function parsePage(kind: MemoryKind, p: Record<string, unknown>): MemoryPage {
   const error = failure(p);
   if (error) return { items: [], taken: 0, hasMore: false, error };
   const { field, parse } = PARSERS[kind];
   const items = list(p[field])
      .map(parse)
      .filter((x): x is MemoryRecord => x !== null);
   return { items, taken: num(p.count) ?? items.length, hasMore: p.has_more === true };
}

export function parseStats(p: Record<string, unknown>): MemoryStats | null {
   if (failure(p)) return null;
   return {
      facts: num(p.fact_count) ?? 0,
      preferences: num(p.pref_count) ?? 0,
      summaries: num(p.summary_count) ?? 0,
      entities: num(p.entity_count) ?? 0
   };
}

export function parseSearch(p: Record<string, unknown>): MemorySearch {
   const t = (p.truncated && typeof p.truncated === "object" ? p.truncated : {}) as Record<
      string,
      unknown
   >;
   const pick = <T>(kind: MemoryKind): T[] =>
      list(p[PARSERS[kind].field])
         .map(PARSERS[kind].parse)
         .filter((x): x is MemoryRecord => x !== null) as T[];
   const s: MemorySearch = {
      facts: pick<MemoryFact>("facts"),
      preferences: pick<MemoryPreference>("preferences"),
      summaries: pick<MemorySummary>("summaries"),
      entities: pick<MemoryEntity>("entities"),
      truncated: {
         facts: t.facts === true,
         preferences: t.preferences === true,
         summaries: t.summaries === true,
         entities: t.entities === true
      }
   };
   const error = failure(p);
   if (error) s.error = error;
   return s;
}

export function parseSource(p: Record<string, unknown>): MemorySource {
   if (p.success !== true) return { messages: [], reason: str(p.reason) || "error" };
   const messages = list(p.messages)
      .map((m): MemorySourceMessage | null => {
         const id = pos(m.id);
         const role = m.role;
         if (!id || (role !== "user" && role !== "assistant")) return null;
         return { id, role, text: str(m.content), at: num(m.created_at) ?? 0 };
      })
      .filter((m): m is MemorySourceMessage => m !== null);
   const s: MemorySource = { messages };
   const conv = pos(p.conversation_id);
   if (conv) s.conversationId = conv;
   return s;
}

export function parseForgotten(
   kind: MemoryKind,
   key: number | string,
   p: Record<string, unknown>
): MemoryForgotten {
   const ok = p.success === true;
   const r: MemoryForgotten = {
      kind,
      key,
      ok,
      copies: 0,
      copyIds: [],
      restoredCount: 0,
      restored: [],
      near: [],
      nearMore: 0
   };
   if (!ok) {
      r.error = str(p.error) || "Couldn't forget that.";
      return r;
   }
   r.copies = num(p.copies) ?? 0;
   r.copyIds = (Array.isArray(p.copy_ids) ? p.copy_ids : [])
      .map(pos)
      .filter((n): n is number => n !== undefined);
   r.restoredCount = num(p.restored_count) ?? 0;
   r.restored = (Array.isArray(p.restored) ? p.restored : []).map(str).filter(Boolean);
   r.near = list(p.near)
      .map((n): MemoryNear | null => {
         const id = pos(n.id);
         const text = str(n.text);
         if (!id || !text) return null;
         return str(n.kind) ? { id, text, kind: str(n.kind) } : { id, text };
      })
      .filter((n): n is MemoryNear => n !== null);
   r.nearMore = num(p.near_more) ?? 0;
   return r;
}
