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
      forgetRecord: (kind, key, noNear) => (
         asked.push(`forget:${kind}:${key}${noNear ? ":nonear" : ""}`),
         true
      ),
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

describe("forgetting from the browser", () => {
   const confirm = (): void =>
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Forget")!
         .click();

   it("asks first, then says what went, and reviews the similar ones", () => {
      const { view, asked, rows, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", { items: [fact(1), fact(2)], taken: 2, hasMore: false });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      expect(asked.some((a) => a.startsWith("forget:"))).toBe(false); // the confirm comes first
      confirm();
      expect(asked.at(-1)).toBe("forget:facts:1");
      expect(button("Forgetting…")?.disabled).toBe(true);
      view.forgotten({
         kind: "facts",
         key: 1,
         ok: true,
         copies: 1,
         copyIds: [2],
         restoredCount: 1,
         restored: ["An older value"],
         near: [{ id: 7, text: "Similar one" }],
         nearMore: 0
      });
      expect(rows()).toEqual([]); // it and its copy
      expect(view.el.textContent).toContain(
         "Forgotten, with 1 copy in the same words. “An older value” is current again. 1 similar memory is still stored."
      );
      button("Review them")!.click();
      button("Forget")!.click(); // no confirm in the review
      expect(asked.at(-1)).toBe("forget:facts:7:nonear");
      view.forgotten({
         kind: "facts",
         key: 7,
         ok: true,
         copies: 0,
         copyIds: [],
         restoredCount: 0,
         restored: [],
         near: [],
         nearMore: 0
      });
      expect(view.el.querySelector(".mbrowse-after")?.textContent).toContain("Forgotten");
   });

   it("a refusal hands the row back with DAWN's reason", () => {
      const { view, rows, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", { items: [fact(1)], taken: 1, hasMore: false });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      view.forgotten({
         kind: "facts",
         key: 1,
         ok: false,
         error: "Memory is busy with another change; try again shortly",
         copies: 0,
         copyIds: [],
         restoredCount: 0,
         restored: [],
         near: [],
         nearMore: 0
      });
      expect(rows()).toEqual(["Fact 1"]);
      expect(button("Forget")?.disabled).toBe(false);
      expect(view.el.textContent).toContain("Memory is busy with another change");
   });
});

describe("forgets after the logic review", () => {
   const confirm = (): void =>
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Forget")!
         .click();
   const done = (kind: MemoryKind, key: number) => ({
      kind,
      key,
      ok: true,
      copies: 0,
      copyIds: [],
      restoredCount: 0,
      restored: [],
      near: [],
      nearMore: 0
   });

   it("a reply landing after a tab switch leaves that tab alone", () => {
      const { view, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", { items: [fact(1)], taken: 1, hasMore: false });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      view.setKind("summaries");
      view.forgotten(done("facts", 1));
      expect(view.el.querySelector(".mbrowse-after")).toBeNull();
   });

   it("forgetting a person or thing reads the list again (others' relations named it)", () => {
      const { view, asked, button, last } = setup();
      view.shown(true);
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
               relations: [],
               relationsTotal: 0
            }
         ],
         taken: 1,
         hasMore: false
      });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      const n = asked.filter((a) => a.startsWith("list:entities")).length;
      view.forgotten(done("entities", 5));
      expect(asked.filter((a) => a.startsWith("list:entities"))).toHaveLength(n + 1);
   });
});

describe("forgets after Copilot's review", () => {
   const confirm = (): void =>
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Forget")!
         .click();
   const ok = (key: number, over: Record<string, unknown> = {}) => ({
      kind: "facts" as const,
      key,
      ok: true,
      copies: 0,
      copyIds: [],
      restoredCount: 0,
      restored: [],
      near: [],
      nearMore: 0,
      ...over
   });

   it("a page emptied by forgets, with more to read, reads again", () => {
      const { view, asked, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", { items: [fact(1)], taken: 1, hasMore: true });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      const n = asked.filter((a) => a.startsWith("list:facts:0")).length;
      view.forgotten(ok(1));
      expect(asked.filter((a) => a.startsWith("list:facts:0"))).toHaveLength(n + 1);
      expect(view.el.textContent).not.toContain("No facts yet");
   });

   it("a forget that brought an older value back runs the search again", async () => {
      const { view, asked, button, last } = setup();
      view.shown(true);
      view.setQuery("trip");
      await new Promise((r) => setTimeout(r, 350));
      view.searched(last(), {
         facts: [fact(3, { text: "A trip" })],
         preferences: [],
         summaries: [],
         entities: [],
         truncated: { facts: false, preferences: false, summaries: false, entities: false }
      });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      const n = asked.filter((a) => a === "search:trip").length;
      view.forgotten(ok(3, { restoredCount: 1, restored: ["An older trip"] }));
      expect(asked.filter((a) => a === "search:trip")).toHaveLength(n + 1);
   });
});

describe("forgets after Copilot's second round", () => {
   const confirm = (): void =>
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Forget")!
         .click();
   const ok = (key: number, over: Record<string, unknown> = {}) => ({
      kind: "facts" as const,
      key,
      ok: true,
      copies: 0,
      copyIds: [],
      restoredCount: 0,
      restored: [],
      near: [],
      nearMore: 0,
      ...over
   });
   const searched = async (
      view: ReturnType<typeof setup>["view"],
      last: () => number,
      truncated: boolean
   ): Promise<void> => {
      view.setQuery("trip");
      await new Promise((r) => setTimeout(r, 350));
      view.searched(last(), {
         facts: [fact(3, { text: "A trip" })],
         preferences: [],
         summaries: [],
         entities: [],
         truncated: { facts: truncated, preferences: false, summaries: false, entities: false }
      });
   };

   it("a truncated search emptied by forgets runs again", async () => {
      const { view, asked, button, last } = setup();
      view.shown(true);
      await searched(view, last, true);
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      const n = asked.filter((a) => a === "search:trip").length;
      view.forgotten(ok(3));
      expect(asked.filter((a) => a === "search:trip")).toHaveLength(n + 1);
   });

   it("a reply after a new search leaves the new search's note and rows alone", async () => {
      const { view, button, last } = setup();
      view.shown(true);
      await searched(view, last, false);
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      view.setQuery("other");
      view.forgotten(ok(3));
      await new Promise((r) => setTimeout(r, 350));
      view.searched(last(), {
         facts: [fact(8, { text: "Other" })],
         preferences: [],
         summaries: [],
         entities: [],
         truncated: { facts: false, preferences: false, summaries: false, entities: false }
      });
      expect(view.el.querySelector(".mbrowse-after")).toBeNull();
   });

   it("the review's Forget, while waiting, leaves the keyboard on the browser", () => {
      const { view, button, last } = setup();
      view.shown(true);
      view.page(last(), "facts", { items: [fact(1)], taken: 1, hasMore: false });
      view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
      button("Forget")!.click();
      confirm();
      view.forgotten(ok(1, { near: [{ id: 7, text: "Similar" }] }));
      button("Review them")!.click();
      const near = button("Forget")!;
      near.focus();
      near.click();
      expect(document.activeElement).toBe(view.el);
   });
});

it("a summary's confirm names it by its opening words", () => {
   const { view, button, last } = setup();
   view.shown(true);
   view.setKind("summaries");
   view.page(last(), "summaries", {
      items: [{ id: 4, text: "Planned the spring trip. ".repeat(10), topics: [], createdAt: 0 }],
      taken: 1,
      hasMore: false
   });
   view.el.querySelector<HTMLButtonElement>(".mbrowse-head")!.click();
   button("Forget")!.click();
   const body = document.querySelector(".dialog-card")?.textContent ?? "";
   expect(body).toContain("“Planned the spring trip.");
   expect(body).toContain("…” will be forgotten.");
});
