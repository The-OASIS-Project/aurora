/*
 * The Work panel: DAWN's background jobs (a coding agent's runs among them). What's running, grouped
 * by the conversation that started it, then what's finished, newest first, a page at a time. Each
 * job offers what DAWN allows on it: Cancel while it runs, Resume an interrupted, failed or cancelled
 * one (not a coding run), Delete a finished one, and Follow (or Open, once finished) its conversation,
 * where its trail shows as it runs (a coding run's takes nothing typed there). Cancel and Delete take
 * a named confirm, as in DAWN's own page.
 *
 * It replaces the old sticky running-jobs card; the Started and Finished notices open it on their
 * job. A movable view, outside the render seam. Every string from DAWN (titles, errors, messages)
 * is bound via textContent.
 */

import type {
   CodingDecision,
   CodingRequest,
   Job,
   JobAction,
   JobCursor,
   WorkSink
} from "../ingest/ingest.ts";
import { isActive } from "../ingest/jobs-feed.ts";
import { ANSWER_MAX_BYTES, describe } from "../ingest/coding-feed.ts";
import { makeMovable } from "../render/movable.ts";
import { makeListCard } from "../render/list-card.ts";
import { addCorners } from "../render/corners.ts";
import { makeVisibility } from "../render/visibility.ts";
import { openDialog } from "../menu/dialog.ts";
import { keepFocus } from "../calendar/schedule-view.ts";

export interface WorkPanelOptions {
   history(before?: JobCursor): boolean;
   action(action: JobAction, jobId: number): boolean;
   /* Open a job's conversation (a deliberate switch, as picking it in the picker). */
   open(jobId: number): void;
   /* The title of a conversation the picker has loaded ("" if unknown). */
   titleOf(conversationId: number): string;
   /* The user's answer to what a coding run waits on. False: not sent. */
   reply(jobId: number, requestId: number, decision: CodingDecision, answer?: string): boolean;
   /* What the coding runs wait on, read again (the panel came up). */
   refreshRequests(): void;
   /* Open a coding run's changes (the Changes panel). */
   changes(jobId: number, opener: HTMLElement): void;
}

export interface WorkPanelController extends WorkSink {
   isVisible(): boolean;
   setVisible(on: boolean): void;
   /* Show the panel with this job pointed out (a Started or Finished notice was clicked). */
   showJob(jobId: number): void;
   /* A job's title as the panel has it ("" if it isn't listed). */
   jobTitle(jobId: number): string;
   destroy(): void;
}

const VISIBLE_KEY = "dawn.hero.workShown";
const LIST_H_KEY = "dawn.hero.workListH";
const POS_KEY = "dawn.hero.workPos";
const ACTION_TIMEOUT_MS = 15_000; // as in DAWN's own page
const HIGHLIGHT_MS = 4000;
const TICK_MS = 30_000;
const STATUS_WORDS: Record<string, string> = {
   done: "done",
   failed: "failed",
   interrupted: "interrupted",
   cancelled: "cancelled"
};

/* Newest first, as DAWN lists them (created_at, then id, descending). */
const newer = (a: Job, b: Job): number => b.createdAt - a.createdAt || b.id - a.id;

/* "6 min", "1 h 4 min", "40 s". */
export function duration(sec: number): string {
   const s = Math.max(0, Math.round(sec));
   if (s < 60) return `${s} s`;
   const m = Math.floor(s / 60);
   if (m < 60) return `${m} min`;
   return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function mountWorkPanel(root: HTMLElement, opts: WorkPanelOptions): WorkPanelController {
   const el = document.createElement("section");
   el.id = "work";
   el.className = "work";
   el.setAttribute("aria-label", "Work");
   addCorners(el);
   const head = document.createElement("div");
   head.className = "work-head";
   const name = document.createElement("span");
   name.className = "work-title";
   name.textContent = "Work";
   const count = document.createElement("span");
   count.className = "work-count";
   head.append(name, count);
   const list = document.createElement("div");
   list.className = "work-list";
   el.append(head, list);
   root.appendChild(el);

   const card = makeListCard(el, list, { storageKey: LIST_H_KEY });
   const disposeMovable = makeMovable(el, {
      storageKey: POS_KEY,
      handle: ".work-head",
      flow: { order: 25, fit: card.fit }
   });
   const vis = makeVisibility(el, { storageKey: VISIBLE_KEY, offClass: "work-off" });

   /* --- state ------------------------------------------------------------- */
   let active: Job[] = [];
   let truncated = false;
   let activeNote = ""; // DAWN couldn't read the running set (what's shown stays)
   let finished: Job[] = [];
   let next: JobCursor | null = null; // the next older page, if any
   let historyAsked = false; // the first page has been asked for (on first show)
   let historyLoading = false;
   let historyNote = ""; // a failed read's message
   const busy = new Map<number, string>(); // a job's action sent, its label while it's on its way
   const stopping = new Set<number>(); // cancelled, still running until DAWN says it ended
   const rowNote = new Map<number, string>(); // an action DAWN refused: its message
   const timers = new Map<number, number>();
   let reread = false; // the link dropped: the finished list is read again when it's back
   const requests = new Map<number, CodingRequest[]>(); // what each coding run waits on
   const drafts = new Map<string, string>(); // an answer being typed, by job:request
   const tooLong = new Set<string>(); // an answer over DAWN's limit, said on its request
   let marked = 0;
   let markTimer = 0;
   const now = (): number => Math.floor(Date.now() / 1000);

   const askHistory = (before?: JobCursor): void => {
      historyAsked = true;
      historyNote = "";
      historyLoading = opts.history(before);
      if (!historyLoading) {
         historyNote = "Not connected. This fills in when DAWN is back.";
         reread = true; // read once the link is up (its running set comes first)
      }
      render();
   };

   const settle = (id: number): void => {
      busy.delete(id);
      window.clearTimeout(timers.get(id));
      timers.delete(id);
   };

   const act = (job: Job, action: JobAction, label: string): void => {
      rowNote.delete(job.id);
      if (!opts.action(action, job.id)) {
         rowNote.set(job.id, "Not connected; try again in a moment.");
         return render();
      }
      busy.set(job.id, label);
      const keyboard = document.activeElement;
      window.clearTimeout(timers.get(job.id));
      timers.set(
         job.id,
         window.setTimeout(() => {
            settle(job.id);
            stopping.delete(job.id);
            rowNote.set(job.id, "No answer from DAWN. Try again.");
            render();
         }, ACTION_TIMEOUT_MS)
      );
      render();
      /* The pressed button became the busy one: the keyboard goes there, not to the page. */
      if (!keyboard || keyboard === document.body || !keyboard.isConnected)
         focusKey(`${job.id}:busy`)?.focus();
   };

   const focusKey = (key: string): HTMLElement | null =>
      list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);

   const confirmCancel = (job: Job): void =>
      openDialog({
         title: "Stop this background job?",
         body: `"${job.title || "Untitled job"}" stops where it is.`,
         returnFocus: () => focusKey(`${job.id}:cancel`) ?? focusKey(`${job.id}:busy`),
         actions: [
            { label: "Keep running", onClick: () => {}, autofocus: true },
            { label: "Stop job", danger: true, onClick: () => act(job, "cancel", "Stopping…") }
         ]
      });

   const confirmDelete = (job: Job): void =>
      openDialog({
         title: "Delete this job?",
         body: `"${job.title || "Untitled job"}" and its conversation are deleted. This cannot be undone.`,
         ...(job.coding
            ? { note: "A coding run's work has to be closed (or published) first." }
            : {}),
         returnFocus: () => focusKey(`${job.id}:delete`) ?? focusKey(`${job.id}:busy`),
         actions: [
            { label: "Keep it", onClick: () => {}, autofocus: true },
            { label: "Delete", danger: true, onClick: () => act(job, "delete", "Deleting…") }
         ]
      });

   /* --- drawing ----------------------------------------------------------- */
   const text = (tag: string, cls: string, t: string): HTMLElement => {
      const e = document.createElement(tag);
      e.className = cls;
      e.textContent = t;
      return e;
   };
   const button = (
      label: string,
      key: string,
      onClick: () => void,
      cls = ""
   ): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `work-btn ${cls}`.trim();
      b.textContent = label;
      b.dataset.key = key;
      b.addEventListener("click", onClick);
      return b;
   };

   const meta = (job: Job): string => {
      const parts: string[] = [];
      if (job.coding) parts.push("Coding");
      if (isActive(job)) {
         if (stopping.has(job.id)) parts.push("stopping");
         else if (requests.get(job.id)?.length) parts.push("waiting for you");
         else if (job.status === "queued") parts.push("waiting to start");
         else parts.push(`running ${duration(now() - (job.startedAt || job.createdAt))}`);
      } else {
         parts.push(STATUS_WORDS[job.status] ?? job.status);
         if (job.startedAt && job.finishedAt) parts.push(duration(job.finishedAt - job.startedAt));
         if (job.finishedAt)
            parts.push(
               new Date(job.finishedAt * 1000).toLocaleString([], {
                  /* A day other than today says which. */
                  ...(new Date(job.finishedAt * 1000).toDateString() === new Date().toDateString()
                     ? {}
                     : { month: "short", day: "numeric" }),
                  hour: "numeric",
                  minute: "2-digit"
               })
            );
      }
      if (job.deliverTo) parts.push(`to ${job.deliverTo}`);
      return parts.join(" · ");
   };

   const row = (job: Job): HTMLElement => {
      const r = document.createElement("div");
      r.className = "work-row";
      r.dataset.job = String(job.id);
      if (job.id === marked) r.classList.add("marked");
      const dot = document.createElement("span");
      dot.className = `work-dot ${job.status}`;
      dot.setAttribute("aria-hidden", "true");
      const body = document.createElement("div");
      body.className = "work-body";
      body.append(
         text("div", "work-name", job.title || "Untitled job"),
         text("div", "work-meta", meta(job))
      );
      if (job.error) body.appendChild(text("div", "work-error", job.error));
      if (job.noFollowUp)
         body.appendChild(
            text("div", "work-note", "Its answer didn't go back to the conversation.")
         );
      const note = rowNote.get(job.id);
      if (note) body.appendChild(text("div", "work-error", note));
      for (const r of requests.get(job.id) ?? []) body.appendChild(ask(job.id, r));
      const actions = document.createElement("div");
      actions.className = "work-actions";
      const label = busy.get(job.id);
      if (label) {
         const b = button(label, `${job.id}:busy`, () => {});
         /* Not disabled: a disabled button can't hold the keyboard focus moved to it. */
         b.setAttribute("aria-disabled", "true");
         actions.appendChild(b);
      } else {
         if (isActive(job) && !stopping.has(job.id))
            actions.appendChild(button("Cancel", `${job.id}:cancel`, () => confirmCancel(job)));
         if (
            !isActive(job) &&
            !job.coding &&
            ["interrupted", "failed", "cancelled"].includes(job.status)
         )
            actions.appendChild(
               button("Resume", `${job.id}:resume`, () => act(job, "resume", "Resuming…"))
            );
         if (job.coding) {
            const b = button("Changes", `${job.id}:changes`, () => opts.changes(job.id, b));
            actions.appendChild(b);
         }
         /* Its conversation, with its trail: live while it runs. */
         actions.appendChild(
            button(isActive(job) ? "Follow" : "Open", `${job.id}:open`, () => opts.open(job.id))
         );
         if (!isActive(job))
            actions.appendChild(
               button("Delete", `${job.id}:delete`, () => confirmDelete(job), "work-danger")
            );
      }
      if (actions.childElementCount) body.appendChild(actions);
      r.append(dot, body);
      return r;
   };

   /* One thing a coding run waits on: what it asks, and the user's choices (a reply box for a
      question). Its words are the agent's: set as text. */
   const ask = (job: number, r: CodingRequest): HTMLElement => {
      const key = `${job}:${r.requestId}`;
      /* DAWN takes one reply per run at a time: its other requests wait for that one's answer. */
      const busy = (requests.get(job) ?? []).some((o) => o.sending);
      const box = document.createElement("div");
      box.className = "work-ask";
      box.appendChild(text("div", "work-ask-what", describe(r)));
      box.dir = "auto";
      if (r.note) box.appendChild(text("div", "work-error", r.note));
      if (tooLong.has(key))
         box.appendChild(
            text("div", "work-error", "That answer is too long for DAWN; shorten it.")
         );
      const choice = (decision: CodingDecision, label: string, answer?: () => string | null) => {
         const b = button(r.sending === decision ? "Sending…" : label, `${key}:${decision}`, () => {
            if (busy) return;
            if (!answer) return void opts.reply(job, r.requestId, decision);
            const words = answer();
            if (words) opts.reply(job, r.requestId, decision, words);
         });
         if (busy) b.setAttribute("aria-disabled", "true");
         return b;
      };
      const actions = document.createElement("div");
      actions.className = "work-ask-actions";
      if (r.kind === "question") {
         const input = document.createElement("textarea");
         input.className = "work-answer";
         input.rows = 2;
         input.placeholder = "Your answer";
         input.setAttribute("aria-label", "Your answer to the agent");
         input.dataset.key = `${key}:text`;
         input.value = drafts.get(key) ?? "";
         input.readOnly = busy;
         input.addEventListener("input", () => {
            drafts.set(key, input.value);
            if (tooLong.delete(key)) render();
         });
         const words = (): string | null => {
            const t = input.value.trim();
            if (!t) return null;
            if (new TextEncoder().encode(t).length > ANSWER_MAX_BYTES) {
               tooLong.add(key);
               render();
               return null;
            }
            return t;
         };
         const send = choice("answer", "Send", words);
         input.addEventListener("keydown", (e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
               e.preventDefault();
               send.click();
            }
         });
         box.appendChild(input);
         actions.append(send, choice("deny", "Decline"));
      } else {
         if (r.line) {
            actions.appendChild(choice("allow", "Allow for this task"));
            if (r.repo) actions.appendChild(choice("allow_repo", `Always in ${r.repo}`));
         }
         actions.appendChild(choice("deny", "Deny"));
      }
      box.appendChild(actions);
      return box;
   };

   const render = (): void => {
      count.textContent = active.length
         ? `${truncated ? "at least " : ""}${active.length} running`
         : "Nothing running";
      keepFocus(list, () => {
         list.replaceChildren();
         if (activeNote) list.appendChild(text("div", "work-error", activeNote));
         if (active.length) {
            list.appendChild(text("div", "work-group", "Running"));
            /* By the conversation that started each, in the order they started. */
            const groups = new Map<number, Job[]>();
            for (const j of [...active].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id))
               groups.set(j.parentId, [...(groups.get(j.parentId) ?? []), j]);
            for (const [parent, jobs] of groups) {
               const title = parent ? opts.titleOf(parent) : "";
               list.appendChild(
                  text(
                     "div",
                     "work-from",
                     !parent
                        ? "On its own"
                        : title
                          ? `From "${title}"`
                          : "From another conversation"
                  )
               );
               for (const j of jobs) list.appendChild(row(j));
            }
         }
         list.appendChild(text("div", "work-group", "Finished"));
         if (finished.length) for (const j of finished) list.appendChild(row(j));
         else if (historyLoading) list.appendChild(text("div", "work-empty", "Reading…"));
         else if (!historyNote)
            list.appendChild(
               text(
                  "div",
                  "work-empty",
                  active.length
                     ? "Nothing finished yet."
                     : "Nothing here yet. Ask DAWN to work on something in the background, and it shows up here."
               )
            );
         if (historyNote) {
            list.appendChild(text("div", "work-error", historyNote));
            list.appendChild(button("Try again", "h:retry", () => askHistory()));
         } else if (next && !historyLoading) {
            const n = next;
            list.appendChild(button("Show older", "h:older", () => askHistory(n), "work-link"));
         }
      });
      card.refresh();
   };

   /* A finished job, where DAWN's order puts it; one older than the pages read stays out (the next
      page brings it). */
   const placeFinished = (job: Job): void => {
      finished = finished.filter((j) => j.id !== job.id);
      const last = finished[finished.length - 1];
      if (next && last && newer(job, last) > 0) return; // below what's loaded: a later page has it
      finished = [...finished, job].sort(newer);
   };

   /* --- show and hide ----------------------------------------------------- */
   const showing = (): void => {
      if (!historyAsked) askHistory();
      opts.refreshRequests();
   };
   if (vis.isVisible()) queueMicrotask(showing);

   let tick = window.setInterval(() => {
      /* Not while an answer is being typed: a redraw would break an input method's word. */
      const typing = document.activeElement?.classList.contains("work-answer") === true;
      if (vis.isVisible() && active.length && !document.hidden && !typing) render();
   }, TICK_MS);

   render();

   const controller: WorkPanelController = {
      setActive: (jobs, trunc) => {
         activeNote = "";
         active = jobs;
         truncated = trunc;
         /* Back after the link dropped (the running set comes first on connect): jobs may have
            finished or gone meanwhile. */
         if (reread && historyAsked) {
            reread = false;
            return askHistory();
         }
         render();
      },
      activeFailed: (message) => {
         activeNote = message;
         render();
      },
      jobChanged: (job) => {
         active = active.filter((j) => j.id !== job.id);
         if (isActive(job)) {
            active.push(job);
            finished = finished.filter((j) => j.id !== job.id); // resumed: running again
         } else {
            stopping.delete(job.id);
            if (busy.get(job.id) === "Stopping…") settle(job.id);
            placeFinished(job);
         }
         render();
      },
      invalidated: () => {
         /* A job was deleted (perhaps in another tab): read the finished list again. */
         if (historyAsked) {
            finished = [];
            next = null;
            askHistory();
         }
      },
      setHistory: (jobs, cursor, append) => {
         historyLoading = false;
         historyNote = "";
         const merged = append ? [...finished, ...jobs] : jobs;
         const seen = new Set<number>();
         finished = merged
            .filter((j) => !isActive(j) && !active.some((a) => a.id === j.id))
            .filter((j) => (seen.has(j.id) ? false : (seen.add(j.id), true)))
            .sort(newer);
         next = cursor;
         render();
      },
      historyFailed: (message) => {
         historyLoading = false;
         historyNote = message;
         render();
      },
      actionDone: (id, action, ok, message) => {
         if (!ok) {
            settle(id);
            stopping.delete(id);
            /* A refused cancel of a job that has meanwhile ended says nothing worth showing. */
            const ended = finished.some((j) => j.id === id);
            if (!(action === "cancel" && ended)) rowNote.set(id, message || "DAWN didn't do that.");
            return render();
         }
         if (action === "cancel" && active.some((j) => j.id === id)) {
            /* "Cancelling.": DAWN answered; the job stops on its own time, and its update ends it
               here. (A queued job ends at once, its update before this answer: nothing to wait for.) */
            stopping.add(id);
            window.clearTimeout(timers.get(id));
            timers.delete(id);
            busy.set(id, "Stopping…");
         } else settle(id);
         if (action === "delete") finished = finished.filter((j) => j.id !== id);
         render();
      },
      linkDown: () => {
         for (const id of [...busy.keys()]) settle(id);
         stopping.clear();
         reread = true;
         if (historyLoading) {
            historyLoading = false;
            historyNote = "Not connected. This fills in when DAWN is back.";
         }
         render();
      },
      setRequests: (job, reqs) => {
         if (reqs.length) requests.set(job, reqs);
         else requests.delete(job);
         /* An answered request's draft and note go with it. */
         for (const k of [...drafts.keys(), ...tooLong])
            if (k.startsWith(`${job}:`) && !reqs.some((r) => k === `${job}:${r.requestId}`)) {
               drafts.delete(k);
               tooLong.delete(k);
            }
         render();
      },
      askAnswer: (job, requestId) => {
         controller.showJob(job);
         focusKey(`${job}:${requestId}:text`)?.focus();
      },
      jobTitle: (id) => [...active, ...finished].find((j) => j.id === id)?.title ?? "",
      isVisible: vis.isVisible,
      setVisible: (on) => {
         vis.setVisible(on);
         if (on) showing();
      },
      showJob: (jobId) => {
         vis.setVisible(true);
         showing();
         marked = jobId;
         window.clearTimeout(markTimer);
         markTimer = window.setTimeout(() => {
            marked = 0;
            /* In place, not a redraw: an answer may be being typed in that row. */
            list.querySelector(".work-row.marked")?.classList.remove("marked");
         }, HIGHLIGHT_MS);
         render();
         list.querySelector(`[data-job="${jobId}"]`)?.scrollIntoView({ block: "nearest" });
      },
      destroy: () => {
         window.clearInterval(tick);
         tick = 0;
         window.clearTimeout(markTimer);
         for (const t of timers.values()) window.clearTimeout(t);
         card.destroy();
         disposeMovable();
         el.remove();
      }
   };
   return controller;
}
