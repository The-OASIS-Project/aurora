// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeListCard, type ListCard } from "./list-card.ts";

/* jsdom has no layout: the card's heights are given by hand. */
let host: HTMLElement;
let list: HTMLElement;
let card: ListCard;
let content = 0; // the list's content height
let hovered = false;

beforeEach(() => {
   vi.stubGlobal("innerHeight", 1000);
   host = document.body.appendChild(document.createElement("div"));
   list = host.appendChild(document.createElement("div"));
   Object.defineProperty(host, "offsetHeight", { get: () => 60 + Math.min(content, 400) });
   Object.defineProperty(list, "offsetHeight", { get: () => Math.min(content, 400) });
   Object.defineProperty(list, "scrollHeight", { get: () => content });
   const matches = host.matches.bind(host);
   vi.spyOn(host, "matches").mockImplementation((sel: string) =>
      sel === ":hover" ? hovered : matches(sel)
   );
   card = makeListCard(host, list, { storageKey: "test.listH" });
});
afterEach(() => {
   card.destroy();
   document.body.replaceChildren();
   localStorage.clear();
   hovered = false;
   vi.unstubAllGlobals();
});

describe("a list card's fit for the flow", () => {
   it("rests at its content (up to the default cap), and squeezes to the floor", () => {
      content = 180;
      expect(card.fit.resting()).toBe(60 + 180);
      expect(card.fit.min()).toBe(60 + 72);
   });

   it("shows there is more below when the flow squeezes it", () => {
      content = 180;
      card.refresh();
      expect(list.classList.contains("overflowing")).toBe(false);
      card.fit.cap(60 + 80); // an 80 px list
      expect(list.classList.contains("overflowing")).toBe(true);
      card.fit.cap(null);
      expect(list.classList.contains("overflowing")).toBe(false);
   });

   it("doesn't count rows laid out taller while hovered", () => {
      content = 180;
      expect(card.fit.resting()).toBe(240);
      hovered = true;
      content = 260; // the calendar wraps long locations on hover
      expect(card.fit.resting()).toBe(240);
      hovered = false;
      expect(card.fit.resting()).toBe(60 + 260); // read again once the pointer leaves
   });

   it("says when the user resizes it by its grip", () => {
      content = 180;
      const resized = vi.fn();
      card.fit.onResized!(resized);
      const grip = host.querySelector<HTMLElement>(".lcard-grip")!;
      grip.dispatchEvent(new PointerEvent("pointerdown", { button: 0, clientY: 300 }));
      window.dispatchEvent(new PointerEvent("pointerup"));
      expect(resized).toHaveBeenCalledOnce();
   });
});
