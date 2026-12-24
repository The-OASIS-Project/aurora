// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createThoughts, type Thoughts } from "./thoughts.ts";

let scroll: HTMLElement;
let follow: ReturnType<typeof vi.fn<() => void>>;
let thoughts: Thoughts;

beforeEach(() => {
   vi.useFakeTimers();
   scroll = document.body.appendChild(document.createElement("div"));
   follow = vi.fn<() => void>();
   thoughts = createThoughts({ place: (el) => scroll.appendChild(el), follow });
});
afterEach(() => {
   thoughts.destroy();
   vi.useRealTimers();
   document.body.replaceChildren();
});

const pills = (): HTMLElement[] => [...scroll.querySelectorAll<HTMLElement>(".convo-thought")];
const label = (p: HTMLElement): string => p.querySelector(".convo-tool-chip")!.textContent ?? "";
const chip = (p: HTMLElement): HTMLButtonElement =>
   p.querySelector<HTMLButtonElement>(".convo-tool-chip")!;
const detail = (p: HTMLElement): HTMLElement =>
   p.querySelector<HTMLElement>(".convo-thought-detail")!;

describe("live reasoning", () => {
   it("thinks, ticking, then says how long, and opens to its text", () => {
      thoughts.start();
      expect(follow).toHaveBeenCalled();
      const [p] = pills();
      expect(label(p)).toBe("Thinking… 0s");
      expect(p.classList.contains("live")).toBe(true);
      thoughts.delta("Weigh **both** options.");
      vi.advanceTimersByTime(2100);
      expect(label(p)).toBe("Thinking… 2s");
      thoughts.end();
      expect(label(p)).toBe("Thought for 2.1s");
      expect(p.classList.contains("live")).toBe(false);
      expect(detail(p).hidden).toBe(true); // collapsed
      chip(p).click();
      expect(detail(p).querySelector("strong")?.textContent).toBe("both");
   });

   it("keeps an open pill and the conversation on the newest text as it streams", () => {
      thoughts.start();
      const [p] = pills();
      chip(p).click();
      follow.mockClear();
      Object.defineProperty(detail(p), "scrollHeight", { value: 500, configurable: true });
      thoughts.delta("more");
      vi.advanceTimersToNextFrame();
      expect(detail(p).scrollTop).toBe(500);
      expect(follow).toHaveBeenCalled();
   });

   it("lands the last words of an open pill at the bottom even when it ends before the frame", () => {
      thoughts.start();
      const [p] = pills();
      chip(p).click();
      Object.defineProperty(detail(p), "scrollHeight", { value: 800, configurable: true });
      follow.mockClear();
      thoughts.delta("the last words"); // its render is still waiting for a frame
      thoughts.end();
      expect(detail(p).textContent).toContain("the last words");
      expect(detail(p).scrollTop).toBe(800);
      expect(follow).toHaveBeenCalled();
   });

   it("puts the token count on the block it belongs to, or on a pill of its own", () => {
      thoughts.start();
      thoughts.end(); // OpenAI: no summary text
      thoughts.tokens(4096);
      const [p] = pills();
      expect(label(p)).toBe("Reasoned · 4,096 tokens");
      expect(chip(p).disabled).toBe(true); // nothing to open
      thoughts.settle();
      thoughts.tokens(512); // a later count with no block: a pill of its own
      expect(pills().map(label)).toEqual([
         "Reasoned · 4,096 tokens", // no time when it rounds to 0.0, as DAWN's page
         "Reasoned · 512 tokens"
      ]);
   });

   it("drops a block that ends with nothing to show once its step is done", () => {
      thoughts.start();
      thoughts.end();
      expect(pills()).toHaveLength(1); // kept until the step settles, for a count that may follow
      thoughts.settle();
      expect(pills()).toHaveLength(0);
   });

   it("a new block, or a reset, ends the live one, so nothing keeps ticking", () => {
      thoughts.start();
      thoughts.start();
      expect(pills().filter((p) => p.classList.contains("live"))).toHaveLength(1);
      thoughts.reset();
      expect(vi.getTimerCount()).toBe(0);
   });
});

describe("saved reasoning", () => {
   it("draws text, a count, or a legacy duration", () => {
      thoughts.saved({ content: "Because.", tokens: 120 });
      thoughts.saved({ tokens: 4096 });
      thoughts.saved({ content: "Old row.", duration: 2.4 });
      thoughts.saved({ content: "Quick.", duration: 0.04 }); // rounds to 0.0: no time
      expect(pills().map(label)).toEqual([
         "Thought · 120 tokens",
         "Reasoned · 4,096 tokens",
         "Thought for 2.4s",
         "Thought"
      ]);
      expect(chip(pills()[1]).disabled).toBe(true);
   });

   it("renders the reasoning as sanitised markdown", () => {
      thoughts.saved({ content: 'Hi <img src=x onerror="alert(1)"><script>x()</script>' });
      const [p] = pills();
      chip(p).click();
      expect(detail(p).querySelector("script")).toBeNull();
      expect(detail(p).querySelector("img[onerror]")).toBeNull();
   });
});
