/* Forgetting what a conversation taught memory. After the user marks a conversation private,
   DAWN says what memory had already learned from it (conversation_learned, re-asked while DAWN
   is busy), and the conversation on screen offers to forget it. The forget itself
   (forget_conversation_memories) is sent only from a confirm dialog's Forget or a failure card's
   Retry; a sticky card stands in until DAWN's reply. */

import type { IngestSinks, SpikeNotice } from "./ingest.ts";

/* Forget-what-was-learned (conversation_learned / forget_conversation_memories). DAWN counts
   and forgets one request per user at a time and answers `busy` meanwhile: re-ask the count
   every 5s, up to 12 times (DAWN's own client's limits). A forget waits up to ~120s for an
   in-flight memory save server-side; past 150s with no reply the outcome is unknown. */
const LEARNED_RETRY_MS = 5000;
const LEARNED_RETRY_MAX = 12;
const FORGET_REPLY_TIMEOUT_MS = 150000;
export const FORGET_NOTICE_ID = "memory-forget";

/* What it reads and calls in the core. */
export interface ForgetLearnedCore {
   send: (msg: object) => boolean;
   sinks: () => Pick<IngestSinks, "notifications" | "memoryForget">;
   isLinkLive: () => boolean;
   spikeNotice: SpikeNotice;
   /* The conversation on screen and whether it is private, and the assistant's name. */
   convId: () => number;
   isPrivate: () => boolean;
   assistantName: () => string;
}

export class ForgetLearned {
   /* Busy re-asks of conversation_learned so far, per conversation, and their pending timers. */
   private readonly learnedRetries = new Map<number, number>();
   private readonly learnedRetryTimers = new Set<number>();
   /* The forget THIS client sent and is awaiting (0 = none), its no-reply timer, and the id a
      failure's Retry re-sends (always one this client sent after the user confirmed it). */
   private pendingForgetId = 0;
   private forgetTimer = 0;
   /* A forget that hit the no-reply timeout: its late reply is still the only confirmation of
      what happened, so it is accepted while nothing newer is pending. */
   private timedOutForgetId = 0;
   private forgetRetryId = 0;

   constructor(private readonly core: ForgetLearnedCore) {}

   private get sinks(): Pick<IngestSinks, "notifications" | "memoryForget"> {
      return this.core.sinks();
   }
   private send(msg: object): boolean {
      return this.core.send(msg);
   }
   private isLinkLive(): boolean {
      return this.core.isLinkLive();
   }
   private spikeNotice(...args: Parameters<SpikeNotice>): void {
      this.core.spikeNotice(...args);
   }
   private get convId(): number {
      return this.core.convId();
   }
   private get isPrivate(): boolean {
      return this.core.isPrivate();
   }
   private get assistantName(): string {
      return this.core.assistantName();
   }

   /* Its frames (the core lists them in its switch). */
   onFrame(type: string, p: Record<string, unknown>): void {
      switch (type) {
         case "conversation_learned": {
            /* Unsolicited after a set_private{true}: what memory had already learned from the
               conversation. Busy = another count/forget is running for this user -> re-ask. Only
               OFFERS a forget; the delete itself fires solely from the dialog's Forget button. */
            const lp = p as {
               conversation_id?: number;
               success?: boolean;
               busy?: boolean;
               memories?: number;
               outdated?: number;
               relations?: number;
            };
            const cid = Number(lp.conversation_id ?? 0);
            if (!cid) break;
            if (lp.success !== true && lp.busy === true) {
               const tries = (this.learnedRetries.get(cid) ?? 0) + 1;
               if (tries <= LEARNED_RETRY_MAX) {
                  this.learnedRetries.set(cid, tries);
                  const timer = window.setTimeout(() => {
                     this.learnedRetryTimers.delete(timer);
                     /* Link down: the re-ask would be dropped and never answered, so end the chain
                        and drop its count (a later busy chain starts with the full budget). */
                     if (!this.isLinkLive()) {
                        this.learnedRetries.delete(cid);
                        return;
                     }
                     this.send({
                        type: "conversation_learned_request",
                        payload: { conversation_id: cid }
                     });
                  }, LEARNED_RETRY_MS);
                  this.learnedRetryTimers.add(timer);
                  break;
               }
            }
            this.learnedRetries.delete(cid);
            if (lp.success !== true) {
               /* Fail toward not asking; the user can still forget from the picker. */
               console.warn("[dawn] conversation_learned: could not count learned memories", cid);
               break;
            }
            /* Only for the conversation on screen, and only while it is still private: the
               prompt says "this conversation", so an offer for one the user has since left (or
               made public again) would be ambiguous. The picker's Forget covers those. */
            if (cid !== this.convId || !this.isPrivate) break;
            const counts = {
               memories: Math.max(0, Number(lp.memories ?? 0) || 0),
               outdated: Math.max(0, Number(lp.outdated ?? 0) || 0),
               relations: Math.max(0, Number(lp.relations ?? 0) || 0)
            };
            if (counts.memories + counts.outdated + counts.relations > 0) {
               this.sinks.memoryForget.offerForgetLearned(
                  cid,
                  counts,
                  this.assistantName,
                  () => cid === this.convId && this.isPrivate
               );
            }
            break;
         }

         case "forget_conversation_memories_response": {
            /* The forget's outcome replaces the sticky "Forgetting..." card. DAWN's error strings
               are user-ready (busy, too many continuations, "nothing was changed"). */
            const fp = p as {
               conversation_id?: number;
               success?: boolean;
               error?: string;
               memories?: number;
               outdated?: number;
               relations?: number;
            };
            /* Only the reply to the forget this client is awaiting: a late reply to an older
               request (or one for a forget another tab sent before a takeover) must not clear the
               pending card or arm a Retry for something not confirmed here. */
            const replyId = Number(fp.conversation_id ?? 0);
            const awaited = this.pendingForgetId || this.timedOutForgetId;
            if (!awaited || replyId !== awaited) break;
            this.timedOutForgetId = 0;
            this.clearForgetPending();
            if (fp.success === true) {
               const n = Math.max(0, Number(fp.memories ?? 0) || 0);
               const rest = (Number(fp.outdated ?? 0) || 0) + (Number(fp.relations ?? 0) || 0);
               const summary =
                  n + rest === 0
                     ? "Nothing left to forget"
                     : n > 0
                       ? `Forgot ${n} ${n === 1 ? "memory" : "memories"}`
                       : "Forgot older versions and connections";
               this.spikeNotice(FORGET_NOTICE_ID, "memory", summary, { hold: 5 });
            } else {
               this.forgetFailed(replyId, String(fp.error ?? "") || "Could not forget memories");
            }
            break;
         }
      }
   }

   /* Forget what a conversation (and its continuations) taught memory. DESTRUCTIVE: reached
      only from a confirm dialog's Forget button (the post-private offer or the picker) or a
      failure card's Retry, never a frame handler. DAWN needs only ownership, not privacy. A
      sticky "Forgetting..." card stands in until the reply (up to ~2 min server-side). */
   forgetConversationMemories(id: number): void {
      if (id <= 0) return;
      /* DAWN runs one forget per user at a time and answers a second with "busy", which would
         be taken as the first one's failure (and drop its real result). Hold it client-side. */
      if (this.pendingForgetId) {
         this.spikeNotice(
            "memory-forget-busy",
            "memory",
            "A forget is already running; try again when it finishes",
            {
               hold: 5
            }
         );
         return;
      }
      this.timedOutForgetId = 0;
      this.clearForgetPending();
      if (!this.isLinkLive()) {
         this.forgetFailed(id, "Cannot forget memories: not connected");
         return;
      }
      this.pendingForgetId = id;
      this.sinks.notifications.notify({
         id: FORGET_NOTICE_ID,
         kind: "memory",
         summary: "Forgetting\u2026",
         sticky: true
      });
      this.forgetTimer = window.setTimeout(() => {
         this.clearForgetPending();
         this.timedOutForgetId = id;
         this.spikeNotice(
            FORGET_NOTICE_ID,
            "memory",
            "No reply to the forget request; check the Memory panel before retrying",
            { tone: "attention", persist: true }
         );
      }, FORGET_REPLY_TIMEOUT_MS);
      this.send({ type: "forget_conversation_memories", payload: { conversation_id: id } });
   }

   /* Drop the in-flight forget's timer and card. The card is removed (not replaced in place)
      because a notice's controls + sticky-ness are fixed at mount. */
   private clearForgetPending(): void {
      window.clearTimeout(this.forgetTimer);
      this.forgetTimer = 0;
      this.pendingForgetId = 0;
      this.forgetRetryId = 0;
      this.sinks.notifications.remove(FORGET_NOTICE_ID);
   }

   /* A forget that didn't happen: show why, with Retry (re-sends for the same conversation). */
   private forgetFailed(id: number, message: string): void {
      this.sinks.notifications.remove(FORGET_NOTICE_ID);
      this.forgetRetryId = id;
      this.spikeNotice(FORGET_NOTICE_ID, "memory", message, {
         tone: "attention",
         persist: true,
         actions:
            id > 0
               ? [
                    { id: "retry", label: "Retry" },
                    { id: "dismiss", label: "Dismiss" }
                 ]
               : undefined
      });
   }

   /* A button on the forget's card. */
   onNoticeAction(action: string): void {
      /* A failed forget's Retry: a deliberate click on the card, re-sending the SAME forget
         the user already confirmed. Dismiss just closes the card (the layer removed it). */
      const retryId = this.forgetRetryId;
      this.forgetRetryId = 0;
      if (action === "retry" && retryId > 0) this.forgetConversationMemories(retryId);
   }

   /* Aurora closing. */
   dispose(): void {
      /* The forget-learned timers: busy re-asks of the count and the forget's no-reply timeout. */
      for (const t of this.learnedRetryTimers) window.clearTimeout(t);
      this.learnedRetryTimers.clear();
      this.learnedRetries.clear();
      window.clearTimeout(this.forgetTimer);
      this.forgetTimer = 0;
   }
}
