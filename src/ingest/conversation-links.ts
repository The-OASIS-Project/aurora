/* Conversations a reply links (DAWN's conversation_refs, flag `conversation_refs`): the list each
   assistant row carries, and what following one does. Opening is the ordinary load; the link's
   message is marked and scrolled to once its conversation is drawn; a bar offers the way back to the
   conversation the link was in, while the opened one is on screen (one level); and the composer's
   unsent words go aside with the conversation left, back when it is shown again. As DAWN's own page
   does it. */

import type { ConversationRef, IngestSinks } from "./ingest.ts";
import { num, str } from "./wire.ts";

type Sinks = Pick<IngestSinks, "conversation">;

const MAX_REFS = 8; // DAWN sends at most this many per row

/* A row's conversation_refs (absent or malformed: none). */
export function toRefs(v: unknown): ConversationRef[] {
   if (!Array.isArray(v)) return [];
   return v
      .map((r): ConversationRef | null => {
         const o = (r ?? {}) as Record<string, unknown>;
         const conversationId = num(o.conversation_id);
         if (!(conversationId > 0)) return null;
         return {
            conversationId,
            msgId: Math.max(0, num(o.msg_id)),
            title: str(o.title),
            words: str(o.words)
         };
      })
      .filter((r): r is ConversationRef => r !== null)
      .slice(0, MAX_REFS);
}

export class ConversationLinks {
   /* An open from a link on its way: where it goes, the message to mark, and the way back. */
   private pending: { to: number; msg: number; back: { id: number; title: string } | null } | null =
      null;
   /* The way back, while the conversation a link opened is on screen. */
   private back: { from: number; to: number; title: string } | null = null;
   private shownId = 0;

   constructor(
      private readonly getSinks: () => Sinks,
      private readonly load: (id: number) => void,
      /* The conversation on screen and its title. */
      private readonly current: () => { id: number; title: string },
      /* Whether DAWN can be asked now (an open can't go while the link is down). */
      private readonly live: () => boolean
   ) {}

   private get view(): Sinks["conversation"] {
      return this.getSinks().conversation;
   }

   /* The user followed a link. */
   open(ref: ConversationRef): void {
      if (!this.live()) return;
      /* A second click while its open is on its way: only where it lands. */
      if (this.pending?.to === ref.conversationId) {
         this.pending.msg = ref.msgId;
         return;
      }
      const here = this.current();
      if (ref.conversationId === here.id) {
         /* Already on screen: only the scroll (no reload). */
         if (ref.msgId) this.view.markMessage?.(ref.msgId);
         return;
      }
      this.go(ref.conversationId, ref.msgId, here.id ? here : null);
   }

   /* The user took the way back. */
   goBack(): void {
      if (!this.back || !this.live()) return;
      this.go(this.back.from, 0, null);
   }

   private go(to: number, msg: number, back: { id: number; title: string } | null): void {
      const from = this.current().id;
      if (from) this.view.setDraftAside?.(from);
      this.pending = { to, msg, back };
      this.load(to);
   }

   /* A conversation is on screen, drawn (the core's showConversation, after its history). */
   shown(id: number): void {
      const left = id !== this.shownId;
      this.shownId = id;
      const p = this.pending;
      if (p && p.to === id) {
         this.pending = null;
         if (p.msg) this.view.markMessage?.(p.msg);
         this.back = p.back ? { from: p.back.id, to: id, title: p.back.title } : null;
      } else if (left) {
         this.pending = null; // the user went somewhere else meanwhile
         if (this.back && this.back.to !== id) this.back = null;
      }
      this.view.setBack?.(this.back ? this.back.title || "Untitled conversation" : null);
      if (left && id) this.view.bringDraftBack?.(id);
   }

   /* DAWN refused an open (the conversation gone or made private since): the view stays, and the
      words set aside for it come back. */
   refused(id: number): void {
      if (this.pending?.to !== id) return;
      this.pending = null;
      const here = this.current().id;
      if (here) this.view.bringDraftBack?.(here);
   }
}
