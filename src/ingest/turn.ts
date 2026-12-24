/* The turn: this session's turn and the reply it gets (streams, transcripts, the saved row's
   adoption, live tool steps, the activity chip), Stop and its drain, a turn waiting for another
   (turn_wait), typed turns (submit) and the ways DAWN refuses them. Which conversation is on
   screen, loading it, and matching replies to requests stay in the core; this reads the
   conversation through it and never changes it. */

import { toRefs } from "./conversation-links.ts";
import { parseReasoning } from "./reasoning-wire.ts";
import type {
   ActivityStatus,
   IngestSinks,
   OutDocument,
   OutImage,
   SpikeNotice,
   TurnWait
} from "./ingest.ts";
import type { EmailRef } from "./email.ts";
import { toActivity, toReactorState } from "./state-map.ts";
import { displayCut, interpretMessage, titleFromMessage, toEmailRef } from "./history-wire.ts";
import { str } from "./wire.ts";

/* The sinks a turn draws on. */
type Sinks = Pick<IngestSinks, "conversation" | "conversationList" | "reactor">;

/* What it reads and calls in the core. */
export interface TurnCore {
   send: (msg: object) => boolean;
   sinks: () => Sinks;
   hasFeature: (flag: string) => boolean;
   isLinkLive: () => boolean;
   notifyUser: (message: string) => void;
   spikeNotice: SpikeNotice;
   /* The conversation on screen (read-only here), and this connection's DAWN session. */
   convId: () => number;
   sessionId: () => number | undefined;
   ws: () => { readonly readyState: number } | null;
   /* What DAWN says playing here (stays with the core's binary audio). */
   tts: () => { isSpeaking(): boolean; stop(): void };
   /* A new chat's first message names its conversation (set on new_conversation_response). */
   setPendingTitle: (title: string) => void;
   supportsStructuredDocs: () => boolean;
   supportsEmailRefs: () => boolean;
   /* The feeds a turn's frames touch. */
   conversationListFeed: () => { scheduleListRefresh(): void };
   telemetryFeed: () => { turnEnded(): void };
   modelFeed: () => { applyLlmState(json: string): void };
   voiceInput: () => { updateMicMute(): void };
}

const TYPED_ECHO_TTL_MS = 15000; // window to match a typed turn's echo before it's stale
/* How long a stopped turn's leftover frames may be dropped at most (a safety net: DAWN always ends
   the turn with its tagged idle). */
const STOP_DRAIN_MAX_MS = 180_000;
/* When to offer to stop the other reply, if DAWN's turn_waiting doesn't say (stop_after_ms). */
const TURN_WAIT_STOP_AFTER_MS = 5000;
const TURN_WAIT_STOP_AFTER_MAX_MS = 600_000;

export class Turn {
   /* Texts submitted from the composer, awaiting DAWN's user-transcript echo. DAWN echoes
      every user turn (typed AND voice); we append typed turns locally on submit, so these
      let us dedupe the echo of our own typing. What is left unmatched is spoken input. Each
      carries a timestamp so a stale entry (echo that never arrived) can't later swallow an
      identical spoken turn. */
   private readonly typedEchoes: Array<{ text: string; at: number; ref?: string }> = [];
   /* When a TURN_QUEUE_FULL arrived (its trailing PROCESSING_ERROR is swallowed). */
   private queueFullAt = 0;
   dawnSpeaking = false; // DAWN's `state` is "speaking" (persists across TTS sentence gaps)
   /* Tool-use latch. DAWN pings `tool_call` then flips straight back to `thinking`
      while the tool runs and its results are processed, so the tool_call state alone
      flickers past unseen. We latch "using tools" from the ping until the turn leaves
      the thinking phase (speaking/idle/etc), so even a fast tool call stays visible. */
   private toolActive = false;
   private toolName: string | undefined;
   /* The conversation a tool reset just left, whose in-flight reply still renders here until
      that turn goes idle (see conversation_reset); 0 = none. */
   resetTurnConv = 0; // set by the core's conversation_reset
   private lastState = "idle"; // last applied DAWN machine state (settleTurnOnSwitch)
   private replyChars = 0; // this turn's streamed reply, for the context gauge
   /* Stop. DAWN acks a cancel at once (an untagged `idle` written straight to the socket), AHEAD of
      what the stopped turn had already queued (text, speech, tool steps, states), so the ack ends
      nothing. The turn's own end is its worker's conversation-tagged `idle` (DAWN's cancel exit),
      (untagged when the stop came before DAWN created a fresh chat's conversation: then it is the
      second idle), and DAWN starts no other turn of this session before it, so everything between belongs to the
      stopped turn and is dropped. `afterReply`: the reply had finished (only its speech was
      left), so nothing is marked stopped and DAWN keeps the reply. */
   stopped: {
      afterReply: boolean;
      timer: number;
      idles: number;
      conv: number;
      /* DAWN said it will save the stopped reply (will_persist): its row comes to redraw it. */
      saving: boolean;
   } | null = null;
   private ownTurn = false; // this session's own turn is running (it saw `thinking`): Stop applies
   private liveStreamId = 0; // the reply streaming now (stream_start), 0 between replies
   private replyEnded = false; // this turn's reply finished (terminal stream_end); speech may remain
   /* This session's turn waiting for another on the same conversation (turn_wait), and that
      conversation: shown on the held bubble, with the offer to stop the other reply. */
   private turnWait: (TurnWait & { conversationId: number }) | null = null;
   /* The same wait kept across a link loss: DAWN keeps the turn waiting but doesn't say so again
      after a reconnect, so a reconnect to the same session shows it again (and its draft is kept). */
   keptWait: (TurnWait & { conversationId: number }) | null = null;
   /* This session's speech still playing after its turn ended: Stop stops it here. */
   private speechTail = false;
   /* A stopped reply DAWN saves in the conversation a reset tool left: its row may still redraw
      the bubble on screen. */
   private stoppedSave: { conv: number; streamId: number } | null = null;
   /* A waiting turn the user took back (Stop / Esc): its turn_unsent comes back quietly, since the
      user asked for it. The ref, or "" for a voice turn. */
   private unsentAsked: string | null = null;

   constructor(private readonly core: TurnCore) {}

   private get sinks(): Sinks {
      return this.core.sinks();
   }
   private send(msg: object): boolean {
      return this.core.send(msg);
   }
   private hasFeature(flag: string): boolean {
      return this.core.hasFeature(flag);
   }
   private isLinkLive(): boolean {
      return this.core.isLinkLive();
   }
   private notifyUser(message: string): void {
      this.core.notifyUser(message);
   }
   private spikeNotice(...args: Parameters<SpikeNotice>): void {
      this.core.spikeNotice(...args);
   }
   private get convId(): number {
      return this.core.convId();
   }
   private get sessionId(): number | undefined {
      return this.core.sessionId();
   }
   private get ws(): { readonly readyState: number } | null {
      return this.core.ws();
   }
   private get tts(): { isSpeaking(): boolean; stop(): void } {
      return this.core.tts();
   }
   private set pendingNewConvTitle(title: string) {
      this.core.setPendingTitle(title);
   }
   private supportsStructuredDocs(): boolean {
      return this.core.supportsStructuredDocs();
   }
   private supportsEmailRefs(): boolean {
      return this.core.supportsEmailRefs();
   }
   private get conversationListFeed(): { scheduleListRefresh(): void } {
      return this.core.conversationListFeed();
   }
   private get telemetryFeed(): { turnEnded(): void } {
      return this.core.telemetryFeed();
   }
   private get modelFeed(): { applyLlmState(json: string): void } {
      return this.core.modelFeed();
   }
   private get voiceInput(): { updateMicMute(): void } {
      return this.core.voiceInput();
   }

   /* What DAWN says has finished playing here (the TTS's onActive): the turn's speech tail ends. */
   speechPlayed(on: boolean): void {
      if (!on && this.speechTail) {
         this.speechTail = false; // the reply's speech has played out
         if (!this.ownTurn) this.sinks.conversation.setTurnActive(false);
      }
   }

   /* The main socket closed: no turn survives the link for this view. Stop goes away until one
      runs again, and a waiting turn's frames aren't re-sent after a reconnect (DAWN keeps it; its
      own frames follow when it starts). */
   linkDown(): void {
      this.endStop();
      this.ownTurn = false;
      this.liveStreamId = 0;
      this.replyEnded = false;
      this.speechTail = false;
      this.unsentAsked = null;
      this.stoppedSave = null; // a reload after the reconnect draws the row
      this.sinks.conversation.setTurnActive(false);
      this.setTurnWait(null, true); // kept: DAWN still holds the turn
   }

   /* A session frame: a turn that waited when the link went is still waiting in the same session
      (DAWN sends its frames when it starts), and gone with a fresh one (the reload shows what was
      saved). */
   onSession(reconnected: boolean): void {
      if (this.keptWait) {
         const k = this.keptWait;
         if (reconnected && k.conversationId === this.convId) {
            this.setTurnWait({ ...k, stopping: false });
            this.ownTurn = true;
            this.sinks.conversation.setTurnActive(true);
         } else {
            this.keptWait = null;
            this.sinks.conversation.releaseTurns();
         }
      }
   }

   /* The turn's frames (the core lists them in its switch). */
   onFrame(type: string, p: Record<string, unknown>): void {
      switch (type) {
         case "turn_waiting": {
            /* turn_wait: this session's turn waits for another on the same conversation, or now
               starts (waiting:false; its own frames follow). Only for the conversation on screen. */
            if (!this.hasFeature("turn_wait")) break;
            const conv = Number(p.conversation_id ?? 0);
            if (!conv || conv !== this.convId) break;
            if (p.waiting === false) {
               this.setTurnWait(null);
               break;
            }
            const ref = typeof p.client_ref === "string" ? p.client_ref : undefined;
            /* Bounded: a timer longer than ~24.8 days fires at once in browsers. */
            const after =
               typeof p.stop_after_ms === "number" && p.stop_after_ms >= 0
                  ? Math.min(p.stop_after_ms, TURN_WAIT_STOP_AFTER_MAX_MS)
                  : TURN_WAIT_STOP_AFTER_MS;
            /* The same wait said again keeps its state (a stop already asked for, its timer). */
            if (this.turnWait && this.turnWait.ref === ref && this.turnWait.conversationId === conv)
               break;
            this.setTurnWait({
               conversationId: conv,
               ref,
               holder: p.holder === "job" || p.holder === "channel" ? p.holder : "turn",
               stopAfterMs: after,
               stopping: false
            });
            /* DAWN says this session's turn waits: it is ours to stop, whatever state came before
               (another app's reply may be speaking here). */
            if (!this.stopped) {
               this.ownTurn = true;
               this.sinks.conversation.setTurnActive(true);
            }
            break;
         }

         case "turn_unsent": {
            /* turn_wait: the waiting turn stopped before it started (the user's Stop, its
               connection gone too long, a shutdown); nothing of it was saved. A typed one comes
               back to the composer, merged ahead of any draft; a voice one is just said so. */
            if (!this.hasFeature("turn_wait")) break;
            const ref = typeof p.client_ref === "string" ? p.client_ref : undefined;
            /* A voice turn's (no ref) is said only for the conversation on screen: one that waited
               here, or (DAWN #125) one stopped before it ran, waiting or not. A typed one is matched
               by its ref, which also covers a new chat's (conversation_id 0). */
            const unsentConv = Number(p.conversation_id ?? 0);
            if (ref === undefined && unsentConv !== (this.turnWait?.conversationId ?? this.convId))
               break;
            this.setTurnWait(null);
            /* Taken back by the user: the words returning are the answer, no alert. */
            const asked = this.unsentAsked !== null && this.unsentAsked === (ref ?? "");
            this.unsentAsked = null;
            const returned =
               ref !== undefined ? this.sinks.conversation.rejectTurn({ ref }, false) : null;
            if (returned !== null && ref !== undefined) {
               this.dropTypedEchoRef(ref); // it will never echo
               if (!asked)
                  this.sinks.conversation.noteRefusal(
                     "Your message wasn't sent. It's back in the message box."
                  );
            } else if (ref === undefined && !asked) {
               this.sinks.conversation.noteRefusal("Your voice message wasn't sent.");
            }
            break;
         }

         case "stop_other_reply_response": {
            if (!this.turnWait) break;
            if (p.success === true) break; // the grant (turn_waiting false) follows when it's ended
            this.setTurnWait({ ...this.turnWait, stopping: false });
            this.spikeNotice(
               "turn-wait-stop",
               "conversation",
               p.error === "NOT_RUNNING"
                  ? "That reply already finished."
                  : "Couldn't stop the other reply.",
               { hold: 5 }
            );
            break;
         }

         case "state": {
            const st = str(p.state, "idle");
            if (this.stopped) {
               /* Draining a stopped turn: DAWN's ack is an UNTAGGED idle written ahead of the
                  turn's queued frames; the turn's own end is its worker's conversation-TAGGED
                  idle. Its leftover thinking / speaking in between are ignored. */
               if (st !== "idle") break;
               /* A stop before DAWN created a fresh chat's conversation ends untagged: then the
                  turn's idle is the second one (the ack being the other, in either order). */
               if (Number(p.conversation_id ?? 0) > 0 || ++this.stopped.idles >= 2)
                  this.endStop(true);
            }
            this.applyState(st, typeof p.detail === "string" ? p.detail : undefined, p.tools);
            break;
         }

         case "stream_start":
            if (this.dropsStoppedReply()) break; // the stopped reply's late start
            this.liveStreamId = Number(p.stream_id ?? 0);
            this.replyEnded = false;
            this.setTurnWait(null); // our turn runs (a grant lost to a link loss says no more)
            this.sinks.conversation.startReply();
            break;

         case "stream_resume":
            /* A followed job opened while its reply is still being written: what it has written so
               far (replacing the bubble a reconnect's re-anchor left open), then its deltas. */
            if (typeof p.partial !== "string") break;
            this.liveStreamId = Number(p.stream_id ?? 0);
            this.replyEnded = false;
            this.sinks.conversation.resumeReply(p.partial);
            this.replyChars = p.partial.length; // the context gauge counts what's written so far
            this.sinks.reactor.setReplyTokens(this.replyChars / 4);
            break;

         case "stream_delta": {
            if (this.dropsStoppedReply()) break; // text still in flight from the reply stopped
            const delta = str(p.delta);
            this.sinks.conversation.appendDelta(delta);
            /* The reply's size so far (about 4 characters a token), for the context gauge. */
            this.replyChars += delta.length;
            this.sinks.reactor.setReplyTokens(this.replyChars / 4);
            break;
         }

         case "stream_end": {
            if (this.dropsStoppedReply()) {
               /* Already sealed as stopped. will_persist: DAWN will save it, as far as it got
                  (reason "stopped", stopped_replies_saved) or whole (the Stop landed as it
                  finished); without it nothing is saved. Register the stopped bubble so the row's
                  message_appended adopts onto it and redraws it from what was saved. */
               const conv = Number(p.conversation_id ?? this.convId);
               if (p.will_persist === true) {
                  /* Saved even in a conversation a reset tool left (the turn's own, still on
                     screen): its row is let in to redraw the bubble (stoppedSave). */
                  const own = this.stopped !== null && conv === this.stopped.conv;
                  if (own && this.stopped) this.stopped.saving = true;
                  if (conv === this.convId || own) {
                     const streamId = Number(p.stream_id ?? 0);
                     this.sinks.conversation.linkStream(conv, streamId, this.sessionId);
                     if (conv !== this.convId) this.stoppedSave = { conv, streamId };
                  }
                  this.conversationListFeed.scheduleListRefresh(); // the picker's row gained a reply
               }
               break;
            }
            this.sinks.conversation.endReply();
            /* The reply's size counts from here again: DAWN's next reading is the prompt of the
               call after this one, which holds this text (a tool loop's), and a terminal end
               means the next stream is another turn's. The gauge keeps the slice until then. */
            this.replyChars = 0;
            /* A tool_iteration end is a mid-turn bubble seal (the tool loop re-issues
               stream_start/end per iteration); only a TERMINAL end carries the final answer. */
            const reason = typeof p.reason === "string" ? p.reason : "";
            if (reason !== "tool_iteration") {
               this.telemetryFeed.turnEnded(); // the next idle metrics_update carries this turn's cache figures
               /* DAWN is the sole writer of the turn (server-authoritative persistence): the
                  client no longer saves the reply. Register the finalized bubble under
                  (conv, streamId) so the fanned message_appended adopts onto it instead of
                  re-rendering. A real streamed reply always has streamId > 0; warn if not, since a
                  0 can't correlate the fan-out (it would double-render). Active conversation only. */
               const conv = Number(p.conversation_id ?? this.convId); // wire int64; coerce like the rest of the file
               const streamId = Number(p.stream_id ?? 0);
               if (conv === this.convId) {
                  if (!(streamId > 0)) {
                     console.warn(
                        "[dawn] terminal stream_end with no stream_id - fan-out may double-render",
                        conv
                     );
                  }
                  this.sinks.conversation.linkStream(conv, streamId, this.sessionId);
               }
               /* Settle the UI to idle when no voice is (or will be) playing. A reinvoke
                  re-engagement drives no state:idle and carries no TTS, so without this the reactor
                  hangs in its last state (thinking/speaking). Guard on dawnSpeaking + the live TTS
                  tail so a NORMAL spoken turn keeps its voice animation until DAWN's real state:idle
                  arrives (which handles the TTS-tail timing). */
               this.replyEnded = true;
               this.liveStreamId = 0;
               if (!this.dawnSpeaking && !this.tts.isSpeaking()) {
                  this.lastState = "idle";
                  /* resetTurnConv stays until the reset turn's own idle (applyState clears it):
                     its context reading comes after this and is tagged with that conversation. */
                  /* Nothing to stop now; the turn stays this session's own, so speech that follows
                     the text (it can start after it) still offers Stop. */
                  this.sinks.conversation.setTurnActive(false);
                  this.sinks.reactor.setState("idle");
                  this.sinks.conversation.setThinking(false);
                  this.sinks.conversation.setStatus(this.activityFor("idle", undefined, undefined));
               }
               /* Refresh the picker for our OWN just-finished turn: its `bumped` frames are
                  self-echo-filtered in conversation_list_changed, so without this the active row's
                  count/time/position would stay stale until some other interface changed something.
                  Debounced + coalesced with the terminal end (one fetch per turn, not per tool
                  iteration), and invisible while the picker is collapsed. */
               this.conversationListFeed.scheduleListRefresh();
            }
            break;
         }

         /* The model's reasoning (this session's own turn only): a pill before the step's tools or
            reply. stream_id is the previous stream's before the text starts, so nothing keys on
            it. */
         case "thinking_start":
            if (this.dropsStoppedReply()) break;
            this.sinks.conversation.thoughtStart();
            break;
         case "thinking_delta":
            if (this.dropsStoppedReply()) break;
            this.sinks.conversation.thoughtDelta(str(p.delta));
            break;
         case "thinking_end":
            if (this.dropsStoppedReply()) break;
            this.sinks.conversation.thoughtEnd();
            break;
         case "reasoning_summary":
            if (this.dropsStoppedReply()) break;
            this.sinks.conversation.reasoningTokens(Number(p.reasoning_tokens ?? 0));
            break;

         case "tool_step": {
            /* Live tool use, fanned to every viewer of the active conversation - the ORIGIN too,
               since Aurora advertised `tool_step_origin` (it has no stream-derived tool render, so
               this is its ONLY live tool signal; the server includes us). Ephemeral: NOT persisted,
               NOT message_appended-fanned - a reload rebuilds the same pills from the `tool_calls`
               column, so a missed frame loses nothing. Renders ordered per-call pills: a `tool_call`
               opens/updates a pill keyed on `tool_call_id`; a `tool_result` attaches its result to
               that pill. stream_id is informational - key nothing on it. See the frozen contract in
               docs/DAWN_UI_SIGNAL_MAP.md and [[living-tool-pills-plan]]. */
            const conv = Number(p.conversation_id ?? 0);
            if (!conv || conv !== this.convId) break; // not the conversation on screen (or none) -> ignore
            if (this.dropsStoppedReply()) break; // a step of the reply the user stopped
            /* The inner `payload` is an opaque, redacted JSON string - untrusted. tool_call_id
               rides INSIDE it (same place `tool` does), byte-identical to load_conversation's key
               so live + reload pair on one implementation; omitted when the provider gave none. All
               fields reach the DOM via textContent (never innerHTML). */
            let obj: {
               tool?: unknown;
               args?: unknown;
               result?: unknown;
               tool_call_id?: unknown;
               iter?: unknown;
               error?: unknown;
            } = {};
            try {
               obj = JSON.parse(str(p.payload)) as typeof obj;
            } catch {
               /* garbled / non-JSON payload -> treat as empty (generic label, no detail) */
            }
            const id = typeof obj.tool_call_id === "string" ? obj.tool_call_id : "";
            const detailStr = (v: unknown): string | undefined =>
               v == null ? undefined : typeof v === "string" ? v : JSON.stringify(v);
            if (p.kind === "tool_result") {
               const result = detailStr(obj.result);
               /* `error:true` = confirmed hard failure (DAWN derives it at execute time, never from
                  result text, so it's not attacker-forceable); omitted = success or unknown -> neutral. */
               const error = obj.error === true;
               if (id) this.sinks.conversation.toolResult(id, result ?? "", error);
               break;
            }
            /* default: a tool_call (open/update the pill). `iter` seals the group at a tool-loop
               iteration boundary (present when >= 0, omitted otherwise); acted on for tool_call only. */
            const name = typeof obj.tool === "string" && obj.tool ? obj.tool : "tool";
            const iter = typeof obj.iter === "number" ? obj.iter : undefined;
            this.sinks.conversation.toolCall({ id, name, args: detailStr(obj.args), iter });
            break;
         }

         case "transcript":
            /* DAWN smuggles llm_state_update inside a transcript with this role
               (webui_server.c). Intercept it - it is not a message. */
            if (p.role === "__llm_state__" && typeof p.text === "string") {
               this.modelFeed.applyLlmState(p.text);
               break;
            }
            /* A user turn echoed by DAWN. It fires for typed AND voice input; we already
               appended the typed bubble locally (recorded in typedEchoes), so dedupe that
               and display only what has no local counterpart - i.e. spoken input. */
            if (p.role === "user" && typeof p.text === "string") {
               const ref =
                  typeof (p as { client_ref?: unknown }).client_ref === "string"
                     ? (p as { client_ref: string }).client_ref
                     : undefined;
               const messageId = Number((p as { message_id?: number }).message_id ?? 0);
               /* First the echo bookkeeping (it consumes our typed echo while the id is still new),
                  then the held turn's confirm, which gives its bubble the id: the other way round,
                  the id would already be known and the echo left behind, hiding a later turn of the
                  same words. */
               this.handleIncomingUser(p.text.trim(), messageId, p.replay === true, ref);
               /* Confirm our held turn: by its ref when DAWN echoes one (turn_refs), else the oldest
                  held turn with this text. */
               if (p.replay !== true && (ref !== undefined || !this.hasFeature("turn_refs")))
                  this.sinks.conversation.confirmTurn(p.text, ref, messageId);
               if (ref !== undefined && this.keptWait?.ref === ref) this.setTurnWait(null); // it started
               break;
            }
            /* A visual the render_visual tool just drew (DAWN sends the tool's whole result live; the
               saved reply carries it too, which is how a reload shows it). Keyed on the role DAWN
               sets for that tool only, never on content. Replays come back with the saved rows. */
            if (p.role === "visual" && typeof p.text === "string") {
               /* A stopped reply's chart: a saved partial carries it, and its row draws it when it
                  comes (stopped_replies_saved); otherwise it isn't kept, so it isn't drawn. */
               if (p.replay !== true && !this.dropsStoppedReply())
                  this.sinks.conversation.addVisual(p.text);
               break;
            }
            /* A complete (non-streamed or replayed) assistant message. DAWN persists it itself
               (server-authoritative); the client only renders it, stamping the row's message_id
               so the fanned message_appended dedups against this bubble. A live non-streamed reply
               must carry a message_id (> 0) - warn if not, since a 0 can't dedup the fan-out. */
            if (p.role === "assistant" && typeof p.text === "string") {
               const info = interpretMessage(p.text);
               const messageId = Number((p as { message_id?: number }).message_id ?? 0);
               if (info?.text) {
                  if (p.replay !== true && !(messageId > 0)) {
                     console.warn(
                        "[dawn] assistant transcript with no message_id - fan-out may double-render"
                     );
                  }
                  /* DAWN's notice for a reply with no words stands in for the turn's mark. */
                  this.sinks.conversation.showReply(
                     info.text,
                     messageId,
                     p.empty_reply === true,
                     typeof p.client_ref === "string" ? p.client_ref : undefined
                  );
               }
               if (info?.tools) for (const c of info.tools) this.sinks.conversation.toolCall(c);
            }
            break;

         case "message_appended": {
            const cid = Number((p as { conversation_id?: number }).conversation_id ?? 0);
            /* A NON-active conversation's message: mark its row unread; it renders on open, and a
               job answer also surfaces via its job_notification toast. */
            if (cid && cid !== this.convId) {
               /* The stopped reply saved in the conversation a reset tool left: it redraws the
                  bubble still on screen (only that row, matched by its stream; nothing else of
                  that conversation is drawn here, and the view stays unbound). */
               const save = this.stoppedSave;
               const sid = Number((p as { stream_id?: number }).stream_id ?? 0);
               if (save && cid === save.conv && sid === save.streamId) {
                  this.stoppedSave = null;
                  this.sinks.conversation.adoptId(
                     cid,
                     sid,
                     Number((p as { message_id?: number }).message_id ?? 0),
                     interpretMessage(String((p as { text?: string }).text ?? ""))?.text ??
                        undefined,
                     typeof (p as { session_id?: unknown }).session_id === "number"
                        ? (p as { session_id: number }).session_id
                        : undefined,
                     (p as { stopped?: unknown }).stopped === true
                  );
               }
               this.sinks.conversationList.markAppended(cid);
               break;
            }
            if (!cid) break;
            /* The ACTIVE conversation (server-authoritative-persistence, Phase 0 cross-viewer
               render). Correlate on (conv, stream_id):
               - our OWN streamed reply's save-echo -> adopt the DB id onto the bubble we already
                 rendered (no duplicate); this also confirms the server persisted it.
               - a turn we did NOT stream (another open viewer's turn, or a server-side turn with
                 stream_id 0) -> render it inline, deduped on message_id. This is what fixes the
                 two-viewers-on-one-conversation gap: the second viewer now sees the reply. */
            const messageId = Number((p as { message_id?: number }).message_id ?? 0);
            const streamId = Number((p as { stream_id?: number }).stream_id ?? 0);
            const role = (p as { role?: string }).role === "user" ? "user" : "assistant";
            /* An assistant row's text as the transcript shows it (as a reload would). */
            const info =
               role === "assistant"
                  ? interpretMessage(String((p as { text?: string }).text ?? ""))
                  : null;
            if (
               streamId &&
               this.sinks.conversation.adoptId(
                  cid,
                  streamId,
                  messageId,
                  info?.text ?? undefined,
                  typeof (p as { session_id?: unknown }).session_id === "number"
                     ? (p as { session_id: number }).session_id
                     : undefined,
                  (p as { stopped?: unknown }).stopped === true
               )
            ) {
               this.showRefs(messageId, p);
               break; // our streamed reply's echo (redrawn if it streamed only in part)
            }
            /* User fan-out (stream_id 0): route through the same order-independent handler as the
               transcript echo, so the origin's optimistic bubble is recognized (dedup) and a
               non-origin viewer renders it as a user bubble. */
            if (role === "user") {
               /* Our own turn's fan-out may carry its client_ref (turn_refs): needed to recognize a
                  structured-attachments turn whose echo was lost, since its server-built text can't
                  match what we sent. */
               const fanRef =
                  typeof (p as { client_ref?: unknown }).client_ref === "string"
                     ? (p as { client_ref: string }).client_ref
                     : undefined;
               this.handleIncomingUser(
                  String((p as { text?: string }).text ?? "").trim(),
                  messageId,
                  false,
                  fanRef,
                  toEmailRef((p as { email_ref?: unknown }).email_ref)
               );
               break;
            }
            const text = info?.text ?? "";
            if (text)
               this.sinks.conversation.renderAppended({
                  role,
                  text,
                  messageId,
                  stopped: (p as { stopped?: unknown }).stopped === true,
                  reasoning: parseReasoning((p as { reasoning?: unknown }).reasoning)
               });
            if (info?.tools) for (const c of info.tools) this.sinks.conversation.toolCall(c);
            this.showRefs(messageId, p);
            break;
         }
      }
   }

   /* The conversations a reply links that its user may open (conversation_refs), under its bubble. */
   private showRefs(messageId: number, p: Record<string, unknown>): void {
      if (messageId > 0) this.sinks.conversation.setRefs?.(messageId, toRefs(p.conversation_refs));
   }

   /* An error naming one of this session's turns (turn_refs), or a refusal code with turn refs:
      whether it was one. Runs before SERVICE_UNAVAILABLE, so a typed turn DAWN refused that way
      gets its draft back. */
   onRefNamedError(code: string, p: Record<string, unknown>): boolean {
      /* turn_refs: an error naming one of OUR turns that hasn't echoed yet means that turn never
         ran (refused on receipt, or before it started), whatever the code: give its draft back.
         A ref'd error for a turn that already echoed (LLM_ERROR mid-reply, PERSIST_ERROR after
         it) finds nothing held and falls through to the normal handling below. Info/warning
         frames are never refusals. */
      const errRef = typeof p.client_ref === "string" ? p.client_ref : "";
      const errSeverity = typeof p.severity === "string" ? p.severity : "error";
      const refusalCode =
         code === "IMAGE_UNAVAILABLE" ||
         code === "IMAGE_LIMIT" ||
         code === "IMAGE_ERROR" ||
         code === "EMPTY_MESSAGE" ||
         code === "TURN_QUEUE_FULL" ||
         code === "ATTACHMENT_INVALID" ||
         code === "EMAIL_REF_LIMIT" ||
         code === "EMAIL_UNAVAILABLE";
      const refusalText = (): string =>
         typeof p.message === "string" && p.message
            ? p.message
            : code === "TURN_QUEUE_FULL"
              ? "DAWN is busy. Try again in a moment."
              : "it couldn't be sent.";
      if (errRef && errSeverity === "error") {
         const refused = this.sinks.conversation.rejectTurn(
            { ref: errRef },
            code === "IMAGE_UNAVAILABLE"
         );
         if (refused !== null) {
            this.dropTypedEchoRef(errRef); // by ref: two turns can share their text
            if (this.lastState === "idle") this.sinks.conversation.setThinking(false);
            this.sinks.conversation.noteRefusal(`Message not sent: ${refusalText()}`);
            return true;
         }
      }
      /* With turn_refs, never GUESS which turn a refusal means: one that names no held turn (its
         hold was dropped by a link loss or a switch, or it's a voice turn's) only gets a notice. */
      if (this.hasFeature("turn_refs") && refusalCode) {
         if (this.lastState === "idle") this.sinks.conversation.setThinking(false);
         this.sinks.conversation.noteRefusal(`A message wasn't sent: ${refusalText()}`);
         return true;
      }
      return false;
   }

   /* The other turn refusals (a bad ref, images, a full queue and its trailing error, an empty
      turn): whether it was one. */
   onTurnRefusal(code: string, p: Record<string, unknown>): boolean {
      if (code === "INVALID_CLIENT_REF") {
         console.warn("[dawn] DAWN refused this client's turn reference:", p.message);
         this.dropTypedEcho(this.sinks.conversation.rejectTurn("newest", false));
         this.sinks.conversation.noteRefusal("Message not sent - please try again.");
         return true;
      }
      /* A turn refused for its images (DAWN image_turns_by_id): it never ran and nothing was
         saved. Give the draft back (text + attachments) and say why; not a reactor error. */
      if (code === "IMAGE_UNAVAILABLE" || code === "IMAGE_LIMIT" || code === "IMAGE_ERROR") {
         const message =
            typeof p.message === "string" && p.message
               ? p.message
               : "The attached images couldn't be sent.";
         /* Only one image turn is ever held, so this names exactly that one. Re-upload its
            images on IMAGE_UNAVAILABLE (an expired upload), so a retry gets fresh ids. */
         this.dropTypedEcho(
            this.sinks.conversation.rejectTurn("image", code === "IMAGE_UNAVAILABLE")
         );
         if (this.lastState === "idle") this.sinks.conversation.setThinking(false); // another turn may still be running
         this.sinks.conversation.noteRefusal(`Message not sent: ${message}`);
         return true;
      }
      /* DAWN's turn queue was full and a turn was refused. Which one (a typed turn, push-to-talk,
         or always-on) the frame doesn't say, so no draft is taken back on a guess; say so plainly.
         DAWN follows a refused text turn with a generic PROCESSING_ERROR: swallow that one. */
      if (code === "TURN_QUEUE_FULL") {
         this.queueFullAt = performance.now();
         /* Without turn refs, which turn was refused is unknown and it never echoes: stop holding
            them all (a held image turn would otherwise block every later image send). With
            turn_refs a ref-less TURN_QUEUE_FULL is a voice turn's, so typed holds stay. */
         if (!this.hasFeature("turn_refs")) this.sinks.conversation.releaseTurns();
         if (this.lastState === "idle") this.sinks.conversation.setThinking(false);
         this.sinks.conversation.noteRefusal(
            "DAWN is busy - a message wasn't sent. Try again in a moment."
         );
         return true;
      }
      /* (An older DAWN follows a refused text turn's TURN_QUEUE_FULL with this generic error;
         d226e575+ doesn't, so this is a no-op there.) */
      if (code === "PROCESSING_ERROR" && performance.now() - this.queueFullAt < 2000) {
         this.queueFullAt = 0;
         return true;
      }
      /* A turn with neither text nor images (`image_only_turns`). Aurora never sends one; if it
         ever does, say so plainly rather than flashing the reactor. */
      if (code === "EMPTY_MESSAGE") {
         /* Refused on receipt, so it names the newest typed turn: give it back. */
         this.dropTypedEcho(this.sinks.conversation.rejectTurn("newest", false));
         if (this.lastState === "idle") this.sinks.conversation.setThinking(false);
         this.sinks.conversation.noteRefusal("Message not sent: it was empty.");
         return true;
      }
      return false;
   }

   /* Resolve the activity chip for a `state` frame, applying the tool-use latch.
      A tool_call ping or a running tool in `tools[]` opens the latch; it holds
      "Using tools" through the thinking frames DAWN emits while the tool runs and
      its results are processed, and closes when the turn leaves the thinking phase
      (speaking / idle / listening / error). Without this a fast tool is invisible. */
   private activityFor(
      st: string,
      detail: string | undefined,
      toolsRaw: unknown
   ): ActivityStatus | null {
      const tools = Array.isArray(toolsRaw)
         ? (toolsRaw as Array<{ name?: string; status?: string }>)
         : [];
      const runningTool = tools.find((t) => t.status === "running");
      const inToolPhase = st === "tool_call" || Boolean(runningTool);

      if (inToolPhase) {
         this.toolActive = true;
         this.toolName =
            runningTool?.name ??
            tools[0]?.name ??
            detail?.match(/^Calling\s+(.+?)\.{0,3}\s*$/i)?.[1] ??
            this.toolName;
      } else if (st !== "thinking" && st !== "summarizing") {
         this.toolActive = false;
         this.toolName = undefined;
      }

      if (this.toolActive) return { label: "Using tools", detail: this.toolName };
      return toActivity(st, detail);
   }

   /* Stop this session's turn (DAWN's `cancel`, scoped to this session: other tabs and users are
      untouched). A reply in progress stays on screen, marked stopped, and its speech stops at
      once; a turn still waiting for another comes back unsent (turn_unsent). */
   cancelTurn(): void {
      /* Only the speech of a finished turn is left: stop it here (DAWN has nothing to cancel). */
      if (this.speechTail && !this.ownTurn) {
         this.speechTail = false;
         this.tts.stop();
         this.sinks.conversation.setTurnActive(false);
         return;
      }
      if (this.ws?.readyState !== WebSocket.OPEN || this.stopped) return;
      if (!this.ownTurn && !this.turnWait) return;
      this.send({ type: "cancel" });
      if (this.turnWait) {
         this.unsentAsked = this.turnWait.ref ?? ""; // DAWN answers with turn_unsent
         return; // nothing streamed yet
      }
      /* After the reply finished only its speech is left: stop that, and DAWN keeps the reply. */
      const afterReply = this.replyEnded && this.liveStreamId === 0;
      /* Safety net only (DAWN always ends a turn with its tagged idle, even after a long tool):
         never drop frames forever if that frame were lost. */
      const timer = window.setTimeout(() => this.endStop(true), STOP_DRAIN_MAX_MS);
      /* The turn's conversation: after a reset tool the view has none, and the turn's own idle
         (tagged with it) must still reach the drain. */
      this.stopped = {
         afterReply,
         timer,
         idles: 0,
         conv: this.convId || this.resetTurnConv,
         saving: false
      };
      this.sinks.conversation.setTurnActive(false);
      this.tts.stop();
      if (!afterReply) this.sinks.conversation.markStopped();
   }

   /* Stop the turn this session's turn waits for (turn_wait). Its grant (turn_waiting false)
      follows once that turn has ended. */
   stopOtherReply(): void {
      const w = this.turnWait;
      if (!w || w.stopping || !this.hasFeature("turn_wait")) return;
      if (!this.send({ type: "stop_other_reply", payload: { conversation_id: w.conversationId } }))
         return;
      this.setTurnWait({ ...w, stopping: true });
   }

   /* `ended`: the stopped turn ended (not a link loss or a switch away from it). A reply DAWN
      said nothing of saving (no will_persist: no text yet, a tool was running, or an older DAWN
      that saves no stopped reply) is then marked not saved, as a reload won't show it. */
   endStop(ended = false): void {
      const s = this.stopped;
      if (!s) return;
      window.clearTimeout(s.timer);
      this.stopped = null;
      if (ended && !s.afterReply && !s.saving) this.sinks.conversation.stoppedUnsaved();
   }

   /* A frame of a reply the user stopped (dropped while its turn drains). */
   private dropsStoppedReply(): boolean {
      return this.stopped !== null && !this.stopped.afterReply;
   }

   setTurnWait(w: (TurnWait & { conversationId: number }) | null, keep = false): void {
      if (!keep) this.keptWait = w;
      if (w === null && this.turnWait === null) return;
      this.turnWait = w;
      this.sinks.conversation.setTurnWait(
         w
            ? { ref: w.ref, holder: w.holder, stopAfterMs: w.stopAfterMs, stopping: w.stopping }
            : null
      );
   }

   /* Stop is offered only for this session's own running turn: a bystander tab sees DAWN speak
      (the fanned `speaking`) but never its `thinking`, and Stop there would cancel nothing. While
      a stopped turn's leftovers drain, Stop stays off. */
   private syncTurnActive(st: string, prev: string): void {
      if (this.stopped) {
         this.sinks.conversation.setTurnActive(false);
         if (st === "idle" || st === "error") this.ownTurn = false;
         return;
      }
      /* This session's turn opens with thinking from rest (a typed turn, or a voice one after
         listening). One that opens speaking is a job's answer re-engaging the conversation, which
         may never send its idle (DAWN sends it only with speech on), or another tab's voice: no
         Stop for either, even when a tool later says thinking. */
      const opens = prev === "idle" || prev === "listening" || prev === "error";
      if ((st === "thinking" || st === "summarizing") && (this.ownTurn || opens)) {
         if (!this.ownTurn) {
            /* A turn begins: nothing of the last one's reply carries over. */
            this.replyEnded = false;
            this.liveStreamId = 0;
         }
         this.ownTurn = true;
      } else if (st === "idle" || st === "error") {
         /* Its speech can still be playing here (DAWN runs ahead of what's heard). */
         if (this.ownTurn && st === "idle" && this.tts.isSpeaking()) this.speechTail = true;
         this.ownTurn = false;
         this.replyEnded = false;
         this.liveStreamId = 0;
      }
      this.sinks.conversation.setTurnActive(
         (this.ownTurn && (st === "thinking" || st === "summarizing" || st === "speaking")) ||
            (this.speechTail && st === "idle")
      );
   }

   /* Apply one DAWN machine state to the reactor, echo-mute and conversation chip. */
   private applyState(st: string, detail?: string, tools?: unknown): void {
      const prev = this.lastState;
      this.lastState = st;
      if (st === "idle") {
         this.resetTurnConv = 0; // the reset turn (if any) has finished
         this.replyChars = 0; // the next turn's reply counts from nothing
      }
      /* Drive the continuous echo-mute off DAWN's speaking state: it stays "speaking"
         across TTS sentence gaps, so muting on it (not on per-segment TTS playback)
         keeps the mic from hearing DAWN's own voice between sentences. */
      this.dawnSpeaking = st === "speaking";
      this.voiceInput.updateMicMute();
      this.sinks.reactor.setState(toReactorState(st));
      this.sinks.conversation.setThinking(st === "thinking" || st === "summarizing");
      this.syncTurnActive(st, prev);
      /* Keep the window upright while DAWN speaks (persists across sentence gaps), so it
         doesn't recede-then-raise between spoken bursts. Self-clears when state leaves
         "speaking" (the next frame passes false -> normal idle recede). */
      this.sinks.conversation.setSpeaking(this.dawnSpeaking);
      this.sinks.conversation.setStatus(this.activityFor(st, detail, tools));
      /* No client-side persist on idle (or anywhere): DAWN is the sole writer of the turn
         (server-authoritative persistence); the client only renders + reconciles the fanned
         message_appended. `state` here just drives the reactor / activity chip. */
   }

   /* True when a frame is tagged with a conversation other than the one on screen (mirrors
      DAWN's own client, isForeignConvFrame). Untagged frames (global / control) never are. A
      tagged frame while no conversation is bound (a fresh chat) is foreign too: DAWN always
      delivers new_conversation_response (ours, or the server-initiated voice bind) BEFORE that
      conversation's turn streams, so a legitimate turn's frames find convId already set. */
   isForeignConv(src: Record<string, unknown>): boolean {
      const c = Number(src.conversation_id ?? 0);
      return c > 0 && c !== this.convId && c !== this.resetTurnConv;
   }

   /* Leaving a conversation mid-turn: its remaining frames (including its terminal idle) are
      now foreign and dropped, so settle the turn visuals here or the reactor/chip would hang in
      thinking/speaking. Called from every path that switches or unbinds the conversation. */
   settleTurnOnSwitch(): void {
      this.resetTurnConv = 0;
      /* The turn (and any stopped reply, or a turn waiting for another) belonged to the
         conversation just left. */
      this.endStop();
      this.ownTurn = false;
      this.liveStreamId = 0;
      this.replyEnded = false;
      this.unsentAsked = null;
      this.stoppedSave = null;
      this.sinks.conversation.setTurnActive(false);
      this.setTurnWait(null);
      /* A typed turn's echo from the conversation just left is now dropped as foreign; don't
         let its entry absorb a same-text message here. */
      this.typedEchoes.length = 0;
      this.sinks.conversation.releaseTurns();
      /* "listening" here is the ASR phase of a turn (conversation-tagged); always-on's armed
         state rides always_on_state, so settling it is safe. */
      if (
         this.lastState === "thinking" ||
         this.lastState === "speaking" ||
         this.lastState === "summarizing" ||
         this.lastState === "listening"
      ) {
         this.applyState("idle");
      }
   }

   /* User typed a message. This DOES drive a real DAWN turn (costs budget); it is
      the one intentional user-initiated action on an otherwise read-only client. */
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
   ): void {
      /* Don't let a message vanish into a dead/half-open link: tell the user instead of
         silently dropping it (the old `readyState !== OPEN` guard swallowed it). */
      if (!this.isLinkLive()) {
         this.notifyUser("Not connected to DAWN - message not sent.");
         return;
      }
      /* No active conversation (fresh start after a reset): open one BEFORE the text so the
         daemon tags this turn with the new id and preserves the old thread. Derive a title from
         the first message (DAWN doesn't echo it back, so remember it to set the HUD readout on the
         response - otherwise it renders the "New conversation" placeholder until the auto-title). */
      if (this.convId === 0) {
         const title = titleFromMessage(text);
         this.pendingNewConvTitle = title;
         this.send({ type: "new_conversation", payload: { save_current: true, title } });
      }
      /* Do NOT persist the user turn here. With an active conversation the daemon
         persists the user message itself (text_input_dispatch.c: conv_db_add on
         conversation_id > 0); saving it again produced double user rows. We only own
         the FINAL ANSWER, saved on the idle transition. */
      /* Tag the turn with our conversation so it can't run orphaned. DAWN's active
         conversation is per-CONNECTION and resets to 0 on a reconnect; without this
         tag the daemon would fall back to that stale id and stream the turn against
         conv=0 - answered but never persisted, lost on the next reload. The `text`
         handler validates ownership and heals its active id from this field (the
         reconnect/multi-tab path it was built for). Omit it while convId is 0: the
         new_conversation above will mint and back-fill the id server-side. */
      const payload: {
         text: string;
         conversation_id?: number;
         images?: OutImage[];
         image_ids?: string[];
         client_ref?: string;
         from_visual?: boolean;
         email_refs?: Array<{
            account_id: number;
            message_id: string;
            from: string;
            subject: string;
         }>;
         attachments?: Array<{ filename: string; size: number; content: string; blob_id?: string }>;
      } = { text };
      /* document_attachments (+ turn_refs): documents as a structured field; DAWN builds the
         markers itself (the composer only sends `documents` when supportsStructuredDocs()). */
      if (attachments?.documents?.length && this.supportsStructuredDocs()) {
         payload.attachments = attachments.documents.map((d) => ({
            filename: d.filename,
            size: d.size,
            content: d.content,
            ...(d.blobId ? { blob_id: d.blobId } : {})
         }));
      }
      /* turn_refs: tag the turn so its echo and any refusal name it exactly. */
      if (attachments?.turnRef && this.hasFeature("turn_refs"))
         payload.client_ref = attachments.turnRef;
      if (this.convId > 0) payload.conversation_id = this.convId;
      /* A rendered visual's prompt, not the person: DAWN lets no confirm count in this turn (a
         model-written script calling sendPrompt("yes") must not approve a staged action). */
      if (attachments?.fromVisual) payload.from_visual = true;
      /* P1.4: the email the turn asks about. The model reads it itself through the email tool; `from`
         and `subject` are the chip's display strings, stored for display only (never sent to the
         model). The id goes back exactly as the mail panel received it. */
      if (attachments?.emailRefs?.length && this.supportsEmailRefs()) {
         payload.email_refs = attachments.emailRefs.slice(0, 1).map((r) => ({
            account_id: r.accountId,
            message_id: r.messageId,
            from: displayCut(r.sender),
            subject: displayCut(r.subject)
         }));
      }
      /* Image attachments: the MANDATORY image_ids (the /api/images upload ids, order-matched),
         which the daemon reads, sends to the model, and persists as [IMAGE:<id>] markers. A DAWN
         advertising `image_turns_by_id` takes images ONLY that way (it ignores base64); an older
         one still needs the base64 images[] for the live model call, so it gets both. */
      if (attachments?.imageIds?.length) {
         payload.image_ids = attachments.imageIds;
         if (!this.hasFeature("image_turns_by_id") && attachments.images?.length)
            payload.images = attachments.images;
      }
      this.send({ type: "text", payload });
      /* DAWN will echo this as a user `transcript` (it drives its own WebUI's typed
         bubble). We already showed it locally, so remember it to dedupe that echo; a
         voice transcript has no local counterpart and displays. Bounded so a dropped
         echo cannot grow the list without limit. */
      this.typedEchoes.push({ text: text.trim(), at: performance.now(), ref: payload.client_ref });
      if (this.typedEchoes.length > 8) this.typedEchoes.shift();
      this.sinks.conversation.setThinking(true);
   }

   /* A refused turn named by its ref will never echo: drop exactly its dedup entry. */
   private dropTypedEchoRef(ref: string): void {
      const i = this.typedEchoes.findIndex((e) => e.ref === ref);
      if (i >= 0) this.typedEchoes.splice(i, 1);
   }

   /* A refused turn will never echo: drop ITS dedup entry (by text, not the newest), so it can't
      swallow a later same-text message. */
   dropTypedEcho(text: string | null): void {
      if (text === null) return;
      const i = this.typedEchoes.findIndex((e) => e.text === text.trim());
      if (i >= 0) this.typedEchoes.splice(i, 1);
   }

   /* Persist a turn to the DB. DAWN keeps webui text turns in memory only - the
      client owns the user turn and the final answer rows (webui_history.c message-
      ownership map); without this our conversations never survive a reconnect. */
   /* A user turn from the server. In Phase 0 it arrives BOTH as the transcript echo AND as the
      message_appended fan-out, in an unspecified order, so dedup order-independently on message
      id: already in the transcript -> skip (the other frame handled it); matches a locally-typed
      echo -> it's our own optimistic bubble, so just record its id (so the other frame dedups)
      and consume the echo; otherwise -> a spoken turn or another viewer's turn, rendered as a
      user bubble (unless a history replay, which loadHistory owns).
      INVARIANT (DAWN contract): when a user turn produces TWO frames (transcript echo +
      message_appended fan-out) they MUST carry the SAME POSITIVE message_id. The first frame
      consumes the text-based typedEcho, so the second can only dedup via hasMessage(messageId) -
      a 0/absent id on either would double the user's own message. DAWN guards the fan-out on
      message_id > 0 on BOTH the text and voice paths (verified), so a save-failure/id-0 turn
      emits only the echo (single frame - the splice handles it), never a doubling second frame. */
   private handleIncomingUser(
      text: string,
      messageId: number,
      replay: boolean,
      ref?: string,
      email?: EmailRef
   ): void {
      if (this.sinks.conversation.hasMessage(messageId)) return;
      /* turn_refs: our own echo names its turn, so dedup by the ref (a structured-attachments
         turn's echo carries server-built text that can't match what we showed). */
      if (ref !== undefined) {
         const i = this.typedEchoes.findIndex((e) => e.ref === ref);
         if (i >= 0) {
            this.typedEchoes.splice(i, 1);
            this.sinks.conversation.noteMessageId(messageId);
            return;
         }
      }
      /* An image-only turn's own echo has empty text (image_only_turns): it can only be ours (the
         local bubble already shows the attached images), so adopt its id and draw nothing. */
      if (!text) {
         const i = this.typedEchoes.findIndex((e) => e.text === "");
         if (i >= 0) {
            this.typedEchoes.splice(i, 1);
            this.sinks.conversation.noteMessageId(messageId);
         }
         return;
      }
      const now = performance.now();
      const echoIdx = this.typedEchoes.findIndex(
         (e) => e.text === text && now - e.at < TYPED_ECHO_TTL_MS
      );
      if (echoIdx >= 0) {
         this.typedEchoes.splice(echoIdx, 1);
         this.sinks.conversation.noteMessageId(messageId);
         return;
      }
      if (!replay) this.sinks.conversation.showUser(text, messageId, email);
   }
}
