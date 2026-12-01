/* The context window gauge: 120 segments filled clockwise from 12 o'clock, showing how much of the
   model's context window is in use and what fills it: the conversation, the memories recalled into
   it this turn (cited ones raised in gold), and the reply being written. Unused segments are a
   faint track; with no reading at all, only the track shows.

   DAWN's reading (its `context` frame after a turn, or a loaded conversation's numbers) is the
   prompt of the turn's last call: the conversation and this turn's recalled memories, not the
   reply generated after it. So the reply is always added on top, and stays in the next turn's
   starting point. During a turn, before DAWN reads again, the recalled memories are added on top
   too; once its reading includes them, they are carved out of it. */

export const SEGMENTS = 120;

export const SegmentKind = { Conversation: 0, Recalled: 1, Cited: 2, Reply: 3, Unused: 4 } as const;
export type SegmentKind = (typeof SegmentKind)[keyof typeof SegmentKind];

/* With no token estimate from DAWN, a recalled memory counts as this share of the window. */
const PER_ITEM = 0.011;

export class ContextGauge {
   private usage: number | null = null; // DAWN's reading, 0 to 1, or unknown
   private max = 0; // the window's size in tokens, when known
   private base: number | null = null; // the reading when this turn started
   /* This turn's parts, kept as counts so they're measured against the window as it is now (a
      model switch changes its size). */
   private recalledItems = 0;
   private recalledTokens: number | undefined; // DAWN's estimate, when it sends one
   private citedShare = 0; // of the recalled slice
   private replyTokens = 0;
   /* DAWN has read again since the turn started: its reading includes this turn's parts. */
   private included = false;

   /* DAWN's reading: tokens in use and the window's size. Unknown (0 of 0, or missing) shows only
      the track. */
   setReading(current: number | undefined, max: number | undefined): void {
      this.usage = current !== undefined && max && max > 0 ? clamp01(current / max) : null;
      if (max && max > 0) this.max = max;
      this.included = true;
   }

   /* A turn starts (or another conversation opens): this turn's parts begin from DAWN's last
      reading plus the reply after it (another conversation's reading then replaces this). */
   startTurn(): void {
      this.base = this.usage === null ? null : clamp01(this.usage + this.reply); // the last reply stays
      this.usage = this.base;
      this.included = false;
      this.recalledItems = 0;
      this.recalledTokens = undefined;
      this.citedShare = 0;
      this.replyTokens = 0;
   }

   /* This turn's recalled memories: DAWN's token estimate when it sends one, else by item count. */
   setRecalled(items: number, memoryTokens?: number): void {
      this.recalledItems = items;
      this.recalledTokens = memoryTokens;
   }

   private get recalled(): number {
      return this.recalledTokens !== undefined && this.max > 0
         ? clamp01(this.recalledTokens / this.max)
         : clamp01(this.recalledItems * PER_ITEM);
   }

   /* The reply so far, as a share of the window (none until the window's size is known). */
   private get reply(): number {
      return this.max > 0 ? clamp01(this.replyTokens / this.max) : 0;
   }

   setCited(cited: number, recalled: number): void {
      this.citedShare = recalled > 0 ? clamp01(cited / recalled) : 0;
   }

   /* The reply so far, in tokens (its streamed text's). */
   setReplyTokens(tokens: number): void {
      this.replyTokens = Math.max(0, tokens);
   }

   /* The whole fill, 0 to 1, or null when there's no reading. */
   total(): number | null {
      if (this.usage === null) return null;
      if (this.included) return clamp01(this.usage + this.reply);
      return clamp01((this.base ?? this.usage) + this.recalled + this.reply);
   }

   /* Each segment's kind, written into `out` (SEGMENTS long). */
   segments(out: Uint8Array): void {
      const total = this.total();
      if (total === null) {
         out.fill(SegmentKind.Unused);
         return;
      }
      const recalled = Math.min(this.recalled, total);
      const reply = Math.min(this.reply, total - recalled);
      const conversation = total - recalled - reply;
      const cited = recalled * this.citedShare;
      const recOnly = recalled - cited;
      for (let i = 0; i < SEGMENTS; i++) {
         const f = (i + 0.5) / SEGMENTS;
         out[i] =
            f < conversation
               ? SegmentKind.Conversation
               : f < conversation + recOnly
                 ? SegmentKind.Recalled
                 : f < conversation + recalled
                   ? SegmentKind.Cited
                   : f < conversation + recalled + reply
                     ? SegmentKind.Reply
                     : SegmentKind.Unused;
      }
   }
}

function clamp01(v: number): number {
   return v <= 0 ? 0 : v >= 1 ? 1 : v;
}
