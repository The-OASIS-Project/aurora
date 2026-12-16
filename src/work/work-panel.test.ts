// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CodingRequest, Job } from "../ingest/ingest.ts";
import { closeDialog } from "../menu/dialog.ts";
import { duration, mountWorkPanel } from "./work-panel.ts";

/* The Work panel: DAWN's running and finished jobs, the actions DAWN allows on each (the
   destructive two behind a named confirm), and what it does when DAWN answers, refuses or says
   nothing. */

beforeAll(() => {
   class NoopObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
   }
   Object.assign(globalThis, { ResizeObserver: NoopObserver });
   if (!window.matchMedia)
      Object.assign(window, {
         matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
      });
   (globalThis as { CSS?: unknown }).CSS ??= { escape: (s: string) => s };
   Element.prototype.scrollIntoView ??= () => {}; // jsdom lays nothing out
});
afterEach(() => {
   closeDialog();
   localStorage.clear();
   document.body.replaceChildren();
   vi.useRealTimers();
   vi.restoreAllMocks();
});

const NOW = Math.floor(Date.now() / 1000);
const job = (id: number, o: Partial<Job> = {}): Job => ({
   id,
   parentId: 0,
   title: `Job ${id}`,
   status: "running",
   coding: false,
   createdAt: NOW - id,
   startedAt: NOW - id,
   finishedAt: 0,
   deliverTo: "",
   error: "",
   noFollowUp: false,
   ...o
});
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function mount() {
   const history = vi.fn(() => true);
   const action = vi.fn(() => true);
   const open = vi.fn();
   const reply = vi.fn(() => true);
   const panel = mountWorkPanel(document.body, {
      history,
      action,
      open,
      titleOf: (id) => (id === 1 ? "Aurora's login bug" : ""),
      reply,
      refreshRequests: () => {},
      changes: () => {}
   });
   const rows = (): string[] =>
      [...document.querySelectorAll(".work-row .work-name")].map((e) => e.textContent ?? "");
   const button = (jobId: number, label: string): HTMLButtonElement | undefined =>
      [...document.querySelectorAll<HTMLButtonElement>(`[data-job="${jobId}"] button`)].find(
         (b) => b.textContent === label
      );
   const confirm = async (label: string): Promise<void> => {
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === label)!
         .click();
      await tick();
   };
   return { panel, history, action, open, reply, rows, button, confirm };
}

describe("the Work panel", () => {
   it("reads the finished list once shown, and lists running by what started them", async () => {
      const t = mount();
      await tick();
      expect(t.history).toHaveBeenCalledWith(undefined);
      t.panel.setActive([job(2, { parentId: 1 }), job(3, { parentId: 7 }), job(4)], false);
      expect([...document.querySelectorAll(".work-from")].map((e) => e.textContent)).toEqual([
         "On its own",
         "From another conversation",
         'From "Aurora\'s login bug"'
      ]);
      expect(document.querySelector(".work-count")!.textContent).toBe("3 running");
      t.panel.setHistory(
         [
            job(10, { status: "done", createdAt: NOW - 100 }),
            job(11, { status: "failed", createdAt: NOW - 50 })
         ],
         { createdAt: NOW - 100, id: 10 },
         false
      );
      expect(t.rows().slice(3)).toEqual(["Job 11", "Job 10"]); // newest first
      [...document.querySelectorAll<HTMLButtonElement>("button")]
         .find((b) => b.textContent === "Show older")!
         .click();
      expect(t.history).toHaveBeenLastCalledWith({ createdAt: NOW - 100, id: 10 });
   });

   it("offers what DAWN allows: Follow while running, Resume not on a coding run, Delete when finished", () => {
      const t = mount();
      t.panel.setActive([job(1, { coding: true }), job(2)], false);
      t.panel.setHistory(
         [
            job(3, { status: "interrupted" }),
            job(4, { status: "cancelled", coding: true }),
            job(5, { status: "done" })
         ],
         null,
         false
      );
      const labels = (id: number): string[] =>
         [...document.querySelectorAll(`[data-job="${id}"] button`)].map(
            (b) => b.textContent ?? ""
         );
      expect(labels(1)).toEqual(["Cancel", "Changes", "Follow"]);
      expect(labels(2)).toEqual(["Cancel", "Follow"]);
      expect(labels(3)).toEqual(["Resume", "Open", "Delete"]);
      expect(labels(4)).toEqual(["Changes", "Open", "Delete"]);
      expect(labels(5)).toEqual(["Open", "Delete"]);
   });

   it("cancels only through its confirm, and shows it stopping until DAWN says it ended", async () => {
      const t = mount();
      t.panel.setActive([job(2)], false);
      t.button(2, "Cancel")!.click();
      expect(document.querySelector(".dialog-title")!.textContent).toBe(
         "Stop this background job?"
      );
      await t.confirm("Keep running");
      expect(t.action).not.toHaveBeenCalled();
      t.button(2, "Cancel")!.click();
      await t.confirm("Stop job");
      expect(t.action).toHaveBeenCalledWith("cancel", 2);
      t.panel.actionDone(2, "cancel", true, "Cancelling.");
      const stopping = t.button(2, "Stopping…")!;
      expect(stopping.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(stopping); // the keyboard stays on the row
      t.panel.jobChanged(job(2, { status: "cancelled", finishedAt: NOW }));
      expect(document.querySelector(".work-count")!.textContent).toBe("Nothing running");
      expect(t.button(2, "Delete")).toBeDefined(); // now among the finished
   });

   it("a queued job cancelled ends at once; a running one's answer stops the no-answer timer", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const t = mount();
      t.panel.setActive([job(2, { status: "queued" }), job(3)], false);
      /* Queued: DAWN sends its update first, then "Cancelled." */
      t.button(2, "Cancel")!.click();
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Stop job")!
         .click();
      vi.advanceTimersByTime(1);
      t.panel.jobChanged(job(2, { status: "cancelled", finishedAt: NOW }));
      t.panel.actionDone(2, "cancel", true, "Cancelled.");
      expect(t.button(2, "Delete")).toBeDefined();
      expect(t.button(2, "Stopping…")).toBeUndefined();
      /* Running: "Cancelling.", then a slow wind-down past the action timeout. */
      t.button(3, "Cancel")!.click();
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Stop job")!
         .click();
      vi.advanceTimersByTime(1);
      t.panel.actionDone(3, "cancel", true, "Cancelling.");
      vi.advanceTimersByTime(20_000);
      expect(t.button(3, "Stopping…")).toBeDefined();
      expect(document.querySelector('[data-job="3"] .work-error')).toBeNull();
   });

   it("deletes through its confirm; a refusal or silence brings the button back with why", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const t = mount();
      t.panel.setHistory([job(5, { status: "done" })], null, false);
      t.button(5, "Delete")!.click();
      expect(document.querySelector(".dialog-body")!.textContent).toContain("cannot be undone");
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Delete")!
         .click();
      vi.advanceTimersByTime(1);
      expect(t.action).toHaveBeenCalledWith("delete", 5);
      t.panel.actionDone(5, "delete", false, "Close the coding run first.");
      expect(document.querySelector('[data-job="5"] .work-error')!.textContent).toBe(
         "Close the coding run first."
      );
      expect(t.button(5, "Delete")).toBeDefined();
      t.button(5, "Open")!.click();
      expect(t.open).toHaveBeenCalledWith(5);
      /* No answer at all. */
      (t.button(5, "Delete") as HTMLButtonElement).click();
      [...document.querySelectorAll<HTMLButtonElement>(".dialog-card button")]
         .find((b) => b.textContent === "Delete")!
         .click();
      vi.advanceTimersByTime(15_000);
      expect(document.querySelector('[data-job="5"] .work-error')!.textContent).toBe(
         "No answer from DAWN. Try again."
      );
   });

   it("puts a job that finishes where DAWN's order puts it, and leaves out one below the pages read", () => {
      const t = mount();
      t.panel.setActive([job(20, { createdAt: NOW - 500 })], false);
      t.panel.setHistory(
         [
            job(30, { status: "done", createdAt: NOW - 100 }),
            job(31, { status: "done", createdAt: NOW - 300 })
         ],
         { createdAt: NOW - 300, id: 31 },
         false
      );
      t.panel.jobChanged(job(20, { status: "done", createdAt: NOW - 500 })); // older than the page
      expect(t.rows()).toEqual(["Job 30", "Job 31"]);
      t.panel.jobChanged(job(40, { status: "done", createdAt: NOW - 200 }));
      expect(t.rows()).toEqual(["Job 30", "Job 40", "Job 31"]);
      t.panel.jobChanged(job(40, { status: "running", createdAt: NOW - 200 })); // resumed
      expect(t.rows()).toEqual(["Job 40", "Job 30", "Job 31"]);
   });

   it("comes up on a notice's job, pointed out", () => {
      const t = mount();
      t.panel.setVisible(false);
      t.panel.setActive([job(2)], false);
      t.panel.showJob(2);
      expect(t.panel.isVisible()).toBe(true);
      expect(document.querySelector('[data-job="2"]')!.classList.contains("marked")).toBe(true);
   });
});

describe("a job's time", () => {
   it("reads in seconds, minutes, then hours", () => {
      expect([duration(40), duration(360), duration(3840)]).toEqual(["40 s", "6 min", "1 h 4 min"]);
   });
});

const request = (o: Partial<CodingRequest>): CodingRequest => ({
   requestId: 12,
   kind: "permission",
   agent: "Claude Code",
   line: "reach `pypi.org`",
   repo: "aurora",
   question: "",
   sending: null,
   note: "",
   ...o
});

describe("what a coding run waits on, in the Work panel", () => {
   it("shows the request on its row, and sends the choice", () => {
      const t = mount();
      t.panel.setActive([job(7, { coding: true })], false);
      t.panel.setRequests(7, [request({})]);
      const row = document.querySelector('[data-job="7"]')!;
      expect(row.querySelector(".work-meta")!.textContent).toContain("waiting for you");
      expect(row.querySelector(".work-ask-what")!.textContent).toBe(
         "Claude Code wants to reach `pypi.org`."
      );
      t.button(7, "Always in aurora")!.click();
      expect(t.reply).toHaveBeenCalledWith(7, 12, "allow_repo");
      /* On its way: one choice at a time. */
      t.panel.setRequests(7, [request({ sending: "allow_repo" })]);
      expect(t.button(7, "Sending…")!.getAttribute("aria-disabled")).toBe("true");
      t.button(7, "Deny")!.click();
      expect(t.reply).toHaveBeenCalledTimes(1);
   });

   it("keeps an answer being typed across a redraw; Enter sends it; too long is said", () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const t = mount();
      t.panel.setActive([job(7, { coding: true })], false);
      t.panel.setRequests(7, [request({ requestId: 13, kind: "question", question: "Which?" })]);
      t.panel.askAnswer(7, 13);
      let box = document.querySelector<HTMLTextAreaElement>(".work-answer")!;
      expect(document.activeElement).toBe(box);
      box.value = "main";
      box.dispatchEvent(new Event("input"));
      t.panel.setActive([job(7, { coding: true })], false); // a redraw
      box = document.querySelector<HTMLTextAreaElement>(".work-answer")!;
      expect(box.value).toBe("main");
      expect(document.activeElement).toBe(box);
      /* The highlight ends without rebuilding the box being typed in. */
      vi.advanceTimersByTime(5000);
      expect(document.querySelector(".work-answer")).toBe(box);
      expect(document.querySelector(".work-row.marked")).toBeNull();
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(t.reply).toHaveBeenCalledWith(7, 13, "answer", "main");
      box.value = "é".repeat(1001); // 2002 bytes
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      expect(t.reply).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[data-job="7"] .work-error')!.textContent).toContain(
         "too long"
      );
      /* Answered: the request and its draft go. */
      t.panel.setRequests(7, []);
      expect(document.querySelector(".work-answer")).toBeNull();
   });
});
