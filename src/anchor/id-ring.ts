/* The memory-ID ring: 32 slots of real memory ids around the reactor. At rest it streams the ids
   touched this session (recalled, cited, learned), one slot every 0.45 s. A recall fills it with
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
   private swapT = 0;
   private inTurn = false;

   constructor(private readonly rng: () => number = Math.random) {}

   /* The ring's rotation at time t (radians), for placing slots and landing learned ids. */
   static rotation(t: number): number {
      return t * RING_SPIN;
   }

   /* A recall: the injected ids, strongest first (already ordered), from a random slot. */
   fillRecall(itemIds: readonly string[]): void {
      const labels = itemIds.map(ringLabel).filter((l) => l !== "");
      const start = Math.floor(this.rng() * SLOTS);
      labels.slice(0, RECALL_SLOTS).forEach((l, n) => {
         const s = (start + n) % SLOTS;
         this.label[s] = l;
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
      this.label[s] = label;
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
      if (this.swapT < SWAP_EVERY || !this.recent.length) return;
      this.swapT = 0;
      const s = Math.floor(this.rng() * SLOTS);
      if (this.kind[s] !== SlotKind.Idle) return;
      this.label[s] = this.recent[Math.floor(this.rng() * this.recent.length)];
      this.age[s] = 0;
   }

   private remember(label: string): void {
      const at = this.recent.indexOf(label);
      if (at >= 0) this.recent.splice(at, 1);
      this.recent.push(label);
      if (this.recent.length > RECENT_MAX) this.recent.shift();
   }
}
