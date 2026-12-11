/* Where a panel the user has never placed goes. Untouched panels share one CSS default spot, so
   left alone they would sit on top of each other; instead they fill the screen like a page is
   read, in one fixed order: down the left edge, then down the right edge, then down a second
   column inside each (left, then right). Each takes the first free spot at its resting height
   (never its hover-expanded one); failing that, the first column with a gap that holds it at its
   minimum height, its list capped to fit; failing that, the middle of the screen under the
   menubar, marked as needing a home until the user drags it somewhere. Everything else on screen
   is in the way: keep-outs, the panels the user placed, the music player, the clock. A panel
   leaves the flow once the user places it (movable.ts stores its spot), and the flow never moves
   it again.

   movable.ts registers the members and tells the flow when anything may have changed; it alone
   writes a member's position (`moveTo`). */

export interface FlowFit {
   /* The card's height at rest, and at the smallest it may be squeezed to (px). */
   resting(): number;
   min(): number;
   /* Cap the card at this height (its list gives up the room), or lift the cap. */
   cap(cardPx: number | null): void;
   /* Tell `cb` when the user resizes it (its own grip): the user has made it theirs. */
   onResized?(cb: () => void): void;
}

export interface FlowMember {
   el: HTMLElement;
   order: number; // its place in the reading order
   fit?: FlowFit;
   /* The user placed it: not the flow's any more. */
   placed(): boolean;
   /* Not to be moved right now (hovered, dragged, resized): stays where it is, in the way. */
   held(): boolean;
   moveTo(left: number, top: number, homeless: boolean): void;
}

/* What the flow reads from movable.ts (handed over, so neither imports the other). */
export interface FlowEnv {
   views(): Iterable<HTMLElement>;
   keepOuts(view: HTMLElement): DOMRect[];
   edge(): number;
   /* The width of a column (the panels' standard width). */
   columnWidth(): number;
}

const COLUMN_TOP = 120; // px: where both columns start (the panels' CSS default top)
const GAP = 12; // px between two panels in a column (movable.ts SNAP_GAP)
const HOMELESS_STEP = 34; // px between panels waiting for a home (a header's height)

const members = new Map<HTMLElement, FlowMember>();
/* The height the flow last gave each panel (shortened, if it was squeezed). */
const given = new Map<HTMLElement, number>();
let env: FlowEnv | null = null;
let frame = 0;

export function configureFlow(e: FlowEnv): void {
   env = e;
}

export function registerFlow(m: FlowMember): () => void {
   members.set(m.el, m);
   flowChanged();
   return () => {
      members.delete(m.el);
      given.delete(m.el);
      m.fit?.cap(null);
      flowChanged();
   };
}

/* Something may have moved, shown, hidden or changed size: lay the untouched panels out again
   (once per frame however many say so). */
export function flowChanged(): void {
   if (frame || members.size === 0) return;
   frame = requestAnimationFrame(() => {
      frame = 0;
      flowPass();
   });
}

type Box = { left: number; top: number; right: number; bottom: number };

const shown = (el: HTMLElement): boolean => el.getClientRects().length > 0;

/* One layout of every untouched panel. Exported for the tests. */
export function flowPass(): void {
   if (!env) return;
   const W = window.innerWidth;
   const H = window.innerHeight;
   const edge = env.edge();
   const floor = H - edge;
   const all = [...members.values()];
   const toPlace = all
      .filter((m) => !m.placed() && !m.held() && shown(m.el))
      .sort((a, b) => a.order - b.order);
   for (const m of all) if (!shown(m.el) || m.placed()) m.fit?.cap(null); // the user's: full height
   if (toPlace.length === 0) return;
   const moving = new Set(toPlace.map((m) => m.el));

   /* Everything already on screen that a panel mustn't land on. A list card counts at its resting
      height: hovered, it grows over what's below for a moment, which shouldn't move anything. */
   const fixed: Box[] = [];
   for (const v of env.views()) {
      if (moving.has(v) || !shown(v) || v.classList.contains("notice-card")) continue;
      /* One waiting in the middle (hovered: held) isn't in any column's way; it only waits. */
      if (v.classList.contains("movable-homeless")) continue;
      const r = v.getBoundingClientRect();
      const m = members.get(v);
      /* A list card counts at the height it rests at: the one the flow gave it while it's the
         flow's (a hovered, squeezed one stays squeezed), else its own. */
      const rest = m?.fit && (m.placed() ? m.fit.resting() : (given.get(v) ?? m.fit.resting()));
      fixed.push({
         left: r.left,
         top: r.top,
         right: r.right,
         bottom: rest ? r.top + rest : r.bottom
      });
   }
   const taken: Box[] = []; // placed this pass
   const keepOuts = (m: FlowMember): Box[] => env!.keepOuts(m.el);
   /* In the way of a panel at x..x+w. (Touching isn't: on a 1280-wide screen the two inner
      columns meet edge to edge, which beats losing one of them.) */
   const across = (b: Box, x: number, w: number): boolean => b.left < x + w && b.right > x;
   const blockers = (m: FlowMember, x: number, w: number): Box[] =>
      [...fixed, ...taken, ...keepOuts(m)].filter((b) => across(b, x, w));
   /* The columns, in reading order: the left edge, the right edge, then one inside each. A
      panel's x in a column (a right-hand column is flush to its right side). */
   const col = env.columnWidth();
   const columns: Array<(w: number) => number> = [
      () => edge,
      (w) => W - w - edge,
      () => edge + col + GAP,
      (w) => W - edge - col - GAP - w
   ];
   /* The tops a panel could start at in this column: the column's top, and just under anything
      in it. */
   const starts = (bs: Box[]): number[] =>
      [COLUMN_TOP, ...bs.map((b) => b.bottom + GAP)]
         .filter((y) => y >= COLUMN_TOP)
         .sort((a, b) => a - b);
   const clearAt = (bs: Box[], y: number, h: number): boolean =>
      y + h <= floor && bs.every((b) => b.bottom + GAP <= y || b.top >= y + h + GAP);
   /* The room from `y` down to the next thing in the way (or the screen's foot). */
   const roomAt = (bs: Box[], y: number): number =>
      Math.min(floor, ...bs.filter((b) => b.bottom + GAP > y).map((b) => b.top - GAP)) - y;

   const width = (m: FlowMember): number => m.el.offsetWidth;
   const height = (m: FlowMember): number => m.fit?.resting() ?? m.el.offsetHeight;
   const place = (m: FlowMember, x: number, y: number, h: number, cap: number | null): void => {
      m.moveTo(x, y, false);
      m.fit?.cap(cap);
      given.set(m.el, h);
      taken.push({ left: x, top: y, right: x + width(m), bottom: y + h });
   };
   /* A column's spot for this panel, if it is on screen and doesn't reach past the screen's edge. */
   const inColumn = (
      m: FlowMember,
      column: (w: number) => number
   ): { x: number; bs: Box[] } | null => {
      const w = width(m);
      const x = column(w);
      if (x < edge || x + w > W - edge) return null;
      return { x, bs: blockers(m, x, w) };
   };
   /* 1. The first column with room for it at its resting height. */
   const atRest = (m: FlowMember): boolean => {
      const h = height(m);
      for (const column of columns) {
         const c = inColumn(m, column);
         const y = c && starts(c.bs).find((t) => clearAt(c.bs, t, h));
         if (c && y !== undefined && y !== null) {
            place(m, c.x, y, h, null);
            return true;
         }
      }
      return false;
   };
   /* 2. The first gap, in reading order, that holds it at its smallest: its list capped to fit. */
   const squeezed = (m: FlowMember): boolean => {
      const min = m.fit?.min() ?? m.el.offsetHeight;
      for (const column of columns) {
         const c = inColumn(m, column);
         const y = c && starts(c.bs).find((t) => clearAt(c.bs, t, min));
         if (c && y !== undefined && y !== null) {
            const h = Math.min(height(m), roomAt(c.bs, y));
            place(m, c.x, y, h, h);
            return true;
         }
      }
      return false;
   };
   const left = toPlace.filter((m) => !atRest(m) && !squeezed(m));
   /* 4. Nowhere: the middle, under the menubar, waiting for the user to give it a home. */
   /* A hovered one keeps its place in the stack: the others don't slide onto it. */
   const held = new Set(
      [...members.values()]
         .filter((m) => m.held() && shown(m.el) && m.el.classList.contains("movable-homeless"))
         .map((m) => Math.round(m.el.getBoundingClientRect().top))
   );
   let slot = 0;
   left.forEach((m) => {
      const w = width(m);
      const x = Math.max(edge, (W - w) / 2);
      const top = Math.max(
         edge,
         ...keepOuts(m)
            .filter((b) => across(b, x, w))
            .map((b) => b.bottom + GAP)
      );
      while (held.has(Math.round(top + slot * HOMELESS_STEP))) slot++;
      m.moveTo(x, top + slot++ * HOMELESS_STEP, true);
      m.fit?.cap(m.fit.min()); // compact while it waits (hovering it shows the rest)
      if (m.fit) given.set(m.el, m.fit.min());
   });
}
