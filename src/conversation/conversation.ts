/*
 * The conversation surface (brief S4.1). Two faces of one thing:
 *
 *   - FRONT: a scrollable frosted window in the same language as the panels,
 *     readable up close. Each turn is a labelled block (USER / the AI's name) with
 *     a markdown-rendered body, streamed token-by-token.
 *   - RECEDED: when a turn settles and the pointer leaves, the window leans back
 *     from a fixed bottom edge into a trapezoid (real CSS-3D rotateX), its frame
 *     and far edge fading so only dimmed text remains, tipped into the distance.
 *     The lean-DOWN is slow (a recede); the raise back is quick. It never fully
 *     vanishes; move over it and it rises to front to browse.
 *
 * PASSIVE VIEW on the ingest side: ingest pushes stream/thinking + the assistant's
 * display name; the user's submit/focus are reported out. It owns only
 * presentation timing (the front/recede state machine). It never decides replies.
 */

import type { JobEvent } from "../ingest/ingest.ts";
import { trailElement } from "./job-trail.ts";
import type {
   ActivityStatus,
   FailedReason,
   ConversationItem,
   ConversationRef,
   MemoryBatch,
   MemoryMark,
   TurnWait,
   OutDocument,
   OutImage,
   Reasoning,
   ToolCall,
   UploadedDoc
} from "../ingest/ingest.ts";
import type { EmailRef } from "../ingest/email.ts";
import { batchSummary, outsideText } from "../util/memory-text.ts";
import { addCorners } from "../render/corners.ts";
import {
   openDocViewer,
   setDocBodyText,
   setDocBodyMessage,
   textDownload
} from "../render/doc-viewer.ts";
import { renderMarkdown, wireImageGate } from "../render/markdown.ts";
import { addCodeCopy, copyButton, messageCopyText } from "./copy.ts";
import { createThoughts } from "./thoughts.ts";
import {
   hasVisual,
   splitVisualSegments,
   stripVisualsForStreaming,
   createVisualFrame,
   initVisuals,
   VISUAL_PROMPT_GAP_MS
} from "./visual.ts";
import { emojify } from "../util/emoji.ts";
import { compressImage } from "../util/image.ts";
import { attachEmojiPicker } from "./emoji-picker.ts";
import {
   buildDocMarker,
   docTypeLabel,
   formatBytes,
   isSafeImageDataUri,
   parseAttachments,
   type ParsedDoc,
   type ParsedImage
} from "./attachments.ts";

export interface ConversationController {
   /* Reflect the link: offline dims the send control and says so in the placeholder. */
   setLinked(linked: boolean): void;
   setThinking(thinking: boolean): void;
   /* This session's turn is running: the send control reads STOP (Esc does the same). */
   setTurnActive(active: boolean): void;
   /* Seal the reply being streamed where it is, marked stopped. */
   markStopped(): void;
   /* A turn of ours waiting for another turn on the conversation (null: no longer). */
   setTurnWait(wait: TurnWait | null): void;
   setSpeaking(speaking: boolean): void;
   startReply(): void;
   appendDelta(delta: string): void;
   resumeReply(text: string): void;
   endReply(): void;
   /* `standIn`: DAWN's notice for a reply with no words, until the turn's mark replaces it (`ref`:
      the turn's reference, when DAWN gave one). */
   showReply(text: string, messageId?: number, standIn?: boolean, ref?: string): void;
   setMemoryMarks(marks: MemoryMark[]): void;
   showUser(text: string, messageId?: number, email?: EmailRef): void;
   addVisual(markup: string): void;
   noteMessageId(messageId: number): void;
   hasMessage(messageId: number): boolean;
   /* `standIn`: a failed turn's error, until the turn's mark replaces it (`ref` as above). */
   showError(text: string, standIn?: boolean, ref?: string): void;
   /* A question whose turn ended with no reply (DAWN's turn_failed): found by the turn's reference,
      else its saved id; its stand-ins give way to the line under it. Returns the stand-in errors'
      texts it removed. */
   turnFailed(messageId: number, reason: FailedReason, ref?: string): string[];
   jobEvent(event: JobEvent): void;
   setLocked(note: string | null): void;
   setRefs(messageId: number, refs: ConversationRef[]): void;
   markMessage(messageId: number): void;
   setBack(title: string | null): void;
   setDraftAside(conversationId: number): void;
   bringDraftBack(conversationId: number): void;
   toolCall(call: ToolCall): void;
   toolResult(id: string, result: string, error?: boolean): void;
   thoughtStart(): void;
   thoughtDelta(text: string): void;
   thoughtEnd(): void;
   reasoningTokens(tokens: number): void;
   setAssistantName(name: string): void;
   /* `keep`: the ref of our turn still waiting at DAWN (turn_wait): it isn't saved yet, so it
      comes back after the loaded rows, its draft kept. */
   loadHistory(items: ConversationItem[], keep?: string): void;
   clear(): void;
   setStatus(status: ActivityStatus | null): void;
   /* Server-authoritative-persistence (Phase 0) correlation. `linkStream` registers the
      just-finalized streamed bubble under (conv, streamId) so the matching `message_appended`
      (which arrives AFTER endReply, carrying the DB id) can `adoptId` it - stamping the id
      without rendering a duplicate, and redrawing it from `savedText` when the streamed bubble
      is missing part of the saved reply. `renderAppended` renders a `message_appended` we did NOT
      stream (another viewer's turn) as a fresh bubble, deduped on message id. */
   linkStream(convId: number, streamId: number, sessionId?: number): void;
   adoptId(
      convId: number,
      streamId: number,
      messageId: number,
      savedText?: string,
      rowSessionId?: number,
      /* The saved row is a reply the user stopped (stopped_replies_saved): drawn from the row,
         and marked Stopped. */
      stopped?: boolean
   ): boolean;
   /* The reply the user stopped wasn't saved: its Stopped mark says so. */
   stoppedUnsaved(): void;
   renderAppended(item: {
      role: "user" | "assistant";
      text: string;
      messageId: number;
      stopped?: boolean;
      email?: EmailRef;
   }): void;
   confirmTurn(text: string, ref?: string, messageId?: number): void;
   noteRefusal(text: string): void;
   rejectTurn(which: "image" | "newest" | { ref: string }, reupload: boolean): string | null;
   /* `keep`: the ref of a turn still waiting at DAWN (turn_wait), whose draft survives a link loss. */
   releaseTurns(keep?: string): void;
   /* Put an email the user chose ("Discuss") into the composer as a removable chip, and focus the
      input for their question. One at a time: a new one replaces the old. */
   addEmailRef(ref: EmailRef): void;
   destroy(): void;
}

export interface ConversationOptions {
   /* The window's rectangle while it's raised over the page (null while it's empty or leaning
      back), on every change: the reactor keeps what's behind it dim enough to read over. */
   onCover?: (rect: DOMRect | null) => void;
   /* `attachments.images` (base64) + order-matched `imageIds` ride the turn for images; the
      view inlines documents into `text` itself, so those need nothing here. */
   onSubmit?: (
      text: string,
      attachments?: {
         turnRef?: string;
         documents?: OutDocument[];
         images?: OutImage[];
         imageIds?: string[];
         emailRefs?: EmailRef[];
         /* The text came from a rendered visual's prompt, not the person (sent as from_visual). */
         fromVisual?: boolean;
      }
   ) => void;
   /* Stop this session's reply (the STOP control, or Esc in the composer). */
   onCancel?: () => void;
   /* Stop the other turn ours waits for (turn_wait). */
   onStopOther?: () => void;
   /* Whether DAWN refuses confirms in a turn marked from_visual (`visual_prompt_guard`). Absent/false
      -> a visual's prompt is not sent at all (never as an ordinary turn) and onVisualPromptBlocked says why. */
   visualPrompts?: () => boolean;
   onVisualPromptBlocked?: () => void;
   /* Whether a send can go out right now (the link to DAWN is live). Checked BEFORE the composer
      clears or draws anything, so an offline Enter keeps the draft instead of losing it.
      Absent -> always allowed. */
   canSubmit?: () => boolean;
   /* A send was refused by canSubmit (the host says why). */
   onSubmitBlocked?: () => void;
   /* Whether a turn can carry an email reference (DAWN advertises it). Absent/false -> a send
      with an email chip is held (draft kept) and onEmailRefBlocked says why. */
   emailRefsSupported?: () => boolean;
   onEmailRefBlocked?: () => void;
   /* A user turn's email chip was clicked: open that message in the Mail panel. */
   onOpenEmail?: (ref: EmailRef) => void;
   /* A memory mark was clicked: show that batch (in the Memory panel). */
   onOpenMemoryBatch?: (batch: MemoryBatch) => void;
   /* A coding run's "View changes" link was clicked: open its changes. */
   onOpenChanges?: (jobId: number, link: HTMLElement) => void;
   /* A conversation a reply links was picked; and the way back from one. */
   onOpenConversation?: (ref: ConversationRef) => void;
   onBack?: () => void;
   /* A second image message while the first is still unconfirmed: the draft is kept (only one
      image turn is held at a time, so a refusal always names exactly one). */
   onImageTurnBusy?: () => void;
   /* An image with no message, on a DAWN that can't take one (no `image_only_turns`): held. */
   onImageNeedsText?: () => void;
   /* Whether DAWN runs an image-only turn (empty text + image_ids). */
   imageOnlyTurns?: () => boolean;
   /* Whether DAWN echoes a turn reference on the echo and on refusals (turn_refs). */
   turnRefs?: () => boolean;
   /* Whether documents go as the structured `attachments` field (document_attachments + turn_refs). */
   structuredDocs?: () => boolean;
   /* DAWN's per-turn document limits (checked before sending a structured turn). */
   documentLimits?: () => { maxDocuments: number; maxContentBytes: number };
   /* A short user-facing notice (e.g. an image that couldn't be re-attached). */
   notify?: (msg: string) => void;
   onEngage?: (engaged: boolean) => void;
   /* Upload a client-compressed image (ingest -> POST /api/images); returns the server id. */
   uploadImage?: (image: Blob) => Promise<{ id: string; mimeType: string; size: number }>;
   /* Whether the active model can see images (gates the image half of the attach control). */
   isVisionCapable?: () => boolean;
   /* Fetch an attached image's bytes (routed through ingest -> /api/images/<id>). The view
      object-URLs the blob into a thumbnail. Absent -> images render as a failed placeholder. */
   fetchImage?: (id: string) => Promise<{ blob: Blob; contentType: string }>;
   /* Fetch a DAWN vendor script (Chart.js) for a visual to inline (ingest -> /js/vendor/…). */
   fetchVendorScript?: (path: string) => Promise<string>;
   /* Fetch a document's original file for the download affordance on a doc chip that has a
      stored original (ingest -> /api/documents/original/<blobId>). */
   fetchDocument?: (blobId: string) => Promise<{ blob: Blob; contentType: string }>;
   /* Upload a document the user attached in the composer (ingest -> POST /api/documents).
      Resolves with the extracted text + metadata; absent -> the attach control is hidden. */
   uploadDocument?: (file: File) => Promise<UploadedDoc>;
}

interface Msg {
   role: "user" | "assistant";
   el: HTMLElement; // the .convo-msg root (carries data-message-id once known)
   nameEl: HTMLElement; // the name on its role line
   body: HTMLElement;
   text: string;
   id?: number; // server DB message id, once adopted / loaded (dedup key)
   visual?: boolean; // a rendered visual's prompt, not the person's words (kept out of recall)
}

/* How long after the send control turns into STOP a click on it is ignored (it was meant for ENTER). */
const STOP_ARM_MS = 400;
const IDLE_MS = 6000; // pointer off the window + settled -> recede
const LONG_IDLE_MS = 45000; // no activity at all -> recede even if hovered/focused
const HEIGHT_KEY = "dawn.hero.convoHeight"; // persisted window height cap, as a viewport fraction
const PIN_KEY = "dawn.hero.convoPinned"; // persisted "keep upright" lock (suppresses the idle recede)
const MIN_H_FRAC = 0.2; // clamp the resizable height cap to a sane band of the viewport
const MAX_H_FRAC = 0.85;
const HOVER_MARGIN = 64; // px slack around the window that still counts as "over"

export function mountConversation(
   root: HTMLElement,
   opts: ConversationOptions = {}
): ConversationController {
   const mount = root.querySelector<HTMLElement>("#convo")!;
   const form = root.querySelector<HTMLFormElement>("#composer")!;
   const input = root.querySelector<HTMLTextAreaElement>("#composer-input")!;
   const composerRow = root.querySelector<HTMLElement>(".composer-row")!;

   /* Activity chip: what DAWN is doing, parked just above the input bar so it sits
      in the eye path where the reply streams in. Driven by setStatus; hidden when
      idle. A live dot + uppercase label, plus a dim detail (e.g. the tool name). */
   const chip = document.createElement("div");
   chip.className = "status-chip";
   chip.setAttribute("aria-live", "polite");
   const chipDot = document.createElement("span");
   chipDot.className = "status-dot";
   const chipLabel = document.createElement("span");
   chipLabel.className = "status-label";
   const chipDetail = document.createElement("span");
   chipDetail.className = "status-detail";
   chip.append(chipDot, chipLabel, chipDetail);
   composerRow.appendChild(chip);

   const win = document.createElement("div");
   win.className = "convo-window empty";
   addCorners(win);
   const scroll = document.createElement("div");
   scroll.className = "convo-scroll";
   /* Hidden status line: says what a copy button did (copy.ts). Cleared first, so a second
      "Copied" is said again. */
   const live = document.createElement("div");
   live.className = "convo-live";
   live.setAttribute("role", "status");
   live.setAttribute("aria-live", "polite");
   const announce = (text: string): void => {
      live.textContent = "";
      window.setTimeout(() => (live.textContent = text), 50);
   };
   /* The way back from a conversation a link opened (setBack): a bar above the transcript. */
   const backBar = document.createElement("button");
   backBar.type = "button";
   backBar.className = "convo-back";
   backBar.hidden = true;
   backBar.addEventListener("click", () => opts.onBack?.());
   win.append(backBar, scroll, live);
   mount.appendChild(win);

   /* Report the raised window's rectangle. It moves when it resizes, changes state, finishes a
      transition, or the composer below it grows (a wrapped line, attachment chips). */
   const syncCover = (): void => {
      const raised = !win.classList.contains("empty") && !win.classList.contains("receded");
      opts.onCover?.(raised ? win.getBoundingClientRect() : null);
   };
   const coverResize = new ResizeObserver(syncCover);
   const coverState = new MutationObserver(syncCover);
   if (opts.onCover) {
      coverResize.observe(win);
      coverResize.observe(form);
      coverState.observe(win, { attributes: true, attributeFilter: ["class", "style"] });
      win.addEventListener("transitionend", syncCover);
      window.addEventListener("resize", syncCover);
   }

   /* Grab-to-resize the window height. The window is anchored to a fixed bottom edge and grows
      UP, so a top-edge handle dragged up makes it taller, down shorter. It adjusts the height
      CAP (max-height) - the transcript stays content-sized under the cap, matching the calm
      default. Persisted as a viewport fraction so it survives a viewport resize; re-applied in vh. */
   const resizeHandle = document.createElement("div");
   resizeHandle.className = "convo-resize";
   resizeHandle.setAttribute("aria-hidden", "true");
   win.insertBefore(resizeHandle, scroll); // sticky top grip: stays visible as the transcript scrolls
   const applyHeightFrac = (frac: number): void => {
      win.style.maxHeight = `${(frac * 100).toFixed(2)}vh`;
   };
   const storedH = Number(localStorage.getItem(HEIGHT_KEY));
   if (storedH >= MIN_H_FRAC && storedH <= MAX_H_FRAC) applyHeightFrac(storedH);
   resizeHandle.addEventListener("pointerdown", (e: PointerEvent) => {
      if (win.classList.contains("resizing")) return; // a drag is already active: ignore a 2nd pointer
      e.preventDefault();
      const startY = e.clientY;
      const startH = parseFloat(getComputedStyle(win).maxHeight) || win.offsetHeight; // the cap in px
      resizeHandle.setPointerCapture(e.pointerId);
      win.classList.add("resizing");
      const onMove = (ev: PointerEvent): void => {
         const minPx = MIN_H_FRAC * window.innerHeight;
         const maxPx = MAX_H_FRAC * window.innerHeight;
         const h = Math.max(minPx, Math.min(maxPx, startH + (startY - ev.clientY))); // up = taller
         win.style.maxHeight = `${Math.round(h)}px`; // scroll anchoring holds position; don't force to end
      };
      const onUp = (): void => {
         resizeHandle.removeEventListener("pointermove", onMove);
         resizeHandle.removeEventListener("pointerup", onUp);
         resizeHandle.removeEventListener("pointercancel", onUp);
         win.classList.remove("resizing");
         /* Persist the CAP the user dragged to (from max-height), not the content-sized rendered
            height, as a viewport fraction so it scales; re-apply in vh. */
         const capPx = parseFloat(getComputedStyle(win).maxHeight) || win.offsetHeight;
         const frac = Math.max(MIN_H_FRAC, Math.min(MAX_H_FRAC, capPx / window.innerHeight));
         localStorage.setItem(HEIGHT_KEY, frac.toFixed(4));
         applyHeightFrac(frac);
      };
      resizeHandle.addEventListener("pointermove", onMove);
      resizeHandle.addEventListener("pointerup", onUp);
      resizeHandle.addEventListener("pointercancel", onUp); // a cancelled (touch/pen) drag must still clean up
   });

   /* Pin: lock the window upright so it never leans back while you are actively working.
      A persistent, user-controlled member of the same suppression set as thinking/speaking
      (see armIdle). Sticky-positioned (like the resize grip) so it stays reachable at the
      top-right as the transcript scrolls, rather than scrolling away like an absolute child. */
   const SVG_NS = "http://www.w3.org/2000/svg";
   const pinBtn = document.createElement("button");
   pinBtn.type = "button";
   pinBtn.className = "convo-pin";
   pinBtn.setAttribute("aria-label", "Keep conversation up");
   pinBtn.title = "Keep conversation up";
   const pinSvg = document.createElementNS(SVG_NS, "svg");
   pinSvg.setAttribute("viewBox", "0 0 24 24");
   pinSvg.setAttribute("fill", "currentColor");
   pinSvg.setAttribute("aria-hidden", "true");
   const pinPath = document.createElementNS(SVG_NS, "path");
   pinPath.setAttribute(
      "d",
      "M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"
   );
   pinSvg.appendChild(pinPath);
   pinBtn.appendChild(pinSvg);
   win.insertBefore(pinBtn, resizeHandle);

   let pinned = localStorage.getItem(PIN_KEY) === "1";
   const reflectPin = (): void => {
      pinBtn.classList.toggle("active", pinned);
      pinBtn.setAttribute("aria-pressed", String(pinned));
   };
   reflectPin();
   pinBtn.addEventListener("click", () => {
      pinned = !pinned;
      localStorage.setItem(PIN_KEY, pinned ? "1" : "0");
      reflectPin();
      if (pinned)
         summon(); // raise it now and hold
      else armIdle(); // release: resume the normal idle countdown
   });

   const messages: Msg[] = [];
   let streaming: Msg | null = null;

   /* Server-authoritative-persistence correlation (Phase 0). `renderedIds` is every DB message
      id currently in the transcript - the idempotency key that makes stream / message_appended /
      reload converge without doubling. `adoptMap` holds recently-finalized streamed bubbles by
      (conv:streamId:session), awaiting the message_appended that carries their DB id (it arrives
      AFTER endReply, so this must OUTLIVE the streaming state). Bounded by a small ring. The
      session is the one the bubble streamed on (DAWN's stream ids count per session, so two of
      the user's sessions can both have a stream N); "-" when DAWN didn't name it. */
   const renderedIds = new Set<number>();
   const adoptMap = new Map<string, { msg: Msg; session?: number }>();
   const adoptOrder: string[] = [];
   const ADOPT_MAX = 24;
   let lastFinalized: Msg | null = null; // the bubble endReply just closed, for linkStream
   const adoptKey = (convId: number, streamId: number, session?: number): string =>
      `${convId}:${streamId}:${session ?? "-"}`;
   /* A reply's words, visuals aside, with each run of white space as one space; and how many
      visuals it carries. */
   const proseOf = (t: string): string => stripVisualsForStreaming(t).replace(/\s+/g, " ").trim();
   const visualCount = (t: string): number =>
      splitVisualSegments(t).filter((seg) => seg.kind === "visual").length;
   /* --- Memory marks: what memory learned from this conversation (memory_batches), one quiet
      chip per batch after the message it read up to: the newest message on screen with an id at
      or below its after_message_id (ids grow within a conversation; DAWN's rule). A batch just
      recorded may arrive before its reply has its id, so it waits a moment for it rather than
      landing above the reply; one whose messages aren't on screen isn't drawn. A chip opens the
      batch in the Memory panel. Not a turn, so it stays out of `messages`. */
   let memoryMarks: MemoryMark[] = [];
   let markEls = new Map<number, { batch: MemoryBatch; el: HTMLElement }>();
   const markSince = new Map<number, number>(); // when a live mark first came (ms), for its wait
   let markTimer = 0;
   const MARK_WAIT_MS = 3000;
   const MARK_RETRY_MS = 300;

   const buildMark = (batch: MemoryBatch): HTMLElement => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "convo-memory";
      el.dataset.batchId = String(batch.batchId);
      el.dataset.status = batch.status;
      const label = document.createElement("span");
      label.className = "convo-memory-label";
      label.textContent = "Memory";
      const summary = document.createElement("span");
      summary.className = "convo-memory-summary";
      summary.textContent = batchSummary(batch);
      el.append(label, summary);
      const outside = outsideText(batch);
      const state =
         batch.status === "undone" ? "undone" : batch.status === "partial" ? "partly undone" : "";
      if (outside) {
         const o = document.createElement("span");
         o.className = "convo-memory-outside";
         o.textContent = outside;
         el.append(o);
      }
      const open = opts.onOpenMemoryBatch;
      el.setAttribute(
         "aria-label",
         `Memory: ${batchSummary(batch)}${state ? `, ${state}` : ""}${outside ? `. ${outside}` : ""}${open ? ". Open in the Memory panel" : ""}`
      );
      if (open) {
         el.title = "Open in the Memory panel";
         el.addEventListener("click", () => open(batch));
      } else {
         el.disabled = true;
      }
      return el;
   };

   /* The transcript's messages with ids, sorted by id (then position), and where the last message
      without one is: built once per placement, so each mark's anchor is a lookup, not a scan. */
   const indexRows = (): {
      rows: Array<{ id: number; el: HTMLElement; pos: number }>;
      lastIdless: number;
   } => {
      const rows: Array<{ id: number; el: HTMLElement; pos: number }> = [];
      let lastIdless = -1;
      let pos = 0;
      for (const el of Array.from(scroll.children) as HTMLElement[]) {
         if (el.classList.contains("convo-memory")) continue;
         const raw = el.getAttribute("data-message-id");
         if (raw !== null) {
            const id = Number(raw);
            if (Number.isFinite(id)) rows.push({ id, el, pos });
         } else if (el.classList.contains("convo-msg")) {
            lastIdless = pos;
         }
         pos++;
      }
      rows.sort((a, b) => a.id - b.id || a.pos - b.pos);
      return { rows, lastIdless };
   };

   /* The newest message on screen at or below `after` (the later one of equal ids), and whether a
      message after it has no id yet (a reply not adopted). */
   const markAnchor = (
      index: ReturnType<typeof indexRows>,
      after: number
   ): { anchor: HTMLElement | null; unadopted: boolean } => {
      let lo = 0;
      let hi = index.rows.length - 1;
      let found = -1;
      while (lo <= hi) {
         const mid = (lo + hi) >> 1;
         if (index.rows[mid].id <= after) {
            found = mid;
            lo = mid + 1;
         } else {
            hi = mid - 1;
         }
      }
      if (found < 0) return { anchor: null, unadopted: false };
      const row = index.rows[found];
      return { anchor: row.el, unadopted: index.lastIdless > row.pos };
   };

   const placeMarks = (): void => {
      window.clearTimeout(markTimer);
      markTimer = 0;
      const focused = [...markEls.entries()].find(([, m]) => m.el === document.activeElement)?.[0];
      const index = indexRows();
      const placed = new Map<number, { batch: MemoryBatch; el: HTMLElement }>();
      const now = Date.now();
      let waiting = false;
      for (const { batch, live } of memoryMarks) {
         if (!(batch.afterMessageId > 0)) continue; // DAWN placed it in the list only
         const { anchor, unadopted } = markAnchor(index, batch.afterMessageId);
         if (live) {
            const since = markSince.get(batch.batchId) ?? now;
            markSince.set(batch.batchId, since);
            if ((!anchor || unadopted) && now - since < MARK_WAIT_MS) {
               waiting = true;
               continue;
            }
         }
         /* No message of its own on screen: not drawn, unless nothing on screen has an id yet (a
            fresh chat whose replies aren't adopted), where the end is where it happened. */
         if (!anchor && (!live || index.rows.length > 0)) continue;
         /* The same batch keeps its element; a changed one is drawn anew. */
         const had = markEls.get(batch.batchId);
         const mark = had && had.batch === batch ? had : { batch, el: buildMark(batch) };
         if (had && had.el !== mark.el) had.el.remove();
         if (anchor) {
            /* After its message, and after the marks of earlier batches placed there. */
            let at: Element = anchor;
            while (
               at.nextElementSibling?.classList.contains("convo-memory") &&
               placed.has(Number((at.nextElementSibling as HTMLElement).dataset.batchId))
            ) {
               at = at.nextElementSibling;
            }
            if (at.nextElementSibling !== mark.el) at.after(mark.el);
         } else if (scroll.lastElementChild !== mark.el) {
            scroll.appendChild(mark.el); // waited long enough with nothing to follow: the end
         }
         placed.set(batch.batchId, mark);
      }
      for (const [id, m] of markEls) if (placed.get(id)?.el !== m.el) m.el.remove();
      markEls = placed;
      if (focused !== undefined) {
         const el = markEls.get(focused)?.el;
         if (el && document.activeElement !== el) el.focus();
      }
      if (waiting) markTimer = window.setTimeout(placeMarks, MARK_RETRY_MS);
   };

   /* Soon (a burst of ids stamped together places once), ahead of any waiting retry. */
   const scheduleMarks = (): void => {
      window.clearTimeout(markTimer);
      markTimer = window.setTimeout(placeMarks, 0);
   };

   const setMemoryMarks = (marks: MemoryMark[]): void => {
      memoryMarks = marks;
      const ids = new Set(marks.map((m) => m.batch.batchId));
      for (const id of [...markSince.keys()]) if (!ids.has(id)) markSince.delete(id);
      placeMarks();
   };

   /* The transcript is being replaced: its marks go with it (the ingest sends the next set). */
   const dropMarks = (): void => {
      window.clearTimeout(markTimer);
      markTimer = 0;
      memoryMarks = [];
      markEls = new Map();
      markSince.clear();
   };

   /* Stamp a DB id onto a bubble (dedup set + DOM attribute). Ignores non-positive ids. */
   const stampId = (msg: Msg, id: number): void => {
      if (!(id > 0) || msg.id === id) return;
      msg.id = id;
      msg.el.setAttribute("data-message-id", String(id));
      renderedIds.add(id);
      if (memoryMarks.length > 0) scheduleMarks(); // a mark may have been waiting for this id
   };
   /* Drop all correlation state when the transcript is replaced (load / clear). */
   const resetCorrelation = (): void => {
      dropMarks(); // the marks belong to the transcript being replaced
      renderedIds.clear();
      adoptMap.clear();
      adoptOrder.length = 0;
      lastFinalized = null;
   };
   let assistantName = "DAWN"; // replaced by the configured ai_name once known
   let active = false;
   let thinking = false;
   let speaking = false; // DAWN is speaking (TTS); suppress recede across sentence gaps
   let focused = false;
   let hovering = false;
   let shortTimer = 0;
   let longTimer = 0;
   let raf = 0;
   /* Composer recall: ArrowUp/ArrowDown cycle THIS conversation's user turns,
      read from the in-memory messages[] (the client-side source of truth - no
      DOM scraping, so transcript virtualization can't hide older turns). Loading
      or switching conversations rebuilds messages[], so recall always matches
      what is on screen. recallIndex === null means "not navigating" (the composer
      holds the user's live draft); recallSnapshot is the user-turn list captured
      at the START of a navigation session and held stable while cycling. */
   let recallSnapshot: string[] = [];
   let recallIndex: number | null = null;
   /* Attachment plumbing: object URLs minted for fetched images (revoked on clear /
      loadHistory / destroy so a long session doesn't leak them), plus the one open
      image-lightbox / doc-viewer overlay. */
   const objectUrls: string[] = [];
   let overlay: HTMLElement | null = null;
   let overlayKey: ((e: KeyboardEvent) => void) | null = null;

   /* Instant by default (token streaming pins to the bottom every frame; smooth there
      would lag). Pass smooth for the discrete settles - raising from receded, a finished
      reply - where the overflow/scrollbar change would otherwise snap the scroll (the
      hidden->auto restore re-wraps the text a few px taller, so the bottom jumps). */
   const scrollToEnd = (smooth = false): void => {
      win.scrollTo({ top: win.scrollHeight, behavior: smooth ? "smooth" : "auto" });
   };

   /* --- attachments (inline images + document chips) ----------------------- */

   /* `keep`: bubbles that stay on screen (a message still waiting, put back after a reload),
      whose images keep their URLs. */
   const revokeObjectUrls = (keep: HTMLElement[] = []): void => {
      const kept = new Set(
         keep.flatMap((el) => [...el.querySelectorAll("img")].map((img) => img.src))
      );
      for (const u of objectUrls) if (!kept.has(u)) URL.revokeObjectURL(u);
      const left = objectUrls.filter((u) => kept.has(u));
      objectUrls.length = 0;
      objectUrls.push(...left);
   };
   const closeOverlay = (): void => {
      if (!overlay) return;
      overlay.remove();
      overlay = null;
      if (overlayKey) document.removeEventListener("keydown", overlayKey);
      overlayKey = null;
   };
   /* A centered modal over a dimmed dashboard (image lightbox / doc-text viewer). Backdrop
      click or Escape closes; only one open at a time. */
   const openOverlay = (content: HTMLElement, label: string): void => {
      closeOverlay();
      const ov = document.createElement("div");
      ov.className = "convo-overlay";
      ov.setAttribute("role", "dialog");
      ov.setAttribute("aria-modal", "true");
      ov.setAttribute("aria-label", label);
      ov.appendChild(content);
      ov.addEventListener("click", (e) => {
         if (e.target === ov) closeOverlay(); // backdrop only, not the content
      });
      overlayKey = (e: KeyboardEvent): void => {
         if (e.key === "Escape") {
            e.preventDefault();
            closeOverlay();
         }
      };
      document.addEventListener("keydown", overlayKey);
      document.body.appendChild(ov);
      overlay = ov;
   };
   const openImageLightbox = (src: string): void => {
      const big = document.createElement("img");
      big.className = "convo-lightbox-img";
      big.src = src; // a blob:/data: URL we already produced + validated
      big.alt = "Attached image";
      openOverlay(big, "Image");
   };
   /* Open a document chip in the shared reader: preview the inline extracted text (markdown
      for .md/.markdown, plain otherwise) with a Download button when a stored original exists.
      Same viewer the Library uses. */
   const isMarkdownDoc = (name: string): boolean => /\.(md|markdown)$/i.test(name);
   const openDocChip = (d: ParsedDoc): void => {
      closeOverlay(); // dismiss an image lightbox if one is somehow up
      /* A stored original downloads the exact file; otherwise offer the inline extracted
         text as a file so the chip is always downloadable. */
      const download =
         d.blobId && opts.fetchDocument
            ? { filename: d.filename || "document", fetch: () => opts.fetchDocument!(d.blobId!) }
            : d.content && d.content.trim()
              ? textDownload(
                   d.filename || "document",
                   d.content,
                   isMarkdownDoc(d.filename) ? "text/markdown" : "text/plain"
                )
              : undefined;
      const subtitle = [docTypeLabel(d.filename), formatBytes(d.size)].filter(Boolean).join(" · ");
      openDocViewer({
         title: d.filename || "Document",
         subtitle,
         download,
         populate: (body) => {
            if (d.content && d.content.trim())
               setDocBodyText(body, d.content, isMarkdownDoc(d.filename));
            else setDocBodyMessage(body, "No extracted text for this document.");
         }
      });
   };

   const buildImage = (im: ParsedImage): HTMLElement => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "convo-image";
      btn.setAttribute("aria-label", "Open image");
      const img = document.createElement("img");
      img.className = "convo-image-thumb";
      img.alt = "Attached image";
      img.loading = "lazy";
      btn.appendChild(img);
      btn.addEventListener("click", () => {
         if (img.src) openImageLightbox(img.src);
      });
      if (im.isDataUri) {
         /* Legacy inline data URI: only a validated raster type reaches the src. */
         if (isSafeImageDataUri(im.ref)) img.src = im.ref;
         else btn.classList.add("failed");
      } else if (opts.fetchImage) {
         opts
            .fetchImage(im.ref)
            .then(({ blob }) => {
               const url = URL.createObjectURL(blob); // our own blob: URL -> safe src
               objectUrls.push(url);
               img.src = url;
            })
            .catch(() => btn.classList.add("failed"));
      } else {
         btn.classList.add("failed");
      }
      return btn;
   };

   const buildDocChip = (d: ParsedDoc): HTMLElement => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "convo-doc-chip";
      const badge = document.createElement("span");
      badge.className = "convo-doc-type";
      badge.textContent = docTypeLabel(d.filename);
      const name = document.createElement("span");
      name.className = "convo-doc-name";
      name.textContent = d.filename || "document"; // DAWN text -> textContent
      chip.append(badge, name);
      const size = formatBytes(d.size);
      if (size) {
         const s = document.createElement("span");
         s.className = "convo-doc-size";
         s.textContent = size;
         chip.append(s);
      }
      /* Click opens the shared reader: a text preview plus a Download button when a stored
         original exists. */
      chip.title = "Open document";
      chip.addEventListener("click", () => openDocChip(d));
      return chip;
   };

   const renderAttachments = (images: ParsedImage[], docs: ParsedDoc[]): HTMLElement | null => {
      if (images.length === 0 && docs.length === 0) return null;
      const wrap = document.createElement("div");
      wrap.className = "convo-attach";
      if (images.length) {
         const row = document.createElement("div");
         row.className = "convo-images";
         for (const im of images) row.appendChild(buildImage(im));
         wrap.appendChild(row);
      }
      for (const d of docs) wrap.appendChild(buildDocChip(d));
      return wrap;
   };

   /* Render an assistant body: plain markdown, or - when the reply carries model-generated
      <dawn-visual> blocks - alternating markdown text segments and sandboxed visual frames. */
   const renderAssistantBody = (body: HTMLElement, text: string): void => {
      if (!hasVisual(text)) {
         body.innerHTML = renderMarkdown(text, { highlight: true });
         addCodeCopy(body, announce);
         return;
      }
      body.replaceChildren();
      for (const seg of splitVisualSegments(text)) {
         if (seg.kind === "text") {
            if (!seg.content.trim()) continue;
            const d = document.createElement("div");
            d.className = "convo-seg";
            d.innerHTML = renderMarkdown(seg.content, { highlight: true });
            body.appendChild(d);
         } else {
            body.appendChild(createVisualFrame(seg.visual, opts.fetchVendorScript));
         }
      }
      addCodeCopy(body, announce);
   };

   /* An assistant bubble's body from its parsed text: the prose and visuals, then the images and
      document chips below them. Returns the text the bubble now shows. */
   const fillAssistantBody = (
      body: HTMLElement,
      parsed: ReturnType<typeof parseAttachments>
   ): string => {
      renderAssistantBody(body, parsed.text);
      const attach = renderAttachments(parsed.images, parsed.docs);
      if (attach) body.appendChild(attach);
      return parsed.text;
   };

   /* The email a user turn asked about, under its words: sender + subject (display strings, bound as
      text). A click opens it in the Mail panel (opts.onOpenEmail); a message since moved shows there
      as "moved or deleted". */
   const emailChip = (ref: EmailRef): HTMLElement => {
      const c = document.createElement("button");
      c.type = "button";
      c.className = "convo-doc-chip convo-email-chip";
      const badge = document.createElement("span");
      badge.className = "convo-doc-type";
      badge.textContent = "MAIL";
      const name = document.createElement("span");
      name.className = "convo-doc-name";
      name.textContent = `${ref.sender || "Email"}: ${ref.subject || "(no subject)"}`;
      c.title = opts.onOpenEmail ? `Open in Mail · ${name.textContent}` : name.textContent;
      c.append(badge, name);
      if (opts.onOpenEmail) {
         const open = opts.onOpenEmail;
         c.addEventListener("click", () => open(ref));
      } else {
         c.disabled = true;
      }
      return c;
   };

   /* The bubble of our turn waiting for another (turn_wait): the other turn's messages go above
      it, as they come before it in the conversation. */
   let waitAnchor: Msg | null = null;
   const appendMsg = (
      role: "user" | "assistant",
      rawText: string,
      email?: EmailRef,
      aboveWait = false
   ): Msg => {
      closeToolGroup(); // a text turn ends the current tool run; the next tools open a fresh group
      win.classList.remove("empty");
      const el = document.createElement("div");
      el.className = `convo-msg ${role}`;

      const roleEl = document.createElement("div");
      roleEl.className = "convo-role";
      const nameEl = document.createElement("span");
      nameEl.textContent = role === "user" ? "USER" : assistantName;
      roleEl.appendChild(nameEl);

      /* Split inline attachment markers ([IMAGE:...] / [ATTACHED DOCUMENT:...]) out of the
         text; render the remaining prose, then the thumbnails/chips below it. Markers only
         appear in complete/replayed text (history, showReply/showUser), never mid-stream. */
      const body = document.createElement("div");
      body.className = "convo-body";
      let text: string;
      if (role === "user") {
         const parsed = parseAttachments(rawText, role);
         text = parsed.text;
         /* As markdown, as DAWN's WebUI shows it (sanitized; HTML in it shows as typed). */
         if (text.trim()) {
            const words = document.createElement("div");
            words.className = "convo-user-text";
            words.innerHTML = renderMarkdown(text, { user: true });
            body.appendChild(words);
         }
         const attach = renderAttachments(parsed.images, parsed.docs);
         if (attach) body.appendChild(attach);
         if (email) body.appendChild(emailChip(email));
      } else text = fillAssistantBody(body, parseAttachments(rawText, role));

      el.append(roleEl, body);
      const msg: Msg = { role, el, nameEl, body, text };
      /* A user bubble's words never change, so one without words (an image-only turn, the voice
         placeholder) gets no button; a reply's words may still be on their way. */
      if (role === "assistant" || text.trim())
         roleEl.appendChild(
            copyButton(
               "convo-copy",
               "Copy message",
               () => messageCopyText(role, msg.text, msg === streaming),
               announce
            )
         );
      const at = aboveWait && waitAnchor ? messages.indexOf(waitAnchor) : -1;
      if (at >= 0 && waitAnchor) {
         scroll.insertBefore(el, waitAnchor.el);
         messages.splice(at, 0, msg);
      } else {
         scroll.appendChild(el);
         messages.push(msg);
      }
      scrollToEnd();
      return msg;
   };

   /* A tool-call marker: DAWN ran a tool this turn. Rendered as compact on-theme chips
      (a cog glyph + the tool name) rather than the raw tool_use JSON. Tool names are
      DAWN-supplied data, so bind via textContent. Not a conversational turn, so it
      stays out of `messages` (the recede/hover logic keys on real turns). */
   /* Tool use renders as an ordered run of expandable pills (one per invocation, in call
      order, repeats shown as repeats). A run is one `convo-tools` group; a text turn closes it
      (closeToolGroup on appendMsg) so the next tools open a fresh group. When a run grows past
      TOOL_COLLAPSE_AT the group collapses to a "N tools" summary that expands on click - a
      tool-heavy turn stays calm. Each pill expands to that call's args + result. All strings are
      DAWN-supplied (opaque, redacted) data -> bound via textContent, never innerHTML. */
   const TOOL_COLLAPSE_AT = 4;
   const TOOL_DETAIL_CAP = 4000; // chars per args/result blob: a pathological tool output can't bloat the DOM
   interface ToolPill {
      call: ToolCall;
      el: HTMLElement; // the .convo-tool root, toggled .error on a confirmed failure
      label: HTMLElement;
      detail: HTMLElement;
   }
   interface ToolGroupEl {
      el: HTMLElement;
      summary: HTMLButtonElement;
      list: HTMLElement;
      pills: ToolPill[];
      byId: Map<string, ToolPill>;
   }
   let toolGroup: ToolGroupEl | null = null;
   let lastToolIter: number | undefined; // last tool_step iteration index seen in the open group
   let bulkLoadingTools = false; // set during loadHistory so per-pill scroll/summon doesn't thrash

   const closeToolGroup = (): void => {
      toolGroup = null; // the group stays in the DOM; new tools just start a fresh one
      lastToolIter = undefined;
   };

   /* The model's reasoning (thoughts.ts): a pill before the step's tools or reply. Reasoning that
      comes after the reply's text has started goes above that reply, as a reload draws it; the
      other turn's, while our message waits, above our message. */
   let replyAnchored = false; // the open reply's turn is still running here
   const thoughts = createThoughts({
      place: (el) => {
         win.classList.remove("empty");
         /* The reply still streaming, until its turn is over here: one a provider error or a lost
            link left open never ends, and the next turn's reasoning must not go above it. */
         const open = replyAnchored ? streaming : null;
         const before =
            open?.el ?? (waitAnchor && messages.includes(waitAnchor) ? waitAnchor.el : null);
         if (before) scroll.insertBefore(el, before);
         else scroll.appendChild(el);
      },
      follow: () => scrollToEnd()
   });
   const thoughtStart = (): void => {
      closeToolGroup(); // this step's tools come after its reasoning
      thoughts.start();
      summon();
   };

   const capDetail = (s: string): string =>
      s.length > TOOL_DETAIL_CAP
         ? `${s.slice(0, TOOL_DETAIL_CAP)}\n…(${s.length - TOOL_DETAIL_CAP} more chars)`
         : s;

   /* One labelled, colour-coded section of a pill's detail: the CALL (args, teal) vs the RESULT
      (cool-blue) so the two read distinctly. The value is untrusted -> bound via textContent. */
   const buildToolPart = (kind: "call" | "result", body: string): HTMLElement => {
      const part = document.createElement("div");
      part.className = `convo-tool-part convo-tool-part-${kind}`;
      const label = document.createElement("span");
      label.className = "convo-tool-part-label";
      label.textContent = kind;
      const bodyEl = document.createElement("span");
      bodyEl.className = "convo-tool-part-body";
      bodyEl.textContent = body;
      part.append(label, bodyEl);
      return part;
   };

   const renderToolDetail = (pill: ToolPill): void => {
      const parts: HTMLElement[] = [];
      if (pill.call.args) parts.push(buildToolPart("call", capDetail(pill.call.args)));
      if (pill.call.result !== undefined)
         parts.push(buildToolPart("result", capDetail(pill.call.result)));
      else if (pill.call.args) parts.push(buildToolPart("result", "(running…)"));
      if (parts.length) pill.detail.replaceChildren(...parts);
      else pill.detail.textContent = "(no detail)";
   };

   const updateToolCollapse = (g: ToolGroupEl): void => {
      const collapsed = g.pills.length > TOOL_COLLAPSE_AT;
      g.el.classList.toggle("collapsed", collapsed);
      if (collapsed) g.summary.textContent = `${g.pills.length} tools`;
   };

   /* Reflect a contained failure on the group so a red pill hidden inside a collapsed "N tools"
      summary still surfaces (the summary reds too). */
   const updateGroupError = (g: ToolGroupEl): void => {
      g.el.classList.toggle(
         "has-error",
         g.pills.some((p) => p.call.error === true)
      );
   };

   const applyPillError = (pill: ToolPill): void => {
      pill.el.classList.toggle("error", pill.call.error === true);
   };

   const ensureToolGroup = (): ToolGroupEl => {
      if (toolGroup) return toolGroup;
      win.classList.remove("empty");
      const el = document.createElement("div");
      el.className = "convo-tools";
      const summary = document.createElement("button");
      summary.type = "button";
      summary.className = "convo-tools-summary";
      const list = document.createElement("div");
      list.className = "convo-tools-list";
      el.append(summary, list);
      /* ONE delegated click listener per group (not one per pill + one per summary), so a
         tool-heavy turn on a long-lived transcript can't accumulate a listener per invocation.
         Clicking the summary toggles the collapse; clicking a chip toggles its detail panel. */
      el.addEventListener("click", (e) => {
         const target = e.target as HTMLElement;
         /* Toggle in place - do NOT scrollToEnd: expanding a pill high in the history must not
            yank the view to the bottom. Scroll anchoring keeps the position stable as it grows. */
         if (summary.contains(target)) {
            el.classList.toggle("expanded");
            return;
         }
         const chip = target.closest(".convo-tool-chip");
         const detail = chip?.parentElement?.querySelector<HTMLElement>(".convo-tool-detail");
         if (detail) detail.hidden = !detail.hidden;
      });
      /* While our message waits, the other turn's tools go above it, with its text. */
      if (waitAnchor && messages.includes(waitAnchor)) scroll.insertBefore(el, waitAnchor.el);
      else scroll.appendChild(el);
      toolGroup = { el, summary, list, pills: [], byId: new Map() };
      return toolGroup;
   };

   const toolCall = (call: ToolCall): void => {
      /* Per-iteration seal: a tool-loop iteration boundary starts a fresh group even when the
         iteration emitted no stream_start (a prose-less tool-only iteration), so live grouping
         matches reload's per-message split. Seal on a DIFFERING iter (a per-turn 3->0 reset is a
         boundary too), in addition to the stream_start/appendMsg seal. No iter (older daemon /
         reload) -> this is skipped and the stream-boundary seal governs. */
      if (call.iter !== undefined && toolGroup && call.iter !== lastToolIter) closeToolGroup();
      if (call.iter !== undefined) lastToolIter = call.iter;
      const g = ensureToolGroup();
      /* Idempotent by id: a redelivered frame, or a reloaded pill that already carries its
         result, updates in place instead of duplicating. */
      const existing = call.id ? g.byId.get(call.id) : undefined;
      if (existing) {
         existing.call = { ...existing.call, ...call };
         existing.label.textContent = existing.call.name || "tool";
         renderToolDetail(existing);
         applyPillError(existing);
         updateGroupError(g);
         return;
      }
      const el = document.createElement("div");
      el.className = "convo-tool";
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "convo-tool-chip";
      const icon = document.createElement("span");
      icon.className = "convo-tool-icon";
      icon.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "convo-tool-label";
      label.textContent = call.name || "tool";
      chip.append(icon, label);
      const detail = document.createElement("div");
      detail.className = "convo-tool-detail";
      detail.hidden = true; // the group's delegated listener toggles this on a chip click
      el.append(chip, detail);
      g.list.appendChild(el);
      const pill: ToolPill = { call: { ...call }, el, label, detail };
      renderToolDetail(pill);
      applyPillError(pill); // usually clean at call time; covers a reload pill that carries error
      g.pills.push(pill);
      if (call.id) g.byId.set(call.id, pill);
      updateToolCollapse(g);
      updateGroupError(g);
      if (!bulkLoadingTools) {
         thoughts.settle(); // the step's reasoning is done with
         scrollToEnd();
         summon(); // a live tool firing is activity: raise the window (skipped during a bulk reload)
      }
   };

   const toolResult = (id: string, result: string, error?: boolean): void => {
      if (!toolGroup || !id) return;
      const pill = toolGroup.byId.get(id);
      if (!pill) return; // result before its call, or across a group boundary: skip (reload repairs)
      pill.call.result = result;
      if (error) pill.call.error = true; // red-on-confirmed-failure; success/unknown stays neutral
      renderToolDetail(pill);
      applyPillError(pill);
      updateGroupError(toolGroup);
   };

   /* Streaming markdown: re-render the growing reply at most once per frame so a
      fast token stream does not re-parse per token. */
   const scheduleRender = (): void => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
         raf = 0;
         if (streaming) {
            /* Mid-stream a <dawn-visual> tag is raw XML - strip it and show a placeholder;
               the real frame is built once the reply finalizes (endReply). */
            if (hasVisual(streaming.text)) {
               streaming.body.innerHTML = renderMarkdown(stripVisualsForStreaming(streaming.text));
               const ph = document.createElement("div");
               ph.className = "convo-visual-pending";
               ph.textContent = "Generating visual…";
               streaming.body.appendChild(ph);
            } else {
               streaming.body.innerHTML = renderMarkdown(streaming.text);
            }
            scrollToEnd();
         }
      });
   };

   const summon = (): void => {
      if (!active) {
         active = true;
         win.classList.remove("receded");
         scrollToEnd(true); // ease the scrollbar-restore settle as it raises upright
      }
      armIdle();
   };

   const recede = (): void => {
      if (pinned || !active || messages.length === 0) return; // pinned: never lean back
      active = false;
      win.classList.add("receded"); // leans back slowly, dims, edges fade - persists
   };

   /* Two countdowns: the short one recedes once the pointer is off the window;
      the long one recedes on total inactivity even while hovered or focused
      (reset by any real activity, which flows through summon()). */
   function armIdle(): void {
      window.clearTimeout(shortTimer);
      window.clearTimeout(longTimer);
      if (pinned || thinking || speaking || messages.length === 0) return; // pinned holds it upright
      longTimer = window.setTimeout(recede, LONG_IDLE_MS);
      /* Keyboard focus on a control in the window (a copy button) holds it up like a hover. */
      if (!hovering && !focused && !win.querySelector(":focus-visible"))
         shortTimer = window.setTimeout(recede, IDLE_MS);
   }

   /* --- ingest-facing (passive view) --------------------------------------- */

   /* Offline: dim the send control and say so in the placeholder (the send itself is refused by
      canSubmit, which keeps the draft). */
   const sendHint = form.querySelector<HTMLButtonElement>(".composer-hint");
   const onlinePlaceholder = input.placeholder;
   let linkedNow = true;
   let lockNote: string | null = null; // see setLocked
   const showPlaceholder = (): void => {
      input.placeholder = lockNote ?? (linkedNow ? onlinePlaceholder : "Not connected to DAWN");
   };
   const setLinked = (linked: boolean): void => {
      linkedNow = linked;
      form.classList.toggle("composer-offline", !linked);
      if (sendHint) sendHint.disabled = !linked;
      showPlaceholder();
   };

   /* While this session's turn runs the send control reads STOP (Enter still sends: DAWN queues
      the message behind it). */
   let turnActive = false;
   let stopShownAt = 0;
   const setTurnActive = (on: boolean): void => {
      if (on === turnActive) return;
      /* The turn is over here (it ended, failed, was stopped, or the link went): reasoning it was
         doing is over too, even when DAWN sent no end for it (a provider error mid-thought). */
      if (!on) {
         thoughts.end();
         thoughts.settle();
         replyAnchored = false;
      }
      turnActive = on;
      if (on) stopShownAt = performance.now();
      if (!sendHint) return;
      sendHint.textContent = on ? "STOP" : "ENTER";
      sendHint.setAttribute("aria-label", on ? "Stop the reply" : "Send message");
      sendHint.title = on ? "Stop the reply (Esc)" : "";
      sendHint.classList.toggle("composer-stop", on);
   };
   const stopReply = (): void => {
      if (turnActive) opts.onCancel?.();
   };
   const onHintClick = (e: MouseEvent): void => {
      if (!turnActive) return;
      e.preventDefault(); // not a submit while it reads STOP
      /* A click meant for ENTER as the control turned into STOP under the pointer stops nothing. */
      if (performance.now() - stopShownAt < STOP_ARM_MS) return;
      stopReply();
   };
   /* A reply the user stopped carries a quiet mark under it (outside its body, so a redraw from
      the saved row keeps it). "not saved": DAWN kept none of it, so a reload won't show it. */
   const setStoppedMark = (msg: Msg, mark: "saved" | "unsaved" | null): void => {
      let note = msg.el.querySelector<HTMLElement>(".convo-stopped");
      if (mark === null) {
         note?.remove();
         return;
      }
      if (!note) {
         note = document.createElement("div");
         note.className = "convo-stopped";
         msg.el.appendChild(note);
      }
      note.textContent = mark === "saved" ? "Stopped" : "Stopped · not saved";
   };
   /* The last reply sealed by a Stop, until DAWN says whether it kept it. */
   let lastStopped: Msg | null = null;
   /* Seal the reply where it stopped, marked. DAWN saves what it kept (stopped_replies_saved) and
      sends that row, which redraws it; one that finished as the Stop landed is saved whole and
      its adoption drops the mark; one DAWN kept nothing of is marked not saved. */
   const markStopped = (): void => {
      const msg = streaming;
      endReply();
      /* Stopped before any text came: a reply line of its own, so the stop still shows (and the
         one a late save would adopt onto). */
      const target = msg ?? appendMsg("assistant", "");
      if (!msg) lastFinalized = target;
      setStoppedMark(target, "saved");
      lastStopped = target;
      scrollToEnd(true);
   };
   const stoppedUnsaved = (): void => {
      if (lastStopped && messages.includes(lastStopped)) setStoppedMark(lastStopped, "unsaved");
      lastStopped = null;
   };

   const setThinking = (t: boolean): void => {
      thinking = t;
      win.classList.toggle("thinking", t);
      if (t) summon();
      else armIdle();
   };

   /* Hold the window upright while DAWN speaks. TTS surfaces text in bursts with
      quiet gaps between sentences; without this the idle countdown fires in a gap
      and the window leans back, then the next burst summons it upright again -
      the bounce. Kept in sync with DAWN's speaking state on every state frame, so
      it self-clears when the turn ends (-> armIdle recedes normally). */
   const setSpeaking = (s: boolean): void => {
      speaking = s;
      if (s) summon();
      else armIdle();
   };

   /* A visual DAWN's render_visual tool drew this turn (a `transcript` with role "visual", sent when
      the tool finishes; the saved reply only carries it at the end, which is why it used to appear
      only after a reload). It joins the reply where it happened: appended to the streaming text (the
      stream shows its placeholder and endReply builds the frame), or held for the reply that starts
      next. A turn that never streams gets it from its saved row (message_appended) instead. */
   let pendingVisuals: string[] = [];
   const addVisual = (markup: string): void => {
      if (!hasVisual(markup)) return;
      if (streaming) {
         streaming.text += `\n${markup}\n`;
         scheduleRender();
         summon();
      } else {
         pendingVisuals.push(markup);
      }
   };
   const takePendingVisuals = (): string => {
      const v = pendingVisuals.length ? `${pendingVisuals.join("\n")}\n` : "";
      pendingVisuals = [];
      return v;
   };

   const startReply = (): void => {
      summon();
      streaming = appendMsg("assistant", "");
      streaming.text = takePendingVisuals();
      replyAnchored = true;
      win.classList.remove("thinking");
   };

   const appendDelta = (delta: string): void => {
      if (!streaming) startReply();
      streaming!.text += delta;
      scheduleRender();
      summon();
   };

   const resumeReply = (text: string): void => {
      if (!streaming) startReply();
      streaming!.text = text;
      scheduleRender();
      summon();
   };

   const endReply = (): void => {
      if (raf) {
         cancelAnimationFrame(raf);
         raf = 0;
      }
      if (streaming) renderAssistantBody(streaming.body, streaming.text);
      thoughts.end(); // a stop can come mid-reasoning
      thoughts.settle();
      lastFinalized = streaming; // remember for linkStream (the message_appended lands later)
      streaming = null;
      scrollToEnd(true); // final markdown reflow can change height; ease it, don't snap
      setThinking(false);
   };

   /* Register the bubble endReply just closed under (conv, streamId). The correlating
      message_appended arrives AFTER finalize, so the entry must survive the null of `streaming`.
      Called only on a TERMINAL stream_end (not per tool iteration). */
   const linkStream = (convId: number, streamId: number, sessionId?: number): void => {
      if (!lastFinalized) return;
      const key = adoptKey(convId, streamId, sessionId);
      if (adoptMap.has(key)) {
         /* Same key again (only when the session is unnamed, an older DAWN, or a DAWN restart
            reused a session id and its stream count): keep order and map in sync by dropping the
            stale order entry before re-pushing. */
         const j = adoptOrder.indexOf(key);
         if (j >= 0) adoptOrder.splice(j, 1);
      }
      adoptMap.set(key, { msg: lastFinalized, session: sessionId });
      adoptOrder.push(key);
      while (adoptOrder.length > ADOPT_MAX) {
         const old = adoptOrder.shift();
         if (old !== undefined) adoptMap.delete(old);
      }
      lastFinalized = null;
   };

   /* Origin adopt: a message_appended whose (conv, streamId) matches a bubble we streamed ->
      stamp its DB id onto that existing bubble and DO NOT render a duplicate. Returns true when
      it was ours (the caller then also treats it as the server-persisted confirmation). A row
      naming its session (`rowSessionId`) is ours only when that is the session the bubble
      streamed on; a bubble whose session wasn't named, or a row that names none (an older DAWN),
      matches on (conv, streamId) alone, as DAWN's own WebUI does. */
   const adoptId = (
      convId: number,
      streamId: number,
      messageId: number,
      savedText?: string,
      rowSessionId?: number,
      stopped?: boolean
   ): boolean => {
      let key: string | undefined;
      if (rowSessionId !== undefined) {
         const own = adoptKey(convId, streamId, rowSessionId);
         const unnamed = adoptKey(convId, streamId);
         key = adoptMap.has(own) ? own : adoptMap.has(unnamed) ? unnamed : undefined;
      } else {
         const prefix = `${convId}:${streamId}:`;
         key = [...adoptOrder].reverse().find((k) => k.startsWith(prefix));
      }
      const entry = key === undefined ? undefined : adoptMap.get(key);
      if (!entry || key === undefined) return false;
      const msg = entry.msg;
      adoptMap.delete(key);
      const i = adoptOrder.indexOf(key);
      if (i >= 0) adoptOrder.splice(i, 1);
      stampId(msg, messageId);
      /* A reply the user stopped: the saved row is the truth (what DAWN kept can differ from
         what was drawn by a few characters either way), so it is drawn from it. Saved as a
         stopped reply it keeps its mark; saved whole (the Stop landed as it finished) it isn't a
         stopped reply. */
      if (stopped || msg.el.querySelector(".convo-stopped")) {
         if (lastStopped === msg) lastStopped = null;
         setStoppedMark(msg, stopped ? "saved" : null);
         if (savedText) {
            const parsed = parseAttachments(savedText, "assistant");
            if (hasVisual(parsed.text)) pendingVisuals = []; // the saved reply carries them
            msg.text = fillAssistantBody(msg.body, parsed);
         }
         return true;
      }
      /* The saved reply is the truth, so the bubble is redrawn from it as a reload would draw it
         when the streamed one is missing something: a tab that took the session over mid-reply (a
         reload) streamed only its end, or missed a visual, or the saved row carries images the
         stream never does. Only the words are compared, so a visual drawn mid-reply stays put
         when they match. When the row names the bubble's own session it is proven ours, and any
         difference in the words redraws it; otherwise (the row or the bubble names no session:
         an older DAWN, or a job's or research row) a words-only difference
         counts only when what streamed is the end of the saved words (a takeover), so a reply
         from another session that happens to share this stream id can't overwrite the bubble.
         Only a turn's final bubble is linked, so an earlier tool-loop bubble cut by a takeover
         stays as streamed until the next load. */
      if (!savedText) return true;
      const parsed = parseAttachments(savedText, "assistant");
      const saved = proseOf(parsed.text);
      const shown = proseOf(msg.text);
      const missing =
         parsed.images.length > 0 ||
         parsed.docs.length > 0 ||
         visualCount(parsed.text) > visualCount(msg.text);
      const proven = rowSessionId !== undefined && entry.session === rowSessionId;
      if (saved !== shown ? proven || saved.endsWith(shown) : missing) {
         if (hasVisual(parsed.text)) pendingVisuals = []; // the saved reply carries them
         msg.text = fillAssistantBody(msg.body, parsed);
         scrollToEnd(true);
      }
      return true;
   };

   /* Non-origin render: a message_appended for the active conversation that we did NOT stream
      (another viewer's turn, or a server-side turn with no live stream here). Render a fresh
      bubble, deduped on message id (also guards against a reload + a late echo doubling). */
   const renderAppended = (item: {
      role: "user" | "assistant";
      text: string;
      messageId: number;
      email?: EmailRef;
      stopped?: boolean;
      reasoning?: Reasoning;
   }): void => {
      if (item.messageId > 0 && renderedIds.has(item.messageId)) return; // already in the transcript
      if (item.role === "assistant" && hasVisual(item.text)) pendingVisuals = []; // that saved reply carries them
      if (item.reasoning) thoughts.saved(item.reasoning);
      const msg = appendMsg(item.role, item.text, item.email, true);
      stampId(msg, item.messageId);
      if (item.stopped) setStoppedMark(msg, "saved");
      summon();
   };

   const showReply = (text: string, messageId = 0, standIn = false, ref?: string): void => {
      streaming = null;
      const msg = appendMsg("assistant", takePendingVisuals() + text, undefined, true);
      if (standIn) msg.el.classList.add("convo-stand-in");
      if (standIn && ref) msg.el.dataset.turnRef = ref;
      /* Stamp the DB id so the fanned message_appended for this same row dedups against this
         bubble (DAWN persists the reply; the client only renders it). */
      if (messageId > 0) stampId(msg, messageId);
      setThinking(false);
      summon();
   };

   /* A user turn that did NOT originate from the composer here - i.e. a voice
      transcript DAWN sent back. Typed turns are appended locally on submit and deduped
      upstream, so this only carries spoken input. */
   const showUser = (text: string, messageId = 0, email?: EmailRef): void => {
      pendingVisuals = []; // a new (voice or other-viewer) turn: same rule as a typed one
      const msg = appendMsg("user", text, email, true);
      if (messageId > 0) stampId(msg, messageId); // Phase-0: dedup the user fan-out echo
      summon();
   };

   /* Record a DB id for a bubble we rendered WITHOUT renderAppended (a locally-optimistic typed
      user turn), so the server's user-turn fan-out / transcript echo for it dedups on message id
      instead of appending a second copy. `hasMessage` lets ingest skip a frame already handled by
      the other one (the two arrive in an unspecified order). */
   const noteMessageId = (messageId: number): void => {
      if (messageId > 0) renderedIds.add(messageId);
   };
   const hasMessage = (messageId: number): boolean => messageId > 0 && renderedIds.has(messageId);

   /* A red system error line in the transcript - a failed turn or a server error, shown
      in-context like the old WebUI (its DawnTranscript system 'Error: ...' entry) rather
      than only a fleeting toast. Plain text (untrusted -> textContent), not a real turn, so
      it is not pushed to messages[]. */
   /* A step of the followed job's trail (job-trail.ts), at the end of the conversation. */
   const jobEvent = (ev: JobEvent): void => {
      const node = trailElement(ev);
      if (!node) return;
      win.classList.remove("empty");
      /* A replayed step goes in before the first row saved after it, as DAWN's own page places it,
         and before a later step already drawn (a live one that raced the replay); a live one, and
         one later than everything, at the end. */
      const after = ev.live
         ? null
         : [
              ...scroll.querySelectorAll<HTMLElement>(":scope > [data-at], :scope > .convo-trail")
           ].find((a) =>
              a.dataset.at !== undefined
                 ? Number(a.dataset.at) > ev.createdAt
                 : Number(a.dataset.seq) > ev.seq
           );
      scroll.insertBefore(node, after ?? null);
      scrollToEnd();
   };

   /* A coding run's conversation takes nothing typed or said: the note shows in the composer, and
      its controls rest until another conversation is on screen. */
   /* Inert, not disabled: each control's own state (offline, vision, STOP) is left as it is. */
   const setLocked = (note: string | null): void => {
      lockNote = note;
      form.classList.toggle("composer-locked", note !== null);
      input.disabled = note !== null;
      showPlaceholder();
      for (const b of form.querySelectorAll<HTMLButtonElement>("button")) b.inert = note !== null;
   };

   /* The conversations a reply links (DAWN's conversation_refs): a list under it, one per line, in
      DAWN's order. Each shows the reply's words over where it goes (DAWN's title, and whether at a
      message), so words that misdescribe it show the mismatch. All of it is set as text. */
   const drawRefs = (msg: Msg, refs: ConversationRef[]): void => {
      msg.el.querySelector(":scope > .convo-refs")?.remove();
      if (!refs.length) return;
      const list = document.createElement("ul");
      list.className = "convo-refs";
      list.setAttribute("aria-label", "Conversations this reply links");
      for (const r of refs) {
         const li = document.createElement("li");
         const b = document.createElement("button");
         b.type = "button";
         b.className = "convo-ref";
         const title = r.title || "Untitled conversation";
         const main = document.createElement("bdi");
         main.className = "convo-ref-words";
         main.textContent = r.words || title;
         const where = document.createElement("span");
         where.className = "convo-ref-where";
         if (r.words) {
            const t = document.createElement("bdi");
            t.textContent = title;
            where.append("Chat: ", t, r.msgId ? " · at a message" : "");
         } else where.textContent = r.msgId ? "At a message" : "Whole conversation";
         b.append(main, where);
         b.addEventListener("click", () => opts.onOpenConversation?.(r));
         li.appendChild(b);
         list.appendChild(li);
      }
      msg.el.appendChild(list);
   };
   const setRefs = (messageId: number, refs: ConversationRef[]): void => {
      const msg = messages.find((m) => m.id === messageId && m.role === "assistant");
      if (msg) drawRefs(msg, refs);
   };

   /* A message a link named: scrolled to (the next shown one when it isn't shown) and marked, one
      at a time, until the transcript is redrawn. */
   const markMessage = (messageId: number): void => {
      scroll.querySelector(".convo-marked")?.classList.remove("convo-marked");
      const target = messages
         .filter((m) => m.id !== undefined && m.id >= messageId && m.el.isConnected)
         .sort((a, b) => (a.id ?? 0) - (b.id ?? 0))[0];
      if (!target) return;
      target.el.classList.add("convo-marked");
      summon();
      target.el.scrollIntoView({ block: "center" });
   };

   const setBack = (title: string | null): void => {
      backBar.hidden = title === null;
      if (title === null) return;
      const t = document.createElement("bdi");
      t.textContent = title;
      backBar.replaceChildren("Back to ", t);
   };

   /* The composer's unsent words and attachments, set aside for a conversation a link left and
      brought back when it is shown again with nothing in the composer. Not while an upload is on
      its way (what it brings would land in the other conversation's draft). */
   const asideDrafts = new Map<
      number,
      { text: string; docs: UploadedDoc[]; images: PendingImage[]; email: EmailRef | null }
   >();
   const setDraftAside = (conversationId: number): void => {
      if (uploading > 0) return;
      const text = input.value;
      if (!text.trim() && !pendingDocs.length && !pendingImages.length && !pendingEmail) return;
      /* One already aside for it (not brought back over other words): both are kept. */
      const had = asideDrafts.get(conversationId);
      asideDrafts.set(conversationId, {
         text: had ? [had.text, text].filter((t) => t.trim()).join("\n\n") : text,
         docs: [...(had?.docs ?? []), ...pendingDocs],
         images: [...(had?.images ?? []), ...pendingImages],
         email: pendingEmail ?? had?.email ?? null
      });
      input.value = "";
      pendingDocs = [];
      pendingImages = [];
      pendingEmail = null;
      autoGrow();
      renderPending();
   };
   const bringDraftBack = (conversationId: number): void => {
      const d = asideDrafts.get(conversationId);
      if (!d || uploading > 0) return; // an upload on its way would join these words
      if (input.value.trim() || pendingDocs.length || pendingImages.length || pendingEmail) return;
      asideDrafts.delete(conversationId);
      input.value = d.text;
      pendingDocs = d.docs;
      pendingImages = d.images;
      pendingEmail = d.email;
      autoGrow();
      renderPending();
   };

   /* A question whose turn ended with no reply: a line under its words (above any attachment or
      email chip), in DAWN's words. */
   const FAILED_TEXT: Record<FailedReason, string> = {
      unavailable: "No reply: couldn't reach the model",
      error: "No reply: the request failed",
      no_reply: "ended without answering"
   };
   const markFailed = (msg: Msg, reason: FailedReason): void => {
      if (msg.body.querySelector(".convo-failed")) return;
      const line = document.createElement("div");
      line.className = "convo-failed";
      line.textContent =
         reason === "no_reply"
            ? `No reply: ${assistantName} ${FAILED_TEXT.no_reply}`
            : FAILED_TEXT[reason];
      /* Under the words, above the chips. */
      const words = msg.body.querySelector(":scope > .convo-user-text");
      if (words) words.after(line);
      else msg.body.prepend(line);
   };
   const turnFailed = (messageId: number, reason: FailedReason, ref?: string): string[] => {
      const users = messages.filter((m) => m.role === "user" && m.el.isConnected);
      const msg =
         (ref ? users.filter((m) => m.el.dataset.clientRef === ref).at(-1) : undefined) ??
         users.filter((m) => m.id === messageId).at(-1);
      if (!msg) return [];
      if (messageId > 0) stampId(msg, messageId);
      /* What stood in for the mark gives way: the turn's own, by its reference, wherever it sits (a
         question queued behind it may have landed first); else one untagged in the turn's entries,
         which run to the next question. */
      const ours = ref
         ? [
              ...scroll.querySelectorAll<HTMLElement>(
                 `.convo-stand-in[data-turn-ref="${CSS.escape(ref)}"]`
              )
           ]
         : [];
      for (let el = msg.el.nextElementSibling; el && !el.classList.contains("user");) {
         if (
            el instanceof HTMLElement &&
            el.classList.contains("convo-stand-in") &&
            !el.dataset.turnRef
         )
            ours.push(el);
         el = el.nextElementSibling;
      }
      const gone: string[] = [];
      for (const el of ours) {
         if (el.classList.contains("system"))
            gone.push(el.querySelector(".convo-body")?.textContent ?? "");
         el.remove();
      }
      markFailed(msg, reason);
      return gone.filter(Boolean);
   };

   const showError = (text: string, standIn = false, ref?: string): void => {
      win.classList.remove("empty");
      const el = document.createElement("div");
      el.className = `convo-msg system${standIn ? " convo-stand-in" : ""}`;
      if (standIn && ref) el.dataset.turnRef = ref;
      const roleEl = document.createElement("div");
      roleEl.className = "convo-role";
      roleEl.textContent = "ERROR";
      const body = document.createElement("div");
      body.className = "convo-body";
      body.textContent = text;
      el.append(roleEl, body);
      scroll.appendChild(el);
      setThinking(false);
      scrollToEnd();
      summon();
   };

   const setAssistantName = (name: string): void => {
      if (!name) return;
      assistantName = name;
      for (const m of messages) {
         if (m.role === "assistant") m.nameEl.textContent = name;
      }
   };

   /* Reflect DAWN's current activity in the chip; null clears it (idle). */
   const setStatus = (status: ActivityStatus | null): void => {
      if (!status) {
         chip.classList.remove("on");
         return;
      }
      chipLabel.textContent = status.label.toUpperCase();
      chipDetail.textContent = status.detail ?? "";
      chip.classList.toggle("has-detail", Boolean(status.detail));
      chip.classList.toggle("alert", status.tone === "alert");
      chip.classList.add("on");
   };

   /* Empty the surface (a tool reset the conversation). */
   const clear = (): void => {
      pendingVisuals = []; // a visual belongs to the transcript it arrived in
      if (raf) {
         cancelAnimationFrame(raf);
         raf = 0;
      }
      window.clearTimeout(shortTimer);
      window.clearTimeout(longTimer);
      streaming = null;
      thinking = false;
      active = false;
      closeOverlay();
      revokeObjectUrls();
      scroll.replaceChildren();
      closeToolGroup(); // the group DOM was just wiped; drop the dangling ref
      thoughts.reset();
      messages.length = 0;
      recallIndex = null; // messages[] just changed out from under any in-flight recall
      recallSnapshot = [];
      resetCorrelation();
      win.classList.remove("thinking", "receded");
      win.classList.add("empty");
      chip.classList.remove("on");
      dropEmailRef(); // an email chip belongs to the conversation it was added for
      releaseAllTurns();
      clearWait(); // its line, placeholder and timer went with the transcript
      clearRefusal();
   };

   /* Replace the transcript with a loaded conversation, then show it briefly so
      there is somewhere to start; it recedes on its own after the idle interval. */
   const loadHistory = (items: ConversationItem[], keep?: string): void => {
      pendingVisuals = []; // a visual belongs to the transcript it arrived in
      dropEmailRef(); // switching conversations: never carry an email chip into another one
      releaseAllTurns(keep);
      clearWait(); // its line, placeholder and timer went with the transcript
      clearRefusal();
      if (raf) {
         cancelAnimationFrame(raf);
         raf = 0;
      }
      streaming = null;
      closeOverlay();
      /* The outgoing transcript's image URLs are about to be dropped, but not a kept message's. */
      revokeObjectUrls(held.map((t) => t.msg.el));
      scroll.replaceChildren();
      closeToolGroup(); // the group DOM was just wiped; drop the dangling ref
      thoughts.reset();
      messages.length = 0;
      recallIndex = null; // switching conversations must not let recall walk the old snapshot
      recallSnapshot = [];
      resetCorrelation(); // fresh transcript: drop stale ids + pending adopt entries
      /* A turn can carry text, a run of tool calls, or both (spoke then called tools) - render
         the text first, then its tool pills, preserving transcript order. closeToolGroup() per
         item gives each message's tools their OWN group, matching the live path (which splits
         groups per stream iteration) even when an intermediate tool-only message has no prose.
         Each reloaded pill already carries its result (correlated at load), so it expands without
         a live toolResult. Stamp each row's DB id so a late message_appended can't re-double it.
         bulkLoadingTools suppresses per-pill scroll/summon so a long reload doesn't thrash. */
      bulkLoadingTools = true;
      try {
         for (const it of items) {
            closeToolGroup();
            const before = scroll.lastElementChild;
            if (it.reasoning) thoughts.saved(it.reasoning); // before the row's text and tools
            if (it.text) {
               const msg = appendMsg(it.role, it.text, it.email);
               if (typeof it.id === "number") stampId(msg, it.id);
               if (it.refs?.length) drawRefs(msg, it.refs);
               if (it.stopped) setStoppedMark(msg, "saved");
               if (it.failed) markFailed(msg, it.failed.reason);
            }
            if (it.tools?.length) for (const call of it.tools) toolCall(call);
            /* A wordless ending's thinking: where the reply would have been, after the question. */
            if (it.failed?.reasoning) thoughts.saved(it.failed.reasoning);
            /* When the row was saved, on the first thing drawn for it: a followed job's replayed
               trail goes in before what came after it (jobEvent). */
            const first = before ? before.nextElementSibling : scroll.firstElementChild;
            if (it.at && first instanceof HTMLElement) first.dataset.at = String(it.at);
         }
      } finally {
         bulkLoadingTools = false;
      }
      /* Our message still waiting at DAWN isn't in the saved rows: it goes back at the end. */
      for (const t of held) {
         scroll.appendChild(t.msg.el);
         messages.push(t.msg);
         win.classList.remove("empty");
      }
      if (messages.length > 0) {
         summon();
         scrollToEnd(); // land at the end once, since per-pill scrolls were suppressed above
      }
   };

   /* --- user-facing -------------------------------------------------------- */

   /* --- composer attachments (documents) ----------------------------------- */
   /* Attaching uploads the doc (DAWN extracts its text) and holds it as pending; on send it
      is inlined into the turn text as an [ATTACHED DOCUMENT] marker (which the daemon
      persists and the LLM reads). Gated on opts.uploadDocument - no upload path, no control.
      A hidden file input + a pending-attachment row above the composer are created here. */
   const attachBtn = root.querySelector<HTMLButtonElement>("#composer-attach");
   /* A compressed+uploaded image held pending on the composer: the (base64, id) pair kept
      TOGETHER (the send maps ids straight off this, never a display-only view), plus a local
      preview URL for the thumbnail. */
   interface PendingImage {
      id: string;
      base64: string;
      mimeType: string;
      previewUrl: string;
      blob: Blob; // the compressed upload, kept so a refused turn can re-upload it for a fresh id
   }
   let pendingDocs: UploadedDoc[] = [];
   let pendingImages: PendingImage[] = [];
   let pendingEmail: EmailRef | null = null;
   let uploading = 0; // attachments on their way up
   function dropEmailRef(): void {
      if (!pendingEmail) return;
      pendingEmail = null;
      renderPending();
   }
   let fileInput: HTMLInputElement | null = null;
   let pendingRow: HTMLElement | null = null;
   const revokePreviews = (): void => {
      for (const im of pendingImages) URL.revokeObjectURL(im.previewUrl);
   };
   /* Sent turns held until DAWN accepts each one (its echo) or refuses it (an IMAGE_* or
      TURN_QUEUE_FULL error): a refusal puts the text and attachments back instead of losing them.
      In send order; DAWN runs a session's turns in order, and its echo carries the sent text, so an
      echo confirms the OLDEST held turn with that text. Only one image turn may be held at a time
      (onSubmit enforces it), so an image refusal always names exactly one turn. */
   interface SentTurn {
      ref: string; // this client's turn reference (sent as client_ref when DAWN takes turn_refs)
      sentText: string;
      typed: string;
      docs: UploadedDoc[];
      images: PendingImage[];
      email: EmailRef | null;
      msg: Msg;
      visual?: boolean; // a rendered visual's prompt: never restored into the person's draft
   }
   let held: SentTurn[] = [];

   /* A turn of ours waiting for another on the conversation (turn_wait): a quiet line under its
      bubble says what it waits for, and after a moment offers to stop the other reply (no
      confirm, as in DAWN's WebUI: the other reply stops, nothing is deleted). A voice turn has no
      bubble yet (its words come when it starts), so it gets a placeholder one. */
   let waitLine: HTMLElement | null = null;
   let waitVoice: Msg | null = null;
   let waitTimer = 0;
   let waitKey = "";
   const dropMsg = (m: Msg): void => {
      m.el.remove();
      const i = messages.indexOf(m);
      if (i >= 0) messages.splice(i, 1);
      if (messages.length === 0) win.classList.add("empty");
   };
   const clearWait = (): void => {
      window.clearTimeout(waitTimer);
      waitTimer = 0;
      waitLine?.remove();
      waitLine = null;
      if (waitVoice) dropMsg(waitVoice);
      waitVoice = null;
      waitAnchor = null;
      waitKey = "";
   };
   const setTurnWait = (w: TurnWait | null): void => {
      if (!w) {
         clearWait();
         return;
      }
      const key = `${w.ref ?? ""}`;
      if (waitLine && key === waitKey) {
         /* The same wait: only the stop's progress changes. */
         const btn = waitLine.querySelector<HTMLButtonElement>(".convo-wait-stop");
         if (btn) {
            btn.disabled = w.stopping;
            btn.textContent = w.stopping ? "Stopping the other reply…" : "Stop the other reply";
         }
         return;
      }
      clearWait();
      let anchor: Msg | undefined;
      if (w.ref !== undefined) {
         anchor = held.find((t) => t.ref === w.ref)?.msg;
         if (!anchor) return; // not a turn this view sent (or no longer shown)
      } else {
         waitVoice = appendMsg("user", "");
         waitVoice.body.textContent = "Voice message";
         waitVoice.el.classList.add("convo-voice-pending");
         anchor = waitVoice;
      }
      waitKey = key;
      waitAnchor = anchor;
      const line = document.createElement("div");
      line.className = "convo-wait";
      line.setAttribute("role", "status");
      const text = document.createElement("span");
      text.className = "convo-wait-text";
      text.textContent =
         w.holder === "job"
            ? "Sends when the background job's turn finishes…"
            : "Sends when the reply in progress finishes…";
      line.appendChild(text);
      anchor.el.appendChild(line);
      waitLine = line;
      const offerStop = (): void => {
         if (waitLine !== line) return;
         const btn = document.createElement("button");
         btn.type = "button";
         btn.className = "convo-wait-stop";
         btn.textContent = w.stopping ? "Stopping the other reply…" : "Stop the other reply";
         btn.disabled = w.stopping;
         btn.addEventListener("click", () => opts.onStopOther?.());
         line.appendChild(btn);
      };
      if (w.stopAfterMs <= 0) offerStop();
      else waitTimer = window.setTimeout(offerStop, w.stopAfterMs);
      scrollToEnd(true);
   };

   /* "Message not sent: <why>" above the composer, until the user edits, sends, or dismisses it. */
   let refusalNote: HTMLElement | null = null;
   const clearRefusal = (): void => {
      refusalNote?.remove();
      refusalNote = null;
   };
   const noteRefusal = (text: string): void => {
      clearRefusal();
      const note = document.createElement("div");
      note.className = "composer-note";
      note.setAttribute("role", "alert");
      const msg = document.createElement("span");
      msg.className = "composer-note-text";
      msg.textContent = text; // DAWN's refusal text -> textContent
      const x = document.createElement("button");
      x.type = "button";
      x.className = "composer-note-close";
      x.setAttribute("aria-label", "Dismiss");
      x.textContent = "×";
      x.addEventListener("click", clearRefusal);
      note.append(msg, x);
      composerRow.parentElement?.insertBefore(note, pendingRow ?? composerRow);
      refusalNote = note;
      summon();
   };
   /* Turn refs are unique per page load: a reload resumes the same DAWN session, whose queued turns
      from the previous page may still echo or fail with THEIR refs. */
   const pageTag = (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2))
      .replace(/-/g, "")
      .slice(0, 8);
   let turnSeq = 0;
   const releaseTurn = (t: SentTurn): void => {
      for (const im of t.images) URL.revokeObjectURL(im.previewUrl);
      held = held.filter((x) => x !== t);
   };
   const releaseAllTurns = (keep?: string): void => {
      for (const t of held)
         if (t.ref !== keep) for (const im of t.images) URL.revokeObjectURL(im.previewUrl);
      held = keep === undefined ? [] : held.filter((t) => t.ref === keep);
      pendingVisuals = []; // a link loss or switch: a visual waiting for its reply won't get one now
   };

   const renderPending = (): void => {
      if (!pendingRow) return;
      pendingRow.replaceChildren();
      pendingRow.classList.toggle(
         "shown",
         pendingDocs.length + pendingImages.length > 0 || !!pendingEmail
      );
      if (pendingEmail) {
         const ref = pendingEmail;
         const c = document.createElement("span");
         c.className = "composer-pending-chip composer-pending-email";
         const badge = document.createElement("span");
         badge.className = "convo-doc-type";
         badge.textContent = "MAIL";
         const name = document.createElement("span");
         name.className = "composer-pending-name";
         name.textContent = `${ref.sender}: ${ref.subject || "(no subject)"}`; // email strings -> textContent
         name.title = name.textContent;
         const rm = document.createElement("button");
         rm.type = "button";
         rm.className = "composer-pending-remove";
         rm.setAttribute("aria-label", "Remove email");
         rm.textContent = "×";
         rm.addEventListener("click", () => {
            pendingEmail = null;
            clearRefusal();
            renderPending();
         });
         c.append(badge, name, rm);
         pendingRow.appendChild(c);
      }
      pendingImages.forEach((im, i) => {
         const c = document.createElement("span");
         c.className = "composer-pending-image";
         const thumb = document.createElement("img");
         thumb.className = "composer-pending-thumb";
         thumb.src = im.previewUrl; // our own object URL
         thumb.alt = "Attached image";
         const rm = document.createElement("button");
         rm.type = "button";
         rm.className = "composer-pending-remove";
         rm.setAttribute("aria-label", "Remove image");
         rm.textContent = "×"; // ×
         rm.addEventListener("click", () => {
            URL.revokeObjectURL(im.previewUrl);
            pendingImages.splice(i, 1);
            clearRefusal(); // changing the attachments is editing the draft
            renderPending();
         });
         c.append(thumb, rm);
         pendingRow!.appendChild(c);
      });
      pendingDocs.forEach((d, i) => {
         const c = document.createElement("span");
         c.className = "composer-pending-chip";
         const badge = document.createElement("span");
         badge.className = "convo-doc-type";
         badge.textContent = docTypeLabel(d.filename);
         const name = document.createElement("span");
         name.className = "composer-pending-name";
         name.textContent = d.filename; // upload echo of the user's own file -> textContent
         const rm = document.createElement("button");
         rm.type = "button";
         rm.className = "composer-pending-remove";
         rm.setAttribute("aria-label", `Remove ${d.filename}`);
         rm.textContent = "×"; // ×
         rm.addEventListener("click", () => {
            pendingDocs.splice(i, 1);
            clearRefusal();
            renderPending();
         });
         c.append(badge, name, rm);
         pendingRow!.appendChild(c);
      });
   };

   /* Accepted file types. Documents always; images only when the model can see them (vision
      gate). One source for both the picker's `accept` and the drag-drop filter. */
   const DOC_EXTS = [
      "pdf",
      "txt",
      "md",
      "markdown",
      "doc",
      "docx",
      "csv",
      "json",
      "log",
      "rtf",
      "odt",
      "html",
      "xml"
   ];
   const IMAGE_EXTS = ["jpg", "jpeg", "png", "gif", "webp"];
   const DOC_EXT_SET = new Set(DOC_EXTS);
   const IMAGE_EXT_SET = new Set(IMAGE_EXTS);
   const extOf = (f: File): string => (f.name.split(".").pop() ?? "").toLowerCase();
   const isDoc = (f: File): boolean => DOC_EXT_SET.has(extOf(f));
   const isImage = (f: File): boolean => IMAGE_EXT_SET.has(extOf(f));
   const visionOk = (): boolean => !!opts.uploadImage && (opts.isVisionCapable?.() ?? false);

   const uploadDocs = (files: File[]): Promise<void> => {
      if (!opts.uploadDocument || files.length === 0) return Promise.resolve();
      const up = opts.uploadDocument;
      return Promise.allSettled(files.map((f) => up(f))).then((results) => {
         for (const r of results) if (r.status === "fulfilled") pendingDocs.push(r.value);
      });
   };
   const uploadImages = (files: File[]): Promise<void> => {
      if (!opts.uploadImage || files.length === 0) return Promise.resolve();
      const up = opts.uploadImage;
      /* Compress (bound size + JPEG) -> upload -> hold the (base64, id) pair TOGETHER plus a
         preview URL. The id never comes from a display-only view, so the send can't serialize
         it as null (the failure mode that persists images as [null, null]). */
      return Promise.allSettled(
         files.map(async (f) => {
            const c = await compressImage(f);
            const { id } = await up(c.blob);
            return {
               id,
               base64: c.base64,
               mimeType: c.mimeType,
               previewUrl: URL.createObjectURL(c.blob),
               blob: c.blob
            };
         })
      ).then((results) => {
         for (const r of results) if (r.status === "fulfilled") pendingImages.push(r.value);
      });
   };
   const onFilesPicked = (files: File[]): void => {
      const imgs = visionOk() ? files.filter(isImage) : [];
      const docs = files.filter(isDoc);
      if (imgs.length === 0 && docs.length === 0) return;
      attachBtn?.classList.add("busy");
      uploading++;
      Promise.all([uploadImages(imgs), uploadDocs(docs)])
         .then(() => {
            clearRefusal(); // new attachments: the draft is being edited
            renderPending();
            summon();
         })
         .catch((e: unknown) => console.warn("[convo] attaching failed:", e)) // each upload settles on its own; this is the render after
         .finally(() => {
            uploading--;
            attachBtn?.classList.remove("busy");
         });
   };
   const onAttachClick = (): void => {
      /* Set `accept` at click time so it follows a cloud<->local (vision) switch. */
      if (fileInput) {
         const exts = DOC_EXTS.map((e) => `.${e}`);
         if (visionOk()) exts.push(...IMAGE_EXTS.map((e) => `.${e}`));
         fileInput.accept = exts.join(",");
      }
      fileInput?.click();
   };
   const onFileChange = (): void => {
      if (fileInput?.files) onFilesPicked(Array.from(fileInput.files));
      if (fileInput) fileInput.value = ""; // let the same file be picked again after removal
   };
   /* Paste an image (a screenshot, or a copied image file) straight into the composer: pull the
      file items off the clipboard and route them through the same filter+upload path as the
      attach button / drag-drop (vision-gated inside onFilesPicked). Plain-text pastes carry no
      file items, so we leave those to the textarea's native paste. */
   const onPaste = (e: ClipboardEvent): void => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
         const it = items[i];
         if (it.kind === "file") {
            const f = it.getAsFile();
            if (f) files.push(f);
         }
      }
      if (files.length === 0) return; // text paste: let the textarea handle it
      e.preventDefault();
      onFilesPicked(files);
   };

   /* Drag-and-drop anywhere in the app as a second attach path. The WINDOW is the drop zone
      (the #console is pointer-events:none, so it can't receive drag events) with a depth
      counter to ride out the dragenter/dragleave flicker as the pointer crosses child
      boundaries. A full-window hint shows while a file is over the page; preventing default on
      dragover+drop also stops the browser navigating to a misdropped file. Only file drags
      are intercepted; non-doc files are filtered out on drop. */
   let dropHint: HTMLElement | null = null;
   let dragDepth = 0;
   const hasFiles = (e: DragEvent): boolean =>
      !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
   const onWinDragEnter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      dragDepth++;
      dropHint?.classList.add("shown");
   };
   const onWinDragOver = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault(); // allow the drop + block navigation to the file
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
   };
   const onWinDragLeave = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) dropHint?.classList.remove("shown");
   };
   const onWinDrop = (e: DragEvent): void => {
      dragDepth = 0;
      dropHint?.classList.remove("shown");
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (form.closest("[inert]")) return; // the composer is out of reach (exploring memory): no upload
      onFilesPicked(Array.from(e.dataTransfer!.files)); // onFilesPicked routes docs vs images (+vision)
   };

   if (attachBtn && (opts.uploadDocument || opts.uploadImage)) {
      fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.multiple = true;
      fileInput.accept = DOC_EXTS.map((e) => `.${e}`).join(","); // default; onAttachClick refines by vision
      fileInput.hidden = true;
      form.appendChild(fileInput);
      pendingRow = document.createElement("div");
      pendingRow.className = "composer-pending";
      composerRow.parentElement?.insertBefore(pendingRow, composerRow);
      attachBtn.addEventListener("click", onAttachClick);
      fileInput.addEventListener("change", onFileChange);
      input.addEventListener("paste", onPaste); // paste an image straight into the composer
      dropHint = document.createElement("div");
      dropHint.className = "composer-drop-hint";
      const hintInner = document.createElement("div");
      hintInner.className = "composer-drop-hint-inner";
      hintInner.textContent = "Drop a document to attach";
      dropHint.appendChild(hintInner);
      root.appendChild(dropHint); // full-window overlay (root is #stage)
      window.addEventListener("dragenter", onWinDragEnter);
      window.addEventListener("dragover", onWinDragOver);
      window.addEventListener("dragleave", onWinDragLeave);
      window.addEventListener("drop", onWinDrop);
   } else if (attachBtn) {
      attachBtn.hidden = true; // no upload path wired -> hide the control
   }

   /* Auto-grow the composer textarea to fit its content; CSS caps the height at ~4 lines and
      scrolls past that. Reset to "auto" first so it can also SHRINK as text is deleted. */
   const autoGrow = (): void => {
      input.style.height = "auto";
      input.style.height = `${input.scrollHeight}px`;
   };

   const onSubmit = (e: SubmitEvent): void => {
      e.preventDefault();
      if (form.classList.contains("composer-locked")) return; // a coding run's conversation
      /* Expand any typed-but-not-picked `:shortcode:` so the user's bubble and the
         text DAWN receives both carry the real glyph. */
      const typed = emojify(input.value.trim());
      if (!typed && pendingDocs.length === 0 && pendingImages.length === 0 && !pendingEmail) return;
      /* An email needs a question with it (DAWN refuses an email alone): keep the draft and say so. */
      if (pendingEmail && !typed) {
         noteRefusal("Add a question about this email.");
         input.focus();
         return;
      }
      /* Not connected: keep the draft (and its attachments) untouched; nothing is drawn. (First: a
         reconnecting DAWN's features aren't known yet, so the email check below would misreport.) */
      if (opts.canSubmit && !opts.canSubmit()) {
         opts.onSubmitBlocked?.();
         return;
      }
      /* An email chip needs a DAWN that can take the reference: hold the whole draft until then. */
      if (pendingEmail && !(opts.emailRefsSupported?.() ?? false)) {
         opts.onEmailRefBlocked?.();
         return;
      }
      /* An image with no message runs only on a DAWN that takes image-only turns
         (`image_only_turns`); an older one silently drops a turn with no text. */
      if (
         !typed &&
         pendingDocs.length === 0 &&
         pendingImages.length > 0 &&
         !(opts.imageOnlyTurns?.() ?? false)
      ) {
         opts.onImageNeedsText?.();
         return;
      }
      /* Without turn references, an image refusal can't say which turn it means, so only one image
         turn may be in flight at a time (keep this draft). With them (turn_refs) there's no limit. */
      if (
         pendingImages.length &&
         !(opts.turnRefs?.() ?? false) &&
         held.some((t) => t.images.length > 0)
      ) {
         opts.onImageTurnBusy?.();
         return;
      }
      /* Images ride SEPARATELY as order-matched ids (+ base64 for an older DAWN); the daemon
         appends the [IMAGE:id] markers server-side. The local bubble adds those image markers
         too (displayedText) so it matches exactly what a reload will render - but the SENT text
         omits them (the daemon owns them). Documents are described below. */
      /* Documents: a DAWN taking `document_attachments` gets them as a structured field (it builds
         the markers itself, safely) and `text` carries only the words; an older one gets them
         inlined into the text as [ATTACHED DOCUMENT] markers. The local bubble shows the inlined
         form either way (the same chips a reload renders; DAWN joins its markers with a blank
         line, so the stored text isn't byte-identical, which nothing depends on). */
      const structuredDocs = pendingDocs.length > 0 && (opts.structuredDocs?.() ?? false);
      if (structuredDocs) {
         const lim = opts.documentLimits?.() ?? { maxDocuments: 5, maxContentBytes: 1024 * 1024 };
         const enc = new TextEncoder();
         const tooBig = pendingDocs.find((d) => enc.encode(d.content).length > lim.maxContentBytes);
         /* DAWN takes a filename of 1-255 bytes with no line break (a long non-Latin name can come
            back from the upload just over that). */
         const badName = pendingDocs.find((d) => {
            const n = enc.encode(d.filename).length;
            return n < 1 || n > 255 || /[\r\n]/.test(d.filename);
         });
         if (pendingDocs.length > lim.maxDocuments || tooBig || badName) {
            noteRefusal(
               tooBig
                  ? `Not sent: “${tooBig.filename}” has more text than DAWN takes in one message.`
                  : badName
                    ? "Not sent: a document's name is too long. Rename the file and attach it again."
                    : `Not sent: at most ${lim.maxDocuments} documents per message.`
            );
            return;
         }
      }
      const docMarkers = pendingDocs.map(buildDocMarker).join("\n");
      const inlined = docMarkers ? (typed ? `${docMarkers}\n\n${typed}` : docMarkers) : typed;
      const sentText = structuredDocs ? typed : inlined;
      const documents = structuredDocs
         ? pendingDocs.map((d) => ({
              filename: d.filename,
              size: d.size,
              content: d.content,
              ...(d.blobId ? { blobId: d.blobId } : {})
           }))
         : [];
      const displayedText = inlined + pendingImages.map((im) => `\n[IMAGE:${im.id}]`).join("");
      const images: OutImage[] = pendingImages.map((im) => ({
         data: im.base64,
         mime_type: im.mimeType
      }));
      const imageIds = pendingImages.map((im) => im.id);
      const emailRefs: EmailRef[] = pendingEmail ? [pendingEmail] : [];
      const ref = `${pageTag}-${++turnSeq}`;
      const snapshot = {
         ref,
         sentText,
         typed: input.value,
         docs: pendingDocs,
         images: pendingImages,
         email: pendingEmail
      };
      input.value = "";
      recallIndex = null; // the sent turn re-enters messages[]; next ArrowUp re-snapshots fresh
      autoGrow(); // collapse back to one line
      pendingDocs = [];
      pendingImages = [];
      pendingEmail = null;
      renderPending();
      /* A new turn: a visual still waiting from the last one never got its reply (it failed or came
         back empty) and must not land in this one. */
      pendingVisuals = [];
      /* The chip shows from the draft: DAWN's echo of our own turn doesn't carry it (P1.4). */
      const sentMsg = appendMsg("user", displayedText, snapshot.email ?? undefined);
      sentMsg.el.dataset.clientRef = ref; // a failed turn's mark finds it by this (turn_failed)
      held.push({ ...snapshot, msg: sentMsg });
      clearRefusal();
      summon();
      opts.onSubmit?.(sentText, {
         turnRef: ref,
         ...(documents.length ? { documents } : {}),
         ...(images.length ? { images, imageIds } : {}),
         ...(emailRefs.length ? { emailRefs } : {})
      });
   };
   const onInput = (): void => {
      clearRefusal(); // editing the restored draft: the note has done its job
      recallIndex = null; // a real edit exits recall; further arrows do caret nav, not recall
      autoGrow(); // fit the typed text (grows the bar up to the CSS cap)
      summon(); // typing counts as activity
   };
   /* This conversation's user-turn texts, oldest -> newest, for recall. msg.text is
      already attachment-stripped (see appendMsg), so image-only / document-only turns
      come through empty and are skipped - matching WebUI's data-raw-text reader. */
   const userTurnTexts = (): string[] =>
      messages
         .filter((m) => m.role === "user" && !m.visual && m.text.trim() !== "")
         .map((m) => m.text);

   /* Place a recalled entry into the composer: fill, resize, caret-to-end. A programmatic
      .value assignment does NOT fire the 'input' event, so this never trips the nav reset
      in onInput (only a real keystroke/paste does). */
   const setRecall = (text: string): void => {
      input.value = text;
      autoGrow();
      input.setSelectionRange(text.length, text.length);
   };

   /* Enter submits; Shift+Enter is a newline (a textarea does not submit a form on Enter, so
      this is explicit). Skip while an IME is composing, and defer to the emoji-`:shortcode:`
      picker when it has already claimed the key (it preventDefaults on Enter/arrows to accept
      or move its selection). ArrowUp/ArrowDown recall this conversation's user turns. */
   const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return; // picker owns the key, or mid-IME
      if (e.key === "Escape" && turnActive) {
         e.preventDefault();
         stopReply();
         return;
      }
      if (e.key === "Enter" && !e.shiftKey) {
         e.preventDefault();
         form.requestSubmit();
         return;
      }
      const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
      /* ArrowUp walks OLDER. Navigation begins only from an EMPTY composer (so it never
         fights caret movement in a live multi-line draft) and snapshots the turns at that
         moment; from there each ArrowUp steps further back, clamped at the oldest. */
      if (e.key === "ArrowUp" && plain) {
         if (recallIndex === null) {
            if (input.value !== "") return; // non-empty draft: leave ArrowUp to caret movement
            recallSnapshot = userTurnTexts();
            if (recallSnapshot.length === 0) return;
            e.preventDefault();
            recallIndex = recallSnapshot.length - 1;
            setRecall(recallSnapshot[recallIndex]);
         } else if (recallIndex > 0) {
            e.preventDefault();
            recallIndex--;
            setRecall(recallSnapshot[recallIndex]);
         } else {
            e.preventDefault(); // already at the oldest - swallow so the caret doesn't jump
         }
         return;
      }
      /* ArrowDown walks NEWER, and only while navigating; stepping past the newest clears
         the composer and exits navigation (WebUI parity - lands on blank, not a saved draft). */
      if (e.key === "ArrowDown" && plain && recallIndex !== null) {
         e.preventDefault();
         if (recallIndex < recallSnapshot.length - 1) {
            recallIndex++;
            setRecall(recallSnapshot[recallIndex]);
         } else {
            recallIndex = null;
            recallSnapshot = [];
            input.value = "";
            autoGrow();
         }
      }
   };
   const engage = (): void => {
      focused = true;
      summon();
      opts.onEngage?.(true);
   };
   const disengage = (): void => {
      focused = false;
      armIdle();
      opts.onEngage?.(false);
   };

   /* Pointer over the window (with slack) keeps it up or brings it back; leaving
      arms the recede. The transformed (leaned) window still reports a hittable
      box, so hovering the receded text raises it again. */
   const onMove = (e: PointerEvent): void => {
      if (messages.length === 0) return;
      const r = win.getBoundingClientRect();
      const over =
         e.clientX >= r.left - HOVER_MARGIN &&
         e.clientX <= r.right + HOVER_MARGIN &&
         e.clientY >= r.top - HOVER_MARGIN &&
         e.clientY <= r.bottom + HOVER_MARGIN;
      if (over) {
         hovering = true;
         summon();
      } else if (hovering) {
         hovering = false;
         armIdle();
      }
   };

   form.addEventListener("submit", onSubmit);
   sendHint?.addEventListener("click", onHintClick);
   input.addEventListener("input", onInput);
   input.addEventListener("focus", engage);
   input.addEventListener("blur", disengage);
   /* Tabbing into the transcript raises it; leaving it arms the recede. Only keyboard focus: a
      clicked button regains focus when the user returns to the tab, which shouldn't raise it. */
   const onFocusIn = (e: FocusEvent): void => {
      if (e.target instanceof Element && e.target.matches(":focus-visible")) summon();
   };
   const onFocusOut = (e: FocusEvent): void => {
      if (!win.contains(e.relatedTarget as Node | null)) armIdle();
   };
   win.addEventListener("focusin", onFocusIn);
   win.addEventListener("focusout", onFocusOut);
   window.addEventListener("pointermove", onMove);

   /* `:shortcode:` autocomplete over the input; anchored to the composer bar
      (position:relative), it owns its own dropdown + keys and is torn down below. */
   const emojiPicker = attachEmojiPicker(input, form);
   /* Registered AFTER the picker so its keydown runs first: when the picker is open it
      preventDefaults Enter to accept, and onKeyDown then sees defaultPrevented and stands down. */
   input.addEventListener("keydown", onKeyDown);

   /* Model-visual bridge (resize + click-to-prompt). A visual is model-written (an injected email
      can ask for one), so its prompt goes as its OWN turn marked from_visual: DAWN then lets no
      confirm count in it, so a script calling sendPrompt("yes") can't approve a staged action. It
      never touches the person's draft or pending attachments. */
   let lastVisualSend = -Infinity;
   let lastVisualNotice = -Infinity;
   /* Off-origin images in replies wait for a click (render/markdown.ts gateImages / 4.7). */
   const disposeImageGate = wireImageGate(scroll);
   /* DAWN ends a coding run's report with "View changes for job #N" (#coding-job-N): it opens that
      run's changes here, not the page again in a new tab. */
   const onCodingLink = (e: MouseEvent): void => {
      const a = (e.target as Element | null)?.closest?.("a");
      const m =
         a && scroll.contains(a) ? /^#coding-job-(\d+)$/.exec(a.getAttribute("href") ?? "") : null;
      if (!m || !a) return;
      e.preventDefault();
      opts.onOpenChanges?.(Number(m[1]), a);
   };
   scroll.addEventListener("click", onCodingLink);
   const disposeVisuals = initVisuals((text) => {
      const now = performance.now();
      /* A refusal says why once per gesture window (a looping script can't stack notices). */
      const once = (say: (() => void) | undefined): void => {
         if (now - lastVisualNotice < VISUAL_PROMPT_GAP_MS) return;
         lastVisualNotice = now;
         say?.();
      };
      if (!(opts.visualPrompts?.() ?? false)) return once(opts.onVisualPromptBlocked);
      if (opts.canSubmit && !opts.canSubmit()) return once(opts.onSubmitBlocked);
      /* One prompt per gesture: a gesture's activation lasts a few seconds and nothing consumes it,
         so a polling script could otherwise send several turns off one click. */
      if (now - lastVisualSend < VISUAL_PROMPT_GAP_MS) return;
      lastVisualSend = now;
      const ref = `${pageTag}-${++turnSeq}`;
      const msg = appendMsg("user", text);
      msg.visual = true;
      msg.el.dataset.clientRef = ref;
      held.push({
         ref,
         sentText: text,
         typed: "",
         docs: [],
         images: [],
         email: null,
         msg,
         visual: true
      });
      summon();
      opts.onSubmit?.(text, { turnRef: ref, fromVisual: true });
   });

   return {
      setLinked,
      setTurnActive,
      markStopped,
      stoppedUnsaved,
      setTurnWait,
      setThinking,
      setSpeaking,
      startReply,
      appendDelta,
      resumeReply,
      endReply,
      showReply,
      setMemoryMarks,
      showUser,
      addVisual,
      showError,
      turnFailed,
      setRefs,
      markMessage,
      setBack,
      setDraftAside,
      bringDraftBack,
      jobEvent,
      setLocked,
      toolCall,
      toolResult,
      thoughtStart,
      thoughtDelta: (text) => thoughts.delta(text),
      thoughtEnd: () => thoughts.end(),
      reasoningTokens: (n) => thoughts.tokens(n),
      setAssistantName,
      loadHistory,
      clear,
      setStatus,
      linkStream,
      adoptId,
      renderAppended,
      confirmTurn: (text: string, ref?: string, messageId?: number) => {
         const t =
            ref !== undefined
               ? held.find((x) => x.ref === ref)
               : held.find((x) => x.sentText.trim() === text.trim());
         if (!t) return;
         /* The bubble drawn on send now has its saved row's id (a memory mark can follow it). */
         if (messageId !== undefined && messageId > 0) stampId(t.msg, messageId);
         releaseTurn(t);
      },
      releaseTurns: releaseAllTurns,
      noteRefusal,
      rejectTurn: (
         which: "image" | "newest" | { ref: string },
         reupload: boolean
      ): string | null => {
         const t =
            which === "image"
               ? held.find((x) => x.images.length > 0)
               : which === "newest"
                 ? held.filter((x) => !x.visual).at(-1) // a ref-less refusal is of a typed turn
                 : held.find((x) => x.ref === which.ref);
         if (!t) return null;
         held = held.filter((x) => x !== t);
         /* Take the refused turn's bubble back out (it was never saved). */
         t.msg.el.remove();
         const i = messages.indexOf(t.msg);
         if (i >= 0) messages.splice(i, 1);
         if (messages.length === 0) win.classList.add("empty");
         /* A visual's prompt is never put into the person's draft: the bubble going is enough. */
         if (t.visual) return t.sentText;
         /* Put the turn back in the composer, ahead of anything typed since (merged, never
            dropped), with its attachments. Restored together, so the text can't go out alone. */
         const restore = (imgs: PendingImage[]): void => {
            const draft = input.value.trim();
            input.value =
               draft && t.typed.trim() ? `${t.typed.trim()}\n\n${draft}` : t.typed.trim() || draft;
            pendingDocs = [...t.docs, ...pendingDocs];
            /* The words asked about THIS email: it comes back with them, even over a chip attached
               since (only one email rides a message; the newer one is dropped with a note). */
            if (t.email) {
               if (pendingEmail && pendingEmail.messageId !== t.email.messageId) {
                  opts.notify?.(
                     "The returned message's email replaced the one you attached since."
                  );
               }
               pendingEmail = t.email;
            }
            pendingImages = [...imgs, ...pendingImages];
            renderPending();
            autoGrow();
         };
         if (reupload && t.images.length && opts.uploadImage) {
            /* The ids were refused as unavailable (an upload can expire before it's used): upload
               the same images again for fresh ids, so a retry doesn't fail the same way. */
            const up = opts.uploadImage;
            attachBtn?.classList.add("busy");
            void Promise.allSettled(
               t.images.map((im) => up(im.blob).then(({ id }) => ({ ...im, id })))
            ).then((results) => {
               attachBtn?.classList.remove("busy");
               const ok: PendingImage[] = [];
               results.forEach((r, k) => {
                  if (r.status === "fulfilled") ok.push(r.value);
                  else URL.revokeObjectURL(t.images[k].previewUrl);
               });
               restore(ok);
               if (ok.length < t.images.length)
                  opts.notify?.("An image couldn't be re-attached. Attach it again.");
            });
         } else {
            restore(t.images);
         }
         summon();
         input.focus();
         return t.sentText;
      },
      addEmailRef: (ref: EmailRef) => {
         clearRefusal();
         pendingEmail = ref;
         renderPending();
         summon();
         input.focus();
      },
      noteMessageId,
      hasMessage,
      destroy: () => {
         thoughts.destroy();
         window.clearTimeout(markTimer);
         window.clearTimeout(shortTimer);
         window.clearTimeout(longTimer);
         if (raf) cancelAnimationFrame(raf);
         form.removeEventListener("submit", onSubmit);
         sendHint?.removeEventListener("click", onHintClick);
         window.clearTimeout(waitTimer);
         input.removeEventListener("input", onInput);
         input.removeEventListener("keydown", onKeyDown);
         input.removeEventListener("focus", engage);
         input.removeEventListener("blur", disengage);
         win.removeEventListener("focusin", onFocusIn);
         win.removeEventListener("focusout", onFocusOut);
         window.removeEventListener("pointermove", onMove);
         disposeVisuals();
         disposeImageGate();
         scroll.removeEventListener("click", onCodingLink);
         attachBtn?.removeEventListener("click", onAttachClick);
         fileInput?.removeEventListener("change", onFileChange);
         input.removeEventListener("paste", onPaste);
         window.removeEventListener("dragenter", onWinDragEnter);
         window.removeEventListener("dragover", onWinDragOver);
         window.removeEventListener("dragleave", onWinDragLeave);
         window.removeEventListener("drop", onWinDrop);
         pendingRow?.remove();
         dropHint?.remove();
         revokePreviews();
         releaseAllTurns();
         clearRefusal();
         closeOverlay();
         revokeObjectUrls();
         emojiPicker.destroy();
         coverResize.disconnect();
         coverState.disconnect();
         win.removeEventListener("transitionend", syncCover);
         window.removeEventListener("resize", syncCover);
         win.remove();
         chip.remove();
      }
   };
}
