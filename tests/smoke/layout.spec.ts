/* A first screen: the panels the user hasn't placed each find their own spot (src/render/flow.ts),
   and one the user drags stays where it was put while the others make way. */

import { SCENARIOS } from "../fake-dawn/scenarios.ts";
import { expect, expectSignedInShell, test } from "./fixture.ts";
import type { Page } from "@playwright/test";

test.use({ launchOptions: { args: ["--disable-webgl"] }, viewport: { width: 1280, height: 720 } });

const PANELS = [".calendar", ".watches", ".work", ".ha", ".library", ".music"];

const boxes = (page: Page) =>
   page.evaluate(
      (sels) =>
         sels.map((s) => {
            const r = document.querySelector(s)!.getBoundingClientRect();
            return { s, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
         }),
      PANELS
   );
type Box = Awaited<ReturnType<typeof boxes>>[number];
const overlaps = (a: Box, b: Box): boolean =>
   a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const overlapping = (bs: Box[]): string[] =>
   bs.flatMap((a, i) =>
      bs
         .slice(i + 1)
         .filter((b) => overlaps(a, b))
         .map((b) => `${a.s}/${b.s}`)
   );

test("the panels on a first screen don't sit on each other, and a dragged one stays put", async ({
   page,
   dawn
}) => {
   await dawn.boot(SCENARIOS.signedIn);
   await expectSignedInShell(page, false);
   await expect.poll(async () => overlapping(await boxes(page))).toEqual([]);

   /* Drag Watches out to the middle-ish: it stays there, and the next panel moves up into its old
      spot. */
   const was = (await boxes(page)).find((b) => b.s === ".watches")!;
   const head = (await page.locator(".watches-head").boundingBox())!;
   await page.mouse.move(head.x + 20, head.y + head.height / 2);
   await page.mouse.down();
   await page.mouse.move(head.x + 420, head.y + 260, { steps: 12 });
   await page.mouse.up();
   await page.waitForTimeout(500);
   const after = await boxes(page);
   const watches = (await page.locator(".watches").boundingBox())!;
   expect(watches.x).toBeGreaterThan(300); // where it was put
   expect(after.some((b) => b.s !== ".watches" && b.left === was.left && b.top === was.top)).toBe(
      true
   ); // made way
   expect(overlapping(after)).toEqual([]);
   await page.reload();
   await expectSignedInShell(page, false);
   await expect
      .poll(async () => Math.round((await page.locator(".watches").boundingBox())!.x))
      .toBe(Math.round(watches.x)); // its spot is kept
});
