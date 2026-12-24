/* The reactor's colours, derived from its one core colour (the reactorCore token): the shades the
   memory core, its voice ring and its force field are drawn in. Shades are computed, never
   hand-picked, so a different core colour carries them all. Hue offsets go toward yellow-green,
   away from the alert red-orange, so a warm core never reads as "needs you".

   Colours here are sRGB triples, 0 to 255. The reactor's design was drawn on a 2D canvas, which
   adds light in sRGB; Three.js adds it in linear light and converts at the end, so the same alpha
   comes out several times brighter there (0.04 shows as about 23%). specColor() turns a design
   colour and alpha into the linear, premultiplied value Three.js needs to look the same. */

import { PALETTE } from "../design/tokens.ts";

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
   const h = hex.replace("#", "");
   return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/* Hue in degrees, saturation and lightness 0 to 1. */
export function rgbToHsl(c: Rgb): [number, number, number] {
   const r = c[0] / 255;
   const g = c[1] / 255;
   const b = c[2] / 255;
   const mx = Math.max(r, g, b);
   const mn = Math.min(r, g, b);
   const l = (mx + mn) / 2;
   const d = mx - mn;
   if (!d) return [0, 0, l];
   const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
   let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
   h *= 60;
   return [h, s, l];
}

export function hslToRgb(h: number, s: number, l: number, out: Rgb = [0, 0, 0]): Rgb {
   const hh = ((h % 360) + 360) % 360;
   const c = (1 - Math.abs(2 * l - 1)) * s;
   const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
   const m = l - c / 2;
   const [r, g, b] =
      hh < 60
         ? [c, x, 0]
         : hh < 120
           ? [x, c, 0]
           : hh < 180
             ? [0, c, x]
             : hh < 240
               ? [0, x, c]
               : hh < 300
                 ? [x, 0, c]
                 : [c, 0, x];
   out[0] = (r + m) * 255;
   out[1] = (g + m) * 255;
   out[2] = (b + m) * 255;
   return out;
}

/* a toward b by k (0 = a, 1 = b), written into `out` so a frame loop allocates nothing. */
export function mix(a: Rgb, b: Rgb, k: number, out: Rgb = [0, 0, 0]): Rgb {
   out[0] = a[0] + (b[0] - a[0]) * k;
   out[1] = a[1] + (b[1] - a[1]) * k;
   out[2] = a[2] + (b[2] - a[2]) * k;
   return out;
}

/* The fixed colours inside the reactor, whatever the core colour is. */
export const FIXED = {
   recalled: hexToRgb(PALETTE.recalled), // a memory pulled into context
   cited: hexToRgb(PALETTE.warnGlow), // a memory the reply cited
   peak: hexToRgb(PALETTE.warn), // a voice band at its peak
   alert: hexToRgb(PALETTE.alert), // errors
   alertGlow: hexToRgb(PALETTE.alertGlow),
   frame: hexToRgb(PALETTE.accentSoft) // the outer instrument frame stays teal
} as const;

/* The core colour is chosen by hue (the Display menu's Core Color bar), at the default colour's
   saturation and lightness. The hues offered keep every derived shade at least ALERT_CLEARANCE
   degrees from the alert red, which means an error: the voice ring drifts from 10 below to 30
   above the core hue, and relations sit 28 above it. */
const ALERT_CLEARANCE = 25;
const ALERT_HUE = rgbToHsl(FIXED.alert)[0];
export const CORE_HUE_MIN = Math.ceil(ALERT_HUE + 10 + ALERT_CLEARANCE);
export const CORE_HUE_MAX = Math.floor(ALERT_HUE + 360 - 30 - ALERT_CLEARANCE);
const DEFAULT_HSL = rgbToHsl(hexToRgb(PALETTE.reactorCore));
export const CORE_HUE_DEFAULT = Math.round(DEFAULT_HSL[0]);

/* The core colour at a hue, as "#rrggbb". */
export function coreColorAt(hue: number): string {
   const c = hslToRgb(hue, DEFAULT_HSL[1], DEFAULT_HSL[2]);
   return `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

/* The shades derived from one core colour (before any error tint). */
export interface CoreShades {
   hsl: [number, number, number];
   body: Rgb; // facts, the gauge's conversation segments
   entity: Rgb; // entities: the core mixed 45% toward the recalled white
   relation: Rgb; // relations: hue +28 degrees, same saturation, lightness x1.05 (to 0.70)
   field: Rgb; // the force field's rim and grid: the entity shade a further 30% toward white
}

export function coreShades(coreHex: string = PALETTE.reactorCore): CoreShades {
   const body = hexToRgb(coreHex);
   const hsl = rgbToHsl(body);
   const entity = mix(body, FIXED.recalled, 0.45);
   return {
      hsl,
      body,
      entity,
      relation: hslToRgb(hsl[0] + 28, hsl[1], Math.min(0.7, hsl[2] * 1.05)),
      field: mix(entity, FIXED.recalled, 0.3)
   };
}

/* A voice band's colour: the core hue drifting with the band's place on the ring and time
   (-10 to +30 degrees around it), saturation x1.05, lightness +0.04 (to 0.68). */
export function eqBandColor(
   hsl: readonly [number, number, number],
   band: number,
   bands: number,
   t: number,
   out: Rgb = [0, 0, 0]
): Rgb {
   const hue = hsl[0] + 10 + 20 * Math.sin((band / bands) * Math.PI * 4 + t * 0.3);
   return hslToRgb(hue, Math.min(1, hsl[1] * 1.05), Math.min(0.68, hsl[2] + 0.04), out);
}

/* sRGB channel (0 to 1) to linear light. */
function toLinear(v: number): number {
   return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/* A design colour drawn at `alpha` on the 2D canvas, as the linear premultiplied colour (0 to 1)
   that adds the same light in Three.js. */
export function specColor(c: Rgb, alpha: number, out: Rgb = [0, 0, 0]): Rgb {
   const a = alpha <= 0 ? 0 : alpha >= 1 ? 1 : alpha;
   out[0] = toLinear(Math.min(1, (c[0] / 255) * a));
   out[1] = toLinear(Math.min(1, (c[1] / 255) * a));
   out[2] = toLinear(Math.min(1, (c[2] / 255) * a));
   return out;
}

/* Relative luminance (0 to 1) of an sRGB colour, as WCAG defines it. */
export function luminance(c: Rgb): number {
   return (
      0.2126 * toLinear(c[0] / 255) + 0.7152 * toLinear(c[1] / 255) + 0.0722 * toLinear(c[2] / 255)
   );
}

/* How bright the reactor may be behind a translucent panel (its own colour at `panelAlpha` over
   the reactor) for `text` on it to keep a contrast of `ratio`: the highest relative luminance the
   reactor may show there. */
export function luminanceCap(text: Rgb, panel: Rgb, panelAlpha: number, ratio = 4.5): number {
   const bgMax = (luminance(text) + 0.05) / ratio - 0.05;
   const panelPart = panelAlpha * luminance(panel);
   /* At most 1, the brightest there is: a solid panel (alpha 1) needs no cap, and a shader is
      given no infinity. */
   return Math.min(1, Math.max(0, (bgMax - panelPart) / (1 - panelAlpha)));
}
