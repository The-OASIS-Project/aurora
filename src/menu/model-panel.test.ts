// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mountMenu, type MenuController } from "./menu.ts";
import type { LlmState, ModelControl } from "../model/model.ts";

/* The MODEL panel's parts for DAWN #137: the selected provider stays shown (and says so) without
   an API key, a cloud session with no provider asks for one, and "Use default model" is offered
   only while the conversation has a model of its own. */

beforeAll(() => {
   class NoopObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
   }
   Object.assign(globalThis, { ResizeObserver: NoopObserver });
});

let menu: MenuController | null = null;
afterEach(() => {
   menu?.destroy();
   menu = null;
   document.body.replaceChildren();
});

function open(state: Partial<LlmState>) {
   const full: LlmState = {
      mode: "cloud",
      provider: "claude",
      model: "claude-sonnet-5-5",
      reasoning: "adaptive",
      effort: "medium",
      providers: { openai: true, claude: true, gemini: false, openrouter: false },
      noProvider: false,
      followsDefault: true,
      models: ["claude-sonnet-5-5"],
      effortOptions: [],
      reasoningCaps: null,
      reasoningNote: "",
      isPrivate: false,
      ...state
   };
   const useDefault = vi.fn();
   const setPrivate = vi.fn();
   let changed: () => void = () => {};
   const ctrl: ModelControl = {
      getState: () => full,
      onChange: (cb) => (changed = cb),
      setMode: () => {},
      setProvider: () => {},
      setModel: () => {},
      setReasoning: () => {},
      setEffort: () => {},
      setPrivate: (on) => {
         setPrivate(on);
         full.isPrivate = on;
         changed(); // the panel redraws, as with the real control
      },
      useDefaultModel: useDefault
   };
   menu = mountMenu(document.body, {
      getPanels: () => [],
      onTogglePanel: () => {},
      displayToggles: [],
      model: ctrl
   });
   const btn = [...document.querySelectorAll<HTMLButtonElement>(".menu-btn")].find(
      (b) => b.textContent === "Model"
   )!;
   btn.click();
   const panel = document.querySelector(".model-panel")!;
   const text = (): string => panel.textContent ?? "";
   return { panel, text, useDefault, setPrivate };
}

it("offers Use default model only while the conversation has a model of its own", () => {
   const following = open({ followsDefault: true });
   expect(following.text()).not.toContain("Use default model");
   menu!.destroy();
   const own = open({ followsDefault: false });
   const btn = [...own.panel.querySelectorAll("button")].find(
      (b) => b.textContent === "Use default model"
   )!;
   btn.click();
   expect(own.useDefault).toHaveBeenCalledTimes(1);
   menu!.destroy();
   expect(open({ followsDefault: null }).text()).not.toContain("Use default model");
});

it("keeps the selected provider shown without a key, and says so", () => {
   const { panel, text } = open({ provider: "gemini", model: "g1", models: ["g1"] });
   const gemini = [...panel.querySelectorAll(".model-seg-btn")].find(
      (b) => b.textContent === "Gemini"
   )!;
   expect(gemini.classList.contains("active")).toBe(true);
   expect(gemini.classList.contains("nokey")).toBe(true);
   expect(text()).toContain("Gemini has no API key");
});

it("asks for a provider when none is selected", () => {
   const { panel, text } = open({ noProvider: true, models: [] });
   const providerRow = [...panel.querySelectorAll(".model-row")].find(
      (r) => r.querySelector(".model-label")?.textContent === "Provider"
   )!;
   expect(providerRow.querySelector(".model-seg-btn.active")).toBeNull();
   expect(text()).toContain("Pick a provider");
});

describe("Private conversation", () => {
   const box = (panel: Element): HTMLInputElement =>
      panel.querySelector<HTMLInputElement>(".model-privacy input")!;
   const action = (label: string): HTMLButtonElement =>
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")].find(
         (b) => b.textContent === label
      )!;

   it("turns on at once", () => {
      const { panel, setPrivate } = open({ isPrivate: false });
      box(panel).click();
      expect(setPrivate).toHaveBeenCalledWith(true);
      expect(document.querySelector(".dialog-card")).toBeNull();
   });

   it("asks before turning off, as DAWN's WebUI does, and Keep private keeps it", () => {
      const { panel, setPrivate } = open({ isPrivate: true });
      box(panel).click();
      expect(setPrivate).not.toHaveBeenCalled();
      expect(box(panel).checked).toBe(true);
      expect(document.querySelector(".dialog-card")?.textContent).toContain("Turn off private?");
      expect(document.activeElement).toBe(action("Keep private"));
      action("Keep private").click();
      expect(setPrivate).not.toHaveBeenCalled();
   });

   it("turns off when the user confirms", () => {
      const { panel, setPrivate } = open({ isPrivate: true });
      box(panel).click();
      /* A real click: the mousedown inside the dialog doesn't count as outside the menu. */
      action("Turn off").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      action("Turn off").click();
      expect(setPrivate).toHaveBeenCalledWith(false);
      expect(document.querySelector(".menu-group.open .model-panel")).not.toBeNull();
      expect(document.activeElement).toBe(box(panel)); // the keyboard is back on the checkbox
   });
});
