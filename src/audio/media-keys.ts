/* Media keys for the music player, as in DAWN's own page (www/js/audio/media-session.js): the
   keyboard's Play/Pause/Next/Previous keys, a headset's buttons, and the system's media controls
   (the lock screen, Control Centre, a notification) act on DAWN's music, and show what's playing.

   A browser gives those only to a page playing an <audio> or <video> element, and the music here
   plays through Web Audio. So a hidden, silent, looping <audio> plays while the music does and
   pauses with it, which holds the tab's place as the system's media player; the music is really
   playing in this tab, so the tab's sound indicator tells the truth. The element plays only while
   the music does, so a stopped player never takes the keys from another tab. A browser lets it
   play only once the page has had a user gesture; if the music started before one (by voice, or in
   another tab), the next press or key in the page starts it. Each key the user presses becomes the
   same music_control the player's buttons send. */

import type { MusicState } from "../ingest/ingest.ts";

export interface MediaKeyActions {
   play(): void;
   pause(): void;
   next(): void;
   previous(): void;
   stop(): void;
   /* Only offered while the track's length is known. */
   seekTo(sec: number): void;
}

const ACTIONS: MediaSessionAction[] = [
   "play",
   "pause",
   "previoustrack",
   "nexttrack",
   "stop",
   "seekto"
];

/* One second of 8 kHz unsigned 8-bit silence as a WAV: long enough that a browser counts the
   element as playing (a very short loop has been seen to flicker that). */
function silentWav(): Blob {
   const n = 8000;
   const buf = new ArrayBuffer(44 + n);
   const v = new DataView(buf);
   const ascii = (at: number, s: string): void => {
      for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
   };
   ascii(0, "RIFF");
   v.setUint32(4, 36 + n, true);
   ascii(8, "WAVE");
   ascii(12, "fmt ");
   v.setUint32(16, 16, true);
   v.setUint16(20, 1, true); // PCM
   v.setUint16(22, 1, true); // mono
   v.setUint32(24, 8000, true);
   v.setUint32(28, 8000, true);
   v.setUint16(32, 1, true);
   v.setUint16(34, 8, true);
   ascii(36, "data");
   v.setUint32(40, n, true);
   for (let i = 0; i < n; i++) v.setUint8(44 + i, 0x80); // unsigned 8-bit: 0x80 is silence
   return new Blob([buf], { type: "audio/wav" });
}

export interface MediaKeys {
   /* DAWN's music state, as the player shows it. */
   sync(state: MusicState | null): void;
   /* A new position (seconds, as heard), for the system's scrubber. */
   position(sec: number, durationSec: number): void;
   dispose(): void;
}

export function mountMediaKeys(actions: MediaKeyActions): MediaKeys {
   const session = typeof navigator !== "undefined" ? navigator.mediaSession : undefined;
   if (!session || typeof MediaMetadata === "undefined")
      return { sync: () => {}, position: () => {}, dispose: () => {} };

   const url = URL.createObjectURL(silentWav());
   const audio = document.createElement("audio");
   audio.src = url;
   audio.loop = true;
   audio.preload = "auto";
   /* Not 0: some browsers don't count a silent-by-volume element as playing. The audio is silence
      anyway. */
   audio.volume = 0.0001;
   audio.setAttribute("aria-hidden", "true");
   audio.hidden = true;
   document.body.appendChild(audio);

   let playing = false; // the music is playing, as last synced
   /* A gesture lets the element play: if the music plays and the element was refused, now. */
   const prime = (): void => {
      if (playing && audio.paused) void audio.play().catch(() => {});
   };
   const opts = { capture: true };
   document.addEventListener("pointerdown", prime, opts);
   document.addEventListener("keydown", prime, opts);

   let duration = 0;
   const handlers: Record<string, MediaSessionActionHandler> = {
      play: () => actions.play(),
      pause: () => actions.pause(),
      previoustrack: () => actions.previous(),
      nexttrack: () => actions.next(),
      stop: () => actions.stop(),
      seekto: (d) => {
         if (typeof d.seekTime === "number" && duration > 0) actions.seekTo(d.seekTime);
      }
   };
   for (const a of ACTIONS) {
      try {
         session.setActionHandler(a, handlers[a]);
      } catch {
         /* a browser without this action: the others still work */
      }
   }

   let shown = ""; // the metadata last shown, so position updates don't repaint the system's view
   const position = (sec: number, durationSec: number): void => {
      if (durationSec > 0) duration = durationSec;
      if (!(duration > 0) || !Number.isFinite(duration)) return;
      try {
         session.setPositionState({
            duration,
            position: Math.min(Math.max(0, sec), duration),
            playbackRate: 1
         });
      } catch {
         /* a browser that refuses a value: the scrubber just doesn't move */
      }
   };
   const release = (): void => {
      session.metadata = null;
      session.playbackState = "none";
      shown = "";
      playing = false;
      audio.pause();
   };

   return {
      sync: (s) => {
         /* Stopped (not playing, not paused) or no track: give the system's media slot back. */
         if (!s?.track || (!s.playing && !s.paused)) return release();
         const t = s.track;
         const art = t.cover?.large;
         const key = JSON.stringify([t.title, t.artist, t.album, art]);
         if (key !== shown) {
            shown = key;
            session.metadata = new MediaMetadata({
               title: t.title || "Unknown track",
               artist: t.artist || "Unknown artist",
               album: t.album,
               artwork: art ? [{ src: art, sizes: "128x128" }] : []
            });
         }
         duration = s.durationSec > 0 ? s.durationSec : t.durationSec;
         playing = s.playing && !s.paused;
         session.playbackState = playing ? "playing" : "paused";
         if (playing)
            void audio.play().catch(() => {}); // refused before any gesture: prime() retries
         else audio.pause();
         position(s.positionSec, duration);
      },
      position,
      dispose: () => {
         document.removeEventListener("pointerdown", prime, opts);
         document.removeEventListener("keydown", prime, opts);
         for (const a of ACTIONS) {
            try {
               session.setActionHandler(a, null);
            } catch {
               /* not registered */
            }
         }
         release();
         audio.removeAttribute("src");
         audio.load();
         audio.remove();
         URL.revokeObjectURL(url);
      }
   };
}
