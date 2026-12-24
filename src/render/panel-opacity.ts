/* How solid the panels' backgrounds are (Display menu: Panels, Conversation). Each setting is an
   offset from -1 (clear) through 0 (as designed) to 1 (solid), so the panels keep their designed
   differences: at 0 each shows its own opacity, and toward either end each moves in proportion,
   a 34% panel and a 72% one alike. The CSS reads two numbers per group (styles: --panel-down /
   --panel-up, --convo-down / --convo-up) as `base * down + (1 - base) * up`. */

export type PanelGroup = "panel" | "convo";

/* The ladder the sliders step along: -1 .. 1 by tenths. */
export const OPACITY_STEPS: readonly number[] = Array.from({ length: 21 }, (_, i) => (i - 10) / 10);

const clampOffset = (s: number): number => Math.min(1, Math.max(-1, s));

/* A background designed at `base` (0..1), at offset `s`. */
export function opacityAt(base: number, s: number): number {
   const o = clampOffset(s);
   return o < 0 ? base * (1 + o) : base + (1 - base) * o;
}

/* A saved offset, or 0 when it isn't one. */
export function toOffset(v: unknown): number {
   return typeof v === "number" && Number.isFinite(v) ? clampOffset(v) : 0;
}

export function applyPanelOpacity(group: PanelGroup, s: number): void {
   const o = clampOffset(s);
   const root = document.documentElement.style;
   root.setProperty(`--${group}-down`, String(o < 0 ? 1 + o : 1));
   root.setProperty(`--${group}-up`, String(o > 0 ? o : 0));
}
