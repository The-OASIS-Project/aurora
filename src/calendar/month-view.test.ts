// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthView } from "./month-view.ts";
import { gridWindow, monthGrid } from "./month-model.ts";

const UTC = "UTC";
const at = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d, 12) / 1000;
const windowOf = (y: number, m: number) => gridWindow(monthGrid(y, m, UTC, 0));

afterEach(() => {
   vi.useRealTimers();
   document.body.replaceChildren();
});

function view() {
   const onRange = vi.fn();
   const v = new MonthView(
      { onRange, openEvent: vi.fn(), openSchedule: vi.fn(), colourOf: () => "", redraw: vi.fn() },
      0
   );
   return { v, onRange };
}

describe("the Month tab across a new month", () => {
   it("brings the current month along when the day turns, and reads its window", () => {
      const { v, onRange } = view();
      v.enter(at(2026, 11, 30), UTC);
      expect(onRange).toHaveBeenLastCalledWith(windowOf(2026, 11));
      v.rollover(at(2026, 12, 1), UTC);
      expect(onRange).toHaveBeenLastCalledWith(windowOf(2026, 12));
   });

   it("leaves a month the user paged to where it is", () => {
      vi.useFakeTimers({ now: at(2026, 11, 30) * 1000 });
      const { v, onRange } = view();
      const list = document.body.appendChild(document.createElement("div"));
      v.enter(at(2026, 11, 30), UTC);
      v.render(list, at(2026, 11, 30), UTC, []);
      list.querySelector<HTMLButtonElement>('[aria-label="Next month"]')!.click(); // to December
      list.querySelector<HTMLButtonElement>('[aria-label="Next month"]')!.click(); // to January
      expect(onRange).toHaveBeenLastCalledWith(windowOf(2027, 1));
      v.rollover(at(2026, 12, 1), UTC);
      expect(onRange).toHaveBeenLastCalledWith(windowOf(2027, 1)); // nothing asked again
   });
});
