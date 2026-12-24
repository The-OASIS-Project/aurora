// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it } from "vitest";
import { mountMenu, type MenuController } from "./menu.ts";

/* The Display menu's dropdown (Code colours) and the checkbox under it (Bold keywords). */

beforeAll(() => {
   class NoopObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
   }
   Object.assign(globalThis, { ResizeObserver: NoopObserver });
   Element.prototype.scrollIntoView = (): void => {}; // jsdom has none; the dropdown calls it
});

let menu: MenuController | null = null;
afterEach(() => {
   menu?.destroy();
   menu = null;
   document.body.replaceChildren();
});

it("shows the scheme by its label, a pick sets it and shows it, and the checkbox flips", () => {
   let scheme = "aurora";
   let bold = false;
   menu = mountMenu(document.body, {
      getPanels: () => [],
      onTogglePanel: () => {},
      displayToggles: [],
      displayChoice: {
         choice: {
            label: "Code colours",
            options: [
               { value: "aurora", label: "Aurora" },
               { value: "colourblind", label: "Colour-blind safe" }
            ],
            get: () => scheme,
            set: (v) => (scheme = v)
         },
         toggles: [{ label: "Bold keywords", get: () => bold, toggle: () => (bold = !bold) }]
      }
   });
   const row = (): HTMLElement => document.querySelector<HTMLElement>(".menu-select-row")!;
   expect(row().querySelector(".menu-slider-label")?.textContent).toBe("Code colours");
   expect(row().querySelector(".model-dd-value")?.textContent).toBe("Aurora");

   /* A screen reader hears the setting and its value, and the option the arrow keys are on. */
   const btn = row().querySelector<HTMLButtonElement>(".model-dd-btn")!;
   const name = document.getElementById(btn.getAttribute("aria-labelledby")!)?.textContent;
   expect(name).toBe("Code colours");
   expect(btn.getAttribute("role")).toBe("combobox");
   btn.click();
   btn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
   const activeId = btn.getAttribute("aria-activedescendant")!;
   expect(document.getElementById(activeId)?.textContent).toBe("Colour-blind safe");
   expect(btn.getAttribute("aria-controls")).toBe(row().querySelector(".model-dd-list")!.id);

   /* Tab closes the list and lets focus move on, choosing nothing. */
   const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
   btn.dispatchEvent(tab);
   expect(tab.defaultPrevented).toBe(false);
   expect(btn.getAttribute("aria-expanded")).toBe("false");
   expect(btn.hasAttribute("aria-activedescendant")).toBe(false);
   expect(row().querySelector<HTMLElement>(".model-dd-list")!.hidden).toBe(true);
   expect(scheme).toBe("aurora");
   btn.click();
   const high = [...row().querySelectorAll(".model-dd-opt")].find(
      (o) => o.textContent === "Colour-blind safe"
   )!;
   high.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
   expect(scheme).toBe("colourblind");
   expect(row().querySelector(".model-dd-value")?.textContent).toBe("Colour-blind safe");

   const check = [...document.querySelectorAll<HTMLLabelElement>(".menu-row")]
      .find((r) => r.textContent === "Bold keywords")!
      .querySelector("input")!;
   check.click();
   expect(bold).toBe(true);
});

it("the opacity sliders: together, a move of one redraws the other; apart, it doesn't", () => {
   const v = { panels: 0, convo: 0 };
   let together = true;
   const slider = (label: string, k: "panels" | "convo") => ({
      label,
      steps: [-1, -0.5, 0, 0.5, 1],
      get: () => v[k],
      format: (x: number) => String(x),
      valueText: (x: number) => `${x} spoken`,
      onChange: (x: number) => {
         v[k] = x;
         if (together) v.panels = v.convo = x;
      },
      reset: () => {
         v[k] = 0;
         if (together) v.panels = v.convo = 0;
      }
   });
   menu = mountMenu(document.body, {
      getPanels: () => [],
      onTogglePanel: () => {},
      displayToggles: [],
      displayOpacity: {
         heading: "Background Opacity",
         panels: slider("Panels", "panels"),
         conversation: slider("Conversation", "convo"),
         together: {
            label: "Move together",
            get: () => together,
            toggle: () => (together = !together)
         }
      }
   });
   const ranges = [...document.querySelectorAll<HTMLInputElement>("input.menu-slider")];
   const [panels, convo] = ranges.slice(-2);
   const readouts = [...document.querySelectorAll<HTMLElement>(".menu-slider-val")].slice(-2);
   panels.value = "1";
   panels.dispatchEvent(new Event("input"));
   expect(v).toEqual({ panels: -0.5, convo: -0.5 });
   expect(convo.value).toBe("1");
   expect(readouts[1].textContent).toBe("-0.5");
   expect(convo.getAttribute("aria-valuetext")).toBe("-0.5 spoken"); // redrawn, and heard
   expect(panels.getAttribute("aria-valuetext")).toBe("-0.5 spoken");

   expect(document.querySelector(".menu-subhead")?.textContent).toBe("Background Opacity");
   const lock = document.querySelector<HTMLButtonElement>(".menu-link-lock")!;
   expect(lock.getAttribute("aria-pressed")).toBe("true");
   lock.click(); // apart
   expect(lock.getAttribute("aria-pressed")).toBe("false");
   expect(together).toBe(false);
   convo.value = "4";
   convo.dispatchEvent(new Event("input"));
   expect(v).toEqual({ panels: -0.5, convo: 1 });
   expect(panels.value).toBe("1");
});
