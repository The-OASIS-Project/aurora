/* The Changes panel's actions: publishing a coding run and closing it, as DAWN's own viewer offers
   them (www/js/ui/coding-viewer-actions.js), only when DAWN's facts about the run allow.

   - Publish… (or "Push N new commits…" once published) shows DAWN's preview of exactly what goes to
     GitHub, which is the confirm: one Publish there sends it, bound to that preview. The user may
     write their own title and description for a new pull request; what they type is kept (for this
     page's life) until it is published.
   - Close job arms ("Close it?") and a second click sends; when DAWN answers that closing would
     delete unpublished work, a named confirm says what, with Keep it / Publish instead / Close
     anyway.

   One action at a time. Everything from the run (paths, the title, the description) is the agent's:
   set as text, hidden characters shown. */

import type {
   CodingActionResult,
   CodingJobState,
   CodingPreview,
   PublishArgs
} from "../ingest/ingest.ts";
import { openDialog } from "../menu/dialog.ts";
import { appendShown, shown } from "./changes-text.ts";

export interface ActionsHost {
   body: HTMLElement; // what a sheet stands in for while it shows
   sheet: HTMLElement; // where a sheet is drawn
   job(): number;
   preview(job: number): boolean;
   publish(job: number, args: PublishArgs): boolean;
   close(job: number, confirmHead?: string): boolean;
   redrawFoot(): void;
   /* A control by its key, else the panel: where the keyboard goes back to. */
   target(key: string): HTMLElement;
   say(text: string): void;
   closePanel(): void;
}

export interface ChangesActions {
   /* The footer's buttons for DAWN's facts about the run. */
   buttons(js: CodingJobState): HTMLElement[];
   /* An answer for the run open here: shown. */
   result(r: CodingActionResult): void;
   /* Escape: a sheet or an armed Close goes first (true when it took the key). */
   escape(): boolean;
   /* A run was published (answered here or not): its draft is done with. */
   published(job: number): void;
   reset(): void;
   dispose(): void;
}

const ARM_MS = 3000; // an armed "Close it?" disarms after this, as the Schedule tab's Cancel
/* The user's own title and description, in UTF-8 bytes (the description without the gateway's
   footer): DAWN says on each preview; these are an older DAWN's, which doesn't. */
const TITLE_MAX = 120;
const DESC_MAX = 5900;
const CLIPPED = " [...]"; // the gateway's mark on a description it cut to its limit
const SHORT_HEAD = 12;
const PR_HTTPS = /^https:\/\//;

const el = (tag: string, cls: string, text?: string): HTMLElement => {
   const e = document.createElement(tag);
   e.className = cls;
   if (text !== undefined) e.textContent = text;
   return e;
};
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const bytes = (s: string): number => new TextEncoder().encode(s).length;
const prNumber = (url: string): string => /\/pull\/(\d+)/.exec(url)?.[1] ?? "";

/* A pull request link (https only; DAWN checked it), in a new tab. */
function prLink(url: string, text: string): HTMLElement {
   if (!PR_HTTPS.test(url)) return el("span", "", text);
   const a = el("a", "changes-pr", text) as HTMLAnchorElement;
   a.href = url;
   a.target = "_blank";
   a.rel = "noopener noreferrer";
   return a;
}

/* What a user edits of the agent's description: the body without the footer the gateway adds; ""
   when the gateway cut it to its limit (it can't be edited whole: the user writes their own). */
export function editableDescription(p: CodingPreview): string {
   const f = p.prFooter;
   return f && p.prBody.endsWith(f) && !p.prBody.endsWith(CLIPPED + f)
      ? p.prBody.slice(0, -f.length)
      : "";
}

/* The footer's offer for DAWN's facts about the run (as DAWN's own viewer): none while it runs or
   once closed; Publish… while it has unpublished commits, "Push N new commits…" once published. */
export function offer(js: CodingJobState): { publish: string; close: boolean } {
   if (js.closed || js.status === "running" || js.status === "queued")
      return { publish: "", close: false };
   if (js.status !== "done") return { publish: "", close: true };
   const n = js.unpublished;
   if (js.published && n > 0) return { publish: `Push ${plural(n, "new commit")}…`, close: true };
   if (!js.published && n > 0) return { publish: "Publish…", close: true };
   return { publish: "", close: true };
}

export function makeChangesActions(host: ActionsHost): ChangesActions {
   let busy: "preview" | "publish" | "close" | null = null;
   let armed = false;
   let armTimer = 0;
   let sheetOpen = false;
   let sheetFrom = ""; // the footer control that opened the sheet
   let preview: CodingPreview | null = null;
   let edit: { title: HTMLInputElement; desc: HTMLTextAreaElement; error: HTMLElement } | null =
      null;
   /* What the user wrote for a run's pull request, until it is published: only what differs from
      the agent's text. */
   const drafts = new Map<number, { title?: string; desc?: string }>();

   const button = (
      label: string,
      cls: string,
      act: () => void,
      waiting = false,
      key = ""
   ): HTMLElement => {
      const b = el("button", `changes-act ${cls}`.trim(), label) as HTMLButtonElement;
      b.type = "button";
      if (key) b.dataset.key = key; // a redraw gives the keyboard back to its twin
      if (waiting) b.setAttribute("aria-disabled", "true");
      b.addEventListener("click", () => {
         if (b.getAttribute("aria-disabled") === "true") return;
         act();
      });
      return b;
   };

   /* --- the sheet ----------------------------------------------------------- */
   const openSheet = (title: string, nodes: Node[], actions: HTMLElement[]): void => {
      sheetOpen = true;
      host.body.hidden = true;
      host.sheet.hidden = false;
      const head = el("h3", "changes-sheet-title", title);
      head.tabIndex = -1;
      const bar = el("div", "changes-sheet-actions");
      bar.append(...actions);
      const content = el("div", "changes-sheet-body");
      content.append(...nodes);
      host.sheet.replaceChildren(head, content, bar);
      /* The heading takes the keyboard, never a button that acts (a stray Enter mustn't publish). */
      head.focus();
   };
   const closeSheet = (refocus = false): void => {
      if (!sheetOpen) return;
      sheetOpen = false;
      if (refocus) queueMicrotask(() => host.target(sheetFrom).focus());
      preview = null;
      edit = null;
      host.sheet.hidden = true;
      host.sheet.replaceChildren();
      host.body.hidden = false;
   };
   const para = (text: string, cls = ""): HTMLElement =>
      el("p", `changes-para ${cls}`.trim(), text);
   const cancel = (label = "Cancel"): HTMLElement =>
      button(label, "", () => {
         closeSheet(true);
         host.redrawFoot();
      });

   /* --- publish ------------------------------------------------------------- */
   const startPublish = (): void => {
      const job = host.job();
      if (busy || !host.preview(job)) {
         if (!busy) host.say("Not connected.");
         return;
      }
      busy = "preview";
      sheetFrom = "act:publish";
      openSheet("Publish to GitHub", [para("Getting the preview…")], [cancel()]);
      host.redrawFoot();
   };

   const fact = (dl: HTMLElement, name: string, ...value: Array<Node | string>): void => {
      const dt = el("dt", "", name);
      const dd = el("dd", "");
      dd.append(...value);
      dl.append(dt, dd);
   };

   const showPreview = (p: CodingPreview): void => {
      preview = p;
      edit = null;
      const job = host.job();
      const nodes: Node[] = [
         para(
            p.prUrl
               ? "DAWN pushes the run's new commits to its branch on GitHub."
               : "DAWN pushes the run's branch to GitHub and opens a pull request for it."
         )
      ];
      if (p.workflows)
         nodes.push(
            para(
               "This work changes CI workflows, which the gateway's token can't push; publish it yourself.",
               "changes-warn"
            )
         );
      const dl = el("dl", "changes-facts");
      fact(dl, "Repository", shown("changes-mono", p.repo));
      fact(dl, "Branch", shown("changes-mono", p.branch), " → ", shown("changes-mono", p.base));
      fact(dl, "Head", el("span", "changes-hash", p.head.slice(0, SHORT_HEAD)));
      fact(dl, "Commits", `${p.commits}${p.commitsMore ? "+" : ""}`);
      const total = Math.max(p.files, p.filesTotal);
      fact(dl, "Files", `${p.files}${total > p.files ? ` (${total - p.files} more)` : ""}`);
      nodes.push(dl);
      if (p.toCheck.length) {
         const box = el("section", "changes-check-box");
         box.appendChild(el("h4", "changes-sub-head", "Files to check before publishing"));
         for (const f of p.toCheck) {
            const li = el("div", "changes-check-line");
            li.appendChild(shown("changes-mono", f.path));
            if (f.why) li.append(` (${f.why})`);
            box.appendChild(li);
         }
         nodes.push(box);
      }
      if (p.historyOnly.length) {
         const box = el("section", "");
         box.append(
            el("h4", "changes-sub-head", "History-only paths"),
            para(
               "Changed in commits but not in the final diff: these are public in the branch's history too."
            )
         );
         for (const f of p.historyOnly) {
            const li = el("div", "changes-check-line");
            li.appendChild(shown("changes-mono", f.path));
            if (f.toCheck) li.appendChild(el("span", "changes-check", "check"));
            box.appendChild(li);
         }
         nodes.push(box);
      }
      /* The pull request: its title and description, as they would be public. */
      const pr = el("section", "");
      pr.appendChild(el("h4", "changes-sub-head", "Pull request"));
      if (p.prUrl) {
         const join = para("The new commits join ");
         join.append(
            prLink(p.prUrl, `pull request #${prNumber(p.prUrl)} ↗`),
            " (a new one if it was merged or closed)."
         );
         pr.appendChild(join);
      }
      const titleBox = el("div", "changes-pr-title");
      titleBox.dir = "auto";
      const hiddenTitle = appendShown(titleBox, p.prTitle);
      const label = para(
         p.prUrl
            ? `Used only if a new pull request has to be opened (the current one was merged or closed). ${
                 p.prTitleByAgent
                    ? "Written by the agent; it would be public on GitHub."
                    : "It is the agent's report to you, not written as a pull request description; it would be public on GitHub."
              }`
            : p.prTitleByAgent
              ? "Description, written by the agent. It will be public on GitHub."
              : "The agent's report to you, not written as a pull request description: edit it before publishing. It will be public on GitHub.",
         p.prTitleByAgent ? "" : "changes-warn"
      );
      const desc = el("div", "changes-quote");
      desc.dir = "auto";
      desc.tabIndex = 0;
      const hiddenBody = appendShown(desc, p.prBody, true);
      const titleLabel = el(
         "div",
         "changes-dim",
         p.prTitleByAgent ? "Title (the agent's)" : "Title"
      );
      pr.append(titleLabel, titleBox, label);
      if (hiddenTitle || hiddenBody)
         pr.appendChild(
            el(
               "div",
               "changes-warn",
               "The title or description contains hidden or direction-changing characters, shown as <U+…>."
            )
         );
      pr.appendChild(desc);
      const refs = el("div", "");
      if (p.mentions.length) {
         const m = para("It mentions ");
         appendShown(m, p.mentions.join(", "));
         m.append(
            p.prUrl
               ? ": GitHub notifies them if a new pull request opens."
               : ": GitHub notifies them when the pull request opens."
         );
         refs.appendChild(m);
      }
      if (p.closes.length) {
         const c = para("Merging it closes ");
         appendShown(c, p.closes.join(", "));
         c.append(" (closing keywords in the description).");
         refs.appendChild(c);
      }
      /* The user's own text: for a new pull request only (an open one is edited on GitHub), and
         with a gateway that says what it adds. */
      const startEdit = (focus: boolean): void => {
         const d = drafts.get(job) ?? {};
         const agentDesc = editableDescription(p);
         const title = el("input", "changes-input") as HTMLInputElement;
         title.type = "text";
         title.maxLength = p.prTitleMax || TITLE_MAX; // characters: the byte check below is DAWN's
         title.value = d.title ?? p.prTitle;
         title.dir = "auto";
         title.setAttribute("aria-label", "Pull request title");
         const box = el("textarea", "changes-input changes-desc") as HTMLTextAreaElement;
         box.rows = 10;
         box.value = d.desc ?? agentDesc;
         box.dir = "auto";
         box.setAttribute("aria-label", "Pull request description. It will be public on GitHub.");
         const note = para("DAWN's gateway adds this line at the end: ");
         note.appendChild(shown("changes-mono", p.prFooter.trim()));
         const error = para("", "changes-error");
         error.hidden = true;
         const keep = (): void => {
            const nd: { title?: string; desc?: string } = {};
            if (title.value !== p.prTitle) nd.title = title.value;
            if (box.value !== agentDesc) nd.desc = box.value;
            if (Object.keys(nd).length) drafts.set(job, nd);
            else drafts.delete(job);
         };
         title.addEventListener("input", keep);
         box.addEventListener("input", keep);
         const extra: HTMLElement[] = [];
         if (!agentDesc)
            extra.push(
               para(
                  "The agent's description is too long to edit here: write your own, or leave this empty to publish the agent's."
               )
            );
         extra.push(para("@mentions and closing keywords in your text work as they do on GitHub."));
         titleLabel.textContent = "Title";
         titleBox.replaceWith(title);
         label.replaceWith(el("div", "changes-dim", "Description. It will be public on GitHub."));
         desc.replaceWith(box, note, error);
         refs.replaceChildren(...extra);
         editBtn?.remove();
         edit = { title, desc: box, error };
         if (focus) title.focus();
      };
      let editBtn: HTMLElement | null = null;
      if (!p.prUrl && p.prFooter) {
         editBtn = button("Edit title and description", "", () => startEdit(true));
         pr.appendChild(editBtn);
      }
      pr.appendChild(refs);
      nodes.push(pr);
      const actions = p.workflows
         ? [cancel("Done")]
         : [cancel("Not now"), button("Publish", "changes-act-main", doPublish)];
      openSheet("Publish to GitHub", nodes, actions);
      if (editBtn && drafts.has(job)) startEdit(false);
      host.say(
         `Publish preview: ${plural(p.commits, "commit")}, ${plural(p.files, "file")}${p.toCheck.length ? `, ${plural(p.toCheck.length, "file")} to check before publishing` : ""}.`
      );
   };

   /* Why the user's own text would be refused (as DAWN checks it), or "". */
   const problem = (value: string, max: number, what: string): string => {
      if (!value.trim()) return `The ${what} is empty.`;
      if (bytes(value) > max) return `The ${what} is over ${max} bytes.`;
      return "";
   };

   const doPublish = (): void => {
      const p = preview;
      if (!p || p.workflows || busy) return;
      const args: PublishArgs = { head: p.head, prBodySha256: p.prBodySha256 };
      if (edit) {
         const agentDesc = editableDescription(p);
         const fail = (field: HTMLElement, msg: string): void => {
            edit!.error.textContent = msg;
            edit!.error.hidden = false;
            field.setAttribute("aria-invalid", "true");
            field.focus();
            host.say(msg);
         };
         edit.title.removeAttribute("aria-invalid");
         edit.desc.removeAttribute("aria-invalid");
         edit.error.hidden = true;
         /* Sent only when it differs from the agent's text as the gateway has it. */
         if (edit.title.value !== p.prTitle) {
            const bad = problem(edit.title.value, p.prTitleMax || TITLE_MAX, "title");
            if (bad) return fail(edit.title, bad);
            args.prTitle = edit.title.value;
         }
         if (edit.desc.value !== agentDesc) {
            const bad = problem(edit.desc.value, p.prDescriptionMax || DESC_MAX, "description");
            if (bad) return fail(edit.desc, bad);
            args.prDescription = edit.desc.value;
         }
      }
      if (!host.publish(host.job(), args)) return host.say("Not connected.");
      busy = "publish";
      if (edit) {
         edit.title.readOnly = true; // what's typed now wouldn't be sent
         edit.desc.readOnly = true;
      }
      const main = host.sheet.querySelector<HTMLElement>(".changes-act-main");
      if (main) {
         main.textContent = "Publishing…";
         main.setAttribute("aria-disabled", "true");
      }
      host.say("Publishing…");
      host.redrawFoot();
   };

   /* --- close --------------------------------------------------------------- */
   const sendClose = (confirmHead?: string): void => {
      armed = false;
      window.clearTimeout(armTimer);
      if (busy || !host.close(host.job(), confirmHead)) {
         if (!busy) host.say("Not connected.");
         return host.redrawFoot();
      }
      busy = "close";
      sheetFrom = "act:close"; // a result sheet hands the keyboard back here
      host.say("Closing…");
      host.redrawFoot();
   };
   const confirmLoss = (nc: {
      commits: number;
      files: number;
      branch: string;
      head: string;
   }): void => {
      const lost = [
         nc.commits ? plural(nc.commits, "unpublished commit") : "",
         nc.files ? plural(nc.files, "file") + " with uncommitted changes" : ""
      ]
         .filter(Boolean)
         .join(" and ");
      openDialog({
         title: "Close this run?",
         body: `Closing deletes ${lost || "its work"}${nc.branch ? ` on branch ${nc.branch}` : ""}${nc.head ? ` (at ${nc.head.slice(0, SHORT_HEAD)})` : ""}. Nothing else has them.`,
         /* A sheet's heading when one shows, else the Close it came from (or the panel). */
         returnFocus: () => host.sheet.querySelector<HTMLElement>("h3") ?? host.target("act:close"),
         actions: [
            { label: "Keep it", onClick: () => {}, autofocus: true },
            ...(nc.commits > 0
               ? [{ label: "Publish instead", onClick: () => startPublish() }]
               : []),
            { label: "Close anyway", danger: true, onClick: () => sendClose(nc.head) }
         ]
      });
   };

   const done = (title: string, nodes: Node[], actions: HTMLElement[]): void => {
      openSheet(title, nodes, actions);
      host.redrawFoot();
   };

   return {
      buttons: (js) => {
         if (sheetOpen) return []; // the sheet has its own
         const o = offer(js);
         const out: HTMLElement[] = [];
         if (o.publish)
            out.push(
               button(
                  busy === "publish" ? "Publishing…" : o.publish,
                  "changes-act-main",
                  startPublish,
                  !!busy,
                  "act:publish"
               )
            );
         if (o.close)
            out.push(
               button(
                  busy === "close" ? "Closing…" : armed ? "Close it?" : "Close job",
                  armed ? "changes-act-needs" : "",
                  () => {
                     if (!armed) {
                        armed = true;
                        window.clearTimeout(armTimer);
                        armTimer = window.setTimeout(() => {
                           armed = false;
                           host.redrawFoot();
                        }, ARM_MS);
                        host.say(
                           "Close it? Its clone and branch go; it can't be revised afterwards."
                        );
                        return host.redrawFoot();
                     }
                     sendClose();
                  },
                  !!busy,
                  "act:close"
               )
            );
         return out;
      },
      result: (r) => {
         if (r.kind === "timeout") {
            busy = null;
            host.say("No answer from the coding agent yet.");
            if (sheetOpen)
               done(
                  r.action === "close" ? "Close job" : "Publish to GitHub",
                  [para("No answer from the coding agent yet.", "changes-warn")],
                  [cancel()]
               );
            else host.redrawFoot();
            return;
         }
         busy = null;
         if (r.kind === "preview") {
            if (!sheetOpen) return host.redrawFoot(); // Cancelled meanwhile
            if (r.preview) {
               showPreview(r.preview);
               return host.redrawFoot();
            }
            return done("Can't publish", [para(r.error, "changes-error")], [cancel()]);
         }
         if (r.kind === "publish") {
            if (r.ok) {
               drafts.delete(host.job());
               const nodes: Node[] = [para(r.message)];
               if (r.prUrl && PR_HTTPS.test(r.prUrl))
                  nodes.push(prLink(r.prUrl, `Open pull request #${prNumber(r.prUrl)} ↗`));
               return done("Published", nodes, [cancel("Done")]);
            }
            return done(
               "Not published",
               [para(r.message, "changes-error")],
               [cancel(), button("Show the new preview", "", startPublish)]
            );
         }
         /* Close. */
         if (r.needsConfirm) {
            host.redrawFoot();
            return confirmLoss(r.needsConfirm);
         }
         if (r.ok)
            return done(
               r.closed ? "Closed" : "Not closed",
               [para(r.message)],
               [r.closed ? button("Done", "", () => host.closePanel()) : cancel("Done")]
            );
         return done(
            "Not closed",
            [para(r.message, "changes-error")],
            [
               cancel(),
               /* The work may have changed since the loss was shown: ask afresh. */
               ...(r.confirmed ? [button("Check again", "", () => sendClose())] : [])
            ]
         );
      },
      published: (j) => {
         drafts.delete(j);
      },
      escape: () => {
         if (sheetOpen) {
            closeSheet(true);
            host.redrawFoot();
            return true;
         }
         if (armed) {
            armed = false;
            window.clearTimeout(armTimer);
            host.redrawFoot();
            return true;
         }
         return false;
      },
      reset: () => {
         busy = null;
         armed = false;
         window.clearTimeout(armTimer);
         closeSheet();
      },
      dispose: () => window.clearTimeout(armTimer)
   };
}
