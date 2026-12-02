import { describe, expect, it } from "vitest";
import { coverUrl, toLibraryPage, toMusicState, toMusicTrack } from "./music-wire.ts";

/* Album covers (DAWN #178): a track's or album's `art` names the cover by its bytes' hash. */

const ART = "0b3f9c2e7d1a4f6b8c5e2d9a7f1b3c4e.jpg";
const tag = (path: string): string => `${path}?app=aurora`;
const cover = (art: unknown): string | undefined => coverUrl(art, tag);

describe("album covers on the music wire", () => {
   it("turns a cover's name into its tagged URL", () => {
      expect(cover(ART)).toBe(`/api/music/art/${ART}?app=aurora`);
   });

   it("puts nothing that isn't a cover's name in a URL", () => {
      for (const bad of [
         "../../api/auth/logout",
         `${ART.toUpperCase()}`,
         "0b3f9c2e7d1a4f6b8c5e2d9a7f1b3c4e.svg",
         "0b3f9c2e7d1a4f6b8c5e2d9a7f1b3c4.jpg",
         `${ART}?x=1`,
         "",
         42,
         null
      ])
         expect(cover(bad), String(bad)).toBeUndefined();
   });

   it("gives a track, the playing track and an album their cover, and none when absent", () => {
      expect(toMusicTrack({ path: "/a", art: ART }, cover).cover).toBe(cover(ART));
      expect(toMusicTrack({ path: "/a" }, cover)).not.toHaveProperty("cover");
      expect(toMusicState({ track: { path: "/a", art: ART } }, cover).track?.cover).toBe(
         cover(ART)
      );
      const page = toLibraryPage(
         { browse_type: "albums", albums: [{ name: "A", art: ART }, { name: "B" }] },
         cover
      );
      expect(page?.kind === "albums" && page.albums.map((a) => a.cover)).toEqual([
         cover(ART),
         undefined
      ]);
   });
});
