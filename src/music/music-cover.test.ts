// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { mountMusicPlayer } from "./music-player.ts";
import type { MusicState } from "../ingest/ingest.ts";

/* The now-playing cover: shown once it loads, none without one, and a cover that failed isn't
   asked for again until another is shown. */

afterEach(() => document.body.replaceChildren());

const state = (cover?: string): MusicState => ({
   playing: true,
   paused: false,
   track: {
      path: "/m/1.flac",
      title: "Song",
      artist: "Artist",
      album: "Album",
      durationSec: 200,
      ...(cover ? { cover: { small: `${cover}?size=64`, large: cover } } : {})
   },
   positionSec: 0,
   durationSec: 200,
   queueLength: 1,
   queueRev: 0,
   queueIndex: 0,
   shuffle: false,
   repeatMode: 0,
   volume: 1,
   quality: "",
   bitrate: 0,
   sourceFormat: "",
   sourceRate: 0,
   loading: false
});

it("shows the now-playing cover once it loads, and retries a failed one only after another loads", () => {
   class NoopObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
   }
   Object.assign(globalThis, { ResizeObserver: NoopObserver, IntersectionObserver: NoopObserver });
   vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
   const audio = new Proxy({}, { get: () => () => undefined });
   const player = mountMusicPlayer(document.body, {
      audio: audio as never,
      control: () => {},
      queueList: () => {},
      search: () => {},
      library: () => {}
   });
   const img = document.querySelector<HTMLImageElement>(".music-cover")!;
   player.setState(state("/a.jpg"));
   expect(img.getAttribute("src")).toBe("/a.jpg");
   expect(img.hidden).toBe(true); // until it loads
   img.dispatchEvent(new Event("load"));
   expect(img.hidden).toBe(false);
   player.setState(state("/c.jpg")); // the next album's: the last one stays until it loads
   expect(img.hidden).toBe(false);
   expect(img.getAttribute("src")).toBe("/c.jpg");
   player.setState(state()); // a track without one
   expect(img.hidden).toBe(true);
   expect(img.hasAttribute("src")).toBe(false);
   player.setState(state("/b.jpg"));
   img.dispatchEvent(new Event("error"));
   expect(img.hidden).toBe(true);
   player.setState(state("/b.jpg")); // the same failed cover: not asked for again
   expect(img.hasAttribute("src")).toBe(false);
   player.setState(state()); // no cover, then another still loading: neither unlocks it
   player.setState(state("/a.jpg"));
   player.setState(state("/b.jpg"));
   expect(img.hasAttribute("src")).toBe(false); // still not asked for
   player.setState(state("/c.jpg"));
   img.dispatchEvent(new Event("error")); // a second failure keeps the first one's
   player.setState(state("/b.jpg"));
   expect(img.hasAttribute("src")).toBe(false);
   player.setState(state("/c.jpg"));
   expect(img.hasAttribute("src")).toBe(false);
   player.setState(state("/a.jpg"));
   img.dispatchEvent(new Event("load")); // another has loaded: now it's tried again
   player.setState(state("/b.jpg"));
   expect(img.getAttribute("src")).toBe("/b.jpg");
   player.destroy?.();
});
