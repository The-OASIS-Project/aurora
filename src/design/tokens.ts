/*
 * Design tokens: the single source of truth for the visual language.
 *
 * Colors are tunable so a palette pivot is a one-file change. This is
 * that file. Every color the system draws (CSS panels AND the WebGL anchor) is
 * derived from PALETTE here. At startup applyPalette() mirrors these into CSS
 * custom properties on :root, so stylesheets reference var(--accent) and the
 * anchor shader reads the same numbers. Change a hex here and both follow.
 *
 * The point of view (brief S3.4): a calm observatory instrument, not gamer neon.
 * Deep desaturated blue-black ground so glow reads as light in atmosphere; a
 * restrained phosphor cyan-teal accent at low luminance for at-rest / nominal;
 * warm amber reserved STRICTLY for "needs you". Cool means calm, warm means
 * attention. The palette encodes the state model, it does not decorate it.
 */

export interface Palette {
   /* Ground: the dark the whole scene sits on. Not pure black. */
   ground: string;
   groundRaise: string;

   /* Accent: phosphor cyan-teal. `soft` is the at-rest luminance (present, not
      demanding); `core` is the base; `glow` is the bright spike / light core. */
   accentSoft: string;
   accent: string;
   accentGlow: string;

   /* Energy: warm gold. The hot end of the FFT gradient (peaks flare gold), and
      a secondary warm accent. Distinct from the alert red so "hot" reads as
      energy, not danger. */
   warn: string;
   warnGlow: string;

   /* Alert: red-orange. The ONLY "needs you" color (brief S8), pulled well clear
      of the gold energy so an alert is unmistakable. */
   alert: string;
   alertGlow: string;

   /* Directional (finance panel only): gain green / loss rose. These encode
      INFORMATION (a value went up or down), never ATTENTION - so `loss` is a
      desaturated rose held clear of the alert red-orange, has NO glow, and is
      never a PERSISTENT fill (a brief material-move spike wash that decays to
      transparent is fine - it reads as information, not a standing alarm block).
      Direction is always ALSO carried by a sign + a triangle glyph, so color is
      never the sole cue. */
   gain: string;
   loss: string;

   /* Secondary cool hue for the second gimbal gauge ring so the two are not one
      teal. Still cool, still calm, but distinct. `coolGlow` is its bright/hot end (cool
      lifted toward white), the cool-ring analogue of accentGlow - drives the comet head. */
   cool: string;
   coolGlow: string;

   /* The reactor's memory core: its one core color (a warm, muted yellow), from which the
      reactor computes its other shades (src/anchor/core-palette.ts), and the white that marks a
      memory recalled into context. Inside the reactor only; not mirrored to CSS. Cited memories
      use warnGlow, errors alert, whatever the core color is. */
   reactorCore: string;
   recalled: string;

   /* Text: low-luminance off-white with a faint teal cast, so it belongs to the
      same light as the accent rather than sitting on top as plain white. The
      three tiers stay above the contrast floor on pure black: `faint` is the
      dimmest and still carries the input placeholder and telemetry labels. */
   text: string;
   textDim: string;
   textFaint: string;

   /* Mail account identity (the Mail panel's per-account bar + monogram tile). All cool or
      neutral and held clear of every hue that already MEANS something (alert, warn/energy,
      gain, loss, the accent that marks unread, cool). Hue alone separates about five accounts,
      so the tile's letter always carries identity too (never color alone). Ordered so the two
      closest to reserved hues (stone, sage) come last. */
   account: readonly string[];
}

export const PALETTE: Palette = {
   /* Pure black on purpose: the WebGL anchor's bloom compositor outputs opaque
      black (it does not preserve alpha), so matching the ground to pure black
      makes the anchor canvas melt in with no visible rectangle. The blue-black
      identity is carried by groundRaise (panels) and the accent, not the void. */
   ground: "#000000",
   groundRaise: "#0B1017",

   accentSoft: "#1E7570",
   accent: "#35C6B9",
   accentGlow: "#62F0E1",

   /* Gold, nudged toward amber-yellow so its hue sits well clear of the alert
      red even when both bloom (energy vs danger must never be confusable). */
   warn: "#F4C24E",
   warnGlow: "#FFD98A",

   alert: "#FF5233",
   alertGlow: "#FF8A6B",

   /* gain: a teal-leaning green, distinct from the cyan accent. loss: a rose held
      ~30deg off the alert red-orange (never confusable with "needs you"), lower
      luminance, no glow. Both clear the contrast floor on --ground-raise. */
   gain: "#4FD38A",
   loss: "#D9607A",

   cool: "#2FB4D6",
   coolGlow: "#97D9EA",

   reactorCore: "#C8AD55",
   recalled: "#E8FFFB",

   text: "#CAD7D5",
   textDim: "#8AA09C",
   /* Lifted from a failing ~2.3:1 to ~4.2:1 on black: it is load-bearing (input
      placeholder, telemetry labels), so it must clear the legibility floor while
      staying the dimmest tier. */
   textFaint: "#647875",

   account: ["#7FA2FF", "#A88BFF", "#D58FE6", "#8FB8D9", "#B9A6E0", "#93A3C4", "#C9C2A8", "#A6C98A"]
};

/*
 * The color ramps of DAWN's visual guidelines (the .c-purple ... .c-red classes a generated visual
 * draws with, named in DAWN's prompt), [50, 200, 600, 800]. Aurora is always dark, so a visual
 * fills with 800, strokes with 200 and sets its text in VISUAL_TEXT. Kept to DAWN's values so a
 * visual looks as the model intended.
 */
export const VISUAL_RAMPS: Readonly<Record<string, readonly [string, string, string, string]>> = {
   purple: ["#EEEDFE", "#AFA9EC", "#534AB7", "#3C3489"],
   teal: ["#E1F5EE", "#5DCAA5", "#0F6E56", "#085041"],
   coral: ["#FAECE7", "#F0997B", "#993C1D", "#712B13"],
   pink: ["#FBEAF0", "#ED93B1", "#993556", "#72243E"],
   gray: ["#F1EFE8", "#B4B2A9", "#5F5E5A", "#444441"],
   blue: ["#E6F1FB", "#85B7EB", "#185FA5", "#0C447C"],
   green: ["#EAF3DE", "#97C459", "#3B6D11", "#27500A"],
   amber: ["#FAEEDA", "#EF9F27", "#854F0B", "#633806"],
   red: ["#FCEBEB", "#F09595", "#A32D2D", "#791F1F"]
};
export const VISUAL_TEXT = { primary: "#F0F0F0", secondary: "#CCCCCC" } as const;

/*
 * Type scale: the single source of truth for font size, named by ROLE the way the
 * palette is named by role. Every font-size in the stylesheets is one of these steps
 * (mirrored to --fs-* by applyType), so type stays consistent and retunes in one place.
 * rem-based so they follow the responsive html font-size. `label` is floored above the
 * desk-distance legibility limit (~0.7rem); `nano` is reserved for the tiniest meter
 * labels only.
 */
export interface TypeScale {
   nano: string; // tiny meter labels (e.g. the music spectrum readout)
   label: string; // uppercase labels: kind, meta, telemetry, hint
   data: string; // mono data rows: detail, dock sub/list, reply query
   body: string; // panel summary, dock title, input
   lead: string; // the living response, panel/login titles
   display: string; // the clock
}

export const TYPE: TypeScale = {
   nano: "0.5625rem",
   label: "0.7rem",
   data: "0.8rem",
   body: "1rem",
   lead: "1.15rem",
   display: "1.75rem"
};

/* The monospace family for instrument-readout text (data rows, labels, code). One
   source of truth, mirrored to --font-mono like the palette/type, so a font swap is a
   one-line change instead of a grep across every stylesheet. */
export const FONT_MONO = '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace';

/* The prose family (the body text, the conversation, a mail body). Mirrored to --font-sans. */
export const FONT_SANS = '"IBM Plex Sans", "Inter", system-ui, -apple-system, sans-serif';

/* The clock face - the HUD clock and the standby screensaver clock. A distinct, cooler
   display family than the readout mono; swap this one line (+ the @fontsource import in
   main.ts) to try another. Currently Orbitron (geometric sci-fi). */
export const FONT_CLOCK = '"Orbitron", var(--font-mono)';

/* The anchor canvas occupies this fraction of the smaller viewport dimension.
   Exported so the renderer can derive its panel keep-out from the SAME number
   rather than a duplicated constant that drifts (the reactor's real footprint). */
export const ANCHOR_SIZE_FRAC = 0.66;

/*
 * Motion + depth feel. Also tunable, also renderer-neutral: these are abstract
 * feel constants, not pixel values. The render layer decides how a `depth` of
 * 0..1 becomes translateZ/scale/blur; these govern how quickly things move
 * between states. Recede timing is craft (brief S9.3) and will be tuned here.
 */
export const FEEL = {
   /* Easing rate for a node's depth toward its target, per second. Higher is
      snappier. The spike should read as a deliberate drift, not a snap. */
   depthEase: 3.4,
   /* Easing rate for opacity / emphasis. */
   fadeEase: 4.0,
   /* Seconds the front slot must hold before it can hand off, so simultaneous
      events resolve into a paced sequence rather than a flash (brief S9.1). */
   frontDwell: 2.8
} as const;

/* The conversation panel's backdrop: --ground-raise at this opacity, blurring what's behind by
   this much. The reactor reads it too, to keep the panel's text readable over the memory core. */
export const CONVO_PANEL = { alpha: 0.6, blurPx: 7 } as const;

/*
 * Syntax colouring in code blocks (src/styles/syntax.css), one scheme picked in the Display menu.
 * Aurora's is quiet and cool, held clear of alert, gold and gain/loss. The others are for
 * readers it doesn't serve, each checked with a colour-vision simulation (Machado 2009):
 * - Colour-blind safe: built on the Okabe-Ito palette for red-green and blue-yellow colour
 *   blindness alike. Blue against yellow is the one difference red-green colour blindness
 *   keeps, so it uses warm colours, in code text only, never the alert red.
 * - No colour: only brightness and the comments' italics.
 * Every colour is at least 4.5:1 on the lightest code background (groundRaise).
 */
export interface SyntaxColors {
   keyword: string;
   string: string;
   number: string;
   title: string; // a function or class name
   type: string; // a type or built-in
   comment: string; // drawn italic
}
export const SYNTAX_SCHEMES = {
   aurora: {
      label: "Aurora",
      colors: {
         keyword: "#A3B5FF",
         string: "#B5CFA0",
         number: "#EFBDD9",
         title: PALETTE.accentGlow,
         type: PALETTE.coolGlow,
         comment: PALETTE.textDim
      }
   },
   colourblind: {
      label: "Colour-blind safe",
      colors: {
         keyword: "#6FC9F3",
         string: "#EFD873",
         number: "#A969E3",
         title: "#DD8210",
         type: "#3E9659",
         comment: "#7A8496"
      }
   },
   none: {
      label: "No colour",
      colors: {
         keyword: "#F4F8F7",
         string: "#A9BBB7",
         number: PALETTE.text,
         title: "#F4F8F7",
         type: "#F4F8F7",
         comment: PALETTE.textDim
      }
   }
} as const satisfies Record<string, { label: string; colors: SyntaxColors }>;
export type SyntaxScheme = keyof typeof SYNTAX_SCHEMES;

export function isSyntaxScheme(v: unknown): v is SyntaxScheme {
   return typeof v === "string" && Object.hasOwn(SYNTAX_SCHEMES, v);
}

/* Put a scheme's colours on the code (the --syn-* properties) and bold its keywords or not. */
export function applySyntax(scheme: SyntaxScheme, boldKeywords: boolean): void {
   const root = document.documentElement;
   for (const [role, color] of Object.entries(SYNTAX_SCHEMES[scheme].colors))
      root.style.setProperty(`--syn-${role}`, color);
   root.classList.toggle("syntax-bold", boldKeywords);
}

/* Convert "#RRGGBB" to normalized [r, g, b] in 0..1 for the WebGL anchor. */
export function hexToRgb01(hex: string): [number, number, number] {
   const h = hex.replace("#", "");
   const n = parseInt(h, 16);
   return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/* Mirror the palette into CSS custom properties so stylesheets and the shader
   share one source of truth. Called once at boot. */
export function applyPalette(p: Palette = PALETTE): void {
   const root = document.documentElement.style;
   root.setProperty("--ground", p.ground);
   root.setProperty("--ground-raise", p.groundRaise);
   root.setProperty("--accent-soft", p.accentSoft);
   root.setProperty("--accent", p.accent);
   root.setProperty("--accent-glow", p.accentGlow);
   root.setProperty("--warn", p.warn);
   root.setProperty("--warn-glow", p.warnGlow);
   root.setProperty("--alert", p.alert);
   root.setProperty("--alert-glow", p.alertGlow);
   root.setProperty("--gain", p.gain);
   root.setProperty("--loss", p.loss);
   root.setProperty("--cool", p.cool);
   root.setProperty("--cool-glow", p.coolGlow);
   root.setProperty("--text", p.text);
   root.setProperty("--text-dim", p.textDim);
   root.setProperty("--text-faint", p.textFaint);
   p.account.forEach((c, i) => root.setProperty(`--account-${i + 1}`, c));
   applySyntax("aurora", false);
   root.setProperty("--convo-panel-alpha", String(CONVO_PANEL.alpha));
   /* The Display menu's opacity settings at "as designed" (render/panel-opacity.ts moves them). */
   for (const g of ["panel", "convo"]) {
      root.setProperty(`--${g}-down`, "1");
      root.setProperty(`--${g}-up`, "0");
   }
   root.setProperty("--convo-panel-blur", `${CONVO_PANEL.blurPx}px`);
   applyType();
}

/* Mirror the type scale into --fs-* custom properties (same pattern as the palette),
   so the single source of truth for size lives here, not scattered in the CSS. */
export function applyType(t: TypeScale = TYPE): void {
   const root = document.documentElement.style;
   root.setProperty("--fs-nano", t.nano);
   root.setProperty("--fs-label", t.label);
   root.setProperty("--fs-data", t.data);
   root.setProperty("--fs-body", t.body);
   root.setProperty("--fs-lead", t.lead);
   root.setProperty("--fs-display", t.display);
   root.setProperty("--font-mono", FONT_MONO);
   root.setProperty("--font-sans", FONT_SANS);
   root.setProperty("--font-clock", FONT_CLOCK);
}
