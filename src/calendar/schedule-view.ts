/* The calendar panel's Schedule tab: DAWN's scheduled events grouped by what needs doing and
   when (Needs you, Running, Today, Tomorrow, Later), with the actions DAWN allows on each. Nothing
   the user does here changes a row's height: a row's buttons take the place of its time while
   it's pointed at or focused, and a repeating event's Cancel menu and a briefing's or task's
   details open in a pop-over (schedule-popover.ts). The tab is redrawn on every list DAWN sends,
   so what the user is in the middle of (an armed Cancel, an open pop-over, half-typed
   instructions, the keyboard's place) is kept here, not in the DOM. Every string from DAWN is
   drawn as text. */

import type { ScheduleEvent } from "../ingest/ingest.ts";
import {
   countdown,
   groupSchedule,
   kindText,
   repeats,
   timeOf,
   timerLeft,
   whenText
} from "./schedule-model.ts";
import { openPopover, type Popover } from "./schedule-popover.ts";
import { dayOffset } from "../util/time.ts";
import { safeTimeZone } from "../util/tz.ts";

/* The writes, from the panel's controls; each says whether it was sent. */
export interface ScheduleControls {
   cancel(eventId: number, occurrence: boolean): boolean;
   clearMissed(eventId: number): boolean;
   respond(eventId: number, action: "dismiss" | "snooze", minutes?: number): boolean;
   setInstructions(eventId: number, instructions: string): boolean;
}

const ARM_MS = 3000; // a one-off's "Cancel it?" disarms after this, as in DAWN's own page
const INSTRUCTIONS_MAX = 1023; // bytes DAWN keeps
const bytes = (s: string): number => new TextEncoder().encode(s).length;

interface OpenPop {
   kind: "menu" | "details";
   id: number;
   pop: Popover;
}

export class ScheduleView {
   private armed: number | null = null;
   private armTimer = 0;
   private pop: OpenPop | null = null;
   private readonly drafts = new Map<number, string>();
   private readonly busy = new Map<number, string>(); // a write sent, its list not back yet: its label
   private last: { events: ScheduleEvent[]; now: number; tz: string; stale: boolean } | null = null;
   private list: HTMLElement | null = null;

   constructor(
      private readonly controls: ScheduleControls,
      private readonly onChange: () => void // redraw the tab
   ) {}

   /* DAWN's new list: every write sent before it is settled, and a saved instruction is in it. */
   listArrived(events: ScheduleEvent[]): void {
      this.busy.clear();
      for (const e of events)
         if (this.drafts.get(e.id) === e.instructions) this.drafts.delete(e.id);
   }

   /* A write DAWN refused: its row's button comes back. */
   writeFailed(eventId: number): void {
      this.busy.delete(eventId);
   }

   /* The tab is going (another tab, or the panel hidden): its pop-over with it. */
   hidden(): void {
      this.pop?.pop.close();
   }

   destroy(): void {
      window.clearTimeout(this.armTimer);
      this.pop?.pop.close();
   }

   render(
      list: HTMLElement,
      events: ScheduleEvent[],
      now: number,
      tz: string,
      stale: { at: number } | null
   ): void {
      this.last = { events, now, tz, stale: stale !== null };
      this.list = list;
      const g = groupSchedule(events, now, tz);
      keepFocus(list, () => {
         list.replaceChildren();
         if (stale) {
            const note = el("div", "sched-stale");
            note.textContent = `Can't reach DAWN. This is the list from ${timeOf(stale.at, tz)}; changes wait until it's back.`;
            list.appendChild(note);
         }
         if (events.length === 0) {
            const empty = el("div", "sched-empty");
            empty.append(
               textEl("div", "sched-empty-head", "Nothing scheduled."),
               textEl(
                  "div",
                  "sched-empty-hint",
                  "Ask DAWN to set a timer, an alarm or a reminder, and it shows up here."
               )
            );
            list.appendChild(empty);
            return;
         }
         const groups: Array<[string, ScheduleEvent[], string?]> = [
            ["Needs you", g.needsYou, "needs"],
            ["Running", g.running],
            ["Today", g.today],
            ["Tomorrow", g.tomorrow],
            ["Later", g.later]
         ];
         for (const [label, items, cls] of groups) {
            if (items.length === 0) continue;
            const head = textEl("div", "sched-group", label);
            if (cls) head.classList.add(`sched-group-${cls}`);
            list.appendChild(head);
            for (const e of items) list.appendChild(this.row(e, now, tz, stale !== null));
         }
      });
      this.followPop(list);
   }

   /* The live countdowns, between lists: only their text changes. */
   tick(list: HTMLElement, events: ScheduleEvent[], now: number): void {
      for (const span of list.querySelectorAll<HTMLElement>("[data-timer]")) {
         const e = events.find((x) => x.id === Number(span.dataset.timer));
         if (!e) continue;
         const t = timerLeft(e, now);
         span.textContent = `${countdown(t.left)} left`;
         const bar = span.closest(".sched-row")?.querySelector<HTMLElement>(".sched-bar-fill");
         if (bar) bar.style.width = `${Math.round(t.fraction * 100)}%`;
      }
   }

   private row(e: ScheduleEvent, now: number, tz: string, stale: boolean): HTMLElement {
      const row = el("div", "sched-row");
      row.dataset.event = String(e.id);
      const needs =
         (e.status === "ringing" && e.kind !== "task" && e.kind !== "briefing") ||
         e.status === "missed";
      if (needs) row.classList.add("sched-needs");
      const main = el("div", "sched-main");
      const text = el("div", "sched-text");
      text.append(
         textEl("div", "sched-name", e.name || "(untitled)"),
         textEl("div", "sched-kind", kindText(e))
      );
      const when = el("div", "sched-when");
      const timer = e.kind === "timer" && (e.status === "pending" || e.status === "snoozed");
      if (timer) {
         const left = textEl("span", "sched-left", `${countdown(timerLeft(e, now).left)} left`);
         left.dataset.timer = String(e.id);
         when.appendChild(left);
      } else {
         const w = whenText(e, now, tz);
         when.appendChild(textEl("span", "", w.main));
         if (w.sub) when.appendChild(textEl("span", "sched-when-sub", w.sub));
      }
      main.append(text, when);
      row.appendChild(main);
      if (timer) {
         const bar = el("div", "sched-bar");
         const fill = el("div", "sched-bar-fill");
         fill.style.width = `${Math.round(timerLeft(e, now).fraction * 100)}%`;
         bar.appendChild(fill);
         row.appendChild(bar);
      }
      const actions = this.actions(e, stale, needs);
      if (actions) (needs ? row : main).appendChild(actions);
      return row;
   }

   /* A row's buttons. A row that needs the user shows them below its name, always; any other
      row's take the place of its time while it's pointed at or focused (or armed, or working). */
   private actions(e: ScheduleEvent, stale: boolean, needs: boolean): HTMLElement | null {
      const box = el("div", needs ? "sched-actions sched-actions-needs" : "sched-actions");
      const busy = this.busy.get(e.id);
      const popped = this.pop?.id === e.id;
      if (busy || this.armed === e.id || popped) box.classList.add("shown");
      let n = 0;
      const add = (label: string, cls: string, act: () => void, key = `${e.id}:${n++}`) => {
         const b = document.createElement("button");
         b.type = "button";
         b.className = `sched-btn ${cls}`;
         b.textContent = label;
         b.dataset.key = key;
         b.disabled = busy !== undefined || stale;
         b.addEventListener("click", act);
         box.appendChild(b);
         return b;
      };
      const send = (sent: boolean, label: string): void => {
         if (sent) this.busy.set(e.id, label);
         this.armed = null;
         this.pop?.pop.close();
         this.onChange();
      };
      if (busy && needs) {
         add(busy, "", () => {});
         return box;
      }
      if (e.status === "missed") {
         add("Got it", "sched-btn-needs", () => send(this.controls.clearMissed(e.id), "Clearing…"));
         return box;
      }
      if (needs) {
         add("Snooze 10 min", "", () =>
            send(this.controls.respond(e.id, "snooze", 10), "Snoozing…")
         );
         add("Dismiss", "sched-btn-needs", () =>
            send(this.controls.respond(e.id, "dismiss"), "Dismissing…")
         );
         return box;
      }
      if (e.kind === "briefing" || e.kind === "task") {
         const details = add(
            "Details",
            "",
            () => this.toggle("details", e, details),
            `${e.id}:details`
         );
         details.setAttribute("aria-haspopup", "dialog");
         details.setAttribute("aria-expanded", String(popped && this.pop?.kind === "details"));
         details.disabled = false; // reading needs no link
      }
      if (busy) {
         add(busy, "", () => {}); // its Details stay open while it saves
         return box;
      }
      if (e.status === "ringing") return box; // a task or briefing running: it ends itself
      if (repeats(e)) {
         const cancel = add("Cancel", "", () => this.toggle("menu", e, cancel), `${e.id}:menu`);
         cancel.setAttribute("aria-haspopup", "menu");
         cancel.setAttribute("aria-expanded", String(popped && this.pop?.kind === "menu"));
      } else if (this.armed === e.id) {
         add("Cancel it?", "sched-btn-needs", () =>
            send(this.controls.cancel(e.id, false), "Cancelling…")
         );
      } else {
         add("Cancel", "", () => {
            this.armed = e.id;
            this.pop?.pop.close();
            window.clearTimeout(this.armTimer);
            this.armTimer = window.setTimeout(() => {
               this.armed = null;
               this.onChange();
            }, ARM_MS);
            this.onChange();
         });
      }
      return box;
   }

   /* Open (or close) a pop-over for an event: its Cancel menu, or its details. */
   private toggle(kind: OpenPop["kind"], e: ScheduleEvent, anchor: HTMLElement): void {
      const same = this.pop?.id === e.id && this.pop.kind === kind;
      this.pop?.pop.close();
      if (same) return;
      this.armed = null;
      const content = el("div", "sched-pop-body");
      const pop = openPopover({
         anchor,
         place: kind === "menu" ? "below" : "beside",
         beside: anchor.closest<HTMLElement>(".calendar") ?? undefined,
         label: kind === "menu" ? `Cancel ${e.name || "this"}` : `${e.name || "Untitled"}: details`,
         content,
         onClose: () => {
            if (this.pop?.pop === pop) this.pop = null;
            /* Only its button changes, in place: a redraw here would take away a button the
               user is pressing elsewhere in the list (the press that closed it), and its click. */
            const btn = this.list?.querySelector<HTMLElement>(`[data-key="${e.id}:${kind}"]`);
            if (!btn) return;
            btn.setAttribute("aria-expanded", "false");
            if (!this.busy.has(e.id) && this.armed !== e.id)
               btn.parentElement?.classList.remove("shown");
            /* The keyboard was in the pop-over: back to the button that opened it (a press
               elsewhere moves it there instead, after this). */
            if (!document.activeElement || document.activeElement === document.body) btn.focus();
         }
      });
      this.pop = { kind, id: e.id, pop };
      this.fillPop();
      pop.follow(anchor);
      (pop.el.querySelector<HTMLElement>("textarea, button") ?? pop.el).focus();
      this.onChange();
   }

   /* After a redraw: the open pop-over follows its row's new button, is refilled with the new
      list (keeping the keyboard and the draft), or closes if its event is gone. */
   private followPop(list: HTMLElement): void {
      if (!this.pop) return;
      const anchor = list.querySelector<HTMLElement>(
         `[data-key="${this.pop.id}:${this.pop.kind}"]`
      );
      if (!anchor || !this.last?.events.some((x) => x.id === this.pop?.id)) {
         this.pop.pop.close();
         return;
      }
      keepFocus(this.pop.pop.el, () => this.fillPop());
      this.pop.pop.follow(anchor);
   }

   private fillPop(): void {
      const open = this.pop;
      const e = open && this.last?.events.find((x) => x.id === open.id);
      if (!open || !e || !this.last) return;
      const body = open.pop.el.firstElementChild as HTMLElement;
      body.replaceChildren(
         ...(open.kind === "menu"
            ? this.menu(e, this.last.now, this.last.tz)
            : this.details(e, this.last.stale))
      );
   }

   /* A repeating event's choice: skip this one, or stop it. */
   private menu(e: ScheduleEvent, now: number, tz: string): HTMLElement[] {
      const menu = el("div", "sched-menu");
      menu.setAttribute("role", "menu");
      const item = (label: string, cls: string, occurrence: boolean): void => {
         const b = document.createElement("button");
         b.type = "button";
         b.setAttribute("role", "menuitem");
         b.className = `sched-menu-item ${cls}`;
         b.textContent = label;
         b.dataset.key = `menu:${occurrence ? 0 : 1}`;
         b.addEventListener("click", () => {
            if (this.controls.cancel(e.id, occurrence))
               this.busy.set(e.id, occurrence ? "Skipping…" : "Cancelling…");
            this.pop?.pop.close();
            this.onChange();
         });
         menu.appendChild(b);
      };
      item(`Skip ${dayWord(e.effectiveFireAt, now, tz)} only`, "", true);
      item("Stop it for good", "sched-menu-end", false);
      return [menu];
   }

   /* A briefing's or a task's details: what it runs, where it goes, and a briefing's
      instructions to edit. */
   private details(e: ScheduleEvent, stale: boolean): HTMLElement[] {
      const out: HTMLElement[] = [textEl("div", "sched-pop-title", e.name || "(untitled)")];
      out.push(textEl("div", "sched-pop-sub", kindText(e)));
      if (e.runs.length) {
         out.push(
            textEl("div", "sched-pop-label", e.kind === "task" ? "Runs" : "Each time it runs")
         );
         const steps = el(e.runs.length > 1 ? "ol" : "ul", "sched-steps");
         for (const r of e.runs) {
            const li = el("li", "sched-step");
            li.append(textEl("span", "sched-step-tool", r.tool));
            if (r.action) li.append(textEl("span", "sched-step-action", r.action));
            if (r.value) li.append(textEl("span", "sched-step-value", r.value));
            steps.appendChild(li);
         }
         out.push(steps);
      }
      const facts: string[] = [];
      if (e.deliverTo) facts.push(`Sent to ${e.deliverTo}`);
      if (e.sayAloud === "always") facts.push("Always spoken");
      if (e.sayAloud === "never") facts.push("Never spoken");
      if (facts.length) out.push(textEl("div", "sched-pop-facts", facts.join(". ") + "."));
      if (e.kind !== "briefing" || e.status !== "pending") return out;

      const id = `sched-instr-${e.id}`;
      const label = textEl("label", "sched-pop-label", "How it should sound");
      label.setAttribute("for", id);
      const area = document.createElement("textarea");
      area.id = id;
      area.dataset.key = id;
      area.className = "sched-instr";
      area.rows = 4;
      area.value = this.drafts.get(e.id) ?? e.instructions;
      area.placeholder = "DAWN's usual briefing";
      const foot = el("div", "sched-instr-foot");
      const count = textEl("span", "sched-instr-count", "");
      const close = document.createElement("button");
      close.type = "button";
      close.className = "sched-btn";
      close.textContent = "Close";
      close.dataset.key = "pop:close";
      close.addEventListener("click", () => this.pop?.pop.close());
      const save = document.createElement("button");
      save.type = "button";
      save.className = "sched-btn sched-btn-save";
      save.dataset.key = "pop:save";
      const sync = (): void => {
         const n = bytes(area.value);
         count.textContent = `${n} / ${INSTRUCTIONS_MAX}`;
         count.classList.toggle("over", n > INSTRUCTIONS_MAX);
         save.disabled =
            stale || this.busy.has(e.id) || n > INSTRUCTIONS_MAX || area.value === e.instructions;
         save.textContent = this.busy.get(e.id) ?? "Save";
      };
      area.addEventListener("input", () => {
         this.drafts.set(e.id, area.value);
         sync();
      });
      save.addEventListener("click", () => {
         if (this.controls.setInstructions(e.id, area.value)) this.busy.set(e.id, "Saving…"); // the draft stays until DAWN's list has it
         this.onChange();
      });
      sync();
      const buttons = el("div", "sched-instr-buttons");
      buttons.append(close, save);
      foot.append(count, buttons);
      out.push(label, area, foot);
      return out;
   }
}

/* Redraw `root`, keeping the keyboard where it was (the same control, by its data-key, and a
   textarea's caret): a list can land mid-typing. */
export function keepFocus(root: HTMLElement, redraw: () => void): void {
   const active = document.activeElement as HTMLElement | null;
   const key = active && root.contains(active) ? active.dataset.key : undefined;
   const caret =
      active instanceof HTMLTextAreaElement ? [active.selectionStart, active.selectionEnd] : null;
   redraw();
   const again = key ? root.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) : null;
   if (!again) return;
   again.focus();
   if (caret && again instanceof HTMLTextAreaElement) again.setSelectionRange(caret[0], caret[1]);
}

/* "today's", "tomorrow's", "Friday's". */
function dayWord(epochSec: number, now: number, tz: string): string {
   const d = dayOffset(epochSec, now, tz);
   if (d <= 0) return "today's";
   if (d === 1) return "tomorrow's";
   const day = new Date(epochSec * 1000).toLocaleDateString([], {
      weekday: "long",
      timeZone: safeTimeZone(tz)
   });
   return `${day}'s`;
}

function el(tag: string, cls: string): HTMLElement {
   const e = document.createElement(tag);
   if (cls) e.className = cls;
   return e;
}

function textEl(tag: string, cls: string, text: string): HTMLElement {
   const e = el(tag, cls);
   e.textContent = text;
   return e;
}
