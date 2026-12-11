// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MusicState } from "../ingest/ingest.ts";
import { mountMediaKeys, type MediaKeyActions } from "./media-keys.ts";

/* A stand-in for the browser's media session: the handlers set, the metadata, the state. */
const handlers = new Map<string, MediaSessionActionHandler | null>();
const session = {
   metadata: null as unknown,
   playbackState: "none",
   setActionHandler: (a: string, h: MediaSessionActionHandler | null) => void handlers.set(a, h),
   setPositionState: vi.fn()
};
const play = vi.fn(() => Promise.resolve());
const pause = vi.fn();

beforeEach(() => {
   handlers.clear();
   session.metadata = null;
   session.playbackState = "none";
   vi.stubGlobal("navigator", { ...navigator, mediaSession: session });
   vi.stubGlobal(
      "MediaMetadata",
      class {
         constructor(readonly init: object) {}
      }
   );
   vi.stubGlobal("URL", { ...URL, createObjectURL: () => "blob:x", revokeObjectURL: vi.fn() });
   vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
   vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(pause);
   vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
   play.mockClear();
   pause.mockClear();
});
afterEach(() => {
   vi.unstubAllGlobals();
   vi.restoreAllMocks();
   document.body.replaceChildren();
});

const actions = (): { [K in keyof MediaKeyActions]: ReturnType<typeof vi.fn> } => ({
   play: vi.fn(),
   pause: vi.fn(),
   next: vi.fn(),
   previous: vi.fn(),
   stop: vi.fn(),
   seekTo: vi.fn()
});
const state = (o: Partial<MusicState>): MusicState => ({
   playing: true,
   paused: false,
   track: { path: "a.flac", title: "Song", artist: "Band", album: "Record", durationSec: 200 },
   positionSec: 30,
   durationSec: 200,
   queueLength: 3,
   queueRev: 1,
   queueIndex: 0,
   shuffle: false,
   repeatMode: 0,
   volume: 100,
   quality: "standard",
   bitrate: 128000,
   sourceFormat: "flac",
   sourceRate: 44100,
   loading: false,
   ...o
});

describe("media keys", () => {
   it("turn each key into the player's own action", () => {
      const a = actions();
      mountMediaKeys(a as unknown as MediaKeyActions);
      for (const [key, act] of [
         ["play", a.play],
         ["pause", a.pause],
         ["nexttrack", a.next],
         ["previoustrack", a.previous],
         ["stop", a.stop]
      ] as const) {
         handlers.get(key)!({ action: key });
         expect(act).toHaveBeenCalledOnce();
      }
   });

   it("hold the system's media slot while the music plays, with what's playing", () => {
      const k = mountMediaKeys(actions() as unknown as MediaKeyActions);
      k.sync(state({}));
      expect(session.playbackState).toBe("playing");
      expect(play).toHaveBeenCalled();
      expect((session.metadata as { init: object }).init).toMatchObject({
         title: "Song",
         artist: "Band",
         album: "Record"
      });
      expect(session.setPositionState).toHaveBeenLastCalledWith({
         duration: 200,
         position: 30,
         playbackRate: 1
      });
      const shown = session.metadata;
      k.sync(state({ positionSec: 31 }));
      expect(session.metadata).toBe(shown); // the same track: not drawn again
      k.sync(state({ paused: true }));
      expect(session.playbackState).toBe("paused");
      expect(pause).toHaveBeenCalled();
   });

   it("give the slot back when the music stops, and never play the element while stopped", () => {
      const k = mountMediaKeys(actions() as unknown as MediaKeyActions);
      k.sync(state({ playing: false, paused: false }));
      expect(session.playbackState).toBe("none");
      expect(session.metadata).toBeNull();
      document.dispatchEvent(new Event("pointerdown")); // a click elsewhere in the page
      expect(play).not.toHaveBeenCalled();
   });

   it("seek only once a track's length is known; dispose undoes everything", () => {
      const a = actions();
      const k = mountMediaKeys(a as unknown as MediaKeyActions);
      handlers.get("seekto")!({ action: "seekto", seekTime: 50 });
      expect(a.seekTo).not.toHaveBeenCalled();
      k.sync(state({}));
      handlers.get("seekto")!({ action: "seekto", seekTime: 50 });
      expect(a.seekTo).toHaveBeenCalledWith(50);
      k.dispose();
      expect([...handlers.values()].every((h) => h === null)).toBe(true);
      expect(document.querySelector("audio")).toBeNull();
   });
});
