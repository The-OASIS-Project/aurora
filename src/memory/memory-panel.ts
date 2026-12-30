/*
 * The Memory panel: DAWN's memory, as a movable card. Collapsed, it rests at one quiet line (how
 * many facts and people & things there are); expanded, it's a resizable browser: a search field,
 * a tab per kind (browse-view.ts) and the Learned list (learned-view.ts) on a DAWN that records
 * batches.
 *
 * Offered to anyone signed in (its reads need no flag); hidden until summoned from the Panels
 * menu. A movable view, outside the render seam.
 */

import type { MemoryBatch, MemoryBatchesSink } from "../ingest/ingest.ts";
import type { MemoryBrowseSink, MemoryKind, MemoryStats } from "../ingest/memory-browse.ts";
import { makeMovableHandle, type MovableHandle } from "../render/movable.ts";
import { makeResizable } from "../render/resizable.ts";
import { addCorners } from "../render/corners.ts";
import { makeVisibility } from "../render/visibility.ts";
import { mountLearnedView, type LearnedOptions } from "./learned-view.ts";
import { mountBrowseView, type BrowseOptions } from "./browse-view.ts";

export interface MemoryPanelController extends MemoryBatchesSink, MemoryBrowseSink {
   setTimezone(tz: string): void;
   /* Offered at all: signed in (the Panels menu lists it only then). */
   isAvailable(): boolean;
   isVisible(): boolean;
   setVisible(on: boolean): void;
   /* Show this batch: the panel comes up on Learned with it open and pointed out (a
      conversation's mark was clicked). One older than the pages read is shown too. */
   focusBatch(batch: MemoryBatch): void;
   destroy(): void;
}

export type MemoryPanelOptions = LearnedOptions &
   Omit<BrowseOptions, "open"> & {
      stats(): number;
   };

type Tab = MemoryKind | "learned";

const VISIBLE_KEY = "dawn.hero.memoryShown";
const POS_KEY = "dawn.hero.memoryPos";
const SIZE_KEY = "dawn.hero.memorySize";
const OPEN_KEY = "dawn.hero.memoryOpen";
const TAB_KEY = "dawn.hero.memoryTab";
const PULSE_MS = 800;

const TABS: Array<[Tab, string]> = [
   ["facts", "Facts"],
   ["preferences", "Preferences"],
   ["summaries", "Summaries"],
   ["entities", "People & things"],
   ["learned", "Learned"]
];

function read(key: string): string | null {
   try {
      return localStorage.getItem(key);
   } catch {
      return null;
   }
}
function write(key: string, value: string): void {
   try {
      localStorage.setItem(key, value);
   } catch {
      /* blocked */
   }
}

export function mountMemoryPanel(
   root: HTMLElement,
   opts: MemoryPanelOptions
): MemoryPanelController {
   const el = document.createElement("div");
   el.id = "memory";
   el.className = "memory memory-unavailable";
   el.setAttribute("role", "region");
   el.setAttribute("aria-label", "Memory");
   addCorners(el);

   /* The head: the toggle (and drag handle) and the quiet summary. */
   const head = document.createElement("div");
   head.className = "memory-head";
   const toggle = document.createElement("button");
   toggle.type = "button";
   toggle.className = "memory-toggle";
   const caret = document.createElement("span");
   caret.className = "memory-caret";
   caret.setAttribute("aria-hidden", "true");
   const titleEl = document.createElement("span");
   titleEl.className = "memory-title";
   titleEl.textContent = "Memory";
   const sumEl = document.createElement("span");
   sumEl.className = "memory-sum";
   toggle.append(caret, titleEl, sumEl);
   head.append(toggle);

   /* Search and the tabs, while expanded. */
   const tools = document.createElement("div");
   tools.className = "memory-tools";
   const searchLabel = document.createElement("label");
   searchLabel.className = "memory-search";
   const searchInput = document.createElement("input");
   searchInput.type = "search";
   searchInput.placeholder = "Search your memory";
   searchInput.setAttribute("aria-label", "Search your memory");
   searchLabel.append(searchInput);
   const tabBar = document.createElement("div");
   tabBar.className = "memory-tabs";
   tabBar.setAttribute("role", "tablist");
   tabBar.setAttribute("aria-label", "Kinds of memory");
   tools.append(searchLabel, tabBar);

   const body = document.createElement("div");
   body.className = "memory-body";
   const list = document.createElement("div");
   list.className = "memory-list";
   list.setAttribute("role", "list");
   list.tabIndex = -1; // where the keyboard goes when its control leaves (an undone change)

   /* Spoken once when a new batch lands (the panel itself stays quiet). */
   const live = document.createElement("div");
   live.className = "memory-live";
   live.setAttribute("role", "status");
   live.setAttribute("aria-live", "polite");

   el.append(head, tools, body, live);
   root.appendChild(el);

   let expanded = read(OPEN_KEY) !== "false";
   let tab: Tab = TABS.some(([t]) => t === read(TAB_KEY)) ? (read(TAB_KEY) as Tab) : "facts";
   let browsable = false;
   let linked = true;
   let stats: MemoryStats | null = null;
   let statsReq = 0;
   let pulseTimer = 0;
   let browseShown = false;
   let learnedShown = false;

   /* Size first, so movable places the element at its real size. */
   let movable: MovableHandle | null = null;
   const resizable = makeResizable(el, {
      storageKey: SIZE_KEY,
      minWidth: 320,
      minHeight: 320,
      defaultWidth: 420,
      defaultHeight: 600,
      maxWidth: () => movable?.maxWidth() ?? Infinity,
      isLocked: () => movable?.isLocked() ?? false,
      onCommit: (edges) => movable?.commitResize(edges)
   });
   const vis = makeVisibility(el, {
      storageKey: VISIBLE_KEY,
      offClass: "memory-off",
      defaultVisible: false
   });
   movable = makeMovableHandle(el, {
      storageKey: POS_KEY,
      handle: ".memory-head",
      ignore: ".rs-grip",
      lockSlot: (btn) => head.append(btn), // the corner holds the toggle, as in Mail
      flow: { order: 60 }
   });

   const learned = mountLearnedView(
      {
         list,
         live,
         isShown: () => vis.isVisible() && expanded && current() === "learned",
         pulse: () => {
            el.classList.remove("memory-pulse");
            void el.offsetWidth;
            el.classList.add("memory-pulse");
            window.clearTimeout(pulseTimer);
            pulseTimer = window.setTimeout(() => el.classList.remove("memory-pulse"), PULSE_MS);
         },
         setOffered: () => sync(),
         show: () => {
            tab = "learned";
            expanded = true;
            write(OPEN_KEY, "true");
            controller.setVisible(true);
         }
      },
      opts
   );
   const browse = mountBrowseView(opts);

   const open = (): boolean => vis.isVisible() && expanded;
   /* The view showing: the one picked, unless it isn't offered (Learned on a DAWN that doesn't
      record batches; a kind before the browser is offered). */
   const current = (): Tab =>
      tab === "learned"
         ? learned.isAvailable() || !browsable
            ? "learned"
            : "facts"
         : browsable || !learned.isAvailable()
           ? tab
           : "learned";
   const summary = (): string => {
      if (!stats) return "";
      /* Facts only: DAWN's entity count includes merged aliases the list folds in. */
      return `${stats.facts.toLocaleString("en-US")} ${stats.facts === 1 ? "fact" : "facts"}`;
   };
   const askStats = (): void => {
      if (vis.isVisible()) statsReq = opts.stats();
   };

   /* Draw the frame (head, tabs, which view is in the body) and tell each view if it's shown. */
   function sync(): void {
      el.classList.toggle("memory-unavailable", !(browsable || learned.isAvailable()));
      el.classList.toggle("memory-collapsed", !expanded);
      toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
      toggle.title = expanded ? "Collapse" : "Open your memory";
      sumEl.textContent = summary();
      const hadFocus = tabBar.contains(document.activeElement);
      tabBar.replaceChildren();
      for (const [t, label] of TABS) {
         if (t === "learned" ? !learned.isAvailable() : !browsable) continue;
         const b = document.createElement("button");
         b.type = "button";
         b.className = "memory-tab";
         b.setAttribute("role", "tab");
         b.setAttribute("aria-selected", t === current() ? "true" : "false");
         b.textContent = label;
         b.addEventListener("click", () => pick(t));
         tabBar.append(b);
         if (hadFocus && t === current()) b.focus(); // the keyboard stays on the tab picked
      }
      const learning = current() === "learned";
      const view = learning ? list : browse.el;
      if (body.firstChild !== view) body.replaceChildren(view);
      searchLabel.hidden = learning; // search covers the kinds, not batches
      /* Each view hears only a change (hidden lets go of what it holds). */
      const browseOn = open() && !learning;
      const learnedOn = open() && learning;
      if (browseOn !== browseShown) browse.shown((browseShown = browseOn));
      if (learnedOn !== learnedShown) learned.shown((learnedShown = learnedOn));
   }

   function pick(t: Tab): void {
      if (t === current()) return;
      tab = t;
      write(TAB_KEY, t);
      if (t !== "learned") browse.setKind(t); // a search stays, showing this kind's matches
      sync();
   }

   function setExpanded(on: boolean): void {
      expanded = on;
      write(OPEN_KEY, on ? "true" : "false");
      resizable.setEnabled(on && vis.isVisible());
      if (on) askStats();
      sync();
   }

   if (tab !== "learned") browse.setKind(tab);
   resizable.setEnabled(expanded && vis.isVisible());

   /* The toggle is also the drag handle: a press that moved is a drag, not a toggle. */
   let pressX = 0;
   let pressY = 0;
   toggle.addEventListener("pointerdown", (e) => {
      pressX = e.clientX;
      pressY = e.clientY;
   });
   toggle.addEventListener("click", (e) => {
      if (e.detail > 0 && Math.hypot(e.clientX - pressX, e.clientY - pressY) > 4) return;
      setExpanded(!expanded);
   });
   searchInput.addEventListener("input", () => browse.setQuery(searchInput.value));

   const controller: MemoryPanelController = {
      ...learned, // the Learned list's sink and controls
      setAvailable(on) {
         learned.setAvailable(on);
         sync();
      },
      setBrowsable(on) {
         if (on && !linked) browse.linkUp(); // what changed while away is read again
         linked = true;
         browsable = on;
         askStats();
         sync();
      },
      stats(id, s) {
         if (id !== statsReq) return;
         statsReq = 0;
         if (s) stats = s;
         browse.setTotals(stats ? { ...stats } : null);
         sync();
      },
      page: (id, kind, page) => browse.page(id, kind, page),
      searched: (id, result) => browse.searched(id, result),
      source: (id, source) => browse.source(id, source),
      forgotten: (result) => {
         browse.forgotten(result);
         /* The counts moved (a preference's forget sends DAWN no change notice). */
         if (result.ok || /not found/i.test(result.error ?? "")) askStats();
      },
      changed() {
         askStats();
         browse.changed();
      },
      linkDown() {
         learned.linkDown();
         linked = false; // the next config frame says what changed meanwhile
         statsReq = 0;
         browse.linkDown();
      },
      setTimezone(tz) {
         learned.setTimezone(tz);
         browse.setTimezone(tz);
      },
      isAvailable: () => browsable || learned.isAvailable(),
      isVisible: vis.isVisible,
      setVisible(on) {
         vis.setVisible(on);
         resizable.setEnabled(on && expanded);
         if (on) askStats();
         sync();
      },
      destroy() {
         learned.destroy();
         browse.destroy();
         window.clearTimeout(pulseTimer);
         resizable.dispose();
         movable?.dispose();
         el.remove();
      }
   };
   sync();
   return controller;
}
