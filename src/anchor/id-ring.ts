/* The memory-ID ring: 32 slots of real memory ids around the reactor. At rest it streams memory
   ids, one slot every 0.45 s: the newest in the graph to begin with, and the ids touched this
   session (recalled, cited, learned) taking their place as they come. A recall fills it with
   the injected ids, strongest first; cited ones turn gold and stay gold until the next turn; a
   learned memory's id lands gold at the slot nearest where it entered, and settles after 4 s.
   Recall entries fade back to the rest stream after the turn. */

export const SLOTS = 32;
const SWAP_EVERY = 0.45; // seconds between rest-stream swaps
const NEW_HOLD = 4; // seconds a learned id stays gold
const RECALL_SLOTS = 24; // a recall fills at most this many slots
const RECENT_MAX = 64; // ids remembered for the rest stream
const LABEL_MAX = 10; // characters per slot
export const RING_SPIN = 0.02; // radians per second

export const SlotKind = { Idle: 0, Recall: 1, Cited: 2, New: 3 } as const;
export type SlotKind = (typeof SlotKind)[keyof typeof SlotKind];

const KIND_LETTER: Record<string, string> = {
   entity: "E",
   fact: "F",
   summary: "S",
   relation: "R",
   calendar_occ: "C",
   document_chunk: "D"
};

/* An item id as the ring shows it: "fact:12842" is "F·12842". An unknown kind shows its own first
   letter; an id too long for a slot keeps its end. An empty id (external content) shows nothing. */
export function ringLabel(itemId: string): string {
   const c = itemId.indexOf(":");
   if (c <= 0) return "";
   const kind = itemId.slice(0, c);
   const letter = KIND_LETTER[kind] ?? kind.charAt(0).toUpperCase();
   const label = `${letter}·${itemId.slice(c + 1)}`;
   return label.length > LABEL_MAX ? `…${label.slice(label.length - (LABEL_MAX - 1))}` : label;
}

export class IdRing {
   readonly label: string[] = new Array<string>(SLOTS).fill("");
   readonly kind = new Uint8Array(SLOTS);
   readonly age = new Float32Array(SLOTS);
   private readonly recent: string[] = [];
   private seeds: string[] = []; // the graph's newest, until touched ids take their place
   private swapT = 0;
   private inTurn = false;

   constructor(private readonly rng: () => number = Math.random) {}

   /* The ring's rotation at time t (radians), for placing slots and landing learned ids. */
   static rotation(t: number): number {
      return t * RING_SPIN;
   }

   /* The graph's newest memories for the ring at rest (see newestIds): empty slots take them at
      once, so a fresh load isn't a blank ring. Touched ids keep their place. */
   seed(itemIds: readonly string[]): void {
      const before = new Set(this.seeds);
      this.seeds = itemIds
         .map(ringLabel)
         .filter((l) => l !== "")
         .slice(0, Math.max(0, RECENT_MAX - this.recent.length));
      /* An idle slot still showing a seed no longer among the newest (a memory deleted, or newer
         ones came) lets it go, and an unshown seed takes it below; touched ids and busy slots keep
         theirs. */
      const now = new Set(this.seeds);
      for (let s = 0; s < SLOTS; s++) {
         const l = this.label[s];
         if (
            this.kind[s] === SlotKind.Idle &&
            before.has(l) &&
            !now.has(l) &&
            !this.recent.includes(l)
         )
            this.label[s] = "";
      }
      const shown = new Set(this.label);
      const fresh = this.seeds.filter((l) => !shown.has(l));
      let next = 0;
      for (let s = 0; s < SLOTS && next < fresh.length; s++) {
         if (this.kind[s] === SlotKind.Idle && this.label[s] === "") this.label[s] = fresh[next++];
      }
   }

   /* A recall: the injected ids, strongest first (already ordered), from a random slot. */
   fillRecall(itemIds: readonly string[]): void {
      const labels = itemIds.map(ringLabel).filter((l) => l !== "");
      const start = Math.floor(this.rng() * SLOTS);
      labels.slice(0, RECALL_SLOTS).forEach((l, n) => {
         const s = (start + n) % SLOTS;
         this.place(s, l);
         this.kind[s] = SlotKind.Recall;
         this.age[s] = 0;
      });
      for (const l of labels) this.remember(l);
      this.inTurn = true;
   }

   /* The reply cited these: their slots turn gold and stay so until the next turn. */
   markCited(itemIds: readonly string[]): void {
      const cited = new Set(itemIds.map(ringLabel));
      for (let s = 0; s < SLOTS; s++) {
         if (this.kind[s] === SlotKind.Recall && cited.has(this.label[s])) {
            this.kind[s] = SlotKind.Cited;
         }
      }
   }

   /* The turn is over: recall entries start fading back to the rest stream. */
   endTurn(): void {
      if (!this.inTurn) return;
      this.inTurn = false;
      for (let s = 0; s < SLOTS; s++) if (this.kind[s] === SlotKind.Recall) this.age[s] = 0;
   }

   /* The next turn starts: cited entries let go too. */
   startTurn(): void {
      for (let s = 0; s < SLOTS; s++) {
         if (this.kind[s] === SlotKind.Cited || this.kind[s] === SlotKind.Recall) {
            this.kind[s] = SlotKind.Idle;
         }
      }
   }

   /* A learned memory's id lands at the slot nearest the angle it entered at (radians, screen),
      given the ring's rotation then. */
   landNew(itemId: string, angle: number, rotation: number): void {
      const label = ringLabel(itemId);
      if (!label) return;
      const turn = Math.PI * 2;
      const s = (((Math.round(((angle - rotation) / turn) * SLOTS) % SLOTS) + SLOTS) % SLOTS) | 0;
      this.place(s, label);
      this.kind[s] = SlotKind.New;
      this.age[s] = 0;
      this.remember(label);
   }

   /* How lit a slot's recall entry is: full during the turn, fading over about 3 s after it. */
   recallOn(s: number): number {
      return this.inTurn ? 1 : Math.max(0, 1 - this.age[s] * 0.3);
   }

   tick(dt: number): void {
      for (let s = 0; s < SLOTS; s++) {
         this.age[s] += dt;
         if (this.kind[s] === SlotKind.New && this.age[s] > NEW_HOLD) this.kind[s] = SlotKind.Idle;
         if (this.kind[s] === SlotKind.Recall && !this.inTurn && this.recallOn(s) <= 0) {
            this.kind[s] = SlotKind.Idle;
         }
      }
      this.swapT += dt;
      if (this.swapT < SWAP_EVERY || !(this.recent.length + this.seeds.length)) return;
      this.swapT = 0;
      /* An empty idle slot first (one a recall or a learned id cleared), else any. */
      const empty: number[] = [];
      for (let o = 0; o < SLOTS; o++)
         if (this.kind[o] === SlotKind.Idle && this.label[o] === "") empty.push(o);
      const s = empty.length
         ? empty[Math.floor(this.rng() * empty.length)]
         : Math.floor(this.rng() * SLOTS);
      if (this.kind[s] !== SlotKind.Idle) return;
      /* A label no other slot shows; with every one shown, the slot stays as it is. */
      const shown = new Set(this.label.filter((_, o) => o !== s));
      const pool = [...this.recent, ...this.seeds].filter((l) => !shown.has(l));
      if (!pool.length) return;
      this.label[s] = pool[Math.floor(this.rng() * pool.length)];
      this.age[s] = 0;
   }

   /* A recalled or learned id into slot s: any other slot showing it (even a learned id still
      gold) lets it go, so no id shows twice. */
   private place(s: number, label: string): void {
      for (let o = 0; o < SLOTS; o++) {
         if (o === s || this.label[o] !== label) continue;
         this.label[o] = "";
         this.kind[o] = SlotKind.Idle;
         this.age[o] = 0;
      }
      this.label[s] = label;
   }

   private remember(label: string): void {
      const at = this.recent.indexOf(label);
      if (at >= 0) this.recent.splice(at, 1);
      this.recent.push(label);
      if (this.recent.length > RECENT_MAX) this.recent.shift();
      /* A touched id takes the place of the oldest seed. */
      if (this.recent.length + this.seeds.length > RECENT_MAX) this.seeds.pop();
   }
}

/* The newest memories in a graph, for the ring at rest: the highest ids first, taken in turn
   from facts, entities and summaries. */
export function newestIds(ids: readonly string[], n = RECENT_MAX): string[] {
   const lists = ["fact", "entity", "summary"].map((kind) =>
      ids
         .filter((id) => id.startsWith(`${kind}:`))
         .map((id) => ({ id, num: Number(id.slice(kind.length + 1)) }))
         .sort((a, b) => b.num - a.num)
         .map((x) => x.id)
   );
   const out: string[] = [];
   for (let i = 0; out.length < n && lists.some((l) => i < l.length); i++) {
      for (const l of lists) if (i < l.length && out.length < n) out.push(l[i]);
   }
   return out;
}
