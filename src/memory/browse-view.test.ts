// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { mountBrowseView } from "./browse-view.ts";
import type { MemoryFact, MemoryKind } from "../ingest/memory-browse.ts";

/* The memory browser: pages, a stale reply dropped, search, and a fact's source. */

const fact = (id: number, over: Partial<MemoryFact> = {}): MemoryFact => ({
   id,
   text: `Fact ${id}`,
   confidence: 0.9,
   createdAt: 1_700_000_000,
   ...over
});

function setup() {
   const asked: string[] = [];
   let seq = 0;
   const view = mountBrowseView({
      listMemory: (kind: MemoryKind, offset: number, sort?: string) => (
         asked.push(`list:${kind}:${offset}:${sort ?? ""}`),
         ++seq
      ),
      search: (q) => (asked.push(`search:${q}`), ++seq),
      source: (id) => (asked.push(`source:${id}`), ++seq),
      open: (id) => void asked.push(`open:${id}`)
   });
   document.body.append(view.el);
   const rows = (): string[] =>
      [...view.el.querySelectorAll(".mbrowse-text")].map((e) => e.textContent ?? "");
   const button = (text: string): HTMLButtonElement | undefined =>
      [...view.el.querySelectorAll<HTMLButtonElement>("button")].find(
         (b) => b.textContent === text
      );
   return { view, asked, rows, button, last: () => seq };
}

afterEach(() => {
   document.body.replaceChildren();
   localStorage.clear();
});

describe("the memory browser", () => {
   it("reads when shown, pages on, and ends at an empty page", () => {
      const { view, asked, rows, button, last } = setup();
      expect(asked).toEqual([]); // nothing until shown
      view.shown(true);
      expect(asked).toEqual(["list:facts:0:confidence"]);
      view.page(last(), "facts", { items: [fact(1), fact(2)], taken: 2, hasMore: true });
      expect(rows()).toEqual(["Fact 1", "Fact 2"]);
      button("Show more")!.click();
      expect(asked.at(-1)).toBe("list:facts:2:confidence");
      view.page(last(), "facts", { items: [], taken: 0, hasMore: true }); // a full last page's follow-up
      expect(rows()).toEqual(["Fact 1", "Fact 2"]);
      expect(button("Show more")).toBeUndefined();
   });

   it("drops a reply to a request it has moved on from", () => {
      const { view, asked, rows, last } = setup();
      view.shown(true);
      const first = last();
      const select = view.el.querySelector<HTMLSelectElement>(".mbrowse-select")!;
      select.value = "created_desc";
      select.dispatchEvent(new Event("change"));
      expect(asked.at(-1)).toBe("list:facts:0:created_desc");
      view.page(first, "facts", { items: [fact(9)], taken: 1, hasMore: false }); // the old sort's
      expect(rows()).toEqual([]);
      view.page(last(), "facts", { items: [fact(5)], taken: 1, hasMore: false });
      expect(rows()).toEqual(["Fact 5"]);
   });

   it("searches the kind on screen, and says when it had more than it sent", async () => {
      const { view, asked, last } = setup();
      view.shown(true);
      view.setQuery("trip");
      await new Promise((r) => setTimeout(r, 350)); // the debounce
      expect(asked.at(-1)).toBe("search:trip");
      view.searched(last(), {
         facts: [fact(3, { text: "A trip" })],
         preferences: [],
         summaries: [],
         entities: [],
         truncated: { facts: true, preferences: false, summaries: false, entities: false }
      });
      expect(view.el.textContent).toContain("A trip");
      expect(view.el.textContent).toContain("More facts than shown. Add a word to narrow it down.");
      /* Another tab shows its own kind's matches, without asking again. */
      const asked0 = asked.length;
      view.setKind("summaries");
      expect(view.el.textContent).toContain("No summaries match “trip”.");
      expect(asked.length).toBe(asked0);
   });

   it("a fact opens to where it was learned, and the source's messages", () => {
      const { view, asked, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", {
         items: [fact(3, { sourceConversationId: 42, accessCount: 2 })],
         taken: 1,
         hasMore: false
      });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      expect(view.el.textContent).toContain("Used in 2 replies");
      button("Show where it was learned")!.click();
      expect(asked.at(-1)).toBe("source:3");
      view.source(last(), {
         conversationId: 42,
         messages: [{ id: 1, role: "user", text: "We're **planning** <b>a trip</b>", at: 0 }]
      });
      const msg = view.el.querySelector(".mbrowse-msg-text")!;
      expect(msg.querySelector("strong")?.textContent).toBe("planning");
      expect(msg.querySelector("b")).toBeNull(); // typed HTML shows as text
      button("Open the conversation")!.click();
      expect(asked.at(-1)).toBe("open:42");
   });
});

describe("the browser, after Copilot's review", () => {
   it("while a new sort loads, no Show more; a failed reload retries the first page", () => {
      const { view, asked, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", { items: [fact(1)], taken: 1, hasMore: true });
      const select = view.el.querySelector<HTMLSelectElement>(".mbrowse-select")!;
      select.value = "created_desc";
      select.dispatchEvent(new Event("change"));
      expect(button("Show more")).toBeUndefined();
      view.page(last(), "facts", { items: [], taken: 0, hasMore: false, error: "Busy" });
      button("Try again")!.click();
      expect(asked.at(-1)).toBe("list:facts:0:created_desc");
   });

   it("a source that failed for now can be tried again; a user's typed visual tag stays", () => {
      const { view, asked, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", {
         items: [fact(3, { sourceConversationId: 42 })],
         taken: 1,
         hasMore: false
      });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Show where it was learned")!.click();
      view.source(last(), { messages: [], reason: "error" });
      button("Try again")!.click();
      expect(asked.filter((a) => a === "source:3")).toHaveLength(2);
      view.source(last(), {
         messages: [
            {
               id: 1,
               role: "user",
               text: '<dawn-visual title="x" type="svg"></dawn-visual> hi',
               at: 0
            }
         ]
      });
      expect(view.el.querySelector(".mbrowse-msg-text")?.textContent).toContain("<dawn-visual");
   });

   it("a search hidden while memory changed runs again when shown", async () => {
      const { view, asked, last } = setup();
      view.shown(true);
      view.setQuery("trip");
      await new Promise((r) => setTimeout(r, 350));
      view.searched(last(), {
         facts: [],
         preferences: [],
         summaries: [],
         entities: [],
         truncated: { facts: false, preferences: false, summaries: false, entities: false }
      });
      view.shown(false);
      view.changed();
      const n = asked.filter((a) => a === "search:trip").length;
      view.shown(true);
      expect(asked.filter((a) => a === "search:trip")).toHaveLength(n + 1);
   });
});

describe("the browser for keyboard and screen-reader users", () => {
   it("keeps focus through a redraw, and says which way a relation points", () => {
      const { view, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", { items: [fact(1)], taken: 1, hasMore: true });
      const select = view.el.querySelector<HTMLSelectElement>(".mbrowse-select")!;
      select.focus();
      select.value = "created_desc";
      select.dispatchEvent(new Event("change"));
      expect(document.activeElement).toBe(view.el.querySelector(".mbrowse-select"));
      view.page(last(), "facts", { items: [fact(2)], taken: 1, hasMore: true });
      button("Show more")!.focus();
      button("Show more")!.click(); // it goes while its page is read
      expect(document.activeElement).toBe(view.el);
      view.setKind("entities");
      view.page(last(), "entities", {
         items: [
            {
               id: 5,
               name: "Robin",
               type: "person",
               mentions: 2,
               aliases: 0,
               isSelf: false,
               relations: [
                  { relation: "works_at", object: "Acme", objectId: 3, out: false, mentions: 1 }
               ],
               relationsTotal: 1
            }
         ],
         taken: 1,
         hasMore: false
      });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      expect(view.el.querySelector(".mbrowse-rel")?.textContent).toContain("incoming:");
   });
});
