/*
 * The Memory panel: a movable card that holds DAWN's memory. Today it holds the Learned view
 * (learned-view.ts): what memory learned, a batch at a time.
 *
 * Shown only on a DAWN that records batches; hidden until the user summons it from the Panels
 * menu. A movable view, outside the render seam.
 */

import type { MemoryBatch, MemoryBatchesSink } from "../ingest/ingest.ts";
import { makeMovable } from "../render/movable.ts";
import { makeListCard } from "../render/list-card.ts";
import { addCorners } from "../render/corners.ts";
import { makeVisibility } from "../render/visibility.ts";
import { mountLearnedView, type LearnedOptions } from "./learned-view.ts";

export interface MemoryPanelController extends MemoryBatchesSink {
   setTimezone(tz: string): void;
   /* Offered at all: this DAWN records batches (the Panels menu lists it only then). */
   isAvailable(): boolean;
   isVisible(): boolean;
   setVisible(on: boolean): void;
   /* Show this batch: the panel comes up with it open and pointed out (a conversation's mark was
      clicked). One older than the pages read is shown too. */
   focusBatch(batch: MemoryBatch): void;
   destroy(): void;
}

export type MemoryPanelOptions = LearnedOptions;

const VISIBLE_KEY = "dawn.hero.memoryShown";
const LIST_H_KEY = "dawn.hero.memoryListH";
const POS_KEY = "dawn.hero.memoryPos";
const PULSE_MS = 800;

export function mountMemoryPanel(
   root: HTMLElement,
   opts: MemoryPanelOptions
): MemoryPanelController {
   const el = document.createElement("div");
   el.id = "memory";
   el.className = "memory memory-unavailable";
   el.setAttribute("role", "region");
   el.setAttribute("aria-label", "Memory: what was learned");
   addCorners(el);

   const head = document.createElement("div");
   head.className = "memory-head";
   const titleEl = document.createElement("div");
   titleEl.className = "memory-title";
   titleEl.textContent = "Memory";
   const subEl = document.createElement("div");
   subEl.className = "memory-sub";
   subEl.textContent = "Learned";
   head.append(titleEl, subEl);

   const list = document.createElement("div");
   list.className = "memory-list";
   list.setAttribute("role", "list");
   list.tabIndex = -1; // where the keyboard goes when its control leaves (an undone change)

   /* Spoken once when a new batch lands (the panel itself stays quiet). */
   const live = document.createElement("div");
   live.className = "memory-live";
   live.setAttribute("role", "status");
   live.setAttribute("aria-live", "polite");

   el.append(head, list, live);
   root.appendChild(el);

   const card = makeListCard(el, list, { storageKey: LIST_H_KEY });
   const disposeMovable = makeMovable(el, {
      storageKey: POS_KEY,
      handle: ".memory-head",
      flow: { order: 60, fit: card.fit }
   });
   const vis = makeVisibility(el, {
      storageKey: VISIBLE_KEY,
      offClass: "memory-off",
      defaultVisible: false
   });

   let pulseTimer = 0;
   const learned = mountLearnedView(
      {
         list,
         live,
         isShown: vis.isVisible,
         refit: () => card.refresh(),
         pulse: () => {
            el.classList.remove("memory-pulse");
            void el.offsetWidth;
            el.classList.add("memory-pulse");
            window.clearTimeout(pulseTimer);
            pulseTimer = window.setTimeout(() => el.classList.remove("memory-pulse"), PULSE_MS);
         },
         setOffered: (on) => el.classList.toggle("memory-unavailable", !on),
         show: () => controller.setVisible(true)
      },
      opts
   );

   const controller: MemoryPanelController = {
      ...learned, // the sink and the view's own controls
      isVisible: vis.isVisible,
      setVisible(on) {
         vis.setVisible(on);
         learned.shown(on);
      },
      destroy() {
         learned.destroy();
         window.clearTimeout(pulseTimer);
         card.destroy();
         disposeMovable();
         el.remove();
      }
   };
   return controller;
}
