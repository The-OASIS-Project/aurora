// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { mountInspectPanel } from "./inspect-panel.ts";
import { placeable, summaryLabel } from "./memory-inspect.ts";
import type { FocusInfo } from "../anchor/memory-focus.ts";
import type { MemoryItem } from "../ingest/memory-graph-wire.ts";

type Items = ReadonlyMap<string, MemoryItem>;

/* A panel whose item requests the test answers by hand. */
function panel(): {
   el: HTMLElement;
   show: (info: FocusInfo | null) => void;
   answer: (items: MemoryItem[], first?: boolean) => Promise<void>;
   asked: string[][];
} {
   const el = document.createElement("div");
   const waiting: Array<(items: Items) => void> = [];
   const asked: string[][] = [];
   const view = mountInspectPanel(el, {
      items: (ids) => {
         asked.push([...ids]);
         return new Promise((resolve) => waiting.push(resolve));
      },
      timezone: () => "UTC"
   });
   /* Answers the newest request (or, `first`, the oldest still waiting). */
   const answer = async (items: MemoryItem[], first = false): Promise<void> => {
      (first ? waiting.shift() : waiting.pop())?.(new Map(items.map((i) => [i.itemId, i])));
      await Promise.resolve();
      await Promise.resolve();
   };
   return { el, show: view.show, answer, asked };
}

const acme: FocusInfo = {
   kind: "entity",
   itemId: "entity:412",
   idLabel: "E·412",
   heading: "ENTITY",
   title: "Acme",
   stats: "2 facts · 1 related entity · 0 summaries",
   sections: [
      {
         title: "Related",
         entries: [{ label: "Bob", node: 3, itemId: "entity:5", relationId: "relation:77" }],
         more: 0
      },
      {
         title: "Newest facts",
         entries: [{ label: "F·8502", node: 9, itemId: "fact:8502" }],
         more: 0
      }
   ]
};
const text = (el: HTMLElement, cls: string): string =>
   (el.querySelector(`.${cls}`) as HTMLElement).textContent ?? "";

describe("the explore panel", () => {
   it("names an entity, with its id in the header, and fills in what DAWN says", async () => {
      const p = panel();
      p.show(acme);
      expect(text(p.el, "inspect-heading")).toBe("ENTITY · E·412");
      expect(text(p.el, "inspect-title")).toBe("Acme");
      expect(p.asked[0]).toEqual(["entity:412", "relation:77", "fact:8502"]);
      await p.answer([
         {
            kind: "entity",
            itemId: "entity:412",
            name: "Acme",
            entityType: "organization",
            mentions: 4
         },
         {
            kind: "relation",
            itemId: "relation:77",
            relation: "works_at",
            a: "entity:5",
            b: "entity:412"
         },
         { kind: "fact", itemId: "fact:8502", text: "Acme makes rockets" }
      ]);
      expect(text(p.el, "inspect-body")).toBe("Organization");
      expect(text(p.el, "inspect-meta")).toBe("Mentioned 4 times");
      const [related, fact] = [...p.el.querySelectorAll<HTMLElement>(".inspect-entry")];
      expect(related.textContent).toBe("Bob works at"); // Acme is the relation's object
      expect(fact.textContent).toBe("Acme makes rockets");
   });

   it("words a relation from its subject's side", async () => {
      const p = panel();
      p.show({
         ...acme,
         sections: [acme.sections[0]]
      });
      await p.answer([
         {
            kind: "relation",
            itemId: "relation:77",
            relation: "works_at",
            a: "entity:412",
            b: "entity:5"
         }
      ]);
      expect(p.el.querySelector(".inspect-entry")?.textContent).toBe("works at Bob");
   });

   it("shows a fact's text instead of a title, with how it was learned", async () => {
      const p = panel();
      p.show({
         kind: "fact",
         itemId: "fact:8502",
         idLabel: "F·8502",
         heading: "FACT",
         title: "F·8502",
         stats: "About Acme",
         sections: []
      });
      await p.answer([
         {
            kind: "fact",
            itemId: "fact:8502",
            text: "Acme makes rockets",
            learned: "told, outside",
            createdAt: 1_760_000_000
         }
      ]);
      expect(text(p.el, "inspect-heading")).toBe("FACT · F·8502");
      expect((p.el.querySelector(".inspect-title") as HTMLElement).hidden).toBe(true);
      expect(text(p.el, "inspect-body")).toBe("Acme makes rockets");
      expect(text(p.el, "inspect-meta")).toBe("Told, outside · 2025-10-09"); // its conversation is in the stats line
   });

   it("drops an answer that lands after the focus moved, and keeps text through a rebuild", async () => {
      const p = panel();
      p.show(acme);
      p.show({ ...acme, itemId: "entity:9", title: "Other", sections: [] }); // moved on
      await p.answer([{ kind: "fact", itemId: "fact:8502", text: "STALE-ANSWER" }], true);
      expect(p.el.textContent).not.toContain("STALE-ANSWER");

      p.show(acme);
      await p.answer([{ kind: "fact", itemId: "fact:8502", text: "Acme makes rockets" }]);
      p.show(acme); // a graph re-read rebuilds it: the text is there before the answer
      expect(p.el.textContent).toContain("Acme makes rockets");
   });

   it("keeps its scroll when the same memory is rebuilt, and opens another at the top", () => {
      const p = panel();
      p.show(acme);
      p.el.scrollTop = 120;
      p.show(acme); // a graph re-read
      expect(p.el.scrollTop).toBe(120);
      p.show({ ...acme, itemId: "entity:9", title: "Other" }); // another memory
      expect(p.el.scrollTop).toBe(0);
   });
});

describe("a summary's label", () => {
   it("is its topics, or else its first five words", () => {
      expect(summaryLabel(" travel, plans ", "Planned the trip.")).toBe("travel, plans");
      expect(summaryLabel(undefined, "Planned the spring trip with the whole family")).toBe(
         "Planned the spring trip with…"
      );
      expect(summaryLabel("", "Short one")).toBe("Short one");
   });
});

describe("placing labels", () => {
   it("shows the focus, and leaves out a label overlapping one already placed", () => {
      const box = (x: number, y: number) => ({ x, y, w: 40, h: 12 });
      expect(placeable([box(0, 0), box(10, 4), box(100, 0), box(110, 6), box(0, 30)], 5)).toEqual([
         true,
         false, // over the focus
         true,
         false, // over the third
         true
      ]);
   });
});
