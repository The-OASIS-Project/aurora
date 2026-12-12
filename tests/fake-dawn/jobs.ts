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

export class JobStore {
   private readonly jobs: Wire[] = [];

   constructor(seeded: boolean, now = Math.floor(Date.now() / 1000)) {
      if (!seeded) return;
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
