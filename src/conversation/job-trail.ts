/* A followed background job's trail, as lines in the conversation (DAWN's conversation_event, and
   the replay that comes with an attach): a coding agent's steps, what it asked and how it was
   answered, its report; a research job's rounds and findings; the job's end. The words follow DAWN's
   own page (www/js/ui/coding-events.js, agent-events.js). Tool calls and their results aren't drawn
   here: the conversation's tool pills already show them. Every field is the agent's, the model's or
   the web's text, so all of it is set as text. */

import type { JobEvent } from "../ingest/ingest.ts";

const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;
const PATHS_SHOWN = 8;

const s = (v: unknown): string => (typeof v === "string" ? v : "");
const n = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/* A count DAWN may leave out ("?" then; 0 is a count). */
const count = (v: unknown): string =>
   typeof v === "number" && Number.isFinite(v) ? String(v) : "?";

/* One line's words and tone, or null for an event with nothing to show. */
export function trailLine(
   kind: string,
   p: Record<string, unknown>
): { text: string; tone: "step" | "note" | "mark" | "ok" | "muted" | "bad" } | null {
   switch (kind) {
      case "agent_step":
         if (p.gw === "tool")
            return { text: `${s(p.tool) || "Tool"} ${s(p.brief)}`.trim(), tone: "step" };
         return s(p.text) ? { text: s(p.text), tone: "note" } : null;
      case "agent_request":
         switch (p.gw) {
            case "request":
               if (p.request_kind === "question")
                  return { text: "Asked you a question", tone: "mark" };
               return {
                  text: s(p.line) ? `Asked to ${s(p.line)}` : "Asked for something DAWN can't show",
                  tone: "mark"
               };
            case "reply": {
               const words: Record<string, string> = {
                  allow: "Allowed for this task",
                  allow_repo: "Allowed on the repo",
                  always_repo: "Allowed on the repo",
                  always: "Allowed everywhere",
                  deny: "Denied"
               };
               return { text: words[s(p.decision)] ?? "Answered", tone: "mark" };
            }
            case "blocked":
               return { text: "Waiting for room to run", tone: "muted" };
            case "input_required":
               return { text: "Stopped: waiting for you", tone: "mark" };
            case "published": {
               const url = s(p.pr_url);
               return {
                  text: `Published${PR_URL.test(url) ? `: ${url}` : s(p.pushed) ? `: ${s(p.pushed)}` : ""}`,
                  tone: "ok"
               };
            }
            case "merged": {
               const left: string[] = [];
               const u = n(p.unpublished);
               const d = n(p.uncommitted);
               if (u) left.push(`${u} newer ${u === 1 ? "commit" : "commits"} not published`);
               if (d) left.push(`${d} changed ${d === 1 ? "file" : "files"} never committed`);
               return {
                  text: `Pull request merged${left.length ? `; ${left.join(", ")}` : ""}`,
                  tone: "ok"
               };
            }
            case "closed":
               return {
                  text:
                     p.reason === "merged"
                        ? "Closed: its pull request was merged"
                        : p.reason === "user"
                          ? "Closed at your request"
                          : "Closed: its work is gone from the gateway",
                  tone: "muted"
               };
            default:
               return null;
         }
      case "complete": {
         const how = s(p.disposition) || "done";
         if (how === "done") return { text: "Background job completed", tone: "ok" };
         if (how === "failed")
            return {
               text: `Background job failed${s(p.error) ? `: ${s(p.error)}` : ""}`,
               tone: "bad"
            };
         return { text: `Background job ${how}`, tone: "muted" };
      }
      case "resume":
         return { text: "Resumed: carrying on with the task", tone: "muted" };
      case "research_round":
         return {
            text: `Round ${n(p.round) || "?"}: ${count(p.questions_closed)} of ${count(p.questions_total)} questions answered`,
            tone: "mark"
         };
      case "research_claim": {
         let host = "";
         try {
            host = s(p.source_url) ? new URL(s(p.source_url)).hostname : "";
         } catch {
            /* not a URL: no source shown */
         }
         return s(p.claim)
            ? { text: `${s(p.claim)}${host ? ` (${host})` : ""}`, tone: "muted" }
            : null;
      }
      case "research_conclude":
         return { text: "The research covers the brief", tone: "ok" };
      case "research_unanswerable":
         return {
            text: `${p.reason === "stale" ? "Set aside, no new sources" : "No answer found"}: ${s(p.question) || "a question"}`,
            tone: "muted"
         };
      case "research_critic":
         return p.decision === "continue" && n(p.gaps_added) > 0
            ? {
                 text: `More to look into: ${n(p.gaps_added)} new ${n(p.gaps_added) === 1 ? "question" : "questions"}`,
                 tone: "mark"
              }
            : { text: "Checked: the research is complete", tone: "muted" };
      case "research_stop":
         return {
            text: `Research finished (${s(p.stop_reason) || "?"}): ${n(p.rounds) || "?"} rounds, ${count(p.claims_total)} findings`,
            tone: ["concluded", "coverage", "saturation"].includes(s(p.stop_reason))
               ? "ok"
               : "muted"
         };
      default:
         return null;
   }
}

const el = (tag: string, cls: string, text?: string): HTMLElement => {
   const e = document.createElement(tag);
   e.className = cls;
   if (text !== undefined) e.textContent = text;
   e.dir = "auto";
   return e;
};

/* A coding run's report: how it ended, its summary, commits, changes, files to check, cost. */
function report(p: Record<string, unknown>): HTMLElement {
   const box = el("div", "trail-report");
   const ok = p.gw === "completed";
   box.appendChild(
      el(
         "div",
         `trail-report-head ${ok ? "ok" : p.gw === "cancelled" ? "muted" : "bad"}`,
         ok
            ? "Report"
            : p.gw === "cancelled"
              ? "Cancelled"
              : `Failed${s(p.error) ? `: ${s(p.error)}` : ""}`
      )
   );
   if (s(p.summary)) box.appendChild(el("div", "trail-report-text", s(p.summary)));
   if (s(p.commits)) box.appendChild(el("div", "trail-report-mono", s(p.commits)));
   if (s(p.diffstat)) box.appendChild(el("div", "trail-report-dim", s(p.diffstat)));
   const listed = s(p.to_check ?? p.protected)
      .split("\n")
      .filter(Boolean)
      .map((line) => {
         const tab = line.lastIndexOf("\t");
         return tab < 0 ? line : `${line.slice(0, tab)} (${line.slice(tab + 1)})`;
      });
   const total = Math.max(n(p.to_check_count ?? p.protected_count), listed.length);
   if (total) {
      const shown = listed.slice(0, PATHS_SHOWN);
      const more = total - shown.length;
      box.appendChild(
         el(
            "div",
            "trail-report-dim",
            `Files to check before publishing: ${shown.join(", ")}${more > 0 ? `${shown.length ? ", and " : ""}${more} more` : ""}`
         )
      );
   }
   if (n(p.cost_usd))
      box.appendChild(el("div", "trail-report-dim", `Cost $${n(p.cost_usd).toFixed(2)}`));
   return box;
}

/* The element for one event, or null when it has nothing to show. */
export function trailElement(ev: JobEvent): HTMLElement | null {
   const p = ev.payload;
   const node =
      p === null
         ? /* The step was kept, its body aged out. Only the kinds drawn at all say so. */
           ev.kind.startsWith("agent_") || ev.kind.startsWith("research_")
            ? el("div", "trail-line muted", "(a step whose details have expired)")
            : null
         : ev.kind === "agent_end"
           ? report(p)
           : ((): HTMLElement | null => {
                const line = trailLine(ev.kind, p);
                return line ? el("div", `trail-line ${line.tone}`, line.text) : null;
             })();
   if (!node) return null;
   node.classList.add("convo-trail");
   node.dataset.seq = String(ev.seq);
   /* Milestones are announced as they happen; a long run of steps isn't. */
   if (ev.live && ["agent_end", "complete", "resume", "research_stop"].includes(ev.kind))
      node.setAttribute("role", "status");
   if (ev.live && ev.kind === "agent_request" && p?.gw === "input_required")
      node.setAttribute("role", "status");
   return node;
}
