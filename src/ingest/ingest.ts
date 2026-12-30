/*
 * The ingest boundary (brief S7.4). This is the ONE seam between DAWN and the
 * whole UI. Everything DAWN pushes fans out to exactly four sinks:
 *
 *   store        -> ambient panel elements (calendar, email, HA, subsystems, ...)
 *   reactor      -> the center anchor's state + signals (voice/throughput/etc)
 *   conversation -> the living response
 *   telemetry    -> the HUD readout
 *
 * The point: the fake StubIngest and the real DAWN WebSocket client are two
 * implementations of the SAME `Ingest` interface writing to the SAME sinks, so
 * wiring DAWN is dropping in one file, not editing four. Nothing above ingest
 * knows whether the data is real.
 */

import type { MemoryBrowseSink, MemoryKind } from "./memory-browse.ts";
import type { MemoryItem } from "./memory-graph-wire.ts";
import type { UserPrefs } from "./prefs.ts";
import type { EmailRef } from "./email.ts";
import type { ReactorState } from "../anchor/anchor.ts";
import type { MemoryGraphData } from "../anchor/memory-graph.ts";
import type { LearnedItem, RecallItem } from "../anchor/memory-core.ts";
import type { Store } from "../state/store.ts";

/* Voice-input control surface, re-exported through the ingest boundary so consumers bind
   to one seam (getMicControl returns a MicControl) rather than reaching into src/audio. */
export type { MicControl, MicCaptureState } from "../audio/mic.ts";

/* What ingest can drive on the center reactor (the Anchor satisfies this). */
export interface ReactorSink {
   setState(state: ReactorState): void;
   setLevels(bins: Float32Array | null): void;
   setStrain(load: number): void;
   setHesitation(load: number): void;
   /* The memory core (DAWN's memory_graph): the user's memory (null: none on this DAWN, or
      memory is off), what this turn recalled and the reply cited, what was just learned, the
      context window in use (undefined: never measured), another conversation opening, and the
      reply's size so far (estimated tokens). */
   setMemoryGraph(data: MemoryGraphData | null): void;
   setRecall(items: readonly RecallItem[], memoryTokens?: number): void;
   setCitations(itemIds: readonly string[]): void;
   /* Every memory the conversation's context holds (DAWN's context_items; [] = none). */
   setCarried(itemIds: readonly string[]): void;
   noteLearned(items: readonly LearnedItem[]): void;
   setContextReading(current: number | undefined, max: number | undefined): void;
   conversationChanged(): void;
   setReplyTokens(tokens: number): void;
}

/* What DAWN is doing right now, distilled from the `state` frame for the activity
   chip. `tone: "alert"` is the warm/needs-you channel (errors); everything else is
   the cool nominal channel. `detail` carries the specifics (e.g. the tool name). */
export interface ActivityStatus {
   label: string;
   detail?: string;
   tone?: "alert";
}

/* One tool invocation, rendered as an ordered, expandable pill. `id` is DAWN's
   `tool_call_id` (the same key live `tool_step` frames and reloaded `tool_calls` / `role:tool`
   rows share), used to pair a result to its call and to update a pill idempotently; "" when a
   server predates it. `args`/`result` are the opaque, redacted detail shown on expand. */
export interface ToolCall {
   id: string;
   name: string;
   args?: string;
   result?: string;
   /* Tool-loop iteration index (0-based) from the live tool_step frame. The view seals a pill
      group when this changes, so a prose-less tool-only iteration still starts its own group
      (live grouping then matches reload's per-message split). Absent on the reload path (which
      seals per message) and on older daemons (which fall back to stream-boundary sealing). */
   iter?: number;
   /* Confirmed tool failure -> the pill reds; absent means success OR unknown (deliberately
      neutral, no green - fail-safe). Dual-source: set live from the `tool_step` frame's `error`,
      and on reload from the persisted `is_error` DB column (v81). Absent in both directions. */
   error?: boolean;
}

/* The reasoning behind a reply, as saved (src/ingest/reasoning-wire.ts): its text, the tokens it
   took, and how long it reasoned, in seconds (DAWN's `duration_ms`, or an older WebUI row's
   `duration`), when the row has it. */
export interface Reasoning {
   content?: string;
   tokens?: number;
   duration?: number;
}

/* One entry in a loaded transcript: a text turn, a run of tool calls, or both (a turn
   that spoke and then called tools). `tools` is the ordered invocations, rendered as
   compact expandable pills instead of the raw tool_use JSON DAWN persists in history. */
export interface ConversationItem {
   role: "user" | "assistant";
   text?: string;
   tools?: ToolCall[];
   id?: number; // server DB message id, stamped for message_appended dedup (absent on older servers)
   email?: EmailRef; // a user turn that asked about an email (DAWN's row `email_ref`, P1.4)
   stopped?: boolean; // a reply the user stopped, saved as far as it got (stopped_replies_saved)
   reasoning?: Reasoning; // drawn before the row's text and tools
   /* A question whose turn ended with no reply (flag failed_turns_marked): why, and the thinking
      a wordless ending left, drawn where the reply would have been. */
   failed?: { reason: FailedReason; reasoning?: Reasoning };
   refs?: ConversationRef[]; // the conversations a reply links that its user may open
   at?: number; // when it was saved (unix seconds): a followed job's replayed trail sits by it
}

/* This session's turn waiting for another turn on the same conversation (DAWN's turn_wait):
   another tab or app's reply, a background job's, or a messaging channel's. `ref` names the held
   typed turn it is (absent: a voice turn, which has no bubble yet); `stopping`: a stop of the
   other reply was asked for and the grant hasn't come. */
export interface TurnWait {
   ref?: string;
   holder: "turn" | "job" | "channel";
   stopAfterMs: number;
   stopping: boolean;
}

/* What ingest can push to the conversation console (a passive view). Streaming
   replies arrive as startReply -> appendDelta* -> endReply; a complete message
   (non-streamed or replayed history) arrives as showReply. */
/* One conversation a reply links (DAWN's conversation_refs): checked by DAWN, the user's own.
   `words` is what the reply called it ("" when nothing was left), `title` the conversation's title
   when the row was sent ("" for an untitled one), `msgId` the message the link named (0: none), a
   place to scroll to once it is open. */
export interface ConversationRef {
   conversationId: number;
   msgId: number;
   title: string;
   words: string;
}

/* Why a question's turn ended with no reply: the request failed, the model couldn't be reached,
   or it ended without a word. */
export type FailedReason = "unavailable" | "error" | "no_reply";

export interface ConversationSink {
   /* The conversations a reply on screen links (its message_appended carries them). */
   setRefs?(messageId: number, refs: ConversationRef[]): void;
   /* Scroll to a message of the conversation on screen (the next shown one when it isn't) and mark
      it, until another is marked or the transcript is redrawn. */
   markMessage?(messageId: number): void;
   /* The way back from a conversation opened from a link (null: none). */
   setBack?(title: string | null): void;
   /* Set the composer's unsent words and attachments aside for a conversation being left from a
      link, and bring them back when it is shown again with an empty composer. */
   setDraftAside?(conversationId: number): void;
   bringDraftBack?(conversationId: number): void;
   /* A step of the background job on screen (a followed job's trail). */
   jobEvent?(event: JobEvent): void;
   /* The conversation on screen is a coding run's: what's typed or said there would reach DAWN, not
      the agent, so the composer says so and takes nothing (null: not one). */
   setLocked?(note: string | null): void;
   setThinking(thinking: boolean): void;
   /* A sent turn was accepted (DAWN echoed it): release what the composer held for it. Matched by
      the turn reference when DAWN echoes one (turn_refs), else by the echoed text. */
   confirmTurn(text: string, ref?: string, messageId?: number): void;
   /* A sent turn was refused before it ran: "image" = the (single) held image turn (an IMAGE_*
      refusal, no turn refs), "newest" = the latest held turn (a refusal on receipt), `{ ref }` = the
      turn DAWN named (turn_refs). Its bubble
      comes back out and its text + attachments return to the composer (`reupload`: re-upload the
      images for fresh ids first). Returns the refused turn's sent text, or null if none was held. */
   rejectTurn(which: "image" | "newest" | { ref: string }, reupload: boolean): string | null;
   /* Stop holding every sent turn (the link dropped or the conversation changed: their fate can't
      be learned now). */
   releaseTurns(keep?: string): void; // keep: a turn still waiting at DAWN (turn_wait)
   /* A message wasn't sent: say why right above the composer, where the user is looking (a floating
      card would be dimmed by the very focus a restored draft puts on the input). */
   noteRefusal(text: string): void;
   /* DAWN is speaking (TTS). Holds the window upright across the gaps between spoken
      sentences so it does not recede-then-raise (bounce) while waiting on the next text. */
   setSpeaking(speaking: boolean): void;
   startReply(): void;
   appendDelta(delta: string): void;
   /* The reply being written, whole so far (stream_resume): the open bubble's text, or a new one. */
   resumeReply(text: string): void;
   endReply(): void;
   /* `standIn`: DAWN's notice for a reply with no words, standing in for the turn's mark (`ref`:
      its turn's reference, when DAWN gave one). */
   showReply(text: string, messageId?: number, standIn?: boolean, ref?: string): void;
   /* What memory learned from the conversation on screen (memory_batches), each after the message
      its batch read up to: the whole set each time. Dropped with the transcript (load, clear). */
   setMemoryMarks(marks: MemoryMark[]): void;
   /* This session's own turn is running (or speaking): Stop is offered. */
   setTurnActive(active: boolean): void;
   /* The user stopped the reply: seal it where it is, marked stopped. */
   markStopped(): void;
   /* This session's turn waits for another turn on the conversation (turn_wait), or no longer
      does (null: it started, or it ended unsent). */
   setTurnWait(wait: TurnWait | null): void;
   /* A user turn this view didn't draw itself: a voice transcript, or another viewer's typed turn
      (possibly with the email it asked about). This view's own typed turns are drawn on submit. */
   showUser(text: string, messageId?: number, email?: EmailRef): void;
   /* A visual DAWN's render_visual tool drew this turn (a <dawn-visual> block, sent when the tool
      finishes): shown in the reply where it happened. */
   addVisual(markup: string): void;
   /* Phase-0 user fan-out helpers: `noteMessageId` records a DB id for a locally-rendered typed
      user turn (so the server echo/fan-out dedups); `hasMessage` reports whether a message id is
      already in the transcript (so the two user frames, arriving in any order, don't both act). */
   noteMessageId(messageId: number): void;
   hasMessage(messageId: number): boolean;
   /* A red system error line in the transcript (a failed turn or a server error), shown
      in-context rather than only as a fleeting notice. */
   showError(text: string, standIn?: boolean, ref?: string): void;
   /* A question whose turn ended with no reply (turn_failed): marked, its stand-ins gone; returns
      the stand-in errors' texts it removed. */
   turnFailed?(messageId: number, reason: FailedReason, ref?: string): string[];
   /* Live tool use, surfaced as ordered expandable pills (one per invocation), NOT raw
      tool_use JSON. `toolCall` appends/updates a pill (idempotent by `id`); `toolResult`
      attaches the result to the pill with the matching `tool_call_id` for the expand panel.
      A subsequent text turn closes the current run so the next tools start a fresh group. */
   toolCall(call: ToolCall): void;
   toolResult(id: string, result: string, error?: boolean): void;
   /* The model's reasoning as it streams (thinking_start/delta/end), this session's own turn only:
      a pill before that step's tools or reply. `reasoningTokens` (reasoning_summary) puts the
      count on the block just finished, or adds a count-only pill. */
   thoughtStart(): void;
   thoughtDelta(text: string): void;
   thoughtEnd(): void;
   reasoningTokens(tokens: number): void;
   /* The configured assistant display name (ai_name), for the reply header. */
   setAssistantName(name: string): void;
   /* Replace the transcript with a loaded conversation's history (oldest first). */
   /* `keep`: the ref of our turn still waiting at DAWN (turn_wait): it isn't saved yet, so it
      comes back after the loaded rows, its draft kept. */
   loadHistory(items: ConversationItem[], keep?: string): void;
   /* Server-authoritative-persistence (Phase 0) cross-viewer correlation. `linkStream`
      registers the just-finalized streamed bubble under (conv, streamId); `adoptId` stamps the
      DB id onto it when the matching `message_appended` arrives (returns true if it was ours),
      and redraws it from `savedText` when the saved reply's words differ from what streamed (a
      tab that joined mid-reply streamed only its end). `sessionId` / `rowSessionId` are DAWN's
      session ids (the session frame's, and the row's): a row naming another session isn't ours.
      `renderAppended` renders a `message_appended` we did NOT stream, deduped on message id. */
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
      reasoning?: Reasoning;
   }): void;
   /* A tool reset the conversation - empty the surface. */
   clear(): void;
   /* Current activity (thinking / using tools / ...) or null to clear it. */
   setStatus(status: ActivityStatus | null): void;
}

/* One conversation's metadata for the picker list (a camelCased mirror of DAWN's
   conversation object from list_conversations / search_conversations). `id` is a DB
   AUTOINCREMENT integer (small, monotonic - never near 2^53, so a JS number is exact;
   the write verbs assume this). `origin` ∈ webui | voice | briefing | messaging:<provider>. */
export interface ConversationMeta {
   id: number;
   title: string;
   createdAt: number; // epoch seconds
   updatedAt: number; // epoch seconds
   messageCount: number;
   isArchived: boolean;
   isPrivate: boolean;
   isPinned: boolean;
   origin: string;
}

/* What ingest can push to the conversation picker (a request/response panel, like the
   calendar/HA boards - it is NOT ambient store state). `setList` replaces or appends a
   page; `searching` marks a search result set (vs the plain list) so the panel can guard
   a stale late response. `setActive` reflects which conversation the transcript is showing
   and clears that row's unread mark. The mark* methods are driven by DAWN pushes. */
export interface ConversationListSink {
   setList(
      items: ConversationMeta[],
      opts: { total?: number; append: boolean; searching: boolean }
   ): void;
   setActive(id: number): void;
   markRenamed(id: number, title: string): void; // tolerate an unknown id (no-op)
   markAppended(id: number): void; // a non-active conversation got a new message -> unread
   /* The user's IANA tz (from DAWN), so date grouping matches the clock, not the box. */
   setTimezone(tz: string): void;
}

/* What ingest can push to the HUD telemetry readout. */
export interface TelemetrySink {
   update(values: Record<string, string>): void;
   /* The user's IANA timezone (from DAWN), so the clock shows their local time. */
   setTimezone(tz: string): void;
}

/* One track's metadata, from music_state.track (null when the queue is empty). */
export interface MusicTrack {
   path: string;
   title: string;
   artist: string;
   album: string;
   durationSec: number;
   /* The album cover, when DAWN has one (DAWN #178; absent on an older DAWN). */
   cover?: CoverUrls;
}

/* An album cover's URLs: a small one for list rows (64 px), a large one for now playing (128 px);
   the same full cover in both from a DAWN without thumbnails. */
export interface CoverUrls {
   small: string;
   large: string;
}

/* DAWN's music playback state, distilled from a music_state frame. */
export interface MusicState {
   playing: boolean;
   paused: boolean;
   track: MusicTrack | null;
   positionSec: number;
   durationSec: number;
   queueLength: number;
   /* The queue's revision: changes on every edit (add, remove, clear, replace, shuffle/repeat),
      never on a track advance. 0 from an older DAWN. */
   queueRev: number;
   queueIndex: number; // -1: playing a track the shared queue no longer holds (another client replaced it)
   shuffle: boolean;
   repeatMode: number; // 0 none | 1 all | 2 one
   volume: number; // server-stored hint; real gain is client-side
   quality: string;
   bitrate: number; // Opus target bits/sec
   sourceFormat: string;
   sourceRate: number;
   loading: boolean; // DAWN is fetching or opening the next track (no audio meanwhile; absent = false)
}

/* The player's queue (music_queue list): the tracks in play order and which one is current. */
export interface MusicQueue {
   tracks: MusicTrack[];
   currentIndex: number;
}

/* One page of DAWN's music library browse (music_library). `offset`/`total` page the long lists. */
export type MusicLibraryPage =
   | { kind: "stats"; tracks: number; artists: number; albums: number }
   | { kind: "tracks"; tracks: MusicTrack[]; offset: number; total: number }
   | {
        kind: "artists";
        artists: Array<{ name: string; albums: number; tracks: number }>;
        offset: number;
        total: number;
     }
   | {
        kind: "albums";
        /* `key`: DAWN's id for the album (DAWN #138; absent on an older DAWN), sent back with the
           name and artist to open or add it, so albums sharing a name stay apart. */
        albums: Array<{
           name: string;
           artist: string;
           tracks: number;
           key?: string;
           cover?: CoverUrls;
        }>;
        offset: number;
        total: number;
     }
   | { kind: "artist"; name: string; tracks: MusicTrack[] }
   | { kind: "album"; name: string; tracks: MusicTrack[] };

/* What ingest can push to the music player view (a passive view; transport is
   sent back out via Ingest.musicControl). */
export interface MusicSink {
   setState(state: MusicState): void;
   setPosition(positionSec: number, durationSec: number): void;
   /* A short message in place of the artist line; "info" for one that isn't a failure (a declined
      previous), shown plainly rather than as an error. */
   setError(message: string, tone?: "error" | "info"): void;
   /* The link to DAWN dropped: no music plays here until its next music_state says so. */
   linkDown?(): void;
   /* The queue and library section (answers to musicQueueList / musicSearch / musicLibrary). */
   setQueue?(queue: MusicQueue): void;
   setSearchResults?(query: string, tracks: MusicTrack[]): void;
   setLibrary?(page: MusicLibraryPage): void;
   /* DAWN refused one of the section's requests (a music_error for a read or a queue edit). */
   setLibraryError?(code: string, message: string): void;
}

/* One of the user's active calendars (calendar_list_my_calendars): the id->{name,
   color} map a panel needs to group/color events. `color` is a raw CalDAV value
   (e.g. "#3b82f6"); the view validates it before using it as a color. */
export interface CalendarInfo {
   id: number;
   name: string;
   color: string;
}

/* One occurrence from calendar_upcoming_events. `start`/`end` are epoch seconds
   (timed events); for all-day events read `startDate`/`endDate` (YYYY-MM-DD).
   `calendarId` maps to a CalendarInfo for the color dot. */
export interface CalendarEvent {
   id: number;
   calendarId: number;
   summary: string;
   location: string;
   start: number;
   end: number;
   allDay: boolean;
   startDate: string;
   endDate: string;
   cancelled: boolean;
   isOverride: boolean;
}

/* One of the user's scheduled events (DAWN's scheduler: scheduler_action list). Times are epoch
   seconds; `effectiveFireAt` is when it fires next (the snooze time when snoozed), the one to show
   and sort on. A repeating event's next occurrence gets a new id when one is skipped, so nothing
   is keyed on an id across lists. Every string is untrusted (names come from the model). */
export type ScheduleKind = "timer" | "alarm" | "reminder" | "task" | "briefing";
export type ScheduleStatus = "pending" | "ringing" | "snoozed" | "missed";
export interface ScheduleEvent {
   id: number;
   kind: ScheduleKind;
   status: ScheduleStatus;
   name: string;
   message: string;
   fireAt: number;
   effectiveFireAt: number;
   durationSec: number;
   /* once | daily | weekdays | weekends | weekly | custom ("" when unknown) */
   recurrence: string;
   /* custom days, e.g. ["mon", "wed"] */
   recurrenceDays: string[];
   instructions: string;
   /* What it runs: a briefing's steps, or a task's one action. */
   runs: ScheduleStep[];
   /* A messaging channel a briefing's output goes to ("" = here). */
   deliverTo: string;
   /* Spoken when it fires: "always", "never", or "" (DAWN's default). */
   sayAloud: "always" | "never" | "";
}
export interface ScheduleStep {
   tool: string;
   action: string;
   value: string;
}

/* What ingest can push to the calendar panel (a passive view). The calendar map
   and the event list arrive separately (two requests) and refresh together on the
   calendar_events_changed push. */
export interface CalendarSink {
   setCalendars(calendars: CalendarInfo[]): void;
   setEvents(events: CalendarEvent[], truncated: boolean): void;
   /* The events of the window the Month tab asked for (Ingest.calendarRange). */
   setRange(events: CalendarEvent[], truncated: boolean): void;
   /* The user's IANA timezone (from DAWN), so event times render in the user's local
      time to match the clock, not the browser box's timezone (which may be UTC). */
   setTimezone(tz: string): void;
   /* This DAWN doesn't have the calendar (it answered UNKNOWN_TYPE); false again on a new connection. */
   setUnsupported?(on: boolean): void;
}

/* One background job (DAWN's job object): a conversation DAWN works in on its own. Times are epoch
   seconds (0: not yet). */
export interface Job {
   id: number; // its conversation's id
   parentId: number; // the conversation that started it (0: none)
   title: string;
   status: string; // queued | running | done | failed | interrupted | cancelled
   coding: boolean; // a coding agent's run
   createdAt: number;
   startedAt: number;
   finishedAt: number;
   deliverTo: string; // a messaging channel its answer goes to ("" = back to its conversation)
   error: string;
   /* It was to wake its parent with its answer, and didn't (interrupted or failed first). */
   noFollowUp: boolean;
}

/* What ingest pushes to the Work panel: the running set, each job's change, pages of finished
   jobs, and the outcome of the user's actions. */
export interface WorkSink {
   setActive(jobs: Job[], truncated: boolean): void;
   /* DAWN couldn't read the running set: what's shown stays. */
   activeFailed(message: string): void;
   jobChanged(job: Job): void;
   /* A job was deleted somewhere: the finished list is read again. */
   invalidated(): void;
   setHistory(jobs: Job[], next: JobCursor | null, append: boolean): void;
   historyFailed(message: string): void;
   actionDone(id: number, action: JobAction, ok: boolean, message: string): void;
   /* The link dropped: anything waiting on DAWN is let go. */
   linkDown(): void;
   /* What a coding run waits on from the user, as it stands (none: an empty list). */
   setRequests(jobId: number, requests: CodingRequest[]): void;
   /* The user chose to answer a question (its card's Answer): the panel shows it, ready to type. */
   askAnswer(jobId: number, requestId: number): void;
}
export type JobAction = "cancel" | "resume" | "delete";

/* One thing a coding run waits on (DAWN's coding_pending_response): a permission (`line` is DAWN's
   checked wording, "" when it can't show what is asked, so only Deny is offered; `repo` when allowing
   on the repo can be offered) or a question (`question` is the agent's own words). `sending` is the
   decision on its way, `note` a refusal's message. */
export interface CodingRequest {
   requestId: number;
   kind: "permission" | "question";
   agent: string;
   line: string;
   repo: string;
   question: string;
   sending: CodingDecision | null;
   note: string;
}
export type CodingDecision = "allow" | "allow_repo" | "deny" | "answer";

/* A coding run's changes (coding_view `changes`), as the gateway reported them. Paths, subjects and
   text are the agent's. `jobState` is DAWN's facts about the run, which alone decide what the panel
   offers. */
export interface CodingChanges {
   head: string;
   baseName: string;
   files: ChangedFile[];
   filesTotal: number;
   commits: Array<{ hash: string; subject: string; merge: boolean }>;
   scope: string; // as applied: "all", "since_push" or a commit's full hash
   scopeCommits: string[];
   scopeMerge: boolean;
   mergeRecorded: boolean;
   sincePushAvailable: boolean;
   nothingSincePush: boolean;
   jobState: CodingJobState;
}
export interface ChangedFile {
   path: string; // "old -> new" for a rename
   added: number | null; // null: a binary file
   removed: number | null;
   toCheck: boolean;
   why: string;
   includesMain: boolean;
}
export interface CodingJobState {
   status: string;
   closed: boolean;
   prUrl: string;
   unpublished: number; // -1: unknown
   published: boolean;
}
/* One file of a run (coding_view `file`): its text (a unified diff, or the file), or why not. */
export interface CodingFile {
   path: string;
   view: "diff" | "new";
   text: string | null;
   tooLarge: number; // bytes, when too large to show
   binary: boolean;
   missing: boolean;
}
/* What the Changes panel asks for. */
export interface ViewWant {
   what: "changes" | "file";
   scope: string;
   path?: string;
   view?: "diff" | "new";
}
/* DAWN's preview of what publishing a coding run would push and open (coding_publish_preview).
   Paths, the title and the body are the agent's. */
export interface CodingPreview {
   head: string;
   repo: string;
   branch: string;
   base: string;
   commits: number;
   commitsMore: boolean;
   files: number;
   filesTotal: number;
   toCheck: Array<{ path: string; why: string }>;
   historyOnly: Array<{ path: string; toCheck: boolean; why: string }>;
   workflows: boolean; // changes CI workflows: the gateway can't push it, so no Publish
   prTitle: string;
   prTitleByAgent: boolean; // false: the description is the agent's report, not a PR text
   prBody: string;
   prBodySha256: string;
   mentions: string[];
   closes: string[];
   prFooter: string; // what the gateway appends to a description the user writes
   prUrl: string; // an open pull request the run already has
   /* The limits in force for this publish, in UTF-8 bytes (the description without the footer);
      0: an older DAWN that doesn't say (its were 120 and 5,900). */
   prTitleMax: number;
   prDescriptionMax: number;
}
/* The answer to a publish or close action (or its preview), or none in time. */
export type CodingActionResult =
   | { kind: "preview"; job: number; preview: CodingPreview | null; error: string }
   | { kind: "publish"; job: number; ok: boolean; message: string; prUrl: string }
   | {
        kind: "close";
        job: number;
        confirmed: boolean; // the answer to "Close anyway"
        ok: boolean;
        closed: boolean;
        message: string;
        needsConfirm: { commits: number; files: number; branch: string; head: string } | null;
     }
   | { kind: "timeout"; job: number; action: "preview" | "publish" | "close" };
/* What the user asks the panel to publish: the preview's head and body hash, and their own title
   and description only when they differ from the agent's. */
export interface PublishArgs {
   head: string;
   prBodySha256: string;
   prTitle?: string;
   prDescription?: string;
}

/* What ingest pushes to the Changes panel. */
export interface ChangesSink {
   /* A publish / close answer: true when the panel showed it (the run still open there). */
   actionResult(result: CodingActionResult): boolean;
   changesShown(want: ViewWant, changes: CodingChanges): void;
   fileShown(want: ViewWant, file: CodingFile): void;
   viewFailed(want: ViewWant, message: string): void;
   /* The scope the panel shows, and a file it is still waiting for (to ask again after a drop). */
   scope(): string;
   loadingFile(): ViewWant | null;
}

/* One step of a background job's trail (DAWN's conversation_event, or one of a conversation_events
   replay): a coding agent's step, question or report, a research round, the job's end. `payload` is
   the event's JSON, parsed (null when DAWN aged its body out). */
export interface JobEvent {
   seq: number;
   kind: string;
   payload: Record<string, unknown> | null;
   createdAt: number;
   live: boolean;
}
export interface JobCursor {
   createdAt: number;
   id: number;
}

/* What ingest pushes to the schedule (the calendar panel's Schedule and Today tabs, and the clock's
   line): DAWN's latest list, whether it's out of date (DAWN unreachable, or a list refused), and
   a write DAWN refused, so that row's button comes back. */
export interface ScheduleSink {
   setEvents(events: ScheduleEvent[]): void;
   setStale(on: boolean): void;
   writeFailed(eventId: number): void;
}

/* Per-entity attributes that drive the richer widgets (brightness slider, climate
   dropdown, etc). All optional: DAWN emits only the keys relevant to the entity's
   domain, and older servers omit `attributes` entirely, in which case the board falls
   back to a plain on/off toggle. See signal-map §9.4 (#7). */
export interface HAAttributes {
   brightness?: number; // light, 0-255
   percentage?: number; // fan, 0-100
   position?: number; // cover, 0-100 (from current_position)
   hvacMode?: string; // climate, current mode
   hvacModes?: string[]; // climate, the dropdown's options
   currentTemp?: number; // climate, reading
   targetTemp?: number; // climate, target
   unit?: string; // sensor, unit_of_measurement (for the readout)
   deviceClass?: string; // sensor/binary_sensor
}

/* One Home Assistant entity from ha_list_entities. `domain` (light | switch |
   climate | lock | sensor | ...) drives grouping / the widget kind; `area` is the
   room name ("" when the entity isn't assigned to an area in HA). `state` is a raw
   string ("on" / "off" / "locked" / a bare number). `attributes` is present once
   DAWN ships §9.4 (#7); absent it, the board stays on/off toggles. */
export interface HAEntity {
   entityId: string;
   name: string;
   domain: string;
   area: string;
   state: string;
   attributes?: HAAttributes;
}

/* A control intent from an HA widget: mirrors HA's own service model. Sent by the
   board's toggles/sliders/dropdowns; `data` carries service params (brightness,
   hvac_mode, position, ...). See signal-map §9.4 (#8). This is a deliberate,
   user-initiated Tier-C write, like music transport - not ambient control. */
export interface HAServiceCall {
   entityId: string;
   domain: string;
   service: string;
   data?: Record<string, unknown>;
}

/* Connection status for the board's header (ha_status, or inferred from a failed
   poll). `configured` false => HA isn't set up at all; `connected` false with
   `configured` true => set up but the daemon can't reach it right now. */
export interface HAStatus {
   configured: boolean;
   connected: boolean;
   error?: string;
}

/* What ingest can push to the Home Assistant board (a passive, read-only view).
   HA has no push feed yet (SAGE item #3), so ingest polls and hands over the whole
   entity set each update; the panel diffs it to briefly emphasise changed rows. A
   future ha_state_changed push merges upstream into the same snapshot, so this sink
   never changes. Status arrives separately so "offline" is distinct from "no
   entities on". */
export interface HASink {
   setEntities(entities: HAEntity[]): void;
   setStatus(status: HAStatus): void;
}

/* One SAGE watch (a proactive-alert rule), a camelCased mirror of DAWN's watch_list
   watch object, enriched with the catalog label/unit and a live reading. `ruleType` is
   left a plain string (DAWN can emit threshold|slope|absence|match; only two are used
   today) so an unknown kind renders generically. `current` is guarded independently of
   `hasCurrent` (DAWN omits it when the reading is non-finite even if hasCurrent). */
export interface WatchItem {
   id: number;
   name: string;
   metric: string;
   label: string; // catalog label, e.g. "system temperature"
   unit: string; // literal UTF-8 on the wire ("°C", "%", "ppm", "" for counts)
   ruleType: string; // "threshold" | "slope" | "absence" | ...
   direction: string; // threshold: "above" | "below"; slope: "rising" | "falling"
   threshold?: number; // threshold rule: metric units. Omitted when non-finite / on a slope row.
   slopePerMin?: number; // slope rule: rate trigger, positive magnitude, canonical units/MINUTE
   slopeWindowSec?: number; // slope rule: averaging window (seconds); omitted when absent
   absenceAfterSec: number;
   notify: string; // "alert" | "ambient" (digest is DAWN-P0 log-only, not offered in the UI)
   enabled: boolean;
   /* true = user-named (authoritative; shown as the row title, spoken in alerts). false = a
      system auto-name (server owns it, regenerates it on a condition edit). Feature-detected:
      absent on older servers -> treat as false (auto). */
   named?: boolean;
   source: string; // source_tag, the group key: "stat" | "suit" | "component" | ...
   hasCurrent: boolean;
   current?: number;
   /* Authoritative "condition currently met" from DAWN (hysteresis-aware). Optional/
      feature-detected: absent on older servers -> no breach tint. */
   breaching?: boolean;
}

/* The mutable dials of a watch, sent by the edit modal (the FULL field state - a partial
   send would reset omitted fields to catalog defaults server-side). Rule-type-specific:
   DAWN rejects cross-vocabulary (above/below only on threshold, rising/falling only on
   slope). `ruleType` drives an in-place kind switch (threshold <-> slope); omit to keep the
   current kind (absence is not switchable). The trigger key follows the kind: `threshold`
   for a threshold rule (or seconds of silence for absence), `slopePerMin` (+ optional
   `slopeWindowSec`) for a slope rule. Per-minute is canonical on the wire. */
export interface WatchFields {
   name?: string; // user-facing watch name; sent only when non-empty (empty keeps the current/auto name)
   ruleType?: string; // "threshold" | "slope"
   direction?: string; // threshold: "above"|"below"; slope: "rising"|"falling"
   threshold?: number; // threshold: metric units; absence: seconds of silence
   slopePerMin?: number; // slope: positive magnitude, units/MINUTE (sign comes from direction)
   slopeWindowSec?: number; // slope: averaging window in seconds (optional)
   notify?: string; // "alert" | "ambient"
}

/* A watchable metric (powers the add modal). Newer servers also carry the metric's natural
   rule shape + seed values (feature-detected; absent on older servers). */
export interface WatchCatalogEntry {
   key: string;
   label: string;
   unit: string;
   ruleType?: string; // the metric's natural kind: "threshold" | "slope" | "absence"
   defaultDirection?: string; // seed direction for a fresh add
   defaultThreshold?: number; // seed threshold for a fresh add
}

/* List outcome, so the panel shows a real "couldn't list" state instead of an empty one
   (a failed watch_list_response carries no watches/catalog/attention_enabled), and the
   display-only armed/disarmed flag. */
export interface WatchesStatus {
   ok: boolean; // the last watch_list succeeded
   attentionEnabled: boolean; // global SAGE attention flag - DISPLAY ONLY (not togglable here)
   error?: string;
}

/* One live reading from the ~1 Hz watch_readings stream: just the volatile value, keyed by
   watch id. `current` omitted when non-finite/absent (hasCurrent:false). */
export interface WatchReading {
   id: number;
   hasCurrent: boolean;
   current?: number;
   breaching?: boolean; // authoritative breach state, ticks with the value (feature-detected)
}

export interface WatchesSink {
   /* Full watch set + the metric catalog (success path). */
   setWatches(watches: WatchItem[], catalog: WatchCatalogEntry[]): void;
   /* List status + armed/disarmed; on failure keeps the last rows and shows the error. */
   setStatus(status: WatchesStatus): void;
   /* Patch just the live readings (from the watch_readings stream) onto the existing rows -
      updates the numbers in place, no re-render of the rule structure. */
   setReadings(readings: WatchReading[]): void;
}

/* --- Stocks portfolio (Schwab-backed, read-only, owner-scoped over the WS) --------------- */

export type StockStatus = "ok" | "not_connected" | "rate_limited" | "token_expired" | "error";
export type StockMarket = "regular" | "pre" | "post" | "closed";
export type StockAssetType =
   "equity" | "etf" | "option" | "mutual_fund" | "cash_equivalent" | "other";

/* One holding. `qty`/`price`/`value` are raw; the view formats. `dayChangePct` /
   `unrealizedPlPct` are signed (18.82 = +18.82%). `dayChange` can be negative honestly. */
/* Extended-hours (pre/post-market) quote overlay for one row. PER-SHARE on the wire (aligned with
   `price`): `change` = ext last - regular-session close, `changePct` signed. Present only in an ext
   window with ext-hours on AND the row actually traded extended; omitted otherwise. Optional +
   feature-detected. On the portfolio panel derive a position-level dollar via `change * qty` (its
   sibling day-change is a position total); on the watchlist it is used per-share as-is. */
export interface StockExt {
   price: number;
   change: number;
   changePct: number;
}

export interface StockPosition {
   symbol: string; // full string incl. an OCC option symbol (compacted for display only)
   /* Instrument name (Schwab's instrument.description, e.g. "Apple Inc."). Optional +
      feature-detected: absent on an older daemon that doesn't emit it -> no symbol tooltip. */
   description?: string;
   assetType: StockAssetType;
   qty: number;
   price: number;
   value: number;
   unrealizedPl: number;
   unrealizedPlPct: number;
   dayChange: number;
   dayChangePct: number;
   ext?: StockExt; // pre/post-market overlay (per-share); render position-level via change * qty
}

export interface StockAccount {
   label: string; // masked "…1234"
   value: number;
   cash: number; // settled cash; rendered as its own line so holdings + cash reconcile to value
   dayChange: number;
   unrealizedPl: number;
   unrealizedPlPct: number;
   positions: StockPosition[];
}

/* The numeric body of a portfolio update. Present ONLY when the frame actually carries numbers
   (status ok, or a transient error replaying the last-known snapshot); absent for a state-only
   frame (token_expired / a cold not_connected). */
export interface StockSnapshot {
   asOf: number; // unix seconds; on a closed market this is the prior session's close
   totalValue: number;
   totalDayChange: number;
   totalDayChangePct: number;
   totalUnrealizedPl: number;
   totalUnrealizedPlPct: number;
   accounts: StockAccount[];
}

export interface StockPortfolio {
   status: StockStatus;
   market: StockMarket;
   extHours: boolean;
   /* The Schwab OAuth link (refresh-token) expiry, unix seconds. One link covers all
      accounts, so it is top-level. Present on ANY frame once known - including the
      state-only token_expired frame - and OMITTED (undefined) when unknown (not linked /
      before the first refresher cycle). Can be in the PAST (already lapsed). Optional +
      feature-detected: an older daemon omits it. Lets the panel warn ahead of the silent
      weekly relink. */
   linkExpiresAt?: number;
   snapshot?: StockSnapshot;
}

export interface StocksSink {
   /* A portfolio update (immediate on subscribe, then on cadence, or one-shot from get). The
      view branches on `snapshot` presence for what to draw and on `status` for the badge. */
   setPortfolio(portfolio: StockPortfolio): void;
   /* This DAWN doesn't have the portfolio feed (UNKNOWN_TYPE); false again on a new connection. */
   setUnsupported?(on: boolean): void;
}

/* One watched (not-held) symbol: quote data only - no qty/value/unrealized, since it is not a
   holding. `description` is the instrument name (same messy-until-normalized source as a
   position's), optional + feature-detected. All `_pct` signed. */
export interface StockWatchSymbol {
   symbol: string;
   description?: string;
   assetType: StockAssetType;
   price: number;
   dayChange: number;
   dayChangePct: number;
   ext?: StockExt; // pre/post-market overlay (per-share; not held, so used as-is)
   /* false = stored on the watchlist but Schwab returned no quote (a well-formed typo that isn't a
      real ticker; requested-minus-returned server-side). The row renders dimmed "no quote" so the
      user can see + prune it. Optional + feature-detected: absent means quotable (older daemon never
      includes unquotable symbols). price/day fields are meaningless when this is false. */
   quotable?: boolean;
}

/* The user's watchlist quote frame (stocks_watch_update). `symbols` is empty when nothing is
   watched (a distinct empty state from a link error). `asOf` is present only when the frame
   carries quotes; a state-only frame (token_expired / cold not_connected) omits it, like the
   portfolio frame. Shares the Schwab link with the portfolio. */
export interface StockWatchlist {
   status: StockStatus;
   market: StockMarket;
   asOf?: number;
   symbols: StockWatchSymbol[];
}

export interface WatchlistSink {
   /* A watchlist update: immediate on subscribe, then on cadence, on a set (add/remove), or
      one-shot from get. Gated on the WATCHLIST panel's own visibility (its own subscription,
      independent of the portfolio). */
   setWatchlist(watchlist: StockWatchlist): void;
   /* This DAWN doesn't have the watchlist feed (UNKNOWN_TYPE); false again on a new connection. */
   setUnsupported?(on: boolean): void;
}

/* A transient attention card: a proactive alert, a ringing alarm, a job/observation
   toast. `tone:"attention"` is the warm needs-you channel. `persist` marks a needs-you
   notice that settles to a quiet float instead of auto-dismissing when left unsnapped.
   `hold` is seconds fully visible before an unsnapped toast begins to fade. `x`/`y` are
   the abstract default spot (-1..1) the card first appears at, until the user moves or
   snaps it (after which its own persisted position wins). */
/* A named action button on a notice (e.g. a ringing alarm's Snooze / Dismiss). Clicking one
   removes the card and calls Ingest.noticeAction(noticeId, id). When a notice has actions the
   card shows them instead of the plain close (x) - the actions include the dismiss path. */
export interface NoticeAction {
   id: string; // sent back through noticeAction (e.g. "snooze" | "dismiss")
   label: string; // button text
   /* Optional value dropdown shown beside the button (e.g. the alarm Snooze's durations).
      The selected option's `value` is passed to noticeAction as the 3rd arg on click. */
   options?: Array<{ value: string; label: string }>;
   defaultValue?: string; // pre-selected option value (e.g. "10" minutes)
   disabled?: boolean; // shown but not clickable (e.g. a call's buttons while it's answering)
   keepOpen?: boolean; // pressing it leaves the card up (its owner updates or removes it)
}

/* What tapping a click-to-open notice opens. The notify layer only reports it; main.ts routes
   each kind to its view. */
export type NoticeOpen =
   | { kind: "conversation"; id: number }
   | { kind: "email"; accountId: number; messageId: string }
   /* A background job, shown in the Work panel (by its conversation id). */
   | { kind: "job"; id: number };

/* The ingest's own notice helper, as its feed modules see it (DawnIngest.spikeNotice). */
export type SpikeNotice = (
   id: string,
   kind: string,
   summary: string,
   opts: {
      tone?: "nominal" | "attention";
      hold?: number;
      detail?: string;
      persist?: boolean;
      critical?: boolean;
      urgent?: boolean;
      actions?: NoticeAction[];
      open?: NoticeOpen;
   }
) => void;

export interface Notice {
   id: string;
   kind: string;
   summary: string;
   detail?: string;
   /* Action buttons (a ringing alarm's Snooze/Dismiss). When present, the card renders these
      and omits the plain x-close (an action carries the dismiss). */
   actions?: NoticeAction[];
   /* A list body (e.g. the active-jobs card's job titles), rendered under the summary. */
   items?: string[];
   tone?: "nominal" | "attention";
   persist?: boolean;
   /* A needs-you-now persist card (a ringing alarm) that the persist-cap must NOT evict:
      evicting it would remove the only on-screen control for something still sounding. Rare
      and self-limiting (a ringing alarm is dismissed or server-times-out), so exempting it
      does not reopen the unbounded-growth the cap guards against. */
   critical?: boolean;
   /* A live, needs-attention fire that should WAKE the ambient-standby screensaver (peek):
      a ringing alarm, a live (non-missed) fired timer/reminder/briefing, or a SAGE level=alert.
      Stamped at the source - NOT inferred from tone/persist - so reconnect/`missed` replays and
      lingering cards never spuriously light the display. Consumed only by the standby layer. */
   urgent?: boolean;
   hold?: number;
   /* A persistent status widget (the jobs card), not a transient toast: always full
      presence, never fades or auto-dismisses, and has no close control - it is shown
      while relevant and removed via `remove` when not. Still movable/snappable like the
      instruments. `persist`/`hold`/`tone` transient fields are ignored when sticky. */
   sticky?: boolean;
   /* If set, the card is click-to-open: a tap on its body (not a control, not a drag) opens
      this target. A morning-briefing card opens its conversation (scheduler_notification
      carries the briefing's conversation_id); a new-mail card opens the message in the Mail
      panel. Absent for notices with nothing behind them. */
   open?: NoticeOpen;
   /* An optional picture (a caller's photo): a raster data: URI only; anything else is ignored. */
   image?: string;
   /* A small, single-line card (a minimized in-call bar). */
   compact?: boolean;
}

/* What ingest can push to the notification layer. Notices are self-owned movable cards
   (they snap exactly like the music/calendar/HA instruments); the layer owns their
   lifecycle, so this sink is just add/replace (`notify`, keyed by id) and `remove`. */
export interface NotificationsSink {
   notify(notice: Notice): void;
   remove(id: string): void;
}

/* One item from DAWN's document library (doc_library_list). A NOTE carries its full body
   inline (`text`, ≤4KB, single-chunk); an uploaded DOCUMENT carries metadata only over the
   WebSocket. `filetype` is "note" for notes, else the file extension (pdf/txt/md/docx/...).
   `originalBlobId`/`hasOriginal` gate reading a document's body: the original file is fetched
   separately via Ingest.fetchDocumentOriginal, but only once DAWN exposes the blob id on the
   list response (signal-map §9 backend ask). Until then a document is a metadata-only row. */
export interface LibraryItem {
   id: number;
   filename: string; // note label, or the document's filename
   filetype: string; // "note" | "pdf" | "txt" | "md" | "docx" | ...
   isNote: boolean;
   text?: string; // note body (notes only; documents have no body over the WS)
   numChunks: number;
   isGlobal: boolean;
   createdAt: number; // epoch seconds
   originalBlobId?: string; // present once DAWN ships the field; else no fetch/download
   hasOriginal?: boolean; // an original file is stored (best-effort server-side)
}

/* What ingest can push to the library panel (a passive, read-only view; a poll like the
   calendar/HA boards, not ambient store state). `setItems` replaces (`append:false`) or
   appends a page; `searching` marks a search result set so the panel can guard a stale late
   response after the query was cleared; `hasMore` drives the load-more affordance. */
export interface LibrarySink {
   setItems(
      items: LibraryItem[],
      opts: { append: boolean; searching: boolean; hasMore: boolean }
   ): void;
}

/* One item DAWN pulled into context for a turn (a focus-block candidate). Read off the
   pushed `context_injection` frame - which is FLAT AT THE ROOT, not under `payload` (the
   signal map §3.2 implies a payload wrapper; verified against DAWN webui_broadcasts.c that
   there is none). `text` (and `sourceId`) are memory/model-sourced, so the panel is
   untrusted-input territory: bind every string via textContent. */
export interface ContextItem {
   /* Unique per-row key ("fact:8502"); "" for non-citeable rows (calendar/document/etc).
      This is what the `context_citations` frame references - NOT sourceId, which is the
      adapter's per-CATEGORY static string ("memory_fact") and not unique per row. */
   itemId: string;
   sourceId: string;
   sourceType: string; // "internal" | "external" | "user-content"
   text: string;
   score: number; // the final blended score
   breakdown: { semantic: number; recency: number; importance: number; source: number };
   appliedSourceWeight: number;
   provenance?: { conversationId: number; msgIdStart: number; msgIdEnd: number };
   /* When the item dates from, unix seconds (absent = no date). Its meaning depends on the
      source: a fact = when learned, a document = when saved, a summary = when summarized, a
      relation = when it began, an entity = when last mentioned, a calendar event = when it
      happens. */
   itemTimestamp?: number;
}

/* One turn's injected context: what DAWN retrieved (and what it filtered out) to answer.
   DAWN scopes the frame server-side to the connection's ACTIVE conversation, so the panel
   only ever sees traces for the conversation on screen - it shows the latest turn. */
export interface ContextTrace {
   conversationId: number;
   turnId: number;
   items: ContextItem[];
   rejections: Array<{ sourceId: string; count: number }>;
}

/* What ingest pushes to the Context panel (a passive, read-only view fed by the pushed
   `context_injection` frame - no request, the "why did it say that" surface). `show`
   replaces the panel with the latest turn's trace; `clear` empties it when the conversation
   changes (new / reset / switch) so a stale trace never lingers. */
export interface ContextSink {
   show(trace: ContextTrace): void;
   clear(): void;
   /* A turn's citations arrived: the model cited these injected rows (by `item_id`) in its
      answer. Scoped to (conversationId, turnId) so a stale frame for a different/old turn is
      ignored. Arrives AFTER show() for the same turn (turn end vs turn start), so the panel
      treats it as a late gold overlay on already-rendered rows. */
   applyCitations(conversationId: number, turnId: number, citedItemIds: string[]): void;
}

/* What memory had already learned from a conversation when it was marked private
   (conversation_learned). `memories` is what the Memory panel lists (facts + summaries +
   preferences); `outdated` are superseded older versions; `relations` are graph links. */
export interface LearnedCounts {
   memories: number;
   outdated: number;
   relations: number;
}

/* The offer to forget what a just-privated conversation taught. Ingest calls it only for the
   conversation on screen, still private, with something to forget; the view shows the
   confirm, and only its Forget button reaches Ingest.forgetConversationMemories. */
export interface MemoryForgetSink {
   /* `stillValid` re-checks "on screen and still private" if the offer has to wait for another
      dialog to close first. */
   offerForgetLearned(
      conversationId: number,
      counts: LearnedCounts,
      assistantName: string,
      stillValid: () => boolean
   ): void;
}

/* What memory learned in one consolidation of a conversation (a batch: DAWN's memory_batch,
   with `memory_batches`). Every string is DAWN's record of the user's memory, some of it
   written by the model (a `reason` with reasonBy "model"), so a view binds it all via
   textContent. Enum fields stay plain strings: DAWN adds kinds, and an unknown one must still
   render. */
export interface MemoryBatchOp {
   opId: number;
   /* added · reinforced · merged · replaced · closed · linked · pref_set · dropped · deferred ·
      suggested_forget */
   op: string;
   /* applied · proposed · undone · stale · kept · consumed · expired */
   status: string;
   outside: boolean;
   /* web · email · research · messaging · document · calendar · mcp · other (null: none) */
   outsideFrom: string | null;
   factId: number | null;
   /* The item when recorded; null for a candidate dropped because the user forgot it. */
   text: string | null;
   targetText: string | null;
   /* current · superseded · gone (null: the op has no counterpart) */
   targetStatus: string | null;
   /* On the kept fact's row: what this batch merged into it. */
   sources: Array<{ factId: number | null; text: string | null }>;
   reason: string | null;
   reasonBy: "model" | "dawn" | null;
   /* What DAWN lets the user do with the op (server-computed): draw only that button. */
   action: "undo" | "keep" | "forget" | null;
}

export interface MemoryBatch {
   batchId: number;
   /* The conversation whose messages hold afterMessageId (null: none). */
   conversationId: number | null;
   /* Its title as DAWN has it now: undefined from a DAWN that doesn't send one, null when there's
      none to show (no conversation, or it's gone). */
   conversationTitle?: string | null;
   afterMessageId: number;
   createdAt: number; // epoch seconds
   /* applied · partial · undone */
   status: string;
   outside: boolean;
   outsideFrom: string | null;
   counts: Record<string, number>;
   ops: MemoryBatchOp[];
}

/* A batch drawn in the conversation on screen, after the message it read up to. `live`: just
   recorded (pushed), so the reply it follows may not have its message id yet. */
export interface MemoryMark {
   batch: MemoryBatch;
   live: boolean;
}

/* One page of the Learned list (list_memory_batches, newest first). */
export interface MemoryBatchPage {
   /* The page's cursor as asked (null: the first page). */
   before: number | null;
   batches: MemoryBatch[];
   /* Where the next page starts (null: no more). */
   nextBefore: number | null;
   error: string | null;
   /* The request it answers (Ingest.listMemoryBatches' id), when DAWN names it (request_refs);
      absent: replies come in the order asked. */
   request?: number;
}

/* The end of an Undo, Keep or Forget (each runs on a DAWN worker and can take seconds). `ok`
   false = nothing (or not everything) was done; the ingest has already said why. For a Keep,
   `factId` is the fact it stored (the new row to point out). */
export type MemoryActionResult =
   | { kind: "undo"; batchId: number; opId: number | null; ok: boolean }
   | { kind: "keep"; batchId: number; opId: number; ok: boolean; factId: number | null }
   | { kind: "forget"; factId: number; ok: boolean };

/* The Memory panel's Learned list. */
export interface MemoryBatchesSink {
   /* This DAWN records batches (memory_batches), learned on every connect. */
   setAvailable(on: boolean): void;
   /* A page asked for with Ingest.listMemoryBatches. */
   setPage(page: MemoryBatchPage): void;
   /* A batch recorded or changed (an undo, a keep, a forgotten fact): replace it by id. */
   upsertBatch(batch: MemoryBatch): void;
   /* A forget removed the batch (its conversation's memories forgotten). */
   removeBatch(batchId: number): void;
   /* A conversation's title changed: the batches it heads show the new one. */
   renameConversation(conversationId: number, title: string): void;
   actionDone(result: MemoryActionResult): void;
   /* Open this batch in the panel (shown, expanded and lit), even if it's outside the pages read. */
   focusBatch(batch: MemoryBatch): void;
   /* The socket dropped: a page or action in flight won't be answered. */
   linkDown(): void;
   /* A new connection: what changed meanwhile comes from a fresh first page. */
   linkUp(): void;
}

/* The sinks ingest fans out to. */
export interface IngestSinks {
   store: Store;
   reactor: ReactorSink;
   conversation: ConversationSink;
   telemetry: TelemetrySink;
   music: MusicSink;
   calendar: CalendarSink;
   schedule: ScheduleSink;
   ha: HASink;
   watches: WatchesSink;
   stocks: StocksSink;
   watchlist: WatchlistSink;
   library: LibrarySink;
   context: ContextSink;
   notifications: NotificationsSink;
   work: WorkSink;
   changes: ChangesSink;
   conversationList: ConversationListSink;
   memoryForget: MemoryForgetSink;
   memoryBatches: MemoryBatchesSink;
   memoryBrowse: MemoryBrowseSink;
}

/* One document on an outgoing turn, for a DAWN taking `document_attachments` (it builds the
   [ATTACHED DOCUMENT] markers itself). `content` is the upload's extracted text. */
export interface OutDocument {
   filename: string;
   size: number;
   content: string;
   blobId?: string;
}

/* A document uploaded via POST /api/documents: DAWN extracts its text server-side and
   optionally stores the original. The composer holds this as a pending attachment and, on send,
   either passes it as a structured attachment (`document_attachments`) or, for an older DAWN,
   inlines it into the turn's text as an [ATTACHED DOCUMENT] marker. */
export interface UploadedDoc {
   filename: string;
   content: string; // extracted text
   size: number; // original size in bytes
   type: string; // extension (pdf/txt/md/...)
   blobId?: string; // present -> the original file is stored and downloadable
}

/* An image uploaded via POST /api/images (client-compressed first). `id` is the server
   reference used BOTH to attach the image to a turn (payload.image_ids, which the daemon
   persists as an [IMAGE:id] marker) and to rehydrate it on reload (/api/images/:id). */
export interface UploadedImage {
   id: string;
   mimeType: string;
   size: number;
}

/* One image on an outgoing turn frame: base64 (no data: prefix) for the live LLM call. The
   paired id rides `image_ids` separately (persistence). Ordered identically. */
export interface OutImage {
   data: string;
   mime_type: string;
}

/*
 * A source of DAWN data. `start` binds the sinks and begins feeding them; the
 * two inbound-from-user hooks (`submit`, `setEngaged`) let the UI push user
 * intent back toward DAWN. `stop` tears everything down.
 */
export interface Ingest {
   start(sinks: IngestSinks): void;
   /* Stop this session's turn (DAWN's `cancel`): the reply in progress, or one still waiting
      for another turn on the conversation (which then comes back unsent). */
   cancelTurn(): void;
   /* Stop the other turn this session's turn waits for (turn_wait's `stop_other_reply`). */
   stopOtherReply(): void;
   /* User submitted a turn. `attachments.images` (base64) rides the frame for the live LLM
      call; `attachments.imageIds` (from the /api/images upload, order-matched) is MANDATORY
      whenever images are present - the daemon persists it as [IMAGE:id] markers so images
      survive a reload (hard cut-over, no fallback). `attachments.documents` go as the structured
      `attachments` field for a DAWN taking `document_attachments`; otherwise the caller inlines them
      into `text`. `attachments.turnRef` rides as `client_ref` under `turn_refs`. `attachments.fromVisual` marks a
      rendered visual's prompt (`from_visual`), so DAWN lets no confirm count in that turn. */
   submit(
      text: string,
      attachments?: {
         turnRef?: string;
         documents?: OutDocument[];
         images?: OutImage[];
         imageIds?: string[];
         fromVisual?: boolean;
         emailRefs?: EmailRef[];
      }
   ): void;
   /* Upload a document to DAWN (POST /api/documents, multipart) so the composer can attach
      it to the next turn. A sanctioned conversation-input write, same class as chat submit.
      Returns the extracted text + metadata; rejects on failure. */
   uploadDocument(file: File): Promise<UploadedDoc>;
   /* Upload a (client-compressed) image to DAWN (POST /api/images, multipart). A sanctioned
      conversation-input write. Returns the server id used to attach + rehydrate it. */
   uploadImage(image: Blob): Promise<UploadedImage>;
   /* Whether the active model can see images (from get_config's llm.cloud/local.vision_enabled,
      resolved against the current mode). The composer gates image attach on this. */
   isVisionCapable(): boolean;
   /* User dismissed a transient notice via its close (x); the source may propagate it to
      DAWN (e.g. a ringing alarm needs scheduler_action{dismiss} to actually stop). */
   dismiss(id: string): void;
   /* User clicked a named action button on a notice (e.g. a ringing alarm's Snooze/Dismiss).
      `action` is the NoticeAction id; `value` is the chosen dropdown option, if any (e.g. the
      snooze minutes). The source maps it to the right write (scheduler_action). */
   noticeAction(id: string, action: string, value?: string): void;
   /* User deleted one of their own memories from the Context panel (a confirm-gated
      destructive write on the user's own memory). `itemId`
      is the context row's `item_id` ("fact:8502" / "entity:7" / "summary:2496"); the source
      maps the prefix to the matching delete_memory_* verb. Non-memory prefixes are ignored. */
   deleteMemory(itemId: string): void;
   /* The Work panel: a page of finished jobs (older than `before`), and an action on one job.
      Each says whether it was sent. */
   jobsHistory(before?: JobCursor): boolean;
   jobAction(action: JobAction, jobId: number): boolean;
   /* The user's answer to what a coding run waits on (coding_reply). False: not sent. */
   codingReply(
      jobId: number,
      requestId: number,
      decision: CodingDecision,
      answer?: string
   ): boolean;
   /* What the coding runs wait on, read again (the Work panel came up). */
   codingRefresh(): void;
   /* A coding run's changes (the Changes panel): opened on the user's click, what it asks for
      meanwhile (a scope, a file), and closed. */
   changesOpen(jobId: number): void;
   changesAsk(want: ViewWant): void;
   changesClose(): void;
   /* Publish and close a coding run (the Changes panel's footer). False: not sent. */
   changesPreview(jobId: number): boolean;
   changesPublish(jobId: number, args: PublishArgs): boolean;
   changesCloseRun(jobId: number, confirmHead?: string): boolean;
   /* The window the calendar's Month tab shows (epoch seconds), read now and kept current until
      it's closed (null). */
   calendarRange(range: { start: number; end: number } | null): void;
   /* The schedule's writes, each from a button in the Schedule tab (scheduler_action): cancel an
      event (`occurrence`: skip this one only; otherwise a repeating one ends), clear a missed one,
      dismiss or snooze a ringing one, set a briefing's instructions. Whether it was sent. */
   scheduleCancel(eventId: number, occurrence: boolean): boolean;
   scheduleClearMissed(eventId: number): boolean;
   scheduleRespond(eventId: number, action: "dismiss" | "snooze", minutes?: number): boolean;
   scheduleSetInstructions(eventId: number, instructions: string): boolean;
   /* User engaged/left the input (focus), which affects the listening state. */
   setEngaged(engaged: boolean): void;
   /* Music transport (a deliberate Tier-C write, like chat submit): a music_control
      action verb plus its params, e.g. musicControl("seek", { position_sec: 42 }). */
   musicControl(action: string, params?: Record<string, unknown>): void;
   /* Reads for the player's queue and library section: the queue (music_queue list), a search
      (music_search; "source:plex" / "source:local" narrows it), and a library browse page
      (music_library: stats, tracks, artists, albums, tracks_by_artist, tracks_by_album). */
   musicQueueList(): void;
   musicSearch(query: string): void;
   musicLibrary(type: string, params?: Record<string, unknown>): void;
   /* User asked the HA board for fresh state now (force a live re-poll instead of
      waiting for the interval). A read, like the other calendar/HA polls. */
   refreshHA(): void;
   /* A deliberate user action from an HA widget (toggle/slider/dropdown): sends
      ha_call_service to DAWN (signal-map §9.4 #8), a Tier-C write treated like music
      transport. The server reconciles by broadcasting fresh state. See DawnIngest.haControl. */
   haControl(call: HAServiceCall): void;
   /* Re-request the SAGE watch list (watch_list). Poll-only - there is no push; a watch
      FIRING arrives via the attention_alert / silent_observation notices instead. */
   requestWatches(): void;
   /* Enable/disable one watch (watch_set_enabled): a benign per-watch flip, the sanctioned
      deliberate-user-action class (like set_pinned). The server reconciles via a re-list.
      Blocked (with a notice) on a dead link, like haControl. */
   setWatchEnabled(id: number, enabled: boolean): void;
   /* Opt into (or out of) the ~1 Hz watch_readings live-gauge stream. Driven off Watches
      panel visibility: subscribe when shown, unsubscribe when hidden - so DAWN only pushes
      readings when a client is actually looking. Re-subscribed on reconnect if still wanted. */
   watchReadingsSubscribe(enabled: boolean): void;
   /* Phase-2 watch CRUD - per-user proactive rules, deliberate user actions (same class as
      the conversation picker's verbs). `addWatch` CREATES a new watch on a metric (a metric can
      hold several named watches now, so add never dedups); `fields` carries the name + condition
      the create modal collected, so nothing is written until Save. `updateWatch` sends the FULL
      field state (partial sends would reset omitted fields to defaults). `removeWatch` is only
      ever called from a confirm-gated gesture. All server-reconciled via a re-list. */
   addWatch(metric: string, fields?: WatchFields): void;
   updateWatch(id: number, fields: WatchFields): void;
   removeWatch(id: number): void;
   /* --- Stocks portfolio (read-only, owner-scoped). Same visibility-gated pattern as the
      watch-readings stream: subscribe when the panel is EFFECTIVELY visible (shown AND not
      suspended by standby / a hidden tab), unsubscribe otherwise, re-subscribe on reconnect if
      still wanted - so DAWN only fetches from Schwab when someone is actually watching. A read;
      no new write. `extHours` rides the subscribe so the server picks the off-hours cadence. --- */
   stocksPortfolioSubscribe(enabled: boolean, extHours: boolean): void;
   /* One-shot cached snapshot (the manual refresh button) - stocks_portfolio_get. */
   refreshStocks(extHours: boolean): void;
   /* --- Watchlist (non-held tracked symbols), its OWN subscription independent of the
      portfolio's, gated on the Watchlist panel's effective visibility (mirror of the above).
      refreshWatchlist is the one-shot get. stocksWatchSet is a user-scoped WRITE - the user
      curating their own watchlist (add/remove symbols; same sanctioned class as the Watches
      panel's watch_add/remove), delta-applied server-side (dedup, clamp). --- */
   stocksWatchSubscribe(enabled: boolean, extHours: boolean): void;
   refreshWatchlist(extHours: boolean): void;
   stocksWatchSet(add: string[], remove: string[]): void;
   /* --- Conversation picker (request/response). listConversations paginates; searchConversations
      filters (title, or message content when `content`). loadConversation / newConversation are
      the already-sanctioned reads/opens. rename / delete / setPinned are deliberate, user-initiated
      Tier-C writes (like set_private / music transport): delete is DESTRUCTIVE (cascades images +
      child jobs server-side) and MUST be confirm-gated by the caller. --- */
   listConversations(opts: { limit: number; offset: number }): void;
   searchConversations(
      query: string,
      content: boolean,
      opts?: { limit?: number; offset?: number }
   ): void;
   loadConversation(id: number): void;
   /* Open a conversation a reply links (its own scroll and way back); and go back from it. */
   openLinked(ref: ConversationRef): void;
   linkBack(): void;
   /* Start a fresh conversation. Plain: lazy (the first message creates it). `private: true`:
      created now and resolved only once DAWN has confirmed it private (false on failure or a
      dead link), so a caller arming something sensitive (an email chip) never lands public. */
   newConversation(opts?: { private?: boolean }): Promise<boolean>;
   renameConversation(id: number, title: string): void;
   deleteConversation(id: number): void;
   setPinned(id: number, pinned: boolean): void;
   /* Forget every memory learned from a conversation and its continuations
      (forget_conversation_memories). DESTRUCTIVE, the user's own memory: the caller MUST gate
      it behind a named confirm reached from a deliberate gesture, never a frame handler.
      Progress + the result surface as a notice (the reply can take ~2 min). */
   forgetConversationMemories(id: number): void;
   /* --- The Memory panel's Learned list (memory_batches). The read pages newest first from
      `before` (absent: the newest). The writes are the user's own memory, each from a button:
      undo one op, or every op of a batch (opId null; the caller confirms that one); keep a
      candidate memory set aside; forget a fact memory suggested forgetting (DESTRUCTIVE: the
      caller confirms it). Each answers through MemoryBatchesSink.actionDone. The writes return
      false, and the read 0, when nothing was sent (not connected, or this DAWN doesn't record
      batches); the read returns the request's id otherwise (its page carries it back). */
   listMemoryBatches(before?: number): number;
   /* --- The Memory panel's browser (reads only; memory-browse.ts). Each returns the request's id
      (its reply carries it back through MemoryBrowseSink), or 0 when nothing was sent. */
   memoryStats(): number;
   listMemory(kind: MemoryKind, offset: number, sort?: string): number;
   searchMemory(query: string): number;
   memoryFactSource(factId: number): number;
   /* Forget one memory from the browser (DESTRUCTIVE: the caller confirms it). `key` is the
      fact, summary or entity id, or the preference's category; `noNear` leaves similar memories
      out of a fact's reply. Answered through MemoryBrowseSink.forgotten; false when nothing was
      sent. */
   forgetMemoryRecord(kind: MemoryKind, key: number | string, noNear?: boolean): boolean;
   undoMemoryBatch(batchId: number, opId: number | null): boolean;
   keepMemoryOp(batchId: number, opId: number): boolean;
   forgetMemoryFact(factId: number): boolean;
   /* --- Library (document + notes viewer). Reads: doc_library_list (list/search/paginate)
      plus an original-file fetch and the full-text get; the two edit writes are below
      (updateNote / updateDocText). --- refreshLibrary re-lists the first page; searchLibrary
      runs the BM25 label/body search; loadMoreLibrary pages the plain list (server offset =
      current loaded count). */
   refreshLibrary(): void;
   searchLibrary(query: string, opts?: { limit?: number; offset?: number }): void;
   loadMoreLibrary(offset: number): void;
   /* Fetch a document's original file (txt/md rendered inline; binary types downloaded). A
      read, same class as the calendar/HA polls; routed through ingest so the view never
      touches the DAWN HTTP boundary directly. Returns the raw bytes + content type - the
      view decodes text itself and object-URLs binaries for download. Rejects on failure. */
   fetchDocumentOriginal(blobId: string): Promise<{ blob: Blob; contentType: string }>;
   /* Fetch an attached image's bytes over the same-origin /api proxy (GET /api/images/<id>),
      the cookie riding it - mirrors fetchDocumentOriginal. The conversation view object-URLs
      the blob into an <img>. A read; routed through ingest so the view never touches the
      DAWN HTTP boundary directly. Rejects on failure. */
   fetchImage(id: string): Promise<{ blob: Blob; contentType: string }>;
   /* Fetch one of DAWN's vendor scripts (`/js/vendor/…`, e.g. Chart.js) for a visual to inline.
      DAWN serves them only to a signed-in browser, so it goes with this app's login. Resolves the
      script text; rejects on anything that isn't JavaScript (a login page must never be inlined). */
   fetchVendorScript(path: string): Promise<string>;
   /* What DAWN's memory says about these memories (get_memory_items, the `memory_items` flag):
      names, fact and summary text, relation predicates, for the memory core's explore panel.
      Resolves with what's known (possibly nothing); never rejects. A read. */
   getMemoryItems(ids: readonly string[]): Promise<ReadonlyMap<string, MemoryItem>>;
   /* Fetch a document's reassembled full text (doc_library_get) - the readable body of a
      document with no uploaded original (e.g. a generated research report), or the
      extracted text of one that has. Resolves with the text + metadata, or null when
      unavailable (owner-scoped, requires stored full text). A read, over the WS. */
   getDocumentText(
      id: number
   ): Promise<{ text: string; filename: string; filetype: string } | null>;
   /* --- Library WRITE verbs (the reader's Edit button). Writes on the user's OWN
      content, like memory deletes; non-destructive - DAWN archives the
      prior version server-side, so an edit is undoable. Each resolves null on success or a
      human-readable error string (surfaced inline in the reader); never rejects for an
      expected failure. --- */
   /* Save an edited NOTE (doc_library_note_update). `label` is the note's filename - DAWN keys
      notes by label and rejects a rename that collides with another note. */
   updateNote(id: number, label: string, text: string): Promise<string | null>;
   /* Save an edited DOCUMENT's stored text (doc_library_doc_update; re-chunks + re-embeds). A
      pre-v63 doc with no stored full text is rejected server-side with that error string. */
   updateDocText(id: number, text: string): Promise<string | null>;
   /* Stop the live session (disconnect); in-session, audio contexts are kept for reuse. */
   stop(): void;
   /* The user's settings that follow the person (8.7): DAWN-backed where DAWN keeps them, else this
      browser. One instance for the page; disposed with the ingest. */
   userPrefs(): UserPrefs;
   /* The Mail panel's new-mail chime (gated by the "Alarm sounds" preference; silent without audio). */
   playMailChime(): void;
   /* Final teardown (HMR/unmount): stop AND release the audio graphs. Distinct from stop()
      so an in-session reconnect can reuse the AudioContexts instead of stacking new ones. */
   dispose(): void;
}

/* The link to DAWN, as the login panel and the Connection dialog show it. */
export type LinkStatus =
   | "checking" // silently probing a stored session on load - no card shown
   | "idle"
   | "authenticating"
   | "connecting"
   | "connected"
   | "stale" // socket open but a heartbeat ping went unanswered - link unstable, not yet dead
   | "superseded" // another tab took over this session (WS close 4001); we backed off, awaiting reclaim
   | "disconnected"
   | "error";
