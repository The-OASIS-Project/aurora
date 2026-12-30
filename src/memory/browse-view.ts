/*
 * The Memory panel's browser: the user's memory by kind (facts, preferences, summaries, people &
 * things), paged 20 at a time, and search across all four. Read only: a row opens in place to
 * show more (where a fact was learned and the messages it came from; an entity's relations).
 *
 * Every request carries an id and only the latest of each is wanted, so a reply to one the view
 * has moved on from (a sort flipped, the search edited) changes nothing. Memory changes elsewhere
 * (a push) mark what's shown stale: it's re-read at once only when nothing would move under the
 * user (the first page, nothing open, no search), else the next time it's shown.
 *
 * Every string from memory is bound via textContent, except a source message's text, which goes
 * through the sanitizing markdown renderer as the conversation does.
 */

import type {
   MemoryEntity,
   MemoryFact,
   MemoryRecord,
   MemoryKind,
   MemoryPage,
   MemoryPreference,
   MemorySearch,
   MemorySource,
   MemorySummary
} from "../ingest/memory-browse.ts";
import { relativeTime, isoDate } from "../util/time.ts";
import { renderMarkdown, wireImageGate } from "../render/markdown.ts";
import { splitVisualSegments } from "../conversation/visual.ts";

export interface BrowseOptions {
   listMemory(kind: MemoryKind, offset: number, sort?: string): number;
   search(query: string): number;
   source(factId: number): number;
   /* Open a conversation (a read, like picking it in the picker). */
   open(conversationId: number): void;
}

export interface BrowseView {
   readonly el: HTMLElement;
   setKind(kind: MemoryKind): void;
   setQuery(query: string): void;
   /* The panel is open on this view, or isn't. */
   shown(on: boolean): void;
   /* How many of each kind there are (from the panel's stats). */
   setTotals(totals: Record<MemoryKind, number> | null): void;
   page(id: number, kind: MemoryKind, page: MemoryPage): void;
   searched(id: number, result: MemorySearch): void;
   source(id: number, source: MemorySource): void;
   changed(): void;
   linkDown(): void;
   linkUp(): void;
   setTimezone(tz: string): void;
   destroy(): void;
}

const PAGE = 20;
const SEARCH_DEBOUNCE_MS = 300;
const SEARCH_MAX_BYTES = 256; // DAWN refuses a longer query
const RELATIONS_SHOWN = 3;
const SORT_KEY = "dawn.hero.memorySort";
const NOT_CONNECTED = "Not connected. This fills in when DAWN is back.";

const KIND_NAMES: Record<MemoryKind, string> = {
   facts: "Facts",
   preferences: "Preferences",
   summaries: "Summaries",
   entities: "People & things"
};
const EMPTY: Record<MemoryKind, string> = {
   facts: "No facts yet. They show here as DAWN learns them from your conversations.",
   preferences: "No preferences yet.",
   summaries: "No conversation summaries yet.",
   entities: "No people or things yet."
};
const LEARNED_HOW: Record<string, string> = {
   told: "Told",
   inferred: "Inferred",
   imported: "Imported",
   noted: "From a note"
};
const SORTS: Partial<Record<MemoryKind, Array<[string, string]>>> = {
   facts: [
      ["confidence", "Most confident"],
      ["created_desc", "Newest first"],
      ["created_asc", "Oldest first"]
   ],
   summaries: [
      ["created_desc", "Newest first"],
      ["created_asc", "Oldest first"]
   ]
};
const SOURCE_REASONS: Record<string, string> = {
   not_available: "Where this was learned isn't available any more.",
   forbidden: "That conversation isn't yours.",
   invalid_range: "Where this was learned isn't recorded properly.",
   error: "Couldn't read where this was learned. Try again in a moment."
};

interface ListState {
   items: MemoryRecord[];
   offset: number;
   hasMore: boolean;
   loaded: boolean;
   stale: boolean;
   req: number; // the page wanted (0: none)
   more: boolean; // that page continues the list
   error: string;
   failedMore: boolean; // the page that failed continued the list (its retry does too)
}

const fresh = (): ListState => ({
   items: [],
   offset: 0,
   hasMore: false,
   loaded: false,
   stale: false,
   req: 0,
   more: false,
   error: "",
   failedMore: false
});

const pct = (c: number): string => `${Math.round(c * 100)}%`;
const plural = (n: number, one: string, many: string): string =>
   `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function el<K extends keyof HTMLElementTagNameMap>(
   tag: K,
   cls: string,
   text?: string
): HTMLElementTagNameMap[K] {
   const e = document.createElement(tag);
   e.className = cls;
   if (text !== undefined) e.textContent = text;
   return e;
}

/* `key`: where the keyboard comes back to after a redraw (render keeps focus by it). */
function textButton(
   cls: string,
   text: string,
   onClick: () => void,
   key?: string
): HTMLButtonElement {
   const b = el("button", cls, text);
   b.type = "button";
   if (key) b.dataset.key = key;
   b.addEventListener("click", onClick);
   return b;
}

function readSorts(): Record<string, string> {
   try {
      const v: unknown = JSON.parse(localStorage.getItem(SORT_KEY) ?? "{}");
      return v && typeof v === "object" ? (v as Record<string, string>) : {};
   } catch {
      return {};
   }
}

export function mountBrowseView(opts: BrowseOptions): BrowseView {
   const root = el("div", "mbrowse");
   root.tabIndex = -1; // where the keyboard waits when the control it was on goes
   /* An image a quoted reply names from another site loads on its click, as in the conversation. */
   const disposeGate = wireImageGate(root);

   let kind: MemoryKind = "facts";
   let query = "";
   let shownNow = false;
   let online = true;
   let tz: string | undefined;
   let totals: Record<MemoryKind, number> | null = null;
   const lists: Record<MemoryKind, ListState> = {
      facts: fresh(),
      preferences: fresh(),
      summaries: fresh(),
      entities: fresh()
   };
   const sorts = readSorts();
   const sortOf = (k: MemoryKind): string | undefined => {
      const options = SORTS[k];
      if (!options) return undefined;
      const s = sorts[k];
      return options.some(([v]) => v === s) ? s : options[0][0];
   };
   let search: { req: number; result: MemorySearch | null; error: string } = {
      req: 0,
      result: null,
      error: ""
   };
   /* Memory changed (or the link came back) since the search ran: run it again when shown. */
   let searchStale = false;
   let searchTimer = 0;
   /* The row open (one at a time): `${kind}:${id}`. */
   let openKey = "";
   /* A fact's source messages, by fact id. */
   const sources = new Map<number, { req: number; source: MemorySource | null }>();
   /* An entity whose relations are all shown. */
   const allRelations = new Set<number>();

   const when = (s: number): string => (s > 0 ? relativeTime(s, tz) : "");

   /* --- reading ------------------------------------------------------------- */
   const load = (k: MemoryKind, more = false): void => {
      const st = lists[k];
      const req = opts.listMemory(k, more ? st.offset : 0, sortOf(k));
      st.req = req;
      st.more = more;
      st.error = req ? "" : NOT_CONNECTED;
      if (!more) st.stale = false;
      render();
   };

   const runSearch = (): void => {
      if (!query) return;
      if (new TextEncoder().encode(query).length > SEARCH_MAX_BYTES) {
         search = { req: 0, result: null, error: "That's too long to search. Try fewer words." };
         render();
         return;
      }
      const req = opts.search(query);
      searchStale = false;
      search = { req, result: null, error: req ? "" : NOT_CONNECTED };
      render();
   };

   /* --- rows ---------------------------------------------------------------- */
   const meta = (...parts: Array<string | undefined>): HTMLElement =>
      el("span", "mbrowse-meta", parts.filter(Boolean).join(" · "));

   const row = (key: string, main: HTMLElement[], details?: () => HTMLElement): HTMLElement => {
      const li = el("li", "mbrowse-row");
      const open = openKey === key && !!details;
      if (!details) {
         const body = el("div", "mbrowse-head");
         body.append(...main);
         li.append(body);
         return li;
      }
      const head = textButton("mbrowse-head", "", () => {
         openKey = openKey === key ? "" : key;
         render();
         root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
      });
      head.dataset.key = key;
      head.setAttribute("aria-expanded", open ? "true" : "false");
      head.append(...main);
      li.append(head);
      li.classList.toggle("open", open);
      if (open && details) li.append(details());
      return li;
   };

   const factRow = (f: MemoryFact): HTMLElement =>
      row(
         `facts:${f.id}`,
         [
            el("span", "mbrowse-text", f.text),
            meta(f.kind ? LEARNED_HOW[f.kind] : undefined, pct(f.confidence), when(f.createdAt))
         ],
         /* A search's facts carry no usage or source: nothing to open. */
         f.accessCount !== undefined || f.sourceConversationId ? () => factDetails(f) : undefined
      );

   const factDetails = (f: MemoryFact): HTMLElement => {
      const box = el("div", "mbrowse-details");
      if (f.accessCount !== undefined) {
         const used =
            f.accessCount > 0
               ? `Used in ${plural(f.accessCount, "reply", "replies")}${f.lastAccessed ? `, last ${when(f.lastAccessed)}` : ""}.`
               : "Not used in a reply yet.";
         box.append(el("p", "mbrowse-note", used));
      }
      const src = sources.get(f.id);
      const ask = (): void => {
         const req = opts.source(f.id);
         if (req) sources.set(f.id, { req, source: null });
         else sources.delete(f.id);
         render();
      };
      if (src?.source) {
         box.append(sourceBox(src.source));
         /* A read that failed for now (not one with nothing to show) can be tried again. */
         if (src.source.reason === "error") {
            const acts = el("div", "mbrowse-actions");
            acts.append(textButton("mbrowse-act", "Try again", ask, `source:${f.id}`));
            box.append(acts);
         }
      } else if (f.sourceConversationId) {
         const acts = el("div", "mbrowse-actions");
         acts.append(
            textButton(
               "mbrowse-act",
               src ? "Reading…" : "Show where it was learned",
               () => {
                  if (!sources.get(f.id)) ask();
               },
               `source:${f.id}`
            )
         );
         box.append(acts);
      }
      return box;
   };

   const sourceBox = (s: MemorySource): HTMLElement => {
      const box = el("div", "mbrowse-source");
      if (s.reason) {
         box.append(el("p", "mbrowse-note", SOURCE_REASONS[s.reason] ?? SOURCE_REASONS.error));
         return box;
      }
      if (s.messages.length === 0)
         box.append(el("p", "mbrowse-note", "Nothing from that conversation to show."));
      for (const m of s.messages) {
         const msg = el("div", `mbrowse-msg ${m.role}`);
         msg.append(el("span", "mbrowse-who", m.role === "user" ? "You" : "Reply"));
         /* A reply's visual is named, not drawn: its code would show as text. What the user
            typed shows as typed. */
         const segs =
            m.role === "assistant"
               ? splitVisualSegments(m.text)
               : [{ kind: "text" as const, content: m.text }];
         for (const seg of segs) {
            if (seg.kind === "visual") {
               msg.append(el("p", "mbrowse-note", `A visual: ${seg.visual.title || "untitled"}`));
               continue;
            }
            const text = el("div", "mbrowse-msg-text");
            text.innerHTML = renderMarkdown(seg.content, { user: m.role === "user" });
            msg.append(text);
         }
         box.append(msg);
      }
      const conv = s.conversationId;
      if (conv) {
         const acts = el("div", "mbrowse-actions");
         acts.append(textButton("mbrowse-act", "Open the conversation", () => opts.open(conv)));
         box.append(acts);
      }
      return box;
   };

   const prefRow = (p: MemoryPreference): HTMLElement =>
      row(`preferences:${p.id}`, [
         el("span", "mbrowse-text", p.value || p.category),
         meta(
            p.category,
            pct(p.confidence),
            when(p.updatedAt),
            p.reinforcements > 1 ? `${p.reinforcements}×` : undefined
         )
      ]);

   const summaryRow = (s: MemorySummary): HTMLElement => {
      const key = `summaries:${s.id}`;
      const text = el("span", "mbrowse-text mbrowse-clamp", s.text);
      const parts = [
         text,
         meta(
            when(s.createdAt),
            s.messageCount !== undefined ? plural(s.messageCount, "message", "messages") : undefined
         )
      ];
      if (s.topics.length) {
         const topics = el("span", "mbrowse-topics");
         for (const t of s.topics) topics.append(el("span", "mbrowse-topic", t));
         parts.push(topics);
      }
      /* Opening it shows the whole summary (the row clamps it). */
      return row(key, parts, () => el("div", "mbrowse-details"));
   };

   const entityRow = (e: MemoryEntity): HTMLElement =>
      row(
         `entities:${e.id}`,
         [
            el("span", "mbrowse-text", e.isSelf ? `${e.name} (you)` : e.name),
            meta(e.type || undefined, plural(e.mentions, "mention", "mentions"))
         ],
         () => entityDetails(e)
      );

   const relationLine = (r: MemoryEntity["relations"][number]): HTMLElement => {
      const li = el("li", "mbrowse-rel");
      const arrow = el("span", "mbrowse-dir", r.out ? "→" : "←");
      arrow.setAttribute("aria-hidden", "true");
      /* Which way it points, said as well as drawn. */
      const said = el("span", "mbrowse-sr", r.out ? "outgoing: " : "incoming: ");
      const dates =
         r.validFrom && r.validTo
            ? `${isoDate(r.validFrom, tz)} to ${isoDate(r.validTo, tz)}`
            : r.validFrom
              ? `since ${isoDate(r.validFrom, tz)}`
              : r.validTo
                ? `until ${isoDate(r.validTo, tz)}`
                : "";
      li.append(
         arrow,
         said,
         " ",
         el("span", "mbrowse-verb", r.relation.replace(/_/g, " ")),
         " ",
         el("span", "mbrowse-obj", r.object)
      );
      const tail = [r.mentions > 1 ? `× ${r.mentions}` : "", dates].filter(Boolean).join(" · ");
      if (tail) li.append(" ", el("span", "mbrowse-meta", tail));
      return li;
   };

   const entityDetails = (e: MemoryEntity): HTMLElement => {
      const box = el("div", "mbrowse-details");
      const facts: string[] = [];
      if (e.firstSeen) facts.push(`First mentioned ${when(e.firstSeen)}.`);
      if (e.aliases > 0)
         facts.push(`Also known by ${plural(e.aliases, "other name", "other names")}.`);
      if (facts.length) box.append(el("p", "mbrowse-note", facts.join(" ")));
      if (e.relations.length) {
         const all = allRelations.has(e.id);
         const ul = el("ul", "mbrowse-rels");
         for (const r of all ? e.relations : e.relations.slice(0, RELATIONS_SHOWN))
            ul.append(relationLine(r));
         box.append(ul);
         const hidden = e.relations.length - RELATIONS_SHOWN;
         if (hidden > 0) {
            box.append(
               textButton(
                  "mbrowse-act",
                  all ? "Show fewer" : `${hidden} more`,
                  () => {
                     if (all) allRelations.delete(e.id);
                     else allRelations.add(e.id);
                     render();
                  },
                  `rels:${e.id}`
               )
            );
         }
         const unsent = e.relationsTotal - e.relations.length;
         if (unsent > 0)
            box.append(
               el(
                  "p",
                  "mbrowse-note",
                  `${plural(unsent, "more relation", "more relations")} not loaded.`
               )
            );
      } else {
         box.append(el("p", "mbrowse-note", "No relations recorded."));
      }
      return box;
   };

   const rowFor = (k: MemoryKind, item: MemoryRecord): HTMLElement =>
      k === "facts"
         ? factRow(item as MemoryFact)
         : k === "preferences"
           ? prefRow(item as MemoryPreference)
           : k === "summaries"
             ? summaryRow(item as MemorySummary)
             : entityRow(item as MemoryEntity);

   /* --- render -------------------------------------------------------------- */
   const note = (text: string, retry?: () => void): HTMLElement => {
      const p = el("p", "mbrowse-empty", text);
      if (retry) p.append(" ", textButton("mbrowse-act", "Try again", retry));
      return p;
   };

   const renderList = (): HTMLElement[] => {
      const st = lists[kind];
      const out: HTMLElement[] = [];
      const bar = el("div", "mbrowse-bar");
      /* DAWN's entity count includes merged aliases, which the list folds in: no "of". */
      const total = kind === "entities" ? undefined : totals?.[kind];
      bar.append(
         el(
            "span",
            "mbrowse-count",
            st.loaded && total !== undefined
               ? `Showing ${Math.min(st.items.length, total).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`
               : ""
         )
      );
      const options = SORTS[kind];
      if (options) {
         const label = el("label", "mbrowse-sort", "Sort ");
         const select = el("select", "mbrowse-select");
         select.dataset.key = "sort";
         for (const [v, t] of options) {
            const o = el("option", "", t);
            o.value = v;
            select.append(o);
         }
         select.value = sortOf(kind) ?? "";
         select.addEventListener("change", () => {
            sorts[kind] = select.value;
            try {
               localStorage.setItem(SORT_KEY, JSON.stringify(sorts));
            } catch {
               /* blocked */
            }
            openKey = "";
            load(kind);
         });
         label.append(select);
         bar.append(label);
      }
      out.push(bar);
      if (!st.loaded) {
         out.push(
            st.error ? note(st.error, online ? () => load(kind) : undefined) : note("Reading…")
         );
         return out;
      }
      if (st.items.length === 0) {
         out.push(note(st.error || EMPTY[kind]));
         return out;
      }
      const ul = el("ul", "mbrowse-list");
      for (const item of st.items) ul.append(rowFor(kind, item));
      out.push(ul);
      if (st.error) out.push(note(st.error, online ? () => load(kind, st.failedMore) : undefined));
      else if (st.req)
         out.push(note("Reading…")); // a page, or the list read again (a new sort)
      else if (st.hasMore)
         out.push(textButton("mbrowse-more", "Show more", () => load(kind, true), "more"));
      return out;
   };

   /* The search's matches of the kind on screen (DAWN answers every kind at once; switching
      tabs shows another kind's without asking again). */
   const renderSearch = (): HTMLElement[] => {
      if (search.error) return [note(search.error)];
      const r = search.result;
      if (!r) return [note("Searching…")];
      if (r.error) return [note(r.error, online ? runSearch : undefined)];
      const items = r[kind] as MemoryRecord[];
      const name = KIND_NAMES[kind].toLowerCase();
      if (items.length === 0) return [note(`No ${name} match “${query}”.`)];
      const ul = el("ul", "mbrowse-list");
      for (const item of items) ul.append(rowFor(kind, item));
      const out: HTMLElement[] = [ul];
      if (r.truncated[kind])
         out.push(note(`More ${name} than shown. Add a word to narrow it down.`));
      return out;
   };

   function render(): void {
      if (!shownNow) return;
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && root.contains(active);
      const focusedKey = inside ? active.dataset.key : undefined;
      root.replaceChildren(...(query ? renderSearch() : renderList()));
      if (!inside) return;
      /* The same control again, else the browser itself (a control that's gone, Show more while
         its page is read), so the keyboard stays here rather than dropping to the page. */
      const again = focusedKey
         ? root.querySelector<HTMLElement>(`[data-key="${CSS.escape(focusedKey)}"]`)
         : null;
      (again ?? root).focus();
   }

   /* --- the view ------------------------------------------------------------ */
   return {
      el: root,
      setKind(k) {
         if (k === kind) return;
         kind = k;
         openKey = "";
         const st = lists[k];
         if (shownNow && !query && (!st.loaded || st.stale) && !st.req) load(k);
         else render();
      },
      setQuery(q) {
         const trimmed = q.trim();
         if (trimmed === query) return;
         query = trimmed;
         openKey = "";
         window.clearTimeout(searchTimer);
         search = { req: 0, result: null, error: "" };
         if (!query) {
            const st = lists[kind];
            if (shownNow && (!st.loaded || st.stale) && !st.req) load(kind);
            else render();
            return;
         }
         render();
         searchTimer = window.setTimeout(runSearch, SEARCH_DEBOUNCE_MS);
      },
      shown(on) {
         shownNow = on;
         if (!on) return;
         const st = lists[kind];
         if (query) {
            if ((!search.result || searchStale) && !search.req) runSearch();
            else render();
         } else if ((!st.loaded || st.stale) && !st.req) load(kind);
         else render();
      },
      setTotals(t) {
         if (JSON.stringify(t) === JSON.stringify(totals)) return; // the same counts: nothing to redraw
         totals = t;
         render();
      },
      page(id, k, p) {
         const st = lists[k];
         if (id !== st.req) return; // one the view has moved on from
         st.req = 0;
         if (p.error) {
            st.error = p.error;
            st.failedMore = st.more;
         } else {
            /* A page read after memory changed can repeat a row that moved across its edge. */
            const seen = new Set(st.items.map((i) => i.id));
            st.items = st.more ? [...st.items, ...p.items.filter((i) => !seen.has(i.id))] : p.items;
            st.offset = (st.more ? st.offset : 0) + p.taken;
            /* A full last page reads as more: the empty one after it is the end. */
            st.hasMore = p.hasMore && p.items.length > 0;
            st.loaded = true;
            st.error = "";
            if (!st.more) allRelations.clear();
         }
         st.more = false;
         if (k === kind && !query) render();
      },
      searched(id, result) {
         if (id !== search.req) return;
         search = { req: 0, result, error: "" };
         if (query) render();
      },
      source(id, s) {
         for (const [factId, v] of sources) {
            if (v.req !== id) continue;
            sources.set(factId, { req: 0, source: s });
            render();
            return;
         }
      },
      changed() {
         /* A fact's source doesn't change: an excerpt being read stays. */
         for (const k of Object.keys(lists) as MemoryKind[]) lists[k].stale = true;
         searchStale = true;
         const st = lists[kind];
         /* Re-read now only where nothing moves under the user. */
         if (shownNow && !query && !openKey && st.offset <= PAGE && !st.req) load(kind);
      },
      linkDown() {
         online = false;
         for (const st of Object.values(lists)) {
            st.req = 0;
            st.more = false;
            if (!st.loaded) st.error = NOT_CONNECTED;
         }
         if (search.req) search = { req: 0, result: null, error: NOT_CONNECTED };
         for (const [factId, v] of sources) if (v.req) sources.delete(factId);
         render();
      },
      linkUp() {
         online = true;
         for (const st of Object.values(lists)) {
            st.stale = true;
            if (!st.loaded) st.error = "";
         }
         searchStale = true;
         if (!shownNow) return;
         if (query) runSearch();
         else if (!lists[kind].req) load(kind);
      },
      setTimezone(zone) {
         tz = zone;
         render();
      },
      destroy() {
         window.clearTimeout(searchTimer);
         disposeGate();
         root.remove();
      }
   };
}
