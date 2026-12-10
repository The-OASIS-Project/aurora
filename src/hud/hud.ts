/*
 * HUD chrome: the fixed "movie OS" framing that sits around the living dashboard
 * and makes it read as a high-tech instrument rather than a few floating labels.
 * This is deliberately STATIC scaffolding, not state-driven elements, so it lives
 * outside the render seam: screen-corner brackets, a live clock + wordmark, a
 * telemetry column, and a rotating reticle framing the reactor.
 *
 * Everything here is low-luminance on purpose (brief S3.4): richness through fine
 * precise detail, not brightness. The reticle ticks and frame are hairlines.
 *
 * Runtime clock/telemetry use new Date()/timers, which is fine in the browser.
 */

import { safeTimeZone } from "../util/tz.ts";
import { formatClockTime, formatClockDate } from "../util/clock-format.ts";
import { isKeepOut, keepOutsChanged, makeMovable, registerKeepOut } from "../render/movable.ts";
import { makeVisibility } from "../render/visibility.ts";
import type { ScheduleEvent } from "../ingest/ingest.ts";
import { clockLine, countdown } from "../calendar/schedule-model.ts";

const SVGNS = "http://www.w3.org/2000/svg";
const HUD_CACHE_KEY = "dawn.hero.hud"; // last telemetry values, to survive a refresh
const CLOCK_POS_KEY = "dawn.hero.clockPos";
const CLOCK_SHOWN_KEY = "dawn.hero.clockShown";
const STATUS_POS_KEY = "dawn.hero.statusPos";
const STATUS_SHOWN_KEY = "dawn.hero.statusShown";

/* A show/hide handle the Panels menu can toggle (a subset of Visibility). */
export interface HudPanel {
   isVisible(): boolean;
   setVisible(on: boolean): void;
}

export interface HudController {
   /* Ingest pushes telemetry values (keyed by the row's data-tel attribute). */
   updateTelemetry(values: Record<string, string>): void;
   /* Render the clock in a specific IANA timezone (the user's, from DAWN) instead
      of the browser box's local time. Invalid/empty falls back to browser-local. */
   setTimezone(tz: string): void;
   /* The clock and the telemetry readout are movable, toggleable panels (grab to move,
      persisted position; hide via the Panels menu). Only the frame corners + reticle stay
      fixed HUD chrome now. */
   clock: HudPanel;
   status: HudPanel;
   /* The schedule's line under the clock: a running timer counting down, how many were missed,
      or what's next; a click opens the calendar panel's Schedule tab. */
   setSchedule(source: { events: () => ScheduleEvent[]; open: () => void }): void;
   destroy(): void;
}

export function mountHud(root: HTMLElement): HudController {
   buildReticle(root);
   /* Timezone the clock renders in: the DAWN user's, once known; browser-local
      until then (the machine running Chrome may be UTC). */
   let tz: string | undefined;
   let schedule: { events: () => ScheduleEvent[]; open: () => void } | null = null;
   const line = buildScheduleLine(root, () => schedule?.open());
   const stopClock = startClock(
      root,
      () => tz,
      () =>
         line?.(schedule ? clockLine(schedule.events(), Math.floor(Date.now() / 1000), tz) : null)
   );

   const rows = root.querySelectorAll<HTMLElement>("#hud-status .tel-val");
   const applyRows = (values: Record<string, string>): void => {
      rows.forEach((el) => {
         const key = el.dataset.tel;
         if (key && values[key] !== undefined) el.textContent = values[key];
      });
      /* The cache state's one problem value (a warm call that missed) is flagged, not just named. */
      if (values.cachestate_flag !== undefined) {
         root
            .querySelector(".tel-cachestate")
            ?.classList.toggle("tel-flag", values.cachestate_flag === "1");
      }
   };

   /* Cache the last values so a refresh shows them immediately instead of "--"
      until fresh data arrives. Uptime is excluded - it is live and re-syncs within
      a second, and caching it would thrash storage every tick. */
   let cache: Record<string, string> = {};
   try {
      cache = JSON.parse(localStorage.getItem(HUD_CACHE_KEY) ?? "{}") as Record<string, string>;
   } catch {
      cache = {};
   }
   applyRows(cache);

   const updateTelemetry = (values: Record<string, string>): void => {
      applyRows(values);
      let dirty = false;
      for (const [k, v] of Object.entries(values)) {
         if (k === "up") continue;
         if (cache[k] !== v) {
            cache[k] = v;
            dirty = true;
         }
      }
      if (dirty) localStorage.setItem(HUD_CACHE_KEY, JSON.stringify(cache));
   };

   const setTimezone = (zone: string): void => {
      tz = safeTimeZone(zone);
   };

   /* Make the clock + telemetry readout grab-to-move (persisted) and toggleable. They keep
      their CSS corner until first dragged (makeMovable only restores a stored position), so
      the default layout is unchanged. */
   const noop = (): void => {};
   const clockEl = root.querySelector<HTMLElement>("#hud-clock");
   const statusEl = root.querySelector<HTMLElement>("#hud-status");
   /* raise:false - they live inside #hud's own stacking context, so click-to-front couldn't lift
      them over a panel anyway. */
   const disposeClockMove = clockEl
      ? makeMovable(clockEl, {
           storageKey: CLOCK_POS_KEY,
           raise: false,
           onSnap: () => keepOutsChanged(), // off its default spot it keeps nothing out
           lockSlot: (btn) => (clockEl.querySelector(".clk-mark") ?? clockEl).append(btn) // after "D.A.W.N."
        })
      : noop;
   const disposeStatusMove = statusEl
      ? makeMovable(statusEl, {
           storageKey: STATUS_POS_KEY,
           raise: false,
           lockSlot: (btn) => statusEl.append(btn) // below the readout rows, right-aligned
        })
      : noop;
   /* At its default corner the clock, with its schedule line, sits beneath the panels docked
      under it: they keep out from under it. Once dragged it is an ordinary movable view. */
   const unregisterClockKeepOut = clockEl
      ? registerKeepOut(
           clockEl,
           () => clockEl.style.left === "",
           /* Panels, not notices (a notice passes over the clock for a while, and pushing it down
              would only land it on something else), nor other keep-outs (the conversation picker
              keeps the clock out of the top band in a narrow window; keeping each other out, the
              two would push each other down without end). */
           (view) => !view.classList.contains("notice-card") && !isKeepOut(view)
        )
      : noop;
   const clockVis = clockEl
      ? makeVisibility(clockEl, { storageKey: CLOCK_SHOWN_KEY, offClass: "hud-clock-off" })
      : null;
   const statusVis = statusEl
      ? makeVisibility(statusEl, { storageKey: STATUS_SHOWN_KEY, offClass: "hud-status-off" })
      : null;
   const panel = (vis: ReturnType<typeof makeVisibility> | null): HudPanel => ({
      isVisible: () => vis?.isVisible() ?? true,
      setVisible: (on: boolean) => vis?.setVisible(on)
   });

   return {
      updateTelemetry,
      setTimezone,
      clock: panel(clockVis),
      status: panel(statusVis),
      setSchedule: (source) => {
         schedule = source;
      },
      destroy: () => {
         stopClock();
         unregisterClockKeepOut();
         disposeClockMove();
         disposeStatusMove();
      }
   };
}

/* A degree reticle framing the reactor: an outer tick ring that slowly rotates,
   plus four static corner brackets. Built in code so the ticks are exact. */
function buildReticle(root: HTMLElement): void {
   const holder = root.querySelector<HTMLElement>("#reticle");
   if (!holder) return;

   const svg = document.createElementNS(SVGNS, "svg");
   svg.setAttribute("viewBox", "0 0 400 400");
   svg.setAttribute("class", "reticle-svg");

   const cx = 200;
   const cy = 200;

   /* Rotating tick ring. */
   const ring = document.createElementNS(SVGNS, "g");
   ring.setAttribute("class", "reticle-ring");

   const base = document.createElementNS(SVGNS, "circle");
   base.setAttribute("cx", `${cx}`);
   base.setAttribute("cy", `${cy}`);
   base.setAttribute("r", "178");
   base.setAttribute("class", "reticle-circle");
   ring.appendChild(base);

   for (let deg = 0; deg < 360; deg += 5) {
      const long = deg % 30 === 0;
      const r1 = long ? 166 : 172;
      const rad = (deg * Math.PI) / 180;
      const line = document.createElementNS(SVGNS, "line");
      line.setAttribute("x1", `${cx + Math.cos(rad) * r1}`);
      line.setAttribute("y1", `${cy + Math.sin(rad) * r1}`);
      line.setAttribute("x2", `${cx + Math.cos(rad) * 178}`);
      line.setAttribute("y2", `${cy + Math.sin(rad) * 178}`);
      line.setAttribute("class", long ? "reticle-tick long" : "reticle-tick");
      ring.appendChild(line);
   }
   svg.appendChild(ring);
   holder.appendChild(svg);
}

/* The line under the clock (a button: a click opens the Schedule tab; the clock still drags from
   it, as makeMovable starts a drag only after the pointer moves). Returns its draw. */
function buildScheduleLine(
   root: HTMLElement,
   open: () => void
): ((l: ReturnType<typeof clockLine>) => void) | null {
   const clock = root.querySelector<HTMLElement>("#hud-clock");
   if (!clock) return null;
   const btn = document.createElement("button");
   btn.type = "button";
   btn.className = "clk-sched empty";
   const timer = document.createElement("span");
   timer.className = "clk-sched-timer";
   const left = document.createElement("span");
   left.className = "clk-sched-left";
   const name = document.createElement("span");
   name.className = "clk-sched-name";
   /* Text from the start, so the row has its height before any timer has run. */
   setDigits(left, "00:00");
   name.textContent = "\u00a0";
   timer.append(left, name);
   const bar = document.createElement("span");
   bar.className = "clk-sched-bar";
   const fill = document.createElement("span");
   bar.appendChild(fill);
   const meta = document.createElement("span");
   meta.className = "clk-sched-meta";
   const missed = document.createElement("span");
   missed.className = "clk-sched-missed";
   const next = document.createElement("span");
   meta.append(missed, next);
   btn.append(timer, bar, meta);
   /* A drag of the clock that starts on the line ends in a click there: not a request to open. */
   let downAt: [number, number] | null = null;
   btn.addEventListener("pointerdown", (e) => (downAt = [e.clientX, e.clientY]));
   btn.addEventListener("click", (e) => {
      const moved = downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) >= 4;
      downAt = null;
      if (e.detail === 0 || !moved) open(); // Enter or Space: always
   });
   clock.appendChild(btn);
   return (l) => {
      /* Its space is kept either way (the clock keeps panels out from under it, and they shouldn't
         move whenever a timer starts); with nothing to say it's invisible and out of reach. */
      btn.classList.toggle("empty", l === null);
      if (!l) return;
      /* Not shown, but still taking its room: the line is the same height either way. */
      timer.classList.toggle("off", !l.timer);
      bar.classList.toggle("off", !l.timer);
      if (l.timer) {
         setDigits(left, countdown(l.timer.left, true));
         name.textContent = l.timer.name || "Timer";
         fill.style.width = `${Math.round(l.timer.fraction * 100)}%`;
      }
      missed.hidden = l.missed === 0;
      missed.textContent = l.missed ? `${l.missed} missed` : "";
      next.hidden = !l.next;
      next.textContent = l.next ? `Next: ${l.next.name || "(untitled)"} at ${l.next.at}` : "";
      const said = [
         l.timer ? `${name.textContent} timer, ${countdown(l.timer.left)} left` : "",
         l.missed ? `${l.missed} missed` : "",
         next.textContent
      ].filter(Boolean);
      btn.setAttribute("aria-label", `Open the schedule. ${said.join(". ")}`);
   };
}

function startClock(
   root: HTMLElement,
   getTz: () => string | undefined,
   onTick: () => void
): () => void {
   const timeEl = root.querySelector<HTMLElement>(".clk-time");
   const dateEl = root.querySelector<HTMLElement>(".clk-date");

   const tick = (): void => {
      const now = new Date();
      const tz = getTz();
      if (timeEl) timeEl.textContent = formatClockTime(now, tz);
      if (dateEl) dateEl.textContent = formatClockDate(now, tz);
      onTick();
   };
   tick();
   const id = window.setInterval(tick, 1000);
   return () => window.clearInterval(id);
}

/* The clock face has no fixed-width digits (a 1 is half a 0), so each digit gets a cell as wide as
   the widest: the countdown, and the name beside it, hold still as it ticks. */
function setDigits(el: HTMLElement, text: string): void {
   if (el.dataset.text === text) return;
   el.dataset.text = text;
   el.replaceChildren(
      ...[...text].map((c) => {
         const s = document.createElement("span");
         s.textContent = c;
         if (c >= "0" && c <= "9") s.className = "clk-digit";
         return s;
      })
   );
}
