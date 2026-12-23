/* Publishing and closing a coding run, from the Changes panel: `coding_publish_preview` (what would
   be pushed and opened), `coding_publish` (bound to that preview by its head and body hash, with the
   user's own title and description when they wrote them), and `coding_close` (and, when DAWN
   answers that closing would delete unpublished work, `confirm: true` with the head it showed). As
   DAWN's own viewer (www/js/ui/coding-viewer-actions.js).

   One action at a time (DAWN refuses overlap, and its claim is shared with coding_reply). Each
   answer goes to the panel when it still shows that run, else a notice says how it went; after a
   publish or close the run's changes are read again (DAWN sends no job_update: its status stays
   done). An answer that doesn't come in 30 s lets the panel act again. */

import type {
   CodingActionResult,
   CodingPreview,
   IngestSinks,
   PublishArgs,
   SpikeNotice
} from "./ingest.ts";
import { num, str } from "./wire.ts";

type Sinks = Pick<IngestSinks, "changes">;
type Kind = "preview" | "publish" | "close";

const TIMEOUT_MS = 30_000; // as in DAWN's own viewer

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const objects = (v: unknown): Array<Record<string, unknown>> =>
   Array.isArray(v)
      ? (v.filter((x) => x && typeof x === "object") as Array<Record<string, unknown>>)
      : [];

/* DAWN's preview. */
export function toPreview(v: Record<string, unknown>): CodingPreview {
   return {
      head: str(v.head),
      repo: str(v.repo),
      branch: str(v.branch),
      base: str(v.base),
      commits: num(v.commits),
      commitsMore: v.commits_more === true,
      files: num(v.files),
      filesTotal: num(v.files_total),
      toCheck: objects(v.to_check).map((f) => ({ path: str(f.path), why: str(f.why) })),
      historyOnly: objects(v.history_only).map((f) => ({
         path: str(f.path),
         toCheck: f.to_check === true,
         why: str(f.why)
      })),
      workflows: v.workflows === true,
      prTitle: str(v.pr_title),
      prTitleByAgent: v.pr_title_by_agent === true,
      prBody: str(v.pr_body),
      prBodySha256: str(v.pr_body_sha256),
      mentions: strings(v.mentions),
      closes: strings(v.closes),
      prFooter: str(v.pr_footer),
      prUrl: str(v.pr_url),
      prTitleMax: num(v.pr_title_max),
      prDescriptionMax: num(v.pr_description_max)
   };
}

export class CodingActions {
   private inFlight: {
      job: number;
      nonce: string;
      kind: Kind;
      confirmed: boolean;
      timer: number;
   } | null = null;
   private seq = 0;
   /* Actions whose 30 s ran out: DAWN may still finish them (a slow push), and their answer then
      says how it went in a notice. The newest few. */
   private readonly late = new Map<string, { job: number; kind: Kind; confirmed: boolean }>();

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly getSinks: () => Sinks,
      /* Read a run's changes again (when it is the one open). */
      private readonly refresh: (job: number) => void,
      private readonly notice: SpikeNotice
   ) {}

   preview(job: number): boolean {
      return this.request(job, "preview", "coding_publish_preview", {});
   }
   publish(job: number, args: PublishArgs): boolean {
      const payload: Record<string, unknown> = {
         head: args.head,
         pr_body_sha256: args.prBodySha256
      };
      if (args.prTitle !== undefined) payload.pr_title = args.prTitle;
      if (args.prDescription !== undefined) payload.pr_description = args.prDescription;
      return this.request(job, "publish", "coding_publish", payload);
   }
   /* `confirmHead`: "Close anyway", with the head DAWN's needs_confirm showed ("" for only
      uncommitted edits: the key is always sent, as DAWN tells the two apart by it). */
   close(job: number, confirmHead?: string): boolean {
      return this.request(
         job,
         "close",
         "coding_close",
         confirmHead === undefined ? {} : { confirm: true, head: confirmHead }
      );
   }

   private request(job: number, kind: Kind, type: string, extra: object): boolean {
      if (this.inFlight || !(job > 0)) return false;
      const nonce = `a${++this.seq}`;
      if (!this.send({ type, payload: { job, nonce, ...extra } })) return false;
      const confirmed = kind === "close" && "confirm" in extra;
      const timer = window.setTimeout(() => {
         if (this.inFlight?.nonce !== nonce) return;
         this.inFlight = null;
         this.late.set(nonce, { job, kind, confirmed });
         if (this.late.size > 4) this.late.delete(this.late.keys().next().value!);
         this.getSinks().changes.actionResult({ kind: "timeout", job, action: kind });
         this.refresh(job);
      }, TIMEOUT_MS);
      this.inFlight = { job, nonce, kind, confirmed, timer };
      return true;
   }

   onFrame(type: string, p: Record<string, unknown>): void {
      const nonce = str(p.nonce);
      const late = this.late.get(nonce);
      if (late && num(p.job) === late.job) {
         /* After its 30 s: the panel let go of it, so a notice says how it went. */
         this.late.delete(nonce);
         const r = this.toResult(late, type, p);
         if (r.kind === "preview") return;
         this.refresh(late.job);
         this.tell(r);
         return;
      }
      const f = this.inFlight;
      if (!f || nonce !== f.nonce || num(p.job) !== f.job) return;
      window.clearTimeout(f.timer);
      this.inFlight = null;
      const result = this.toResult(f, type, p);
      const shown = this.getSinks().changes.actionResult(result);
      if (result.kind === "preview") return;
      this.refresh(f.job);
      if (!shown) this.tell(result);
   }

   private toResult(
      f: { job: number; confirmed: boolean },
      type: string,
      p: Record<string, unknown>
   ): CodingActionResult {
      const job = f.job;
      const ok = p.ok === true;
      const error = str(p.error, "The coding agent didn't answer.");
      let result: CodingActionResult;
      if (type === "coding_publish_preview_response") {
         const v = p.preview as Record<string, unknown> | undefined;
         result = {
            kind: "preview",
            job,
            preview: ok && v && typeof v === "object" ? toPreview(v) : null,
            error
         };
      } else if (type === "coding_publish_response") {
         result = {
            kind: "publish",
            job,
            ok,
            message: ok ? str(p.message, "Published.") : error,
            prUrl: str(p.pr_url)
         };
      } else {
         const nc = p.needs_confirm as Record<string, unknown> | undefined;
         result = {
            kind: "close",
            job,
            confirmed: f.confirmed,
            ok,
            closed: p.closed === true,
            message: ok ? str(p.message) : error,
            needsConfirm:
               ok && p.closed !== true && nc && typeof nc === "object"
                  ? {
                       commits: num(nc.commits),
                       files: num(nc.files),
                       branch: str(nc.branch),
                       head: str(nc.head)
                    }
                  : null
         };
      }
      return result;
   }

   /* An answer the panel no longer shows (closed, or another run open): a notice. */
   private tell(r: CodingActionResult): void {
      if (r.kind === "publish")
         this.notice(
            "coding-action",
            "coding",
            r.ok ? r.message : `Not published: ${r.message}`,
            {}
         );
      else if (r.kind === "close")
         this.notice(
            "coding-action",
            "coding",
            r.needsConfirm
               ? "Not closed: closing would delete unpublished work. Open its changes to decide."
               : r.ok
                 ? r.message || "Closed."
                 : `Not closed: ${r.message}`,
            {}
         );
   }

   linkDown(): void {
      /* Its answer can't come on this link: the panel may act again (and reads anew). */
      const f = this.inFlight;
      if (!f) return;
      window.clearTimeout(f.timer);
      this.inFlight = null;
      this.getSinks().changes.actionResult({ kind: "timeout", job: f.job, action: f.kind });
   }
}
