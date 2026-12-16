/* Background jobs, for the Work panel: the running set (DAWN's snapshot and each job's update), pages
   of finished jobs (list_jobs), and the user's actions on one (job_action: cancel, resume, delete),
   with a brief notice when one starts or finishes that opens it in the panel. */

import type { IngestSinks, Job, JobAction, JobCursor, SpikeNotice } from "./ingest.ts";
import { num, str } from "./wire.ts";

/* The view it drives. */
type Sinks = Pick<IngestSinks, "work">;

const ACTIVE = new Set(["queued", "running"]);
const HISTORY_PAGE = 25;
const HISTORY_TIMEOUT_MS = 15_000; // as in DAWN's own page: an unanswered read is let go

/* A job object from DAWN (webui_jobs.c job_to_json). */
export function toJob(j: Record<string, unknown>): Job | null {
   const id = num(j.conversation_id);
   if (!id) return null;
   const status = str(j.status);
   return {
      id,
      parentId: num(j.parent_id),
      title: str(j.title),
      status,
      coding: j.kind === "coding",
      createdAt: num(j.created_at),
      startedAt: num(j.started_at),
      finishedAt: num(j.finished_at),
      deliverTo: str(j.deliver_to),
      error: str(j.error),
      noFollowUp:
         (status === "interrupted" || status === "failed") &&
         j.on_complete === "reinvoke_parent" &&
         j.on_complete_fired !== true
   };
}
export const isActive = (j: Job): boolean => ACTIVE.has(j.status);

export class JobsFeed {
   private readonly active = new Set<number>(); // the running set, for the Started notice
   /* Every job and coding run seen this session (by conversation id): a job's conversation is
      opened by attaching (its trail replays), and a coding run's takes nothing typed. */
   private readonly jobs = new Set<number>();
   private readonly coding = new Set<number>();
   private readonly titles = new Map<number, string>();
   private readonly statuses = new Map<number, string>();
   private historyBusy = false;
   private historyAgain = false; // the list changed while a page was on its way: read the first again
   private historyTimer = 0;

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly getSinks: () => Sinks,
      private readonly spikeNotice: SpikeNotice,
      /* A job or coding run seen for the first time. */
      private readonly onKnown: () => void = () => {}
   ) {}

   isJob(id: number): boolean {
      return this.jobs.has(id);
   }
   isCoding(id: number): boolean {
      return this.coding.has(id);
   }
   /* The coding runs running now. */
   activeCoding(): number[] {
      return [...this.active].filter((id) => this.coding.has(id));
   }
   titleOf(id: number): string {
      return this.titles.get(id) ?? "";
   }
   statusOf(id: number): string {
      return this.statuses.get(id) ?? "";
   }
   /* Note jobs seen; tells onKnown when one is new. */
   private know(list: Job[]): void {
      let fresh = false;
      for (const j of list) {
         if (!this.jobs.has(j.id)) fresh = true;
         this.jobs.add(j.id);
         if (j.coding) this.coding.add(j.id);
         if (j.title) this.titles.set(j.id, j.title);
         this.statuses.set(j.id, j.status);
      }
      if (fresh) this.onKnown();
   }

   private get sinks(): Sinks {
      return this.getSinks();
   }

   /* The job frames (the core lists them in its switch). */
   onFrame(type: string, p: Record<string, unknown>): void {
      switch (type) {
         case "jobs_snapshot": {
            /* The complete running set. A failed read keeps what's shown. */
            if (p.success === false) {
               this.sinks.work.activeFailed(str(p.error, "DAWN couldn't read your jobs."));
               break;
            }
            const jobs = ((p.jobs ?? []) as Array<Record<string, unknown>>)
               .map(toJob)
               .filter((j): j is Job => j !== null);
            this.active.clear();
            for (const j of jobs) if (isActive(j)) this.active.add(j.id);
            this.know(jobs);
            this.sinks.work.setActive(jobs.filter(isActive), p.truncated === true);
            break;
         }

         case "job_update": {
            const job = toJob((p.job ?? {}) as Record<string, unknown>);
            if (!job) break;
            this.know([job]);
            const was = this.active.has(job.id);
            if (isActive(job)) this.active.add(job.id);
            else this.active.delete(job.id);
            if (!was && isActive(job))
               this.spikeNotice("job-notice", "jobs", `Started: ${job.title || "Untitled job"}`, {
                  open: { kind: "job", id: job.id }
               });
            this.sinks.work.jobChanged(job);
            break;
         }

         case "jobs_invalidate":
            /* A job was deleted (here or in another tab): read the running set and the history again. */
            this.send({ type: "jobs_request" });
            this.sinks.work.invalidated();
            break;

         case "job_notification": {
            /* A job finished: a notice that recedes on its own, and opens the job. */
            const id = num(p.conv_id);
            this.spikeNotice("job-notice", "jobs", str(p.text, "Background job complete"), {
               ...(id ? { open: { kind: "job" as const, id } } : {})
            });
            break;
         }

         case "list_jobs_response": {
            this.endHistory();
            if (p.success === false) {
               this.sinks.work.historyFailed(
                  str(p.error, "DAWN couldn't read your finished jobs.")
               );
               break;
            }
            const jobs = ((p.jobs ?? []) as Array<Record<string, unknown>>)
               .map(toJob)
               .filter((j): j is Job => j !== null);
            const next =
               p.has_more === true
                  ? { createdAt: num(p.next_before_created_at), id: num(p.next_before_id) }
                  : null;
            this.know(jobs);
            const append = this.pendingAppend;
            if (this.historyAgain) {
               /* The list changed while this page was on its way: read the first page again. */
               this.historyAgain = false;
               this.jobsHistory();
               break;
            }
            this.sinks.work.setHistory(jobs, next, append);
            break;
         }

         case "job_action_response": {
            const action = str(p.action) as JobAction;
            this.sinks.work.actionDone(
               num(p.conversation_id),
               action,
               p.ok === true,
               str(p.message)
            );
            break;
         }
      }
   }

   private pendingAppend = false;

   /* A page of finished jobs: the first, or the one older than `before`. One at a time; while one
      is out, a later ask for the first page is kept for when it lands. */
   jobsHistory(before?: JobCursor): boolean {
      if (this.historyBusy) {
         if (!before) this.historyAgain = true;
         return true;
      }
      const sent = this.send({
         type: "list_jobs",
         payload: {
            limit: HISTORY_PAGE,
            ...(before ? { before_created_at: before.createdAt, before_id: before.id } : {})
         }
      });
      if (!sent) return false;
      this.historyBusy = true;
      this.pendingAppend = before !== undefined;
      window.clearTimeout(this.historyTimer);
      this.historyTimer = window.setTimeout(() => {
         this.endHistory();
         this.sinks.work.historyFailed("No answer from DAWN.");
      }, HISTORY_TIMEOUT_MS);
      return true;
   }

   jobAction(action: JobAction, jobId: number): boolean {
      return this.send({ type: "job_action", payload: { action, conversation_id: jobId } });
   }

   private endHistory(): void {
      this.historyBusy = false;
      window.clearTimeout(this.historyTimer);
   }

   /* The link dropped: nothing in flight will be answered. */
   linkDown(): void {
      this.endHistory();
      this.historyAgain = false;
      this.sinks.work.linkDown();
   }
}
