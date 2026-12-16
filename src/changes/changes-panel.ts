/*
 * The Changes panel: a coding run's work, before it is published. Its changed files (those to check
 * before publishing flagged first, as DAWN lists them) and commits, seen whole, since the last push
 * or one commit at a time; a file's diff or its new text; and the run's state. As DAWN's own viewer
 * (www/js/ui/coding-viewer.js) shows it, the Aurora way: a wide panel that opens on the user's click
 * (a Work row's Changes, or the link at the end of a run's report) and closes again, movable and
 * resizable, its place and size kept but not whether it's open. One run at a time.
 *
 * Everything shown is the agent's text (paths, subjects, diffs): set as text, hidden and
 * direction-changing characters shown (changes-text.ts). Outside the render seam.
 */

import type {
   ChangedFile,
   ChangesSink,
   CodingChanges,
   CodingFile,
   CodingJobState,
   PublishArgs,
   ViewWant
} from "../ingest/ingest.ts";
import { addCorners } from "../render/corners.ts";
import { makeMovableHandle, raiseMovable, type MovableHandle } from "../render/movable.ts";
import { makeResizable } from "../render/resizable.ts";
import { renderText, shown } from "./changes-text.ts";
import { makeChangesActions } from "./changes-actions.ts";

export interface ChangesPanelOptions {
   /* What the panel asks for (ingest: coding_view), and its open and close. */
   open(jobId: number): void;
   ask(want: ViewWant): void;
   close(): void;
   /* Publish and close the run (ingest: coding_publish_preview, coding_publish, coding_close). */
   preview(jobId: number): boolean;
   publish(jobId: number, args: PublishArgs): boolean;
   closeRun(jobId: number, confirmHead?: string): boolean;
   /* The run's name ("" if unknown). */
   titleOf(jobId: number): string;
}

export interface ChangesPanelController extends ChangesSink {
   /* Open a run's changes; `opener` gets the focus back when the panel closes. */
   show(jobId: number, opener?: HTMLElement | null): void;
   destroy(): void;
}

const POS_KEY = "dawn.hero.changesPos";
const SIZE_KEY = "dawn.hero.changesSize";
const SHORT_HEAD = 12;
const PR_HTTPS = /^https:\/\//;

const el = (tag: string, cls: string, text?: string): HTMLElement => {
   const e = document.createElement(tag);
   e.className = cls;
   if (text !== undefined) e.textContent = text;
   return e;
};
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/* What DAWN's facts about the run say, in one line (as DAWN's own viewer words it). */
export function stateLine(js: CodingJobState): string {
   if (js.closed) return "Closed";
   if (js.status === "running" || js.status === "queued")
      return `${js.status === "running" ? "Running" : "Queued"}: publish or close when it stops`;
   if (js.status !== "done")
      return js.status ? js.status[0].toUpperCase() + js.status.slice(1) : "";
   const n = js.unpublished;
   if (js.published && n > 0) return `${plural(n, "new commit")} since publishing`;
   if (js.published) return "Published";
   if (n > 0) return "Not published";
   return n < 0 ? "Couldn't tell what is unpublished" : "Nothing to publish";
}

export function mountChangesPanel(
   root: HTMLElement,
   opts: ChangesPanelOptions
): ChangesPanelController {
   const panel = el("section", "changes");
   panel.id = "changes";
   panel.setAttribute("aria-label", "Changes");
   panel.hidden = true;
   panel.tabIndex = -1; // holds the keyboard when the control that had it is redrawn away
   addCorners(panel);
   const head = el("div", "changes-head");
   const titleEl = el("span", "changes-title", "Changes");
   const subEl = el("span", "changes-sub");
   const tools = el("div", "changes-head-tools");
   const closeBtn = el("button", "changes-close", "✕") as HTMLButtonElement;
   closeBtn.type = "button";
   closeBtn.setAttribute("aria-label", "Close changes");
   tools.appendChild(closeBtn);
   head.append(titleEl, subEl, tools);
   const nav = el("div", "changes-nav");
   const pane = el("div", "changes-pane");
   const body = el("div", "changes-body");
   body.append(nav, pane);
   const sheet = el("div", "changes-sheet");
   sheet.hidden = true;
   const foot = el("div", "changes-foot");
   const live = el("div", "changes-live");
   live.setAttribute("role", "status");
   live.setAttribute("aria-live", "polite");
   panel.append(head, body, sheet, foot, live);
   root.appendChild(panel);

   let movable: MovableHandle | null = null;
   const resizable = makeResizable(panel, {
      storageKey: SIZE_KEY,
      minWidth: 520,
      minHeight: 360,
      defaultWidth: 860,
      defaultHeight: 560,
      maxWidth: () => movable?.maxWidth() ?? Infinity,
      isLocked: () => movable?.isLocked() ?? false,
      onCommit: (edges) => movable?.commitResize(edges)
   });
   movable = makeMovableHandle(panel, {
      storageKey: POS_KEY,
      handle: ".changes-head",
      ignore: ".changes-head-tools, .rs-grip",
      lockSlot: (btn) => tools.prepend(btn)
   });

   /* --- state ------------------------------------------------------------- */
   let job = 0;
   let opener: HTMLElement | null = null;
   let scope = "all"; // what the list shows
   let listed: CodingChanges | null = null; // the last listing
   let listNote = ""; // a note over the list (an error, the work moving)
   let current: ChangedFile | null = null; // the file shown
   let view: "diff" | "new" = "diff";
   let fileWait: ViewWant | null = null; // the file asked for and not yet answered
   let refocus = ""; // a scope picked by keyboard: its button gets the keyboard back once listed
   const cache = new Map<string, CodingFile>(); // scope|path|view -> the gateway's answer

   /* A redraw replaces the control that had the keyboard: it goes to that control's twin, else to
      the panel, so Escape still closes it and a keyboard user keeps their place. */
   const keep = (redraw: () => void): void => {
      const a = document.activeElement as HTMLElement | null;
      const inside = !!a && panel.contains(a);
      const key = inside ? a.dataset.key : undefined;
      redraw();
      if (!inside || panel.contains(document.activeElement)) return;
      const twin = key ? panel.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) : null;
      (twin ?? panel).focus();
   };
   const setNav = (...nodes: Node[]): void => keep(() => nav.replaceChildren(...nodes));
   const setPane = (...nodes: Node[]): void => keep(() => pane.replaceChildren(...nodes));

   const fileKey = (w: { scope: string; path?: string; view?: string }): string =>
      `${w.scope}|${w.path ?? ""}|${w.view ?? "diff"}`;
   const say = (text: string): void => {
      live.textContent = "";
      window.setTimeout(() => (live.textContent = text), 50);
   };

   const askChanges = (s: string): void => {
      scope = s;
      opts.ask({ what: "changes", scope: s });
   };

   /* --- the list ----------------------------------------------------------- */
   const scopeButton = (name: string, label: string, sub?: string): HTMLElement => {
      const b = el("button", "changes-scope") as HTMLButtonElement;
      b.type = "button";
      b.dataset.key = `s:${name}`;
      b.setAttribute("aria-pressed", String(scope === name));
      if (label) b.append(label);
      if (sub) b.appendChild(el("span", "changes-dim", sub));
      b.addEventListener("click", () => {
         if (scope === name) return;
         if (document.activeElement === b) refocus = b.dataset.key ?? "";
         listNote = "";
         cache.clear();
         current = null;
         fileWait = null;
         setNav(el("div", "changes-note", "Loading…"));
         setPane(el("div", "changes-note", "Choose a file to see what changed."));
         askChanges(name);
      });
      return b;
   };

   const fileButton = (f: ChangedFile, base: string): HTMLElement => {
      const b = el("button", "changes-file") as HTMLButtonElement;
      b.type = "button";
      b.dataset.key = `f:${f.path}`;
      b.setAttribute("aria-pressed", String(current?.path === f.path));
      const arrow = f.path.indexOf(" -> ");
      const to = arrow >= 0 ? f.path.slice(arrow + 4) : f.path;
      const slash = to.lastIndexOf("/");
      const line = el("span", "changes-file-line");
      line.appendChild(shown("changes-file-name", slash >= 0 ? to.slice(slash + 1) : to));
      if (f.toCheck) {
         const badge = el("span", "changes-check", "check");
         badge.title = `Look at this before you publish${f.why ? `: ${f.why}` : ""}`;
         line.appendChild(badge);
      }
      line.appendChild(
         f.added === null
            ? el("span", "changes-dim", "binary")
            : el("span", "changes-counts", `+${f.added} −${f.removed ?? 0}`)
      );
      b.appendChild(line);
      if (slash >= 0) b.appendChild(shown("changes-dim changes-file-dir", to.slice(0, slash)));
      if (arrow >= 0) {
         const from = el("span", "changes-dim", "renamed from ");
         from.appendChild(shown("", f.path.slice(0, arrow)));
         b.appendChild(from);
      }
      if (f.includesMain) b.appendChild(el("span", "changes-dim", `includes ${base}'s changes`));
      if (f.toCheck && f.why) b.appendChild(el("span", "changes-why", `Check: ${f.why}`));
      b.addEventListener("click", () => openFile(f));
      return b;
   };

   const drawList = (): void => {
      const c = listed;
      if (!c) return;
      const items: HTMLElement[] = [];
      if (listNote) items.push(el("div", "changes-note", listNote));
      if (c.jobState.closed) {
         items.push(el("div", "changes-note", "Closed: its clone and branch are gone."));
         setNav(...items);
         return;
      }
      if (!c.files.length && !c.commits.length && scope === "all") {
         items.push(
            el(
               "div",
               "changes-note",
               "No committed changes yet; work is collected when a run stops."
            )
         );
         setNav(...items);
         return;
      }
      /* What to show: everything, since the last push, or one commit. */
      const show = el("div", "changes-section");
      show.appendChild(el("div", "changes-label", "Show"));
      show.appendChild(scopeButton("all", "All changes"));
      if (c.sincePushAvailable) show.appendChild(scopeButton("since_push", "Since last push"));
      if (c.commits.length) {
         show.appendChild(el("div", "changes-label", plural(c.commits.length, "commit")));
         for (const k of c.commits) {
            const b = scopeButton(
               k.hash,
               "",
               [
                  k.merge ? `merge of ${c.baseName}` : "",
                  scope === "since_push" && c.scopeCommits.includes(k.hash) ? "in this view" : ""
               ]
                  .filter(Boolean)
                  .join(", ")
            );
            b.prepend(
               el("span", "changes-hash", k.hash.slice(0, 8)),
               shown("changes-subject", k.subject)
            );
            show.appendChild(b);
         }
      }
      items.push(show);
      /* The files. */
      const files = el("div", "changes-section");
      const total = Math.max(c.filesTotal, c.files.length);
      files.appendChild(
         el(
            "div",
            "changes-label",
            `Files (${total})${scope === "since_push" ? " · since last push" : scope !== "all" ? ` · commit ${scope.slice(0, 8)}` : ""}`
         )
      );
      if (c.scopeMerge)
         files.appendChild(
            el(
               "div",
               "changes-note",
               c.mergeRecorded
                  ? `A merge: only files with conflicts are shown; the rest came from ${c.baseName}.`
                  : `A merge: only files the merge changed beyond both sides are shown.`
            )
         );
      if (!c.files.length) files.appendChild(el("div", "changes-note", "No files in this view."));
      for (const f of c.files) files.appendChild(fileButton(f, c.baseName));
      if (total > c.files.length)
         files.appendChild(
            el("div", "changes-note", `${total - c.files.length} more files not listed.`)
         );
      items.push(files);
      setNav(...items);
      /* The scope picked by keyboard, listed now: the keyboard goes back to it. */
      const back = refocus
         ? nav.querySelector<HTMLElement>(`[data-key="${CSS.escape(refocus)}"]`)
         : null;
      refocus = "";
      if (back && document.activeElement === panel) back.focus();
   };

   const drawFoot = (): void => keep(drawFootNow);
   const drawFootNow = (): void => {
      const js = listed?.jobState;
      foot.replaceChildren();
      if (!js) return;
      foot.appendChild(el("span", "changes-state", stateLine(js)));
      if (js.published && js.prUrl && PR_HTTPS.test(js.prUrl)) {
         const a = el("a", "changes-pr") as HTMLAnchorElement;
         a.href = js.prUrl;
         a.target = "_blank";
         a.rel = "noopener noreferrer";
         const n = /\/pull\/(\d+)/.exec(js.prUrl)?.[1];
         a.textContent = n ? `PR #${n} ↗` : "Pull request ↗";
         foot.appendChild(a);
      }
      const acts = actions.buttons(js);
      if (acts.length) {
         const box = el("div", "changes-foot-actions");
         box.append(...acts);
         foot.appendChild(box);
      }
   };

   const drawHead = (): void => {
      titleEl.textContent = opts.titleOf(job) || `Run #${job}`;
      subEl.replaceChildren();
      if (listed?.head)
         subEl.append(
            `into ${listed.baseName} · `,
            el("span", "changes-hash", listed.head.slice(0, SHORT_HEAD))
         );
   };

   /* --- the file ----------------------------------------------------------- */
   const openFile = (f: ChangedFile): void => {
      current = f;
      view = "diff";
      drawList();
      showFile();
   };
   const showFile = (): void => {
      if (!current) return;
      const want: ViewWant = { what: "file", scope, path: current.path, view };
      const had = cache.get(fileKey(want));
      if (had) return drawFile(had);
      fileWait = want;
      setPane(fileBar(), el("div", "changes-note", "Loading…"));
      opts.ask(want);
   };
   const fileBar = (): HTMLElement => {
      const bar = el("div", "changes-filebar");
      if (!current) return bar;
      bar.appendChild(shown("changes-path", current.path));
      const toggle = el("div", "changes-toggle");
      for (const [v, label] of [
         ["diff", "Diff"],
         ["new", "New"]
      ] as const) {
         const b = el("button", "changes-view", label) as HTMLButtonElement;
         b.type = "button";
         b.dataset.key = `v:${v}`;
         b.setAttribute("aria-pressed", String(view === v));
         b.addEventListener("click", () => {
            if (view === v) return;
            view = v;
            showFile();
         });
         toggle.appendChild(b);
      }
      bar.appendChild(toggle);
      return bar;
   };
   const drawFile = (f: CodingFile): void => {
      fileWait = null;
      const parts: HTMLElement[] = [fileBar()];
      if (f.tooLarge)
         parts.push(
            el(
               "div",
               "changes-note",
               `Too large to show here (${Math.ceil(f.tooLarge / 1024)} KB).`
            )
         );
      else if (f.binary) parts.push(el("div", "changes-note", "Binary file."));
      else if (f.missing)
         parts.push(el("div", "changes-note", "Not in this version (the job deleted it)."));
      else if (!f.text)
         parts.push(
            el("div", "changes-note", view === "diff" ? "No changes to this file." : "Empty file.")
         );
      else {
         const r = renderText(f.text, view === "diff");
         if (r.hidden)
            parts.push(
               el(
                  "div",
                  "changes-warn",
                  "This file contains hidden or direction-changing characters, shown as <U+…>."
               )
            );
         const code = el("div", "changes-code");
         code.appendChild(r.frag);
         parts.push(code);
      }
      setPane(...parts);
   };

   /* Publishing and closing the run (changes-actions.ts). */
   const actions = makeChangesActions({
      body,
      sheet,
      job: () => job,
      preview: (j) => opts.preview(j),
      publish: (j, args) => opts.publish(j, args),
      close: (j, confirmHead) => opts.closeRun(j, confirmHead),
      redrawFoot: () => drawFoot(),
      /* The control a closed sheet was opened from, else the panel, gets the keyboard back. */
      refocus: (key) =>
         (panel.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`) ?? panel).focus(),
      say,
      closePanel: () => hide()
   });

   /* --- open and close ------------------------------------------------------ */
   const hide = (): void => {
      if (panel.hidden) return;
      panel.hidden = true;
      actions.reset();
      resizable.setEnabled(false);
      opts.close();
      job = 0;
      /* What it showed goes with it (a long diff's rows, the files read): the next open draws anew. */
      cache.clear();
      listed = null;
      current = null;
      fileWait = null;
      nav.replaceChildren();
      pane.replaceChildren();
      /* The button that opened it may have been redrawn meanwhile (the Work panel's tick): its twin. */
      const key = opener?.dataset.key;
      const back = opener?.isConnected
         ? opener
         : key
           ? document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)
           : null;
      opener = null;
      back?.focus();
   };
   closeBtn.addEventListener("click", hide);
   const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      if (actions.escape()) return; // a sheet, or an armed Close, first
      hide();
   };
   panel.addEventListener("keydown", onKey);

   const controller: ChangesPanelController = {
      show: (jobId, from) => {
         job = jobId;
         opener = from ?? null;
         scope = "all";
         listed = null;
         listNote = "";
         current = null;
         fileWait = null;
         cache.clear();
         actions.reset();
         panel.hidden = false;
         resizable.setEnabled(true);
         raiseMovable(panel);
         drawHead();
         foot.replaceChildren();
         setNav(el("div", "changes-note", "Loading…"));
         setPane(el("div", "changes-note", "Choose a file to see what changed."));
         closeBtn.focus();
         opts.open(jobId);
      },
      changesShown: (_want, c) => {
         if (!job) return;
         const moved = !!listed && !!listed.head && c.head !== listed.head;
         const same = !!listed && !moved && c.scope === listed.scope;
         if (c.nothingSincePush && scope === "since_push") {
            listNote = "Everything is pushed; showing all changes.";
            scope = "all";
         } else if (moved) {
            listNote = "The work changed since you opened it.";
            cache.clear();
            say(listNote);
         } else if (!same) listNote = "";
         if (!c.nothingSincePush) scope = c.scope;
         listed = c;
         drawHead();
         drawFoot();
         /* The same work and view: only what can change (the state, "Since last push"); the open
            file stays. */
         if (same) return drawList();
         drawList();
         if (moved && current) showFile();
      },
      fileShown: (want, f) => {
         cache.set(fileKey(want), f);
         if (!current || fileWait === null || fileKey(want) !== fileKey(fileWait)) return;
         drawFile(f);
      },
      viewFailed: (want, message) => {
         if (!job) return;
         if (want.what === "file") {
            if (fileWait && fileKey(want) === fileKey(fileWait)) {
               fileWait = null;
               setPane(fileBar(), el("div", "changes-error", message));
            }
            return;
         }
         if (want.scope !== "all") {
            /* A scope that failed: back to everything, and why. */
            listNote = message;
            askChanges("all");
            return;
         }
         if (listed) {
            listNote = message;
            drawList();
         } else setNav(el("div", "changes-error", message));
      },
      actionResult: (r) => {
         /* Published, shown here or not: what the user wrote for it is done with. */
         if (r.kind === "publish" && r.ok) actions.published(r.job);
         if (!job || r.job !== job) return false;
         actions.result(r);
         return true;
      },
      scope: () => scope,
      loadingFile: () => fileWait,
      destroy: () => {
         panel.removeEventListener("keydown", onKey);
         actions.dispose();
         resizable.dispose();
         movable?.dispose();
         panel.remove();
      }
   };
   return controller;
}
