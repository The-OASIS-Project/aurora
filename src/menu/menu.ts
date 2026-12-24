/*
 * Top-centre menu bar: the settings surface (brief S5 / S12.2 enable-disable
 * set). Fills the unused top-centre and lets the user toggle which panels the
 * dashboard shows (Panels) and which visual layers render (Display). Chrome, like
 * the HUD, so it lives outside the render seam and only reports intent; the store
 * and the anchor decide.
 */

import { registerKeepOut } from "../render/movable.ts";
import { padlockIcon } from "../render/panel-lock.ts";
import { openDialog } from "./dialog.ts";
import {
   effortLabel,
   formatBudgetTokens,
   nearestEffort,
   reasoningModeLabel,
   type LlmMode,
   type LlmProvider,
   type LlmState,
   type ModelControl,
   type Reasoning
} from "../model/model.ts";

export interface MenuPanel {
   id: string;
   label: string;
   enabled: boolean;
}

/* A generic on/off setting (Display menu): reads and flips live state. */
export interface MenuToggle {
   label: string;
   get: () => boolean;
   toggle: () => void;
   /* Shown only while this says so (checked each time the menu opens). */
   available?: () => boolean;
}

/* A stepped slider setting (Display menu): a discrete ladder of values with a live
   readout. `value`/`onChange` speak the real value (e.g. 1.05); `steps` is the ordered
   ladder the range input indexes into. `reset` returns to the neutral default. */
export interface MenuSlider {
   label: string;
   steps: readonly number[];
   get: () => number;
   format: (v: number) => string;
   onChange: (v: number) => void;
   reset: () => void;
   /* A CSS background drawn as the track (e.g. a spectrum). */
   track?: string;
   /* What a screen reader hears for a value (aria-valuetext), when the step number isn't it. */
   valueText?: (v: number) => string;
   /* Shown only while this says so (checked each time the menu is drawn). */
   available?: () => boolean;
}

/* A one-of-several setting shown as a dropdown (Display menu, e.g. "Code colours"). */
export interface MenuChoice {
   label: string;
   options: readonly { value: string; label: string }[];
   get: () => string;
   set: (value: string) => void;
}

/* A menu row that does something once (closing the menu), rather than a setting. */
export interface MenuAction {
   label: string;
   onClick: () => void;
   /* Shown only while this says so (checked each time the menu is drawn). */
   available?: () => boolean;
}

export interface MenuOptions {
   getPanels: () => MenuPanel[];
   onTogglePanel: (id: string) => void;
   /* Checkbox rows below the panel list, after a divider (e.g. "Lock all panels"). */
   panelToggles?: MenuToggle[];
   displayToggles: MenuToggle[];
   /* Optional stepped slider appended below the Display toggles (e.g. text/UI size). */
   displaySlider?: MenuSlider;
   /* How solid the panels' and the conversation's backgrounds are, below the Text Size slider:
      a heading with a padlock, then two sliders. Locked, a move of either moves both (the caller
      sets both); the other slider is redrawn to match. */
   displayOpacity?: {
      heading: string;
      panels: MenuSlider;
      conversation: MenuSlider;
      together: MenuToggle;
   };
   /* Optional slider right below the Display toggles (e.g. the memory core's colour). */
   displayColor?: MenuSlider;
   /* A dropdown after the Display toggles (and Core Color), with its own checkboxes right below
      it (e.g. "Code colours", then "Bold keywords"). */
   displayChoice?: { choice: MenuChoice; toggles: MenuToggle[] };
   /* Actions at the bottom of the Display menu, after a divider (e.g. "Explore Memory"); each
      closes the menu. */
   displayActions?: MenuAction[];
   /* System menu actions: open the Connection, Microphone, and About dialogs. Optional; a
      missing one renders its row as an inert stub. */
   onConnection?: () => void;
   onMicDevice?: () => void;
   onAbout?: () => void;
   /* System-menu preference toggles (checkbox rows above the dialog actions), e.g. "Alarm
      sounds". Rendered with a divider before the actions; empty/absent shows actions only. */
   systemToggles?: MenuToggle[];
   /* An optional stepped slider in the System menu (e.g. "Screen saver" timeout), below the
      toggles. Same control as the Display menu's `displaySlider`. */
   systemSlider?: MenuSlider;
   /* LLM selection surface (MODEL menu). Optional. */
   model?: ModelControl;
}

export interface MenuController {
   destroy: () => void;
}

interface ToggleRow {
   label: string;
   checked: boolean;
   onChange: () => void;
}

export function mountMenu(root: HTMLElement, opts: MenuOptions): MenuController {
   const bar = document.createElement("nav");
   bar.id = "menubar";
   bar.setAttribute("aria-label", "Dashboard settings");

   /* Close every open dropdown. Query-based so action rows can call it too. */
   const closeAll = (): void =>
      bar
         .querySelectorAll<HTMLElement>(".menu-group.open")
         .forEach((g) => g.classList.remove("open"));

   const panels = toggleMenu(
      "Panels",
      () =>
         opts.getPanels().map((p) => ({
            label: p.label,
            checked: p.enabled,
            onChange: () => opts.onTogglePanel(p.id)
         })),
      () =>
         (opts.panelToggles ?? []).map((t) => ({
            label: t.label,
            checked: t.get(),
            onChange: () => t.toggle()
         }))
   );
   const display = displayMenu(
      () =>
         opts.displayToggles
            .filter((t) => t.available?.() ?? true)
            .map((t) => ({
               label: t.label,
               checked: t.get(),
               onChange: () => t.toggle()
            })),
      opts.displaySlider,
      opts.displayOpacity,
      opts.displayColor,
      opts.displayChoice,
      () => (opts.displayActions ?? []).filter((a) => a.available?.() ?? true),
      closeAll
   );
   /* System: preference toggles (e.g. Alarm sounds) above the Connection, Microphone, and
      About dialogs (each active when wired). New Chat now lives in the picker's header. */
   const system = systemMenu(
      () => opts.systemToggles ?? [],
      () => opts.systemSlider,
      () => [
         { label: "Connection", onClick: opts.onConnection },
         { label: "Microphone", onClick: opts.onMicDevice },
         { label: "About D.A.W.N.", onClick: opts.onAbout }
      ],
      closeAll
   );

   const groups: { el: HTMLElement; refresh: () => void; onOpen?: () => void }[] = [
      panels,
      display
   ];
   if (opts.model) groups.push(modelMenu(opts.model));
   groups.push(system);
   bar.append(...groups.map((g) => g.el));
   root.appendChild(bar);
   /* Movable views never sit under the menubar (it is drawn above them). */
   const unregisterKeepOut = registerKeepOut(bar);

   const onBarClick = (e: Event): void => {
      const group = (e.target as HTMLElement).closest<HTMLElement>(".menu-group");
      const btn = (e.target as HTMLElement).closest(".menu-btn");
      if (!group || !btn) return;
      const wasOpen = group.classList.contains("open");
      closeAll();
      if (!wasOpen) {
         group.classList.add("open");
         groups.forEach((g) => g.refresh()); // reflect current state
         groups.find((g) => g.el === group)?.onOpen?.(); // e.g. re-fetch the model list
      }
   };
   bar.addEventListener("click", onBarClick);

   /* Close on mousedown, not click: the MODEL panel rebuilds its rows during a
      change click, which detaches the clicked control before a document-level
      click handler would run, and `bar.contains` on a detached node reads as
      "outside" and closes the menu. mousedown fires before any such rebuild. */
   const onDocDown = (e: Event): void => {
      const target = e.target as Element;
      /* A dialog a menu opened (the private-off confirm) renders on the body, but isn't outside:
         the menu stays open under it, so its answer lands back on the control that asked. */
      if (!bar.contains(target) && !target.closest?.(".dialog-overlay")) closeAll();
   };
   document.addEventListener("mousedown", onDocDown);

   return {
      destroy: () => {
         document.removeEventListener("mousedown", onDocDown);
         unregisterKeepOut();
         bar.remove();
      }
   };
}

/* A menu whose dropdown is a list of checkbox rows, rebuilt from `getRows`. */
function toggleMenu(
   title: string,
   getRows: () => ToggleRow[],
   getExtra?: () => ToggleRow[]
): { el: HTMLElement; refresh: () => void } {
   const { el, dropdown } = menuGroup(title);
   const refresh = (): void => {
      const extra = getExtra?.() ?? [];
      const divider = document.createElement("div");
      divider.className = "menu-divider";
      dropdown.replaceChildren(
         ...[...getRows(), ...(extra.length ? [null, ...extra] : [])].map((r) => {
            if (!r) return divider;
            const row = document.createElement("label");
            row.className = "menu-row";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.className = "menu-check";
            cb.checked = r.checked;
            cb.addEventListener("change", r.onChange);
            const span = document.createElement("span");
            span.textContent = r.label;
            row.append(cb, span);
            return row;
         })
      );
   };
   refresh();
   return { el, refresh };
}

/* The Display menu: the visual-layer toggles plus an optional stepped slider (text/UI
   size) below a divider. Like toggleMenu but with the extra control kind. */
function displayMenu(
   getRows: () => ToggleRow[],
   slider: MenuSlider | undefined,
   opacity: MenuOptions["displayOpacity"],
   color: MenuSlider | undefined,
   choice: { choice: MenuChoice; toggles: MenuToggle[] } | undefined,
   getActions: () => MenuAction[],
   close: () => void
): { el: HTMLElement; refresh: () => void } {
   const { el, dropdown } = menuGroup("Display");
   const refresh = (): void => {
      const rows: HTMLElement[] = getRows().map((r) => {
         const row = document.createElement("label");
         row.className = "menu-row";
         const cb = document.createElement("input");
         cb.type = "checkbox";
         cb.className = "menu-check";
         cb.checked = r.checked;
         /* A toggle can bring rows in or out (Memory Core brings its colour). */
         cb.addEventListener("change", () => {
            r.onChange();
            refresh();
         });
         const span = document.createElement("span");
         span.textContent = r.label;
         row.append(cb, span);
         return row;
      });
      if (color && (color.available?.() ?? true)) rows.push(sliderRow(color));
      if (choice) {
         const c = choice.choice;
         rows.push(
            selectRow(
               c.label,
               c.options,
               c.get(),
               (v) => {
                  c.set(v);
                  refresh(); // the dropdown shows the pick
               },
               "menu-row menu-select-row"
            ),
            ...choice.toggles.map((t) => {
               const row = document.createElement("label");
               row.className = "menu-row";
               const cb = document.createElement("input");
               cb.type = "checkbox";
               cb.className = "menu-check";
               cb.checked = t.get();
               cb.addEventListener("change", () => t.toggle());
               const span = document.createElement("span");
               span.textContent = t.label;
               row.append(cb, span);
               return row;
            })
         );
      }
      if (slider) {
         const divider = document.createElement("div");
         divider.className = "menu-divider";
         rows.push(divider, sliderRow(slider));
      }
      if (opacity) {
         const panels = sliderControl(opacity.panels);
         const convo = sliderControl(opacity.conversation);
         /* Moving one while they move together moves the other: redraw it. */
         panels.onMoved(() => opacity.together.get() && convo.repaint());
         convo.onMoved(() => opacity.together.get() && panels.repaint());
         const head = document.createElement("div");
         head.className = "menu-row menu-subhead";
         const title = document.createElement("span");
         title.textContent = opacity.heading;
         const lock = document.createElement("button");
         lock.type = "button";
         lock.className = "menu-link-lock";
         lock.setAttribute("aria-label", opacity.together.label);
         const icon = padlockIcon();
         lock.appendChild(icon.svg);
         const paintLock = (): void => {
            const on = opacity.together.get();
            icon.set(on);
            lock.setAttribute("aria-pressed", on ? "true" : "false");
            lock.title = on
               ? "Moving together: unlock to set each"
               : "Set apart: lock to move together";
         };
         paintLock();
         lock.addEventListener("click", () => {
            opacity.together.toggle();
            paintLock();
            convo.repaint(); // locking brings the conversation to the panels' setting
         });
         head.append(title, lock);
         const divider = document.createElement("div");
         divider.className = "menu-divider";
         rows.push(divider, head, panels.row, convo.row);
      }
      const actions = getActions();
      if (actions.length > 0) {
         const divider = document.createElement("div");
         divider.className = "menu-divider";
         rows.push(divider, ...actions.map((a) => actionRow(a, close)));
      }
      /* Rebuilt under a keyboard user's focus (a toggle that brings rows in or out): keep it on
         the same control. */
      const controls = (): HTMLElement[] => [
         ...dropdown.querySelectorAll<HTMLElement>("input, button")
      ];
      const focused = controls().indexOf(document.activeElement as HTMLElement);
      dropdown.replaceChildren(...rows);
      if (focused >= 0) controls()[focused]?.focus();
   };
   refresh();
   return { el, refresh };
}

/* A row that runs its action and closes the menu (click, Enter or Space). */
function actionRow(a: MenuAction, close: () => void): HTMLElement {
   const row = document.createElement("div");
   row.className = "menu-row menu-row-action";
   row.setAttribute("role", "button");
   row.tabIndex = 0;
   row.textContent = a.label;
   const fire = (): void => {
      a.onClick();
      close();
   };
   row.addEventListener("click", fire);
   row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
         e.preventDefault();
         fire();
      }
   });
   return row;
}

/* A labelled stepped-slider row: label, a range input snapped to the ladder, and a
   live readout that doubles as a reset-to-default control (click / Enter). */
function sliderRow(s: MenuSlider): HTMLElement {
   return sliderControl(s).row;
}

/* The same row, which can be redrawn from its value, and tells when the user moved or reset it. */
function sliderControl(s: MenuSlider): {
   row: HTMLElement;
   repaint: () => void;
   onMoved: (fn: () => void) => void;
} {
   let moved = (): void => {};
   const row = document.createElement("div");
   row.className = "menu-row menu-slider-row";

   const lbl = document.createElement("span");
   lbl.className = "menu-slider-label";
   lbl.textContent = s.label;

   const range = document.createElement("input");
   range.type = "range";
   range.className = s.track ? "menu-slider menu-slider-track" : "menu-slider";
   range.setAttribute("aria-label", s.label);
   if (s.track) range.style.background = s.track;
   range.min = "0";
   range.max = String(s.steps.length - 1);
   range.step = "1";
   /* Nearest ladder index for the current value (tolerates a value off the ladder). */
   const idxOf = (v: number): number => {
      let best = 0;
      let bestD = Infinity;
      s.steps.forEach((step, i) => {
         const d = Math.abs(step - v);
         if (d < bestD) {
            best = i;
            bestD = d;
         }
      });
      return best;
   };

   const readout = document.createElement("button");
   readout.type = "button";
   readout.className = "menu-slider-val";
   readout.title = "Reset to default";

   const speak = (v: number): void => {
      if (s.valueText) range.setAttribute("aria-valuetext", s.valueText(v));
   };
   const paint = (v: number): void => {
      range.value = String(idxOf(v));
      readout.textContent = s.format(v);
      speak(v);
   };
   paint(s.get());

   range.addEventListener("input", () => {
      const v = s.steps[Number(range.value)];
      readout.textContent = s.format(v);
      speak(v);
      s.onChange(v);
      moved();
   });
   readout.addEventListener("click", (e) => {
      e.preventDefault();
      s.reset();
      paint(s.get());
      moved();
   });

   row.append(lbl, range, readout);
   return {
      row,
      repaint: () => paint(s.get()),
      onMoved: (fn) => {
         moved = fn;
      }
   };
}

/* A menu of rows that are either clickable actions (onClick set) or inert stubs.
   An action closes the menu after firing. */
interface ActionRow {
   label: string;
   onClick?: () => void;
}

/* The System menu: preference checkbox rows (e.g. Alarm sounds) above the dialog actions,
   separated by a divider. A hybrid of toggleMenu (the checkbox rows) and actionMenu (the
   dialog rows); refresh reflects the live toggle state each open. */
function systemMenu(
   getToggles: () => MenuToggle[],
   getSlider: () => MenuSlider | undefined,
   getActions: () => ActionRow[],
   close: () => void
): { el: HTMLElement; refresh: () => void } {
   const { el, dropdown } = menuGroup("System");
   const refresh = (): void => {
      const rows: HTMLElement[] = [];
      for (const t of getToggles()) {
         const row = document.createElement("label");
         row.className = "menu-row";
         const cb = document.createElement("input");
         cb.type = "checkbox";
         cb.className = "menu-check";
         cb.checked = t.get();
         cb.addEventListener("change", () => t.toggle());
         const span = document.createElement("span");
         span.textContent = t.label;
         row.append(cb, span);
         rows.push(row);
      }
      const slider = getSlider();
      if (slider) rows.push(sliderRow(slider)); // e.g. "Screen saver", below the toggles
      if (rows.length > 0) {
         const divider = document.createElement("div");
         divider.className = "menu-divider";
         rows.push(divider);
      }
      for (const r of getActions()) {
         if (r.onClick) {
            rows.push(actionRow({ label: r.label, onClick: r.onClick }, close));
            continue;
         }
         const row = document.createElement("div");
         row.className = "menu-row menu-row-stub";
         row.textContent = r.label;
         rows.push(row);
      }
      dropdown.replaceChildren(...rows);
   };
   refresh();
   return { el, refresh };
}

/* The MODEL panel: a richer dropdown of segmented controls + a model select + a
   privacy toggle. Rebuilt from the control's state on open and on any change push. */
function modelMenu(ctrl: ModelControl): {
   el: HTMLElement;
   refresh: () => void;
   onOpen: () => void;
} {
   const { el, dropdown } = menuGroup("Model");
   dropdown.classList.add("model-panel");

   const build = (): void => {
      const s = ctrl.getState();
      const rows: HTMLElement[] = [];
      rows.push(
         segmented(
            "Mode",
            [
               ["local", "Local"],
               ["cloud", "Cloud"]
            ],
            s.mode,
            (v) => ctrl.setMode(v as LlmMode)
         )
      );
      if (s.mode === "cloud") {
         rows.push(
            segmented(
               "Provider",
               [
                  ["openai", "OpenAI"],
                  ["claude", "Claude"],
                  ["gemini", "Gemini"],
                  ["openrouter", "OpenRouter"]
               ],
               s.noProvider ? "" : s.provider,
               (v) => ctrl.setProvider(v as LlmProvider),
               /* Only a provider with a key can be picked; the one selected stays shown (as
                  selected) even without one, and the hint below says so. */
               {
                  enabled: (v) => s.providers[v as LlmProvider],
                  selectedOff: !s.noProvider && !s.providers[s.provider]
               }
            )
         );
         if (s.noProvider) rows.push(modelHint("Pick a provider"));
         else if (!s.providers[s.provider])
            rows.push(
               modelHint(
                  `${PROVIDER_NAMES[s.provider]} has no API key. Add one in DAWN's settings, or pick another provider.`
               )
            );
      }
      rows.push(
         selectRow(
            "Model",
            s.models.map((m) => ({ value: m, label: m })),
            s.noProvider ? "" : s.model,
            (v) => ctrl.setModel(v)
         )
      );
      /* The conversation has a model of its own: offer to follow DAWN's default again. */
      if (s.followsDefault === false) rows.push(useDefaultRow(() => ctrl.useDefaultModel()));
      rows.push(...reasoningRows(s, ctrl));
      const divider = document.createElement("div");
      divider.className = "model-divider";
      rows.push(divider);
      rows.push(privacyToggle(s.isPrivate, (on) => ctrl.setPrivate(on)));
      dropdown.replaceChildren(...rows);
   };

   ctrl.onChange(() => {
      if (el.classList.contains("open")) build();
   });
   /* On open, re-fetch the LLM config so a backend model-list edit shows up without a
      page reload (the response fires onChange -> build). */
   return { el, refresh: build, onOpen: () => ctrl.refreshModels?.() };
}

const PROVIDER_NAMES: Record<LlmProvider, string> = {
   openai: "OpenAI",
   claude: "Claude",
   gemini: "Gemini",
   openrouter: "OpenRouter"
};

/* "Use default model": the conversation follows the model DAWN is set to again. */
function useDefaultRow(onClick: () => void): HTMLElement {
   const row = document.createElement("div");
   row.className = "model-row model-row-action";
   const btn = document.createElement("button");
   btn.type = "button";
   btn.className = "model-default-btn";
   btn.textContent = "Use default model";
   btn.title = "Follow the model DAWN is set to, instead of this conversation's own";
   btn.addEventListener("click", onClick);
   row.appendChild(btn);
   return row;
}

/* A labelled segmented control: one active option, the rest selectable (or dimmed
   when unavailable / all disabled). */
function segmented(
   label: string,
   options: [string, string][],
   current: string,
   onSelect: (value: string) => void,
   opts: {
      enabled?: (value: string) => boolean;
      allDisabled?: boolean;
      /* The selected option can't be picked again (its provider has no key): shown selected, and
         marked so. */
      selectedOff?: boolean;
   } = {}
): HTMLElement {
   const row = document.createElement("div");
   row.className = "model-row";
   const lbl = document.createElement("span");
   lbl.className = "model-label";
   lbl.textContent = label;
   const seg = document.createElement("div");
   seg.className = "model-seg";
   for (const [value, text] of options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "model-seg-btn";
      btn.textContent = text;
      const off = opts.allDisabled || (opts.enabled ? !opts.enabled(value) : false);
      if (value === current) btn.classList.add("active");
      if (value === current && opts.selectedOff) btn.classList.add("nokey");
      if (off) {
         btn.disabled = true;
         btn.classList.add("off");
      } else {
         btn.addEventListener("click", () => onSelect(value));
      }
      seg.appendChild(btn);
   }
   row.append(lbl, seg);
   return row;
}

/* The Reasoning + Effort rows. With DAWN's per-model capabilities: the model's own modes in
   its order, the current mode's efforts ("Budget" + a size hint for a budget mode; no row when
   the mode has no effort choice), "Unsupported" for a model with no reasoning control, and a
   note when the stored pick differs from what runs. Without them (an older server): the old
   Off/On + name-heuristic effort. Shows the EFFECTIVE values (what the model is actually sent). */
function reasoningRows(s: LlmState, ctrl: ModelControl): HTMLElement[] {
   const caps = s.reasoningCaps;
   if (!caps) {
      return [
         segmented(
            "Reasoning",
            [
               ["disabled", "Off"],
               ["enabled", "On"]
            ],
            s.reasoning,
            (v) => ctrl.setReasoning(v as Reasoning)
         ),
         segmented(
            "Effort",
            s.effortOptions.map((o) => [o, effortLabel(o)] as [string, string]),
            s.effort,
            (v) => ctrl.setEffort(v),
            { allDisabled: s.reasoning === "disabled" }
         )
      ];
   }
   if (!caps.modes.length) return [modelNote("Reasoning", "Unsupported")];
   const rows: HTMLElement[] = [
      segmented(
         "Reasoning",
         caps.modes.map((m) => [m.mode, reasoningModeLabel(m.mode, m.budget)] as [string, string]),
         s.reasoning,
         (v) => ctrl.setReasoning(v as Reasoning)
      )
   ];
   /* Off has no efforts of its own: show the first mode that does, dimmed, so the kept pick
      stays visible and the row doesn't jump when reasoning is turned back on. */
   const current = caps.modes.find((m) => m.mode === s.reasoning);
   const off = s.reasoning === "disabled";
   const effortMode = off ? caps.modes.find((m) => m.efforts.length) : current;
   if (effortMode && effortMode.efforts.length) {
      rows.push(
         segmented(
            effortMode.budget ? "Budget" : "Effort",
            effortMode.efforts.map((e) => [e, effortLabel(e)] as [string, string]),
            /* While Off the value is the kept pick, which this mode may not offer: light the one
               DAWN would resolve it to (display only, nothing is sent). */
            off ? nearestEffort(effortMode.efforts, s.effort) : s.effort,
            (v) => ctrl.setEffort(v),
            { allDisabled: off }
         )
      );
      const tokens = effortMode.budget && !off ? effortMode.budgetTokens[s.effort] : undefined;
      if (tokens) rows.push(modelHint(`Thinking budget: ${formatBudgetTokens(tokens)} tokens`));
   }
   if (s.reasoningNote) rows.push(modelHint(s.reasoningNote));
   return rows;
}

/* A label + static value row (e.g. "Reasoning  Unsupported"). */
function modelNote(label: string, value: string): HTMLElement {
   const row = document.createElement("div");
   row.className = "model-row";
   const lbl = document.createElement("span");
   lbl.className = "model-label";
   lbl.textContent = label;
   const val = document.createElement("span");
   val.className = "model-value";
   val.textContent = value;
   row.append(lbl, val);
   return row;
}

/* A small dim line under a control (a budget size, or the pick-vs-effective note). */
function modelHint(text: string): HTMLElement {
   const hint = document.createElement("div");
   hint.className = "model-hint";
   hint.textContent = text;
   return hint;
}

/* A labelled dropdown row: the model list in the MODEL panel, "Code colours" in Display. A
   custom on-theme control (a native <select> renders an OS-styled option list that breaks the
   design); shows the current value even if it is not in the list yet (state can arrive before
   the list). Keyboard: Enter/Space/Down opens, Up/Down move, Enter selects, Esc closes; a
   mousedown outside closes. Selecting fires onSelect, which rebuilds the whole menu, so this
   control is short-lived - no teardown beyond the open-only document listener it removes on
   close. `rowClass` styles the row and label for the menu it sits in. */
let selectIds = 0; // ties a dropdown's label, value, list and options together for assistive tech
function selectRow(
   label: string,
   options: readonly { value: string; label: string }[],
   current: string,
   onSelect: (value: string) => void,
   rowClass = "model-row"
): HTMLElement {
   const row = document.createElement("div");
   row.className = rowClass;
   const lbl = document.createElement("span");
   lbl.className = rowClass === "model-row" ? "model-label" : "menu-slider-label";
   lbl.textContent = label;
   /* A select-only combobox (WAI-ARIA): named by its label ("Code colours"), its value read from
      its content, and while open it points at the option the arrow keys are on, so a screen
      reader says it. */
   const id = `menu-select-${++selectIds}`;
   lbl.id = `${id}-label`;

   const dd = document.createElement("div");
   dd.className = "model-dd";
   const btn = document.createElement("button");
   btn.type = "button";
   btn.className = "model-dd-btn";
   btn.setAttribute("role", "combobox");
   btn.setAttribute("aria-haspopup", "listbox");
   btn.setAttribute("aria-expanded", "false");
   btn.setAttribute("aria-labelledby", lbl.id);
   const valEl = document.createElement("span");
   valEl.className = "model-dd-value";
   const caret = document.createElement("span");
   caret.className = "model-dd-caret";
   caret.textContent = "▾"; // ▾
   caret.setAttribute("aria-hidden", "true");
   btn.append(valEl, caret);
   dd.appendChild(btn);

   const values =
      options.some((o) => o.value === current) || !current
         ? options
         : [{ value: current, label: current }, ...options];
   if (values.length === 0) {
      valEl.textContent = "—"; // -
      btn.disabled = true;
      row.append(lbl, dd);
      return row;
   }
   valEl.textContent = values.find((o) => o.value === current)?.label ?? values[0].label;
   const at = values.findIndex((o) => o.value === current);

   const list = document.createElement("ul");
   list.className = "model-dd-list";
   list.id = `${id}-list`;
   btn.setAttribute("aria-controls", list.id);
   list.setAttribute("role", "listbox");
   list.setAttribute("aria-labelledby", lbl.id);
   list.hidden = true;
   const opts: HTMLElement[] = values.map((v, i) => {
      const li = document.createElement("li");
      li.className = "model-dd-opt";
      li.setAttribute("role", "option");
      li.id = `${id}-opt-${i}`;
      li.setAttribute("aria-selected", v.value === current ? "true" : "false");
      if (v.value === current) li.classList.add("selected");
      li.textContent = v.label; // a model string is trusted config text, but bind as text regardless
      li.dataset.index = String(i);
      list.appendChild(li);
      return li;
   });
   dd.appendChild(list);

   let open = false;
   let active = Math.max(0, at);
   let onDocDown: ((e: Event) => void) | null = null;

   const setActive = (i: number): void => {
      active = (i + values.length) % values.length;
      opts.forEach((o, idx) => o.classList.toggle("active", idx === active));
      btn.setAttribute("aria-activedescendant", opts[active].id);
      opts[active].scrollIntoView({ block: "nearest" });
   };
   const close = (): void => {
      if (!open) return;
      open = false;
      list.hidden = true;
      dd.classList.remove("open");
      btn.setAttribute("aria-expanded", "false");
      btn.removeAttribute("aria-activedescendant");
      if (onDocDown) document.removeEventListener("mousedown", onDocDown);
      onDocDown = null;
   };
   const openList = (): void => {
      if (open) return;
      open = true;
      list.hidden = false;
      dd.classList.add("open");
      btn.setAttribute("aria-expanded", "true");
      setActive(Math.max(0, at));
      onDocDown = (e: Event): void => {
         if (!dd.contains(e.target as Node)) close();
      };
      document.addEventListener("mousedown", onDocDown);
   };
   const choose = (i: number): void => {
      const v = values[i].value;
      close();
      if (v !== current) onSelect(v); // rebuilds the menu
   };

   btn.addEventListener("click", () => (open ? close() : openList()));
   /* mousedown (not click) so it fires before the open-only outside-close listener. It stops
      here: choosing rebuilds the whole panel during this very event, detaching the clicked option,
      and the menubar's document-level "mousedown outside?" check would then read the detached
      target as outside and close the menu. */
   list.addEventListener("mousedown", (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>(".model-dd-opt");
      if (li && li.dataset.index) {
         e.preventDefault();
         e.stopPropagation();
         choose(Number(li.dataset.index));
      }
   });
   dd.addEventListener("keydown", (e) => {
      if (!open) {
         if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
            e.preventDefault();
            openList();
         }
         return;
      }
      if (e.key === "Escape") {
         e.preventDefault();
         close();
         btn.focus();
      } else if (e.key === "Tab") {
         close(); // focus moves on as usual; the value stays as it was
      } else if (e.key === "ArrowDown") {
         e.preventDefault();
         setActive(active + 1);
      } else if (e.key === "ArrowUp") {
         e.preventDefault();
         setActive(active - 1);
      } else if (e.key === "Enter" || e.key === " ") {
         e.preventDefault();
         choose(active);
      }
   });

   row.append(lbl, dd);
   return row;
}

function privacyToggle(checked: boolean, onChange: (on: boolean) => void): HTMLElement {
   const row = document.createElement("label");
   row.className = "menu-row model-privacy";
   const cb = document.createElement("input");
   cb.type = "checkbox";
   cb.className = "menu-check";
   cb.checked = checked;
   cb.addEventListener("change", () => {
      if (cb.checked) {
         onChange(true);
         return;
      }
      /* Turning it off lets memory learn from what comes next, so it's confirmed, as in DAWN's
         WebUI; turning it on isn't. The box stays ticked until the user says so. */
      cb.checked = true;
      openDialog({
         title: "Turn off private?",
         body:
            "Messages you send from now on in this conversation may be learned from, as memories " +
            "and preferences. What you sent while it was private stays unlearned.",
         actions: [
            { label: "Keep private", onClick: () => {}, autofocus: true },
            { label: "Turn off", danger: true, onClick: () => onChange(false) }
         ],
         /* The panel redraws as it turns off: back to the checkbox now on screen. */
         returnFocus: () => document.querySelector<HTMLElement>(".model-privacy input")
      });
   });
   const span = document.createElement("span");
   span.textContent = "Private conversation";
   row.append(cb, span);
   return row;
}

/* A menu group: a button + its dropdown container. */
function menuGroup(title: string): { el: HTMLElement; dropdown: HTMLElement } {
   const el = document.createElement("div");
   el.className = "menu-group";
   const btn = document.createElement("button");
   btn.type = "button";
   btn.className = "menu-btn";
   btn.textContent = title;
   const dropdown = document.createElement("div");
   dropdown.className = "menu-dropdown";
   el.append(btn, dropdown);
   return { el, dropdown };
}
