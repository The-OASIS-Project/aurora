/* A coding run's changes, for the Changes panel: `coding_view` for the run's changed files and
   commits (`changes`, with a scope: everything, since the last push, or one commit) and one file
   (its diff or its new text). DAWN reads them from the agent gateway's mirror and answers the asking
   tab only.

   DAWN keeps one coding_view per user in flight and silently drops a waiting one when a newer
   arrives, so this sends one at a time: what's wanted meanwhile (the newest list and the newest
   file) goes when the answer comes. A nonce tells an answer from an older request's. As DAWN's own
   viewer, the list is read again after a reconnect and when the open run's status changes. */

import type {
   ChangedFile,
   ChangesSink,
   CodingChanges,
   CodingFile,
   IngestSinks,
   ViewWant
} from "./ingest.ts";
import { num, str } from "./wire.ts";

type Sinks = Pick<IngestSinks, "changes">;
type Raw = Record<string, unknown>;

const list = (v: unknown): Raw[] =>
   Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Raw[]) : [];
const count = (v: unknown): number | null => (typeof v === "number" ? v : null);

/* The gateway's `changes` answer. */
export function toChanges(r: Raw): CodingChanges {
   const js = (r.job_state ?? {}) as Raw;
   return {
      head: str(r.head),
      baseName: str(r.base_name) || "the base",
      files: list(r.files).map((f): ChangedFile => ({
         path: str(f.path),
         added: count(f.added),
         removed: count(f.removed),
         toCheck: f.to_check === true || f.protected === true,
         why: str(f.why),
         includesMain: f.includes_main === true
      })),
      filesTotal: num(r.files_total),
      commits: list(r.commits).map((c) => ({
         hash: str(c.hash),
         subject: str(c.subject),
         merge: c.merge === true
      })),
      scope: str(r.scope) || "all",
      scopeCommits: (Array.isArray(r.scope_commits) ? r.scope_commits : []).map(String),
      scopeMerge: !!r.scope_merge,
      mergeRecorded: r.merge_recorded === true,
      sincePushAvailable: r.since_push_available === true,
      nothingSincePush: r.nothing_since_push === true,
      jobState: {
         status: str(js.status),
         closed: js.closed === true,
         prUrl: str(js.pr_url),
         unpublished: typeof js.unpublished_commits === "number" ? js.unpublished_commits : -1,
         published: js.published === true
      }
   };
}

/* The gateway's `file` answer. */
export function toFile(r: Raw): CodingFile {
   return {
      path: str(r.path),
      view: r.view === "new" ? "new" : "diff",
      text: typeof r.text === "string" ? r.text : null,
      tooLarge: num(r.too_large),
      binary: r.binary === true,
      missing: r.missing === true
   };
}

export class CodingView {
   private job = 0;
   private inFlight: { nonce: string; want: ViewWant } | null = null;
   private wanted: { changes?: ViewWant; file?: ViewWant } = {};
   private status = ""; // the open run's status, as last seen
   private seq = 0;
   private dropped = false; // the link went down: what was asked must be asked again

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly getSinks: () => Sinks
   ) {}

   private get view(): ChangesSink {
      return this.getSinks().changes;
   }

   /* The user opened a run's changes (or picked a scope, or a file). */
   open(job: number, status: string): void {
      this.job = job;
      this.status = status;
      this.inFlight = null; // an answer for another run is dropped by its job
      this.wanted = {};
      this.ask({ what: "changes", scope: "all" });
   }
   close(): void {
      this.job = 0;
      this.wanted = {};
   }
   ask(want: ViewWant): void {
      if (!this.job) return;
      this.wanted[want.what] = want;
      this.next();
   }

   private next(): void {
      if (this.inFlight || !this.job) return;
      const want = this.wanted.changes ?? this.wanted.file;
      if (!want) return;
      delete this.wanted[want.what];
      const nonce = `v${++this.seq}`;
      const payload: Record<string, unknown> = { job: this.job, what: want.what, nonce };
      if (want.scope !== "all") payload.scope = want.scope;
      if (want.what === "file") {
         payload.path = want.path;
         payload.view = want.view ?? "diff";
      }
      if (!this.send({ type: "coding_view", payload })) {
         this.view.viewFailed(want, "Not connected.");
         return this.next();
      }
      this.inFlight = { nonce, want };
   }

   onFrame(p: Record<string, unknown>): void {
      const done = this.inFlight;
      if (!done || str(p.nonce) !== done.nonce || num(p.job) !== this.job) return;
      this.inFlight = null;
      const result = (p.result ?? {}) as Raw;
      if (p.ok === true) {
         if (done.want.what === "changes") this.view.changesShown(done.want, toChanges(result));
         else this.view.fileShown(done.want, toFile(result));
      } else this.view.viewFailed(done.want, str(p.error, "The coding agent didn't answer."));
      this.next();
   }

   /* DAWN doesn't know coding_view (it may be older than this Aurora). */
   unsupported(): void {
      const done = this.inFlight;
      this.inFlight = null;
      this.wanted = {};
      if (done && this.job)
         this.view.viewFailed(done.want, "This DAWN can't show a run's changes.");
   }

   /* After a publish or close of the run open here: its list, read again. */
   refresh(job: number): void {
      if (job === this.job) this.ask({ what: "changes", scope: this.scope() });
   }

   /* The open run changed state: its list, read again (as DAWN's own viewer does). */
   jobChanged(job: number, status: string): void {
      if (job !== this.job || status === this.status) return;
      this.status = status;
      this.ask({ what: "changes", scope: this.scope() });
   }
   private scope(): string {
      return this.wanted.changes?.scope ?? this.view.scope();
   }

   linkDown(): void {
      this.inFlight = null; // its answer can't come
      this.dropped = true;
   }
   /* Back after a drop: the list (and a file still loading) asked again. */
   reconnected(): void {
      if (!this.dropped) return; // a running set read for another reason (a job deleted)
      this.dropped = false;
      if (!this.job) return;
      this.ask({ what: "changes", scope: this.scope() });
      const file = this.view.loadingFile();
      if (file) this.ask(file);
   }
}
