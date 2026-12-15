/* What DAWN's coding runs wait on from the user: a permission (a host to reach, a tool to use) or a
   question. Read with coding_pending (DAWN asks the agent gateway; the answer comes to every tab) for
   the running coding runs and the one on screen: when the set changes, when one of them asks
   (a conversation_event agent_request, which DAWN sends to all the user's tabs), on reconnect and
   when the Work panel comes up. Each request comes forward as a card that needs the user, and shows
   in the Work panel; the user's choice goes back as coding_reply, as in DAWN's own page
   (www/js/ui/coding-events.js). */

import type { CodingDecision, CodingRequest, IngestSinks, Notice, NoticeAction } from "./ingest.ts";
import { num, str } from "./wire.ts";

type Sinks = Pick<IngestSinks, "work" | "notifications">;

const MAX_JOBS = 16; // DAWN reads at most this many per ask
export const CODING_NOTICE_PREFIX = "coding:";
export const ANSWER_MAX_BYTES = 2000;
const OFFLINE = "Not connected; try again in a moment.";

export class CodingFeed {
   private readonly pending = new Map<number, CodingRequest[]>();
   private readonly nonces = new Map<string, string>(); // job:request -> this tab's reply on its way
   /* The running coding runs last asked about (sorted ids); null: not asked since connecting, so the
      first running set asks even when it's empty (the run on screen may have ended meanwhile). */
   private tracked: string | null = null;
   private readonly shownCards = new Map<string, string>(); // card id -> what it shows (a re-ask doesn't re-spike it)
   private nonceSeq = 0;

   constructor(
      private readonly send: (msg: object) => boolean,
      private readonly getSinks: () => Sinks,
      private readonly titleOf: (jobId: number) => string,
      /* The coding run on screen (0: none): asked about too, running or not. */
      private readonly shown: () => number
   ) {}

   private get sinks(): Sinks {
      return this.getSinks();
   }

   private ask(ids: number[]): boolean {
      const list = [...new Set(ids)].filter((id) => id > 0).slice(0, MAX_JOBS);
      if (!list.length) return true;
      return this.send({ type: "coding_pending", payload: { jobs: list } });
   }

   private withShown(ids: number[]): number[] {
      const s = this.shown();
      return s && !ids.includes(s) ? [...ids, s] : ids;
   }

   /* The running coding runs, after each change to the running set: ask about new ones, and let go
      of what finished runs waited on. */
   track(running: number[]): void {
      const ids = [...running].sort((a, b) => a - b);
      const keep = this.withShown(ids);
      for (const id of [...this.pending.keys()]) if (!keep.includes(id)) this.set(id, []);
      const key = ids.join(",");
      /* Remembered only once asked, so a moment offline asks again later. */
      if (key !== this.tracked && this.ask(this.withShown(ids))) this.tracked = key;
   }

   /* The Work panel came up, or a coding run's conversation was opened: ask again, fresh. */
   refresh(): void {
      this.ask(this.withShown(this.tracked ? this.tracked.split(",").map(Number) : []));
   }

   /* A step of any of the user's jobs (DAWN sends them to every tab). */
   noteEvent(p: Record<string, unknown>): void {
      const id = num(p.conversation_id);
      if (!id) return;
      if (p.kind === "agent_end") this.set(id, []);
      else if (
         p.kind === "agent_request" &&
         ((this.tracked ?? "").split(",").includes(String(id)) || id === this.shown())
      )
         this.ask([id]); // DAWN merges asks that come close together
   }

   onFrame(type: string, p: Record<string, unknown>): void {
      if (type === "coding_pending_response") {
         for (const j of (p.jobs ?? []) as Array<Record<string, unknown>>) {
            const job = num(j.job);
            if (!job) continue;
            const agent = str(j.agent, "The coding agent");
            const was = this.pending.get(job) ?? [];
            const requests = ((j.requests ?? []) as Array<Record<string, unknown>>)
               .map((r): CodingRequest | null => {
                  const requestId = num(r.request_id);
                  if (!requestId) return null;
                  const old = was.find((o) => o.requestId === requestId);
                  return {
                     requestId,
                     kind: r.kind === "question" ? "question" : "permission",
                     agent,
                     line: str(r.line),
                     repo: str(r.repo),
                     question: str(r.question),
                     sending: old?.sending ?? null,
                     /* DAWN answered: the link is up (a refusal's message stays). */
                     note: old?.note === OFFLINE ? "" : (old?.note ?? "")
                  };
               })
               .filter((r): r is CodingRequest => r !== null);
            this.set(job, requests);
         }
      } else if (type === "coding_reply_response") {
         const job = num(p.job);
         const requestId = num(p.request_id);
         const key = `${job}:${requestId}`;
         const mine = this.nonces.get(key) === str(p.nonce) && this.nonces.has(key);
         const reqs = this.pending.get(job) ?? [];
         if (p.ok === true) {
            /* Answered, here or in another tab. */
            this.nonces.delete(key);
            this.set(
               job,
               reqs.filter((r) => r.requestId !== requestId)
            );
         } else if (mine) {
            this.nonces.delete(key);
            this.set(
               job,
               reqs.map((r) =>
                  r.requestId === requestId
                     ? { ...r, sending: null, note: str(p.message, "DAWN didn't take that.") }
                     : r
               )
            );
            this.ask([job]); // what it waits on may have changed
         }
      }
   }

   /* The user's choice. False: not sent (not connected, or one already on its way). */
   reply(job: number, requestId: number, decision: CodingDecision, answer?: string): boolean {
      const key = `${job}:${requestId}`;
      const req = this.pending.get(job)?.find((r) => r.requestId === requestId);
      /* DAWN takes one reply per run at a time: the run's other requests wait for its answer. */
      if (!req || this.pending.get(job)?.some((r) => r.sending)) return false;
      const nonce = `c${Date.now().toString(36)}-${++this.nonceSeq}`;
      const payload: Record<string, unknown> = { job, request_id: requestId, decision, nonce };
      if (decision === "answer") payload.answer = answer ?? "";
      else payload.line = req.line;
      if (!this.send({ type: "coding_reply", payload })) {
         this.update(job, requestId, { note: OFFLINE });
         return false;
      }
      this.nonces.set(key, nonce);
      this.update(job, requestId, { sending: decision, note: "" });
      return true;
   }

   /* A card's button. */
   onNoticeAction(id: string, action: string): void {
      const [job, requestId] = id.slice(CODING_NOTICE_PREFIX.length).split(":").map(Number);
      if (action === "answer") this.sinks.work.askAnswer(job, requestId);
      else if (action === "allow" || action === "allow_repo" || action === "deny")
         this.reply(job, requestId, action);
   }

   /* The link dropped: no reply on its way can be answered now, and what the runs wait on is
      read again once it's back (with the running set). */
   linkDown(): void {
      this.nonces.clear();
      this.tracked = null;
      for (const [job, reqs] of this.pending)
         if (reqs.some((r) => r.sending))
            this.set(
               job,
               reqs.map((r) => ({ ...r, sending: null }))
            );
   }

   private update(job: number, requestId: number, change: Partial<CodingRequest>): void {
      this.set(
         job,
         (this.pending.get(job) ?? []).map((r) =>
            r.requestId === requestId ? { ...r, ...change } : r
         )
      );
   }

   /* What a job waits on: the Work panel, and a card for each request. */
   private set(job: number, requests: CodingRequest[]): void {
      const was = this.pending.get(job) ?? [];
      if (requests.length) this.pending.set(job, requests);
      else this.pending.delete(job);
      for (const r of was)
         if (!requests.some((n) => n.requestId === r.requestId)) {
            this.shownCards.delete(noticeId(job, r.requestId));
            this.sinks.notifications.remove(noticeId(job, r.requestId));
         }
      for (const r of requests) {
         const card = this.notice(
            job,
            r,
            requests.some((o) => o.sending)
         );
         const sig = JSON.stringify(card);
         if (this.shownCards.get(card.id) === sig) continue;
         this.shownCards.set(card.id, sig);
         this.sinks.notifications.notify(card);
      }
      this.sinks.work.setRequests(job, requests);
   }

   private notice(job: number, r: CodingRequest, busy: boolean): Notice {
      const label = (d: CodingDecision, text: string): string =>
         r.sending === d ? "Sending…" : text;
      const actions: NoticeAction[] =
         r.kind === "question"
            ? [
                 { id: "answer", label: "Answer", keepOpen: true, disabled: busy },
                 { id: "deny", label: label("deny", "Decline"), keepOpen: true, disabled: busy }
              ]
            : [
                 ...(r.line
                    ? [
                         {
                            id: "allow",
                            label: label("allow", "Allow for this task"),
                            keepOpen: true,
                            disabled: busy
                         },
                         ...(r.repo
                            ? [
                                 {
                                    id: "allow_repo",
                                    label: label("allow_repo", `Always in ${r.repo}`),
                                    keepOpen: true,
                                    disabled: busy
                                 }
                              ]
                            : [])
                      ]
                    : []),
                 { id: "deny", label: label("deny", "Deny"), keepOpen: true, disabled: busy }
              ];
      return {
         id: noticeId(job, r.requestId),
         kind: "needs you",
         summary: this.titleOf(job) || "A coding run",
         detail: [describe(r), r.note].filter(Boolean).join(" "),
         actions,
         tone: "attention",
         persist: true,
         critical: true, // its only control besides the panel: never evicted
         urgent: true,
         open: { kind: "job", id: job }
      };
   }
}

const noticeId = (job: number, requestId: number): string =>
   `${CODING_NOTICE_PREFIX}${job}:${requestId}`;

/* What the run asks, in words. Everything but `line` is the agent's own text, shown as text. */
export function describe(r: CodingRequest): string {
   if (r.kind === "question") return `${r.agent} asks: ${r.question}`;
   if (r.line) return `${r.agent} wants to ${r.line}.`;
   return `${r.agent} asks for something DAWN can't show; it can only be denied.`;
}
