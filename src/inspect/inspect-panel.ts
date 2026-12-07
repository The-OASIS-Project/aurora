/* The explore mode's detail panel: the focused memory (or where to start), its lists, and what
   DAWN's memory says about them. Lists show ids, or names where DAWN sends names. With DAWN's
   `memory_items`, the panel also asks what the focused memory and its lists say (fact and summary
   text, an entity's type and history, relation predicates) and fills them in when the answer
   lands. Every DAWN string is bound as text: memory can hold an outsider's words. */

import type { FocusEntry, FocusInfo } from "../anchor/memory-focus.ts";
import type { MemoryItem } from "../ingest/memory-graph-wire.ts";
import { isoDate } from "../util/time.ts";

type Items = ReadonlyMap<string, MemoryItem>;

export interface InspectPanelOptions {
   /* What DAWN's memory says about these ids (resolves with what's known, possibly nothing). */
   items: (ids: readonly string[]) => Promise<Items>;
   /* The DAWN user's timezone for dates (browser-local until known). */
   timezone: () => string | undefined;
}

export function mountInspectPanel(
   panel: HTMLElement,
   opts: InspectPanelOptions
): { show(info: FocusInfo | null): void } {
   /* What DAWN said about the memories on the panel, kept through a rebuild (a graph re-read) so
      their text doesn't blink back to ids; only what the panel shows is kept. */
   let lastKnown = new Map<string, MemoryItem>();
   let render = 0; // the panel shown: an answer for an earlier one is dropped
   let shownItem: string | null = null; // the memory the panel shows ("" for where to start)

   const showDetails = (info: FocusInfo | null): void => {
      const token = ++render;
      panel.hidden = !info;
      if (!info) {
         panel.replaceChildren();
         shownItem = null;
         return;
      }
      const line = (cls: string, text: string): HTMLDivElement => {
         const d = document.createElement("div");
         d.className = cls;
         d.textContent = text;
         return d;
      };
      /* An entity with a name shows its id in the header. */
      const named = info.kind === "entity" && info.title !== info.idLabel;
      const heading = line(
         "inspect-heading",
         named ? `${info.heading} · ${info.idLabel}` : info.heading
      );
      const title = line("inspect-title", info.title);
      const body = line("inspect-body", "");
      const meta = line("inspect-meta", "");
      body.hidden = meta.hidden = true;
      const parts: HTMLElement[] = [heading, title, line("inspect-stats", info.stats), body, meta];
      const entries: Array<{ el: HTMLButtonElement; e: FocusEntry }> = [];
      for (const s of info.sections) {
         parts.push(line("inspect-section", s.title));
         const list = document.createElement("div");
         list.className = "inspect-list";
         for (const e of s.entries) {
            const b = button(e.label, "inspect-entry");
            b.dataset.node = String(e.node);
            list.append(b);
            entries.push({ el: b, e });
         }
         if (s.more > 0) list.append(line("inspect-more", `+${s.more} more`));
         parts.push(list);
      }
      /* A graph re-read rebuilds the same memory: stay where the reader was. Another memory
         opens at its top. */
      const scroll = info.itemId === shownItem ? panel.scrollTop : 0;
      shownItem = info.itemId;
      panel.replaceChildren(...parts);

      /* What to ask DAWN: the focus, the facts and summaries listed, the Related predicates. */
      const ids = new Set<string>();
      if (info.itemId) ids.add(info.itemId);
      for (const { e } of entries) {
         if (!e.itemId.startsWith("entity:")) ids.add(e.itemId);
         if (e.relationId) ids.add(e.relationId);
      }
      lastKnown = new Map([...lastKnown].filter(([id]) => ids.has(id)));
      const fill = (items: Items): void => {
         const tz = opts.timezone();
         const date = (t?: number): string => (t ? isoDate(t, tz) : "");
         const joined = (...p: Array<string | false | undefined>): string =>
            p.filter((x): x is string => !!x).join(" · ");
         const focus = items.get(info.itemId);
         if (focus?.kind === "entity") {
            body.textContent = focus.entityType ? capitalised(focus.entityType) : "";
            meta.textContent = joined(
               focus.mentions !== undefined && `Mentioned ${focus.mentions} times`,
               focus.firstSeen ? `first seen ${date(focus.firstSeen)}` : undefined,
               focus.lastSeen ? `last seen ${date(focus.lastSeen)}` : undefined
            );
         } else if (focus?.kind === "fact" || focus?.kind === "summary") {
            heading.textContent = `${info.heading} · ${info.idLabel}`;
            title.textContent = focus.kind === "summary" ? (focus.topics ?? "") : "";
            body.textContent = focus.text;
            meta.textContent =
               focus.kind === "fact"
                  ? joined(focus.learned && capitalised(focus.learned), date(focus.createdAt))
                  : joined(
                       focus.messages !== undefined && `${focus.messages} messages`,
                       date(focus.createdAt)
                    );
         }
         title.hidden = title.textContent === "";
         body.hidden = body.textContent === "";
         meta.hidden = meta.textContent === "";
         for (const { el, e } of entries) {
            const item = items.get(e.itemId);
            if (item?.kind === "fact" || item?.kind === "summary") {
               el.textContent = item.text;
               el.classList.add("inspect-entry-text");
            }
            const rel = e.relationId ? items.get(e.relationId) : undefined;
            if (rel?.kind === "relation") {
               /* Worded from the focus's side: "works at Bob" from its subject, "Bob works at"
                  from its object. */
               const pred = document.createElement("span");
               pred.className = "inspect-pred";
               pred.textContent = rel.relation.replaceAll("_", " ");
               const name = document.createTextNode(e.label);
               if (rel.a === info.itemId) el.replaceChildren(pred, " ", name);
               else el.replaceChildren(name, " ", pred);
            }
         }
      };
      fill(lastKnown);
      panel.scrollTop = scroll; // once the known text is back, so the height is too
      if (ids.size === 0) return;
      void opts.items([...ids]).then((items) => {
         if (token !== render) return; // the panel moved on
         for (const [id, item] of items) lastKnown.set(id, item);
         fill(lastKnown);
      });
   };
   return { show: showDetails };
}

function capitalised(s: string): string {
   return s.charAt(0).toUpperCase() + s.slice(1);
}

export function button(label: string, cls: string): HTMLButtonElement {
   const b = document.createElement("button");
   b.type = "button";
   b.className = cls;
   b.textContent = label;
   return b;
}
