// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduleEvent } from "../ingest/ingest.ts";
import { ScheduleView, type ScheduleControls } from "./schedule-view.ts";

const NOW = Date.UTC(2026, 11, 9, 20, 0, 0) / 1000;
const TZ = "America/New_York";
const ev = (o: Partial<ScheduleEvent>): ScheduleEvent => ({
   id: 1,
   kind: "reminder",
   status: "pending",
   name: "Call the vet",
   message: "",
   fireAt: NOW + 1800,
   effectiveFireAt: NOW + 1800,
   durationSec: 0,
   recurrence: "once",
   recurrenceDays: [],
   instructions: "",
   runs: [],
   deliverTo: "",
   sayAloud: "",
   ...o
});

let list: HTMLElement;
let events: ScheduleEvent[];
let view: ScheduleView;
let controls: { [K in keyof ScheduleControls]: ReturnType<typeof vi.fn> };
const draw = (stale: { at: number } | null = null): void =>
   view.render(list, events, NOW, TZ, stale);
const button = (name: string): HTMLButtonElement =>
   [...document.querySelectorAll("button")].find((b) => b.textContent === name)!; // the pop-over's too

beforeEach(() => {
   /* jsdom has no ResizeObserver (the pop-over watches its own size). */
   vi.stubGlobal(
      "ResizeObserver",
      class {
         observe(): void {}
         disconnect(): void {}
      }
   );
   vi.useFakeTimers();
   list = document.body.appendChild(document.createElement("div"));
   events = [ev({})];
   controls = {
      cancel: vi.fn(() => true),
      clearMissed: vi.fn(() => true),
      respond: vi.fn(() => true),
      setInstructions: vi.fn(() => true)
   };
   view = new ScheduleView(controls as unknown as ScheduleControls, () => draw());
});
afterEach(() => {
   view.destroy();
   vi.useRealTimers();
   vi.unstubAllGlobals();
   document.body.replaceChildren();
});

describe("the Schedule tab", () => {
   it("arms a one-off's Cancel, and disarms it after 3 seconds", () => {
      draw();
      button("Cancel").click();
      expect(button("Cancel it?")).toBeTruthy();
      vi.advanceTimersByTime(3000);
      expect(button("Cancel it?")).toBeUndefined();
      expect(controls.cancel).not.toHaveBeenCalled();
   });

   it("cancels on the second click, and a refusal brings the button back", () => {
      draw();
      button("Cancel").click();
      button("Cancel it?").click();
      expect(controls.cancel).toHaveBeenCalledWith(1, false);
      expect(button("Cancelling…").disabled).toBe(true);
      view.writeFailed(1);
      draw();
      expect(button("Cancel").disabled).toBe(false);
   });

   it("says when it's empty, and when DAWN can't be reached", () => {
      events = [];
      draw();
      expect(list.textContent).toContain("Nothing scheduled.");
      events = [ev({})];
      draw({ at: NOW - 600 });
      expect(list.textContent).toContain("Can't reach DAWN");
      expect(button("Cancel").disabled).toBe(true);
   });

   it("keeps a half-typed instruction, and the keyboard, across a new list", () => {
      events = [
         ev({
            kind: "briefing",
            name: "Morning briefing",
            recurrence: "daily",
            instructions: "Short."
         })
      ];
      draw();
      button("Details").click();
      const area = document.querySelector<HTMLTextAreaElement>(".sched-pop textarea")!;
      area.focus();
      area.value = "Short. Lead with the weather.";
      area.dispatchEvent(new Event("input"));
      area.setSelectionRange(3, 3);
      draw(); // a list arrives (a timer fired somewhere)
      const again = document.querySelector<HTMLTextAreaElement>(".sched-pop textarea")!;
      expect(again).not.toBe(area);
      expect(again.value).toBe("Short. Lead with the weather.");
      expect(document.activeElement).toBe(again);
      expect(again.selectionStart).toBe(3);
   });

   it("keeps a saved instruction's draft until DAWN's list has it, and after a refusal", () => {
      const brief = ev({
         kind: "briefing",
         name: "Morning briefing",
         recurrence: "daily",
         instructions: "Short."
      });
      events = [brief];
      draw();
      button("Details").click();
      const area = (): HTMLTextAreaElement =>
         document.querySelector<HTMLTextAreaElement>(".sched-pop textarea")!;
      area().value = "Longer.";
      area().dispatchEvent(new Event("input"));
      button("Save").click();
      expect(controls.setInstructions).toHaveBeenCalledWith(1, "Longer.");
      expect(area().value).toBe("Longer."); // not back to the old text while it saves
      view.writeFailed(1);
      draw();
      expect(area().value).toBe("Longer."); // refused: the words come back to try again
      button("Save").click();
      events = [{ ...brief, instructions: "Longer." }];
      view.listArrived(events);
      draw();
      expect(area().value).toBe("Longer.");
      events = [{ ...brief, instructions: "Edited elsewhere." }];
      view.listArrived(events);
      draw();
      expect(area().value).toBe("Edited elsewhere."); // the draft was let go once saved
   });

   it("shows what a briefing runs in a pop-over that Escape closes, back to its button", () => {
      events = [
         ev({
            kind: "briefing",
            name: "Morning briefing",
            recurrence: "daily",
            runs: [
               { tool: "weather", action: "forecast", value: "home" },
               { tool: "calendar", action: "", value: "" }
            ],
            deliverTo: "telegram",
            sayAloud: "never"
         })
      ];
      draw();
      const rowBefore = list.innerHTML.length;
      button("Details").click();
      const pop = document.querySelector<HTMLElement>(".sched-pop")!;
      expect(list.contains(pop)).toBe(false); // over the list, not in it
      expect([...pop.querySelectorAll(".sched-step")].map((li) => li.textContent)).toEqual([
         "weatherforecasthome",
         "calendar"
      ]);
      expect(pop.querySelector(".sched-pop-facts")!.textContent).toBe(
         "Sent to telegram. Never spoken."
      );
      expect(Math.abs(list.innerHTML.length - rowBefore)).toBeLessThan(80); // only the button's state
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      expect(document.querySelector(".sched-pop")).toBeNull();
      expect(document.activeElement).toBe(button("Details"));
   });

   it("a press on another row's button while a pop-over is open still does it", () => {
      events = [
         ev({ id: 1, kind: "briefing", name: "Morning briefing", recurrence: "daily" }),
         ev({ id: 2, name: "Call the vet" })
      ];
      draw();
      button("Details").click();
      const cancel = [...list.querySelectorAll("button")].find(
         (b) => b.textContent === "Cancel" && b.closest("[data-event='2']")
      )!;
      cancel.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); // closes the pop-over
      expect(document.querySelector(".sched-pop")).toBeNull();
      expect(cancel.isConnected).toBe(true); // not redrawn away before its click
      cancel.click();
      expect(button("Cancel it?")).toBeTruthy();
   });

   it("closes a pop-over when the list under it scrolls", () => {
      events = [ev({ name: "Wake up", recurrence: "weekdays", effectiveFireAt: NOW + 86400 })];
      draw();
      button("Cancel").click();
      document.querySelector(".sched-pop")!.dispatchEvent(new Event("scroll")); // its own: stays
      expect(document.querySelector(".sched-pop")).not.toBeNull();
      list.dispatchEvent(new Event("scroll"));
      expect(document.querySelector(".sched-pop")).toBeNull();
   });

   it("takes the keyboard into a task's details, which have nothing to press", () => {
      events = [
         ev({
            kind: "task",
            name: "Porch lights",
            runs: [{ tool: "lights", action: "off", value: "" }]
         })
      ];
      draw();
      button("Details").click();
      expect(document.activeElement).toBe(document.querySelector(".sched-pop"));
   });

   it("offers a repeating event's choice in a pop-over, and sends the one picked", () => {
      events = [ev({ name: "Wake up", recurrence: "weekdays", effectiveFireAt: NOW + 86400 })];
      draw();
      button("Cancel").click();
      button("Skip tomorrow's only").click();
      expect(controls.cancel).toHaveBeenCalledWith(1, true);
      expect(document.querySelector(".sched-pop")).toBeNull();
      expect(button("Skipping…").disabled).toBe(true);
   });
});
