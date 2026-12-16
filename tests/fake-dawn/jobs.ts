/* The user's background jobs, as DAWN's webui_jobs.c answers them: jobs_request →
   jobs_snapshot {success, jobs, truncated}; list_jobs {before_created_at, before_id, limit} →
   list_jobs_response {success, jobs, has_more, next_before_created_at, next_before_id} (terminal
   jobs, newest first); job_action {action, conversation_id} → job_action_response {action,
   conversation_id, ok, message}, with a job_update to every tab on a change and jobs_invalidate on a
   delete. Seeded (the withJobs scenario): a coding run and a research job running, and three
   finished. */

export interface Wire {
   conversation_id: number;
   parent_id: number;
   title: string;
   status: string;
   spawn_mode: string;
   on_complete: string;
   on_complete_fired: boolean;
   spawn_depth: number;
   reinvoke_count: number;
   created_at: number;
   started_at: number;
   finished_at: number;
   kind?: "coding";
   deliver_to?: string;
   error?: string;
}

/* The frames a request makes: the reply to the asker, and what every tab of the user hears. */
export interface JobsOut {
   reply: object[];
   push: object[];
}

const TERMINAL = new Set(["done", "failed", "interrupted", "cancelled"]);

/* What publishing and closing know of a coding run (DAWN's job_state). */
interface RunState {
   unpublished: number;
   published: boolean;
   closed: boolean;
   prUrl: string;
}
const HEAD = "a41f9c2e5b7d4c1a9e8f7d6c5b4a3928170615f4";
const FOOTER = "\n\n---\nOpened by DAWN's coding agent.";
const BODY = "Shorter labels for the Panels menu." + FOOTER;
const BODY_SHA = "9a0b1c2d";

export class JobStore {
   private readonly jobs: Wire[] = [];
   private readonly runs = new Map<number, RunState>();
   private run(id: number): RunState {
      let r = this.runs.get(id);
      if (!r)
         this.runs.set(id, (r = { unpublished: 2, published: false, closed: false, prUrl: "" }));
      return r;
   }
   /* What the coding run waits on (webui_coding.c via the agent gateway): a permission it can
      show, with the repo to allow on, and a question. */
   private readonly requests = new Map<number, Array<Record<string, unknown>>>();

   constructor(seeded: boolean, now = Math.floor(Date.now() / 1000)) {
      if (!seeded) return;
      this.requests.set(9001, [
         {
            request_id: 12,
            kind: "permission",
            line: "reach the host `registry.npmjs.org`",
            repo: "aurora"
         },
         {
            request_id: 13,
            kind: "question",
            line: "",
            question: "Keep the old redirect as a fallback?"
         }
      ]);
      const job = (
         o: Partial<Wire> & Pick<Wire, "conversation_id" | "title" | "status">
      ): Wire => ({
         parent_id: 0,
         spawn_mode: "background",
         on_complete: "reinvoke_parent",
         on_complete_fired: false,
         spawn_depth: 1,
         reinvoke_count: 0,
         created_at: now - 600,
         started_at: now - 590,
         finished_at: 0,
         ...o
      });
      this.jobs.push(
         job({
            conversation_id: 9001,
            parent_id: 1,
            title: "Fix the login redirect",
            status: "running",
            kind: "coding"
         }),
         job({
            conversation_id: 9002,
            parent_id: 1,
            title: "Research solar installers near me",
            status: "running",
            created_at: now - 360,
            started_at: now - 355
         }),
         job({
            conversation_id: 9003,
            title: "Summarize this week's email",
            status: "done",
            created_at: now - 7200,
            started_at: now - 7190,
            finished_at: now - 7070,
            on_complete_fired: true
         }),
         job({
            conversation_id: 9004,
            title: "Price check: standing desks",
            status: "interrupted",
            created_at: now - 9000,
            started_at: now - 8990,
            finished_at: now - 8800,
            error: "DAWN restarted"
         }),
         job({
            conversation_id: 9005,
            title: "Draft the newsletter",
            status: "cancelled",
            created_at: now - 12000,
            started_at: now - 11990,
            finished_at: now - 11900
         }),
         job({
            conversation_id: 9006,
            title: "Tidy the menu labels",
            status: "done",
            kind: "coding",
            created_at: now - 14000,
            started_at: now - 13990,
            finished_at: now - 13000,
            on_complete_fired: true
         })
      );
   }

   /* attach_conversation on a job's conversation (webui_history.c: the load reply, then
      conversation_events from last_seq): its task, the answer of a finished one, and its trail. A
      coding run's trail is agent steps (WEBSOCKET_PROTOCOL.md, Coding job events). Null: not a job. */
   attach(id: number, lastSeq: number): object[] | null {
      const j = this.jobs.find((x) => x.conversation_id === id);
      if (!j) return null;
      const messages = [
         { id: id * 10 + 1, role: "user", content: j.title, created_at: j.created_at },
         ...(j.status === "done"
            ? [
                 {
                    id: id * 10 + 2,
                    role: "assistant",
                    content: "Three threads need a reply; the rest can wait.",
                    created_at: j.finished_at
                 }
              ]
            : [])
      ];
      const at = j.started_at;
      const steps: Array<[string, object]> =
         j.kind === "coding"
            ? [
                 [
                    "agent_step",
                    { gw: "progress", text: "Looking at how the login redirect is built" }
                 ],
                 ["agent_step", { gw: "tool", tool: "Read", brief: "src/auth/redirect.ts" }],
                 ["agent_step", { gw: "tool", tool: "Edit", brief: "src/auth/redirect.ts" }]
              ]
            : j.status === "done"
              ? [["complete", { disposition: "done" }]]
              : [];
      const events = steps
         .map(([kind, body], i) => ({
            seq: i + 1,
            kind,
            payload: JSON.stringify(body),
            created_at: at + i + 1
         }))
         .filter((e) => e.seq > lastSeq);
      return [
         {
            type: "load_conversation_response",
            payload: {
               success: true,
               conversation_id: id,
               title: j.title,
               message_count: messages.length,
               total: messages.length,
               is_archived: false,
               is_private: false,
               llm_locked: true,
               messages
            }
         },
         {
            type: "conversation_events",
            payload: {
               conversation_id: id,
               events,
               has_more: false,
               last_seq: events.length ? events[events.length - 1].seq : lastSeq
            }
         }
      ];
   }

   /* coding_pending → coding_pending_response, and coding_reply → coding_reply_response; both go to
      every tab of the user. Only the user's coding jobs are answered for. */
   coding(type: string, payload: Record<string, unknown>): JobsOut {
      if (type === "coding_pending") {
         const ids = ((payload.jobs ?? []) as unknown[]).map(Number);
         const jobs = this.jobs
            .filter((j) => j.kind === "coding" && ids.includes(j.conversation_id))
            .map((j) => ({
               job: j.conversation_id,
               agent: "Claude Code",
               model: "claude-sonnet-5",
               requests: this.requests.get(j.conversation_id) ?? []
            }));
         return { reply: [], push: [{ type: "coding_pending_response", payload: { jobs } }] };
      }
      const job = Number(payload.job);
      const requestId = Number(payload.request_id);
      const open = this.requests.get(job) ?? [];
      const req = open.find((r) => r.request_id === requestId);
      const answer = (ok: boolean, message: string) => ({
         reply: [],
         push: [
            {
               type: "coding_reply_response",
               payload: { job, request_id: requestId, nonce: payload.nonce, ok, message }
            }
         ]
      });
      if (!req) return answer(false, "That request isn't open any more.");
      const decision = String(payload.decision);
      if (
         decision === "answer"
            ? req.kind !== "question"
            : req.kind === "question" && decision !== "deny"
      )
         return answer(false, "That answer doesn't fit that request.");
      if (decision.startsWith("allow") && payload.line !== req.line)
         return answer(false, "The request changed; look again.");
      this.requests.set(
         job,
         open.filter((r) => r !== req)
      );
      return answer(true, decision === "deny" ? "Denied." : "Sent. The agent picks up again.");
   }

   /* coding_view (webui_coding.c, the gateway's mirror): the run's changes and one file, to the
      asking tab only. The seeded coding run has two changed files (one to check) in two commits. */
   view(payload: Record<string, unknown>): object {
      const job = Number(payload.job);
      const j = this.jobs.find((x) => x.conversation_id === job && x.kind === "coding");
      const base = { job, what: payload.what, nonce: payload.nonce };
      if (!j)
         return {
            type: "coding_view_response",
            payload: { ...base, ok: false, error: "No such coding job." }
         };
      const files = [
         { path: "src/auth/redirect.ts", added: 4, removed: 1, to_check: true, why: "auth code" },
         { path: "src/auth/redirect.test.ts", added: 12, removed: 0, to_check: false }
      ];
      const commits = [
         {
            hash: "a41f9c2e5b7d4c1a9e8f7d6c5b4a3928170615f4",
            subject: "Wait for the session before redirecting",
            merge: false
         },
         {
            hash: "7be03d1a2b3c4d5e6f708192a3b4c5d6e7f80912",
            subject: "Test the redirect",
            merge: false
         }
      ];
      if (payload.what === "file") {
         const path = String(payload.path);
         const text =
            payload.view === "new"
               ? "export function next(url: string): string {\n   return url;\n}\n"
               : '@@ -1,3 +1,6 @@\n export function next(url: string): string {\n-   return url;\n+   /* the session first */\n+   if (!ready()) return "/";\n+   return url;\n }\n';
         return {
            type: "coding_view_response",
            payload: { ...base, ok: true, result: { path, view: payload.view ?? "diff", text } }
         };
      }
      const scope = typeof payload.scope === "string" ? payload.scope : "all";
      const one = commits.find((c) => c.hash === scope);
      return {
         type: "coding_view_response",
         payload: {
            ...base,
            ok: true,
            result: {
               head: commits[0].hash,
               base: "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f",
               task_id: "fix-login",
               base_name: "main",
               files: one ? files.slice(0, 1) : files,
               files_total: one ? 1 : 2,
               commits,
               scope: one ? one.hash : "all",
               scope_commits: one ? [one.hash] : commits.map((c) => c.hash),
               since_push_available: false,
               job_state: {
                  status: j.status,
                  closed: this.run(job).closed,
                  unpublished_commits: this.run(job).unpublished,
                  published: this.run(job).published,
                  ...(this.run(job).prUrl ? { pr_url: this.run(job).prUrl } : {})
               }
            }
         }
      };
   }

   /* coding_publish_preview, coding_publish and coding_close (webui_coding.c), to the asking tab only:
      a finished coding run publishes once (bound to the preview's head and body hash), and closing
      it with unpublished commits first answers with what would be lost. */
   act(type: string, payload: Record<string, unknown>): object {
      const job = Number(payload.job);
      const j = this.jobs.find((x) => x.conversation_id === job && x.kind === "coding");
      const base = { job, nonce: payload.nonce };
      const reply = (t: string, extra: object): object => ({
         type: `${t}_response`,
         payload: { ...base, ...extra }
      });
      if (!j || j.status !== "done")
         return reply(type, { ok: false, error: "Only a finished coding job can do that." });
      const r = this.run(job);
      if (type === "coding_publish_preview")
         return reply(type, {
            ok: true,
            preview: {
               head: HEAD,
               repo: "owner/aurora",
               branch: "agent/9006-tidy-menu",
               base: "main",
               commits: 2,
               commits_more: false,
               files: 1,
               files_total: 1,
               to_check: [],
               history_only: [],
               workflows: false,
               pr_title: "menu: shorter labels",
               pr_title_by_agent: true,
               pr_body: BODY,
               pr_body_sha256: BODY_SHA,
               mentions: [],
               closes: [],
               pr_footer: FOOTER,
               ...(r.prUrl ? { pr_url: r.prUrl } : {})
            }
         });
      if (type === "coding_publish") {
         if (payload.head !== HEAD)
            return reply(type, { ok: false, error: "The branch moved since the preview." });
         if (payload.pr_body_sha256 !== BODY_SHA && typeof payload.pr_description !== "string")
            return reply(type, { ok: false, error: "The description changed since the preview." });
         r.published = true;
         r.unpublished = 0;
         r.prUrl = "https://github.com/owner/aurora/pull/43";
         return reply(type, { ok: true, message: "Published coding job #9006.", pr_url: r.prUrl });
      }
      /* coding_close */
      if (r.unpublished > 0 && payload.confirm !== true)
         return reply(type, {
            ok: true,
            closed: false,
            message: `Closing coding job #${job} deletes its ${r.unpublished} unpublished commits.`,
            needs_confirm: {
               commits: r.unpublished,
               files: 0,
               branch: "agent/9006-tidy-menu",
               head: HEAD
            }
         });
      if (payload.confirm === true && payload.head !== HEAD)
         return reply(type, { ok: false, error: "The work changed since; look again." });
      r.closed = true;
      return reply(type, { ok: true, closed: true, message: `Closed coding job #${job}.` });
   }

   private update(j: Wire, extra: object = {}): object {
      return { type: "job_update", payload: { job: { ...j, ...extra } } };
   }

   handle(type: string, payload: Record<string, unknown>): JobsOut {
      if (type === "jobs_request")
         return {
            reply: [
               {
                  type: "jobs_snapshot",
                  payload: {
                     success: true,
                     jobs: this.jobs.filter((j) => !TERMINAL.has(j.status)),
                     truncated: false
                  }
               }
            ],
            push: []
         };
      if (type === "list_jobs") {
         const limit = Math.min(50, Math.max(1, Number(payload.limit) || 25));
         const bc = Number(payload.before_created_at) || 0;
         const bi = Number(payload.before_id) || 0;
         const done = this.jobs
            .filter((j) => TERMINAL.has(j.status))
            .sort((a, b) => b.created_at - a.created_at || b.conversation_id - a.conversation_id)
            .filter(
               (j) => !bc || j.created_at < bc || (j.created_at === bc && j.conversation_id < bi)
            );
         const page = done.slice(0, limit);
         const more = page.length === limit;
         const last = page[page.length - 1];
         return {
            reply: [
               {
                  type: "list_jobs_response",
                  payload: {
                     success: true,
                     jobs: page,
                     has_more: more,
                     ...(more
                        ? {
                             next_before_created_at: last.created_at,
                             next_before_id: last.conversation_id
                          }
                        : {})
                  }
               }
            ],
            push: []
         };
      }
      /* job_action */
      const action = String(payload.action);
      const id = Number(payload.conversation_id);
      const reply = (ok: boolean, message: string) => ({
         type: "job_action_response",
         payload: { action, conversation_id: id, ok, message }
      });
      const j = this.jobs.find((x) => x.conversation_id === id);
      if (!j) return { reply: [reply(false, "No such background job.")], push: [] };
      const now = Math.floor(Date.now() / 1000);
      if (action === "cancel") {
         if (TERMINAL.has(j.status))
            return { reply: [reply(false, "That job has already finished.")], push: [] };
         j.status = "cancelled";
         j.finished_at = now;
         return { reply: [reply(true, "Cancelling.")], push: [this.update(j)] };
      }
      if (action === "resume") {
         if (!["interrupted", "failed", "cancelled"].includes(j.status) || j.kind === "coding")
            return { reply: [reply(false, "That job can't be resumed.")], push: [] };
         j.status = "running";
         j.finished_at = 0;
         delete j.error;
         return { reply: [reply(true, "Resuming.")], push: [this.update(j, { resumed: true })] };
      }
      if (action === "delete") {
         if (!TERMINAL.has(j.status))
            return { reply: [reply(false, "Cancel the job before deleting it.")], push: [] };
         this.jobs.splice(this.jobs.indexOf(j), 1);
         return {
            reply: [reply(true, "Deleted.")],
            push: [{ type: "jobs_invalidate", payload: {} }]
         };
      }
      return { reply: [reply(false, "Unknown job action.")], push: [] };
   }
}
