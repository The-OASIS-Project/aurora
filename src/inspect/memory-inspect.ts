/* Exploring the memory core: an in-place mode. Double-click the reactor (or Display > Explore Memory)
   and the dashboard fades back, leaving the core the whole view and the pointer: the wheel zooms,
   a drag turns the graph, a middle (or Shift) drag pans. Escape (after letting go of a focused
   memory), the bar's Exit, or a double-click on empty space brings the dashboard back.

   The detail panel (names, fact and summary text) is inspect-panel.ts.

   What stays up while exploring: the reactor, notices (how DAWN says something needs you), the
   login and takeover card, the connection chip, and the mode's own bar. Everything else in #stage
   fades (inspect.css) and is made inert, so nothing hidden takes a click, a key or Tab focus; the
   same list drives both. Notices aside, nothing here sends anything to DAWN. */

import type { Reactor } from "../anchor/anchor.ts";
import type { FocusInfo, FocusMark } from "../anchor/memory-focus.ts";
import { button, mountInspectPanel, type InspectPanelOptions } from "./inspect-panel.ts";

/* Kept while exploring; everything else in #stage is made inert, which inspect.css fades. */
const KEEP = "#anchor, .notice-card, #login-overlay, #link-chip, #inspect, #inspect-labels";
const DRAG_DESIGN_PX = 4; // a press that moves further is a drag, not a click
const LINE_PX = 16; // a wheel delta given in lines (deltaMode 1), in px

export interface MemoryInspectView {
   readonly active: boolean;
   enter(): void;
   leave(): void;
   destroy(): void;
}

export type MemoryInspectOptions = InspectPanelOptions;

export function mountMemoryInspect(
   stage: HTMLElement,
   canvas: HTMLCanvasElement,
   reactor: Reactor,
   opts: MemoryInspectOptions
): MemoryInspectView {
   const root = document.createElement("div");
   root.id = "inspect";
   root.hidden = true;
   const bar = document.createElement("div");
   bar.className = "inspect-bar";
   const resetBtn = button("Reset view", "inspect-reset");
   const exitBtn = button("Exit (Esc)", "inspect-exit");
   bar.append(resetBtn, exitBtn);
   /* The focused memory's details (hidden with no focus); its lists focus what they name. */
   const panel = document.createElement("div");
   panel.className = "inspect-panel";
   panel.hidden = true;
   root.append(bar, panel);
   /* Labels over the focus and its neighbours, placed each frame. */
   const labels = document.createElement("div");
   labels.id = "inspect-labels";
   labels.hidden = true;
   stage.append(root, labels);

   let active = false;
   let inerted: HTMLElement[] = []; // exactly what the mode made inert, given back on leave
   let down: { x: number; y: number; pan: boolean; moved: boolean } | null = null;
   let dragged = false; // the press just released was a drag: its click isn't a pick
   let lastClickHit = false; // a double-click exits only when its first click missed

   const controls = () => reactor.inspect();
   let raf = 0;
   let shownVersion = -1;
   const marks: FocusMark[] = [];
   /* A labelled summary's words in place of its id, once DAWN says them (memory_items). */
   const summaryWords = new Map<string, string>();
   let labelsAsked = -1; // the focus whose summary labels were asked for

   /* Each frame while exploring: the panel when the focus changed, the labels where they're drawn. */
   const frame = (): void => {
      raf = requestAnimationFrame(frame);
      const c = controls();
      if (!c) return;
      const version = c.focusVersion();
      if (version !== shownVersion) {
         shownVersion = version;
         showDetails(c.focusDetails());
      }
      const list = c.marks(marks);
      if (list.length > 0 && labelsAsked !== version) {
         labelsAsked = version;
         askSummaryWords(list);
      }
      placeLabels(list);
   };

   /* Once per focus (its labels show only once it has come in): the summaries among them. */
   const askSummaryWords = (list: readonly FocusMark[]): void => {
      /* Asked each focus, so a re-summarized conversation reads anew (the lookup caches until the
         graph changes). */
      const ids = list.map((m) => m.itemId).filter((id) => id.startsWith("summary:"));
      if (ids.length === 0) return;
      void opts.items(ids).then((items) => {
         if (!active) return; // left meanwhile
         for (const [id, item] of items) {
            const words = item.kind === "summary" ? summaryLabel(item.topics, item.text) : "";
            if (words) summaryWords.set(id, words);
         }
      });
   };

   const panelView = mountInspectPanel(panel, opts);
   const showDetails = (info: FocusInfo | null): void => panelView.show(info);

   /* Reuses the label elements; text is written (and its box measured) only when it changes.
      Labels are placed in rank order, the focus first, and one that would overlap a label already
      placed is left out. */
   const sizes: { w: number; h: number }[] = [];
   const boxes: Box[] = [];
   const shownLabels: boolean[] = [];
   const placeLabels = (list: readonly FocusMark[]): void => {
      labels.hidden = list.length === 0;
      while (labels.childElementCount < list.length) {
         const el = document.createElement("div");
         el.className = "inspect-label";
         labels.append(el);
      }
      for (let j = 0; j < labels.childElementCount; j++) {
         const el = labels.children[j] as HTMLElement;
         const m = list[j];
         if (!m) {
            el.hidden = true;
            continue;
         }
         /* Shown only to be measured when its text changes; `placeable` decides the rest. */
         const label = summaryWords.get(m.itemId) ?? m.label;
         if (el.textContent !== label) {
            el.hidden = false;
            el.textContent = label;
            sizes[j] = { w: el.offsetWidth, h: el.offsetHeight };
         }
         el.classList.toggle("focus", m.focus);
         el.style.transform = `translate(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px)`;
         const b = boxes[j] ?? (boxes[j] = { x: 0, y: 0, w: 0, h: 0 });
         b.x = m.x;
         b.y = m.y;
         b.w = sizes[j]?.w ?? 0;
         b.h = sizes[j]?.h ?? 0;
      }
      const shown = placeable(boxes, list.length, shownLabels);
      for (let j = 0; j < list.length; j++) (labels.children[j] as HTMLElement).hidden = !shown[j];
   };

   const onPanelClick = (e: MouseEvent): void => {
      const b =
         e.target instanceof Element ? e.target.closest<HTMLElement>(".inspect-entry") : null;
      if (b?.dataset.node) controls()?.focus(Number(b.dataset.node));
   };

   const enter = (): void => {
      const c = controls();
      if (active || !c) return;
      active = true;
      c.setActive(true);
      document.body.classList.add("memory-inspect");
      for (const child of Array.from(stage.children)) {
         if (!(child instanceof HTMLElement) || child.matches(KEEP) || child.inert) continue;
         child.inert = true;
         inerted.push(child);
      }
      /* Focus left in what just went inert (the composer, say) would keep taking Escape. */
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && inerted.some((el) => el.contains(focused)))
         focused.blur();
      root.hidden = false;
      shownVersion = -1;
      raf = requestAnimationFrame(frame);
      window.addEventListener("wheel", onWheel, { passive: false });
      window.addEventListener("keydown", onKey);
   };

   const leave = (): void => {
      if (!active) return;
      active = false;
      down = null;
      controls()?.setDragging(false);
      controls()?.setActive(false);
      document.body.classList.remove("memory-inspect");
      for (const el of inerted) el.inert = false;
      inerted = [];
      root.hidden = true;
      cancelAnimationFrame(raf);
      showDetails(null);
      placeLabels([]);
      summaryWords.clear(); // read afresh next time (memory may have changed meanwhile)
      labelsAsked = -1;
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
   };

   /* One handler for both ways: out of the mode, a double-click on bare background inside the
      frame enters; in it, one whose first click missed every memory leaves. */
   const onDblClick = (e: MouseEvent): void => {
      if (active) {
         if (e.target === canvas && !lastClickHit) leave();
         return;
      }
      if (e.target !== stage) return;
      if (controls()?.insideFrame(e.clientX, e.clientY)) enter();
   };

   const onWheel = (e: WheelEvent): void => {
      const target = e.target instanceof Element ? e.target : null;
      /* They keep their own scroll: notices, the panel, and a dialog or the login card over the mode. */
      if (target?.closest(".notice-card, .inspect-panel, .dialog-overlay, #login-overlay")) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * LINE_PX : e.deltaY;
      controls()?.wheel(e.clientX, e.clientY, dy);
   };

   const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target;
      if (
         t instanceof HTMLElement &&
         (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      )
         return;
      /* With a memory focused, Escape lets go of it first; the next one leaves. */
      const c = controls();
      if (c?.focused()) c.focus(-1);
      else leave();
   };

   const onDown = (e: PointerEvent): void => {
      if (!active) return;
      if (e.button === 1) e.preventDefault(); // no autoscroll
      if (e.button !== 0 && e.button !== 1) return;
      try {
         canvas.setPointerCapture(e.pointerId); // a drag keeps going over the bar or a notice
      } catch {
         /* best effort */
      }
      down = { x: e.clientX, y: e.clientY, pan: e.button === 1 || e.shiftKey, moved: false };
      dragged = false;
   };

   const onMove = (e: PointerEvent): void => {
      const c = controls();
      if (!down || !c) return;
      const dx = e.clientX - down.x;
      const dy = e.clientY - down.y;
      if (!down.moved && Math.hypot(dx, dy) > DRAG_DESIGN_PX * c.pxPerDesign()) {
         down.moved = true;
         c.setDragging(true);
      }
      if (down.moved) {
         c.drag(dx, dy, down.pan);
         down.x = e.clientX;
         down.y = e.clientY;
      }
   };

   const onUp = (): void => {
      if (!down) return;
      dragged = down.moved || down.pan;
      down = null;
      controls()?.setDragging(false);
   };

   /* A click (not a drag; the first of a pair, not the second) focuses the memory it lands on, or
      on empty space lets go of the focus. */
   const onClick = (e: MouseEvent): void => {
      if (!active || e.button !== 0 || e.detail !== 1) return;
      if (dragged) {
         dragged = false;
         return;
      }
      const c = controls();
      const hit = c ? c.pick(e.clientX, e.clientY) : -1;
      lastClickHit = hit >= 0;
      c?.focus(hit);
   };

   const onAux = (e: MouseEvent): void => {
      if (e.button === 1) e.preventDefault();
   };

   const onReset = (): void => controls()?.reset();

   window.addEventListener("dblclick", onDblClick);
   canvas.addEventListener("pointerdown", onDown);
   canvas.addEventListener("pointermove", onMove);
   canvas.addEventListener("pointerup", onUp);
   canvas.addEventListener("pointercancel", onUp);
   canvas.addEventListener("click", onClick);
   canvas.addEventListener("auxclick", onAux);
   resetBtn.addEventListener("click", onReset);
   exitBtn.addEventListener("click", leave);
   panel.addEventListener("click", onPanelClick);

   return {
      get active() {
         return active;
      },
      enter,
      leave,
      destroy() {
         leave();
         window.removeEventListener("dblclick", onDblClick);
         canvas.removeEventListener("pointerdown", onDown);
         canvas.removeEventListener("pointermove", onMove);
         canvas.removeEventListener("pointerup", onUp);
         canvas.removeEventListener("pointercancel", onUp);
         canvas.removeEventListener("click", onClick);
         canvas.removeEventListener("auxclick", onAux);
         resetBtn.removeEventListener("click", onReset);
         exitBtn.removeEventListener("click", leave);
         panel.removeEventListener("click", onPanelClick);
         root.remove();
         labels.remove();
      }
   };
}

/* A summary's label: its topics, or else its first few words. */
export function summaryLabel(topics: string | undefined, text: string): string {
   const t = topics?.trim();
   if (t) return t;
   const words = text.trim().split(/\s+/);
   return words.length > 5 ? `${words.slice(0, 5).join(" ")}…` : words.join(" ");
}

/* A label's box: where it's drawn and its size, in px. */
export interface Box {
   x: number;
   y: number;
   w: number;
   h: number;
}

/* Which of the first `n` labels to show, placed in order (the first, the focus, always): one
   whose box overlaps a box already placed is left out. A handful of labels, so pairs are fine. */
export function placeable(boxes: readonly Box[], n: number, shown: boolean[] = []): boolean[] {
   shown.length = n;
   for (let j = 0; j < n; j++) {
      const b = boxes[j];
      let free = true;
      for (let k = 0; k < j && free; k++) {
         const p = boxes[k];
         if (shown[k] && b.x < p.x + p.w && p.x < b.x + b.w && b.y < p.y + p.h && p.y < b.y + b.h)
            free = false;
      }
      shown[j] = free;
   }
   return shown;
}
