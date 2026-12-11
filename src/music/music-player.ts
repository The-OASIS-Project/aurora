/*
 * The music player (brief: a calm now-playing instrument, not a jukebox). A
 * dedicated interactive view like the conversation console and menu: it renders
 * itself in the machined phosphor language, reflects DAWN's music_state/position,
 * and sends transport back through Ingest.musicControl (a deliberate Tier-C write).
 *
 * The spectrum meter is fed by the music AudioNode's own analyser (per the chosen
 * design), so the center reactor stays voice-only. The view appears when a track
 * is present and fades out when playback is empty.
 */

import type { MusicAudio } from "../audio/music.ts";
import type { MusicState, MusicSink } from "../ingest/ingest.ts";
import { makeListCard, type ListCard } from "../render/list-card.ts";
import { mountMusicLibrary } from "./music-library.ts";
import { makeMovable } from "../render/movable.ts";
import { addCorners } from "../render/corners.ts";
import { makeVisibility } from "../render/visibility.ts";
import { PALETTE } from "../design/tokens.ts";
import { mountMediaKeys } from "../audio/media-keys.ts";

export interface MusicPlayerOptions {
   audio: MusicAudio;
   control: (action: string, params?: Record<string, unknown>) => void;
   /* Reads for the queue and library section (Ingest.musicQueueList / musicSearch / musicLibrary). */
   queueList: () => void;
   search: (query: string) => void;
   library: (type: string, params?: Record<string, unknown>) => void;
}

export interface MusicPlayerController extends MusicSink {
   /* Called from the one frame loop: draws the spectrum + interpolates progress. */
   frame(): void;
   /* User show/hide (Panels menu). isVisible is the operator's choice, not whether
      a track is currently playing. */
   isVisible(): boolean;
   setVisible(on: boolean): void;
   destroy(): void;
}

const VIZ_BARS = 24; // spectrum meter bar count
const SVG = "http://www.w3.org/2000/svg";
/* User-facing show/hide, toggled from the Panels menu and persisted. Distinct from
   the track-presence fade (`.on`): this is the operator choosing not to show the
   player at all, so a playing track stays hidden until they re-enable it. */
const VISIBLE_KEY = "dawn.hero.musicShown";
/* The spectrum's "vivid" color mode: off = the calm single-teal EQ, on = a
   cool->teal->gold spread across the bars. Persisted like the visibility choice. */
const COLORFUL_KEY = "dawn.hero.musicColorful";

/* Transport glyphs. Solid (filled) for play/pause/skip; hairline (stroked) for the
   mode + volume affordances, matching the rest of the chrome. */
const ICONS: Record<string, { solid?: boolean; paths: string[] }> = {
   play: { solid: true, paths: ["M7 4l13 8-13 8z"] },
   pause: { solid: true, paths: ["M7 4h4v16H7z", "M15 4h4v16h-4z"] },
   prev: { solid: true, paths: ["M8 5v14H6V5z", "M20 5v14l-11-7z"] },
   next: { solid: true, paths: ["M16 5v14h2V5z", "M4 5v14l11-7z"] },
   shuffle: {
      paths: [
         "M17 3l4 4-4 4",
         "M21 7h-4.5a4 4 0 0 0-3.3 1.7l-4.4 6.6A4 4 0 0 1 5.5 17H3",
         "M17 13l4 4-4 4",
         "M3 7h2.5a4 4 0 0 1 3.3 1.7l.7 1"
      ]
   },
   repeat: {
      paths: [
         "M17 2l4 4-4 4",
         "M3 11v-1a4 4 0 0 1 4-4h14",
         "M7 22l-4-4 4-4",
         "M21 13v1a4 4 0 0 1-4 4H3"
      ]
   },
   volume: { paths: ["M11 5 6 9H3v6h3l5 4z", "M15.5 8.5a5 5 0 0 1 0 7", "M18.5 6a9 9 0 0 1 0 12"] },
   mute: { paths: ["M11 5 6 9H3v6h3l5 4z", "M22 9l-6 6", "M16 9l6 6"] },
   /* A list: the queue and library section. */
   queue: { paths: ["M9 6h12", "M9 12h12", "M9 18h12", "M4 6h.01", "M4 12h.01", "M4 18h.01"] },
   /* Ascending equalizer bars: the "vivid spectrum" affordance. */
   eq: { solid: true, paths: ["M4 12h3v8H4z", "M10.5 4h3v16h-3z", "M17 9h3v11h-3z"] }
};

function icon(name: keyof typeof ICONS): SVGSVGElement {
   const def = ICONS[name];
   const svg = document.createElementNS(SVG, "svg");
   svg.setAttribute("viewBox", "0 0 24 24");
   svg.setAttribute("aria-hidden", "true");
   svg.setAttribute("fill", def.solid ? "currentColor" : "none");
   if (!def.solid) {
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.7");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");
   }
   for (const d of def.paths) {
      const path = document.createElementNS(SVG, "path");
      path.setAttribute("d", d);
      svg.appendChild(path);
   }
   return svg;
}

/* Parse a "#rrggbb" (or "#rgb") string to an [r,g,b] triple; null if it is not a
   hex color (a palette pivot always mirrors hex into the CSS vars, so that is all
   we handle). */
function parseHex(c: string): [number, number, number] | null {
   let h = c.trim();
   if (h[0] !== "#") return null;
   h = h.slice(1);
   if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
   if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
   const n = parseInt(h, 16);
   return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/* A gradient across the given stops sampled at t in [0,1]. Falls back to the last
   parseable stop (or the dim text token) if a stop is not hex, so a bad var never throws. */
function sampleStops(stops: Array<[number, number, number] | null>, t: number): string {
   const valid = stops.filter((s): s is [number, number, number] => s !== null);
   if (valid.length === 0) return PALETTE.textDim;
   if (valid.length === 1) return `rgb(${valid[0][0]},${valid[0][1]},${valid[0][2]})`;
   const clamped = Math.min(1, Math.max(0, t));
   const seg = clamped * (valid.length - 1);
   const i = Math.min(valid.length - 2, Math.floor(seg));
   const f = seg - i;
   const a = valid[i];
   const b = valid[i + 1];
   const r = Math.round(a[0] + (b[0] - a[0]) * f);
   const g = Math.round(a[1] + (b[1] - a[1]) * f);
   const bl = Math.round(a[2] + (b[2] - a[2]) * f);
   return `rgb(${r},${g},${bl})`;
}

function fmtTime(sec: number): string {
   if (!Number.isFinite(sec) || sec < 0) sec = 0;
   const m = Math.floor(sec / 60);
   const s = Math.floor(sec % 60);
   return `${m}:${s.toString().padStart(2, "0")}`;
}

export function mountMusicPlayer(
   root: HTMLElement,
   opts: MusicPlayerOptions
): MusicPlayerController {
   const el = document.createElement("div");
   el.id = "music";
   el.className = "music";
   addCorners(el);

   const canvas = document.createElement("canvas");
   canvas.className = "music-viz";
   const ctx = canvas.getContext("2d");

   /* Vivid-spectrum toggle, pinned to the player's upper-right corner. Flips the
      EQ between the calm single-teal draw and a cool->teal->gold color spread. */
   const colorBtn = document.createElement("button");
   colorBtn.type = "button";
   colorBtn.className = "music-color-btn";
   colorBtn.setAttribute("aria-label", "Vivid spectrum");
   colorBtn.appendChild(icon("eq"));

   const head = document.createElement("div");
   head.className = "music-head";
   const titleEl = document.createElement("div");
   titleEl.className = "music-title";
   const subEl = document.createElement("div");
   subEl.className = "music-sub";
   head.append(titleEl, subEl);
   /* The album cover beside the title, only when there is one (no placeholder). */
   const coverEl = document.createElement("img");
   coverEl.className = "music-cover";
   coverEl.alt = ""; // the title beside it names the track
   coverEl.draggable = false; // a grab on it moves the player
   coverEl.hidden = true;
   /* Covers that failed aren't asked for again until another one has loaded. */
   const coverFailed = new Set<string>();
   coverEl.addEventListener("load", () => {
      coverEl.hidden = false;
      coverFailed.clear();
   });
   coverEl.addEventListener("error", () => {
      coverFailed.add(coverEl.getAttribute("src") ?? "");
      coverEl.hidden = true;
   });
   const showCover = (url: string | undefined): void => {
      if (!url || coverFailed.has(url)) {
         coverEl.hidden = true;
         coverEl.removeAttribute("src");
      } else if (coverEl.getAttribute("src") !== url) {
         coverEl.src = url; // the last cover stays until this one loads (or, if none, nothing shows)
      }
   };
   const now = document.createElement("div");
   now.className = "music-now";
   now.append(coverEl, head);

   const seek = document.createElement("div");
   seek.className = "music-seek";
   seek.setAttribute("role", "slider");
   seek.setAttribute("aria-label", "Seek");
   const seekFill = document.createElement("div");
   seekFill.className = "music-seek-fill";
   seek.appendChild(seekFill);

   const times = document.createElement("div");
   times.className = "music-times";
   const curEl = document.createElement("span");
   curEl.className = "music-cur";
   curEl.textContent = "0:00";
   const durEl = document.createElement("span");
   durEl.className = "music-dur";
   durEl.textContent = "0:00";
   times.append(curEl, durEl);

   const controls = document.createElement("div");
   controls.className = "music-controls";
   const mkBtn = (
      act: string,
      name: keyof typeof ICONS,
      label: string,
      cls = ""
   ): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `music-btn ${cls}`.trim();
      b.dataset.act = act;
      b.setAttribute("aria-label", label);
      b.appendChild(icon(name));
      return b;
   };
   const shuffleBtn = mkBtn("shuffle", "shuffle", "Shuffle", "music-mode");
   const prevBtn = mkBtn("prev", "prev", "Previous");
   const playBtn = mkBtn("playpause", "play", "Play", "music-play");
   const nextBtn = mkBtn("next", "next", "Next");
   const repeatBtn = mkBtn("repeat", "repeat", "Repeat", "music-mode");
   const repeatOne = document.createElement("span");
   repeatOne.className = "music-repeat-one";
   repeatOne.textContent = "1";
   repeatBtn.appendChild(repeatOne);
   controls.append(shuffleBtn, prevBtn, playBtn, nextBtn, repeatBtn);

   const volRow = document.createElement("div");
   volRow.className = "music-vol";
   const muteBtn = mkBtn("mute", "volume", "Mute", "music-mute");
   const vol = document.createElement("input");
   vol.type = "range";
   vol.className = "music-vol-slider";
   vol.min = "0";
   vol.max = "1";
   vol.step = "0.02";
   vol.value = String(opts.audio.getVolume());
   /* Playing but silent (volume at 0 or muted): say so, so silence explains itself. */
   const volHint = document.createElement("span");
   volHint.className = "music-vol-hint";
   volHint.textContent = "Muted"; // shown uppercase, for a volume of 0 or the mute button
   /* Opens the queue and library section below (remembered per browser). */
   const libBtn = mkBtn("library", "queue", "Queue and library", "music-mode music-lib-btn");
   volRow.append(muteBtn, vol, volHint, libBtn);

   let libCard: ListCard | null = null; // set once the section is in the card (below)
   const lib = mountMusicLibrary({
      control: opts.control,
      queueList: opts.queueList,
      search: opts.search,
      library: opts.library,
      onRender: () => libCard?.refresh()
   });
   /* The empty card's way in: opens the section on the Library tab. */
   const openLibBtn = document.createElement("button");
   openLibBtn.type = "button";
   openLibBtn.className = "music-open-lib";
   openLibBtn.textContent = "Open the Library";

   /* Order: title/artist first, then the spectrum meter below it, then transport.
      (The EQ reads as a response to the now-playing line rather than a header.) */
   el.append(now, canvas, seek, times, controls, volRow, lib.el, colorBtn);
   root.appendChild(el);
   /* The section's height drags like the other list panels (the same grip, with snapping). */
   libCard = makeListCard(el, lib.body, { storageKey: "dawn.hero.musicLibH" });
   const syncLib = (): void => {
      el.classList.toggle("music-lib-open", lib.isOpen());
      libBtn.classList.toggle("active", lib.isOpen());
      libBtn.setAttribute("aria-expanded", lib.isOpen() ? "true" : "false");
      libCard?.refresh();
   };
   libBtn.addEventListener("click", () => {
      lib.setOpen(!lib.isOpen());
      syncLib();
   });
   openLibBtn.addEventListener("click", () => {
      lib.openLibrary();
      syncLib();
   });
   syncLib();

   /* User visibility (Panels menu), persisted. `music-off` force-hides the player
      regardless of the track-presence fade. Defaults to shown. */
   const vis = makeVisibility(el, { storageKey: VISIBLE_KEY, offClass: "music-off" });

   /* Grab-and-move: the player is user-arrangeable, not glued to a corner. Drags
      start anywhere except the interactive controls; position is persisted. */
   const disposeMovable = makeMovable(el, {
      storageKey: "dawn.hero.musicPos",
      ignore: "button, input, .music-seek, .music-lib, .lcard-grip"
   });

   /* --- state ------------------------------------------------------------- */
   let state: MusicState | null = null;
   let posBase = 0; // last authoritative position (sec)
   let posAt = performance.now(); // when we learned it
   let dur = 0;
   let vizColor = PALETTE.accentGlow; // seed from the token; readAccent() then tracks the live var
   let errorTimer = 0;
   let notice: string | null = null; // a setError message, kept over state renders until its timer ends

   const readAccent = (): void => {
      const c = getComputedStyle(document.documentElement).getPropertyValue("--accent-glow").trim();
      if (c) vizColor = c;
   };
   readAccent();

   /* Vivid mode: a per-bar palette across the frequency axis. Precomputed once (a
      palette pivot is rare, and readAccent is likewise mount-only) so the frame
      loop just indexes an array. `null` => calm single-teal draw. */
   let colorful = localStorage.getItem(COLORFUL_KEY) === "1";
   let barColors: string[] | null = null;
   const buildBarColors = (): void => {
      if (!colorful) {
         barColors = null;
         return;
      }
      const cs = getComputedStyle(document.documentElement);
      const stop = (name: string): [number, number, number] | null =>
         parseHex(cs.getPropertyValue(name).trim());
      /* Bass cool-blue -> mids teal -> treble gold. Deliberately no alert red: it
         is reserved strictly for "needs you" (charter), never decoration. */
      const stops = [stop("--cool"), stop("--accent"), stop("--warn-glow")];
      barColors = [];
      for (let i = 0; i < VIZ_BARS; i++) {
         barColors.push(sampleStops(stops, VIZ_BARS > 1 ? i / (VIZ_BARS - 1) : 0));
      }
   };
   const reflectColorful = (): void => {
      colorBtn.classList.toggle("active", colorful);
      colorBtn.setAttribute("aria-pressed", String(colorful));
   };
   buildBarColors();
   reflectColorful();
   colorBtn.addEventListener("click", () => {
      colorful = !colorful;
      localStorage.setItem(COLORFUL_KEY, colorful ? "1" : "0");
      buildBarColors();
      reflectColorful();
   });

   const setPlayGlyph = (): void => {
      const playing = Boolean(state?.playing && !state.paused);
      playBtn.replaceChild(icon(playing ? "pause" : "play"), playBtn.firstChild as Node);
      playBtn.setAttribute("aria-label", playing ? "Pause" : "Play");
      syncSilent();
   };
   const syncSilent = (): void => {
      const silent = opts.audio.isMuted() || Number(vol.value) === 0;
      const playing = Boolean(state?.playing && !state.paused);
      el.classList.toggle("music-silent", silent && playing);
      muteBtn.classList.toggle("muted", silent);
   };

   const render = (): void => {
      /* Nothing queued: a compact card (title, volume, the queue button) so the library can still
         be opened to pick something. Before DAWN has said anything (no state), stay hidden. */
      const empty = !!state && !state.track;
      el.classList.toggle("music-empty", empty);
      if (!state || !state.track) {
         showCover(undefined);
         el.classList.toggle("on", empty);
         if (empty) {
            titleEl.textContent = "Nothing playing";
            subEl.replaceChildren(openLibBtn);
            dur = 0;
            durEl.textContent = fmtTime(0);
         }
         return;
      }
      el.classList.add("on");
      const t = state.track;
      showCover(t.cover?.large);
      const title = t.title || "Unknown";
      const sub = state.loading ? "Loading…" : [t.artist, t.album].filter(Boolean).join("  •  ");
      if (titleEl.textContent !== title) titleEl.textContent = title;
      /* DAWN follows an error with a music_state at once: the message stays until its timer ends. */
      const shown = notice ?? sub;
      if (subEl.textContent !== shown) subEl.textContent = shown;
      dur = state.durationSec;
      durEl.textContent = fmtTime(dur);
      setPlayGlyph();
      shuffleBtn.classList.toggle("active", state.shuffle);
      repeatBtn.classList.toggle("active", state.repeatMode > 0);
      repeatBtn.classList.toggle("one", state.repeatMode === 2);
   };

   /* --- MusicSink --------------------------------------------------------- */
   const setState = (s: MusicState): void => {
      state = s;
      posBase = s.positionSec;
      posAt = performance.now();
      render();
      lib.setState(s);
      keys.sync(s);
   };
   const setPosition = (positionSec: number, durationSec: number): void => {
      posBase = positionSec;
      posAt = performance.now();
      if (durationSec > 0) dur = durationSec;
      keys.position(positionSec, durationSec);
   };
   const setError = (message: string, tone: "error" | "info" = "error"): void => {
      notice = message;
      subEl.textContent = message;
      subEl.classList.toggle("error", tone === "error");
      subEl.classList.toggle("notice", tone === "info");
      window.clearTimeout(errorTimer);
      errorTimer = window.setTimeout(() => {
         notice = null;
         subEl.classList.remove("error", "notice");
         render();
      }, 4000);
   };

   /* --- transport --------------------------------------------------------- */
   /* Play, from the button or a media key. Three cases. Current DAWN starts a stopped-with-queue
      session on a bare `play` (signal-map §9.1f), but we still start it explicitly with
      play_index: that works on every server, whereas a bare `play` no-ops on older DAWN (streams
      audio only to the session that actively STARTS a track, so a dashboard that merely
      subscribed sees a dead play button). Bare `play` is used only to resume an actual pause. */
   const play = (): void => {
      /* A stopped player whose track isn't in the shared queue (queue_index -1): a bare play
         starts the queue's top. Never a play_index of -1. */
      if (state?.paused) opts.control("play");
      else if ((state?.queueIndex ?? 0) >= 0)
         opts.control("play_index", { index: state?.queueIndex ?? 0 });
      else opts.control("play");
   };
   const playing = (): boolean => Boolean(state?.playing && !state.paused);
   const seekToSec = (target: number): void => {
      posBase = target; // optimistic; music_position will confirm
      posAt = performance.now();
      opts.control("seek", { position_sec: target });
   };

   controls.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLElement>(".music-btn");
      if (!btn) return;
      switch (btn.dataset.act) {
         case "shuffle":
            opts.control("toggle_shuffle");
            break;
         case "prev":
            opts.control("previous");
            break;
         case "playpause":
            if (playing()) opts.control("pause");
            else play();
            break;
         case "next":
            opts.control("next");
            break;
         case "repeat":
            opts.control("cycle_repeat");
            break;
      }
   });

   const seekTo = (clientX: number): void => {
      if (!dur) return;
      const r = seek.getBoundingClientRect();
      const frac = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      seekFill.style.transform = `scaleX(${frac.toFixed(3)})`;
      seekToSec(frac * dur);
   };
   seek.addEventListener("pointerdown", (e) => seekTo(e.clientX));

   /* Volume: client-side gain immediately, debounced sync to DAWN's stored hint. */
   let volTimer = 0;
   vol.addEventListener("input", () => {
      const v = Number(vol.value);
      opts.audio.setVolume(v);
      syncSilent();
      window.clearTimeout(volTimer);
      volTimer = window.setTimeout(() => opts.control("volume", { level: v }), 150);
   });
   muteBtn.addEventListener("click", () => {
      const next = !opts.audio.isMuted();
      opts.audio.setMuted(next);
      muteBtn.replaceChild(icon(next ? "mute" : "volume"), muteBtn.firstChild as Node);
      syncSilent();
   });
   /* After a mouse or touch adjustment, give up keyboard focus, so a later keypress (an arrow,
      Page Down, Home) can't quietly turn the music down. Tab still reaches the slider. */
   const blurVol = (): void => {
      if (document.activeElement === vol) vol.blur();
   };
   /* On the window, once: a drag released off the slider still ends here. */
   vol.addEventListener("pointerdown", () => {
      window.addEventListener("pointerup", blurVol, { once: true });
      window.addEventListener("pointercancel", blurVol, { once: true });
   });
   syncSilent();

   /* --- per-frame: spectrum + progress ------------------------------------ */
   let lastCur = -1;
   const frame = (): void => {
      if (!vis.isVisible() || !el.classList.contains("on")) return;

      /* Progress: interpolate from the last authoritative position while playing (not while
         DAWN is still fetching the track: nothing is playing yet). */
      const playing = Boolean(state?.playing && !state.paused && !state.loading);
      let cur = posBase;
      if (playing) cur = posBase + (performance.now() - posAt) / 1000;
      if (dur > 0) cur = Math.min(cur, dur);
      seekFill.style.transform = `scaleX(${(dur > 0 ? cur / dur : 0).toFixed(4)})`;
      const curWhole = Math.floor(cur);
      if (curWhole !== lastCur) {
         lastCur = curWhole;
         curEl.textContent = fmtTime(cur);
      }

      /* Spectrum meter. */
      if (ctx) drawSpectrum(ctx, canvas, opts.audio.getSpectrum(), vizColor, barColors);
   };

   /* The keyboard's media keys, a headset's buttons and the system's media controls (media-keys.ts):
      each press does what the player's own button would. */
   const keys = mountMediaKeys({
      play: () => {
         if (!playing()) play();
      },
      pause: () => {
         if (playing()) opts.control("pause");
      },
      next: () => opts.control("next"),
      previous: () => opts.control("previous"),
      stop: () => opts.control("stop"),
      seekTo: seekToSec
   });

   const controller: MusicPlayerController = {
      setState,
      setPosition,
      setError,
      /* The stream closed with the link: the system's media controls let go (media-keys.ts) until
         the reconnect's music_state, which setState passes on. */
      linkDown: () => keys.sync(null),
      setQueue: (q) => lib.setQueue(q),
      setSearchResults: (query, tracks) => lib.setSearchResults(query, tracks),
      setLibrary: (page) => lib.setLibrary(page),
      setLibraryError: (code, message) => lib.setError(code, message),
      frame,
      isVisible: vis.isVisible,
      setVisible: vis.setVisible,
      destroy: () => {
         window.clearTimeout(volTimer);
         window.clearTimeout(errorTimer);
         keys.dispose();
         disposeMovable();
         libCard?.destroy();
         lib.destroy();
         el.remove();
      }
   };
   return controller;
}

/* Log-scaled bar meter from the analyser's byte-frequency data. Renders quiet bars
   (an at-rest baseline) when there is no signal yet, so it never looks broken. */
function drawSpectrum(
   ctx: CanvasRenderingContext2D,
   canvas: HTMLCanvasElement,
   data: Uint8Array<ArrayBuffer> | null,
   color: string,
   barColors: string[] | null
): void {
   const dpr = window.devicePixelRatio || 1;
   const w = canvas.clientWidth;
   const h = canvas.clientHeight;
   if (w === 0 || h === 0) return;
   if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
   }
   ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
   ctx.clearRect(0, 0, w, h);

   const bins = data?.length ?? 0;
   const gap = 2;
   const bw = (w - gap * (VIZ_BARS - 1)) / VIZ_BARS;
   /* Calm mode: one fill for the whole meter. Vivid mode: per-bar color set below. */
   if (!barColors) ctx.fillStyle = color;
   for (let i = 0; i < VIZ_BARS; i++) {
      let v = 0;
      if (data && bins > 0) {
         /* Log-spaced bin range for this bar over the lower ~half of the spectrum,
            where music energy lives. */
         const lo = Math.floor(Math.pow(bins * 0.5, i / VIZ_BARS));
         const hi = Math.max(lo + 1, Math.floor(Math.pow(bins * 0.5, (i + 1) / VIZ_BARS)));
         let peak = 0;
         for (let b = lo; b < hi && b < bins; b++) peak = Math.max(peak, data[b]);
         v = peak / 255;
      }
      if (barColors) ctx.fillStyle = barColors[i];
      const bh = Math.max(1.5, v * h);
      ctx.globalAlpha = 0.35 + v * 0.65;
      ctx.fillRect(i * (bw + gap), h - bh, bw, bh);
   }
   ctx.globalAlpha = 1;
}
