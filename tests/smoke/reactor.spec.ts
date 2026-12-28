/* The reactor (src/anchor/): the memory core draws with WebGL2 on a signed-in screen, the user's
   memory graph on a DAWN that sends one and its frame alone otherwise, and survives losing its GPU
   context. These keep WebGL on; the rest of the smoke test runs without it (smoke.spec.ts). */

import { CONVERSATION_ID, SCENARIOS } from "../fake-dawn/scenarios.ts";
import { expect, expectSignedInShell, reactorIsLive, test } from "./fixture.ts";
import type { Page } from "@playwright/test";

/* The time a test that draws the reactor for a while may take. CI renders WebGL in software, and a
   busy runner has taken these from under 40 seconds to over 90; they're slow there, not stuck. */
const SLOW_WEBGL = 180_000;

test("signed in: resumes the session and the open conversation", async ({ page, dawn }) => {
   const fake = await dawn.boot(SCENARIOS.signedIn);
   await expectSignedInShell(page);
   expect(fake.requests[0]).toBe("init");
   expect(fake.requests).toContain("load_conversation");
});

test("the memory core draws the graph DAWN sends", async ({ page, dawn }) => {
   test.setTimeout(SLOW_WEBGL); // two settles
   const fake = await dawn.boot(SCENARIOS.memoryCore);
   await expectSignedInShell(page);
   expect(fake.requests).toContain("get_memory_graph");
   /* The graph's nodes and links are drawn: the core is brighter with them than with an empty
      memory, on the same page (the nucleus, rings and field are the same either way). */
   await settledBrightness(page, 240);
   const withGraph = await coreShot(page, 240);
   fake.forgetAllMemory();
   await expect.poll(() => fake.requests.filter((r) => r === "get_memory_graph").length).toBe(2);
   await settledBrightness(page, 240);
   const lit = await brighterPixels(page, withGraph, await coreShot(page, 240));
   /* About 330 here: a graph that isn't drawn lights about none. */
   expect(lit, "pixels the graph lights over an empty memory").toBeGreaterThan(150);
});

test("the memory core shows what the conversation's context carries, at rest", async ({
   page,
   dawn
}) => {
   test.setTimeout(SLOW_WEBGL); // two settles
   const fake = await dawn.boot(SCENARIOS.memoryCore);
   await expectSignedInShell(page);
   await settledBrightness(page, 240);
   const carrying = await coreShot(page, 240);
   fake.carryNothing(CONVERSATION_ID);
   await settledBrightness(page, 240);
   const lit = await brighterPixels(page, carrying, await coreShot(page, 240));
   /* About 47 here, with forty facts carried; none when they aren't drawn. */
   expect(lit, "pixels the carried memories light").toBeGreaterThan(20);
});

test("exploring the memory core: in by double-click, a memory focused, let go and out by Escape", async ({
   page,
   dawn
}) => {
   test.setTimeout(SLOW_WEBGL);
   await dawn.boot(SCENARIOS.memoryCore);
   await expectSignedInShell(page);
   /* Typing in the composer first: Escape still leaves once the composer has gone inert. */
   await page.locator("#console textarea, #console input").first().focus();
   const size = page.viewportSize() ?? { width: 1280, height: 720 };
   const cx = size.width / 2;
   const cy = size.height / 2;
   /* On the frame's ring, above the conversation window raised over the reactor's middle. */
   /* Again until it opens: exploring waits for the graph, which may land after the shell. */
   await expect(async () => {
      await page.mouse.dblclick(cx, cy - 0.25 * Math.min(size.width, size.height));
      await expect(page.locator("body.memory-inspect")).toHaveCount(1, { timeout: 2000 });
   }).toPass({ timeout: 30_000 });
   await expect(page.locator(".inspect-bar")).toBeVisible();
   /* The dashboard behind can't be reached while exploring. */
   await expect(page.locator("#hud")).toHaveJSProperty("inert", true);
   /* Nothing focused yet: the panel offers where to start. */
   const heading = page.locator(".inspect-heading");
   const title = page.locator(".inspect-title");
   await expect(heading).toHaveText("MEMORY");
   /* The memory at the centre (You): its details come up. */
   await page.mouse.click(cx, cy);
   await expect(heading).toContainText("ENTITY");
   const you = (await title.textContent()) ?? "";
   /* A neighbour's dot, where its label marks it: clicking it focuses it. */
   const mark = page.locator(".inspect-label:not(.focus):visible").first();
   await expect(mark).toBeVisible();
   const at = await mark.evaluate((el) => {
      const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return [m.m41, m.m42];
   });
   await page.mouse.click(at[0], at[1]);
   await expect(title).not.toHaveText(you);
   const neighbour = (await title.textContent()) ?? "";
   /* A panel entry focuses what it names. */
   await page.locator(".inspect-entry").first().click();
   await expect(title).not.toHaveText(neighbour);
   /* Escape lets go of the focus first (back to where to start), and the next one leaves. */
   await page.keyboard.press("Escape");
   await expect(heading).toHaveText("MEMORY");
   await expect(page.locator("body.memory-inspect")).toHaveCount(1);
   await page.keyboard.press("Escape");
   await expect(page.locator("body.memory-inspect")).toHaveCount(0);
   await expect(page.locator("#hud")).toHaveJSProperty("inert", false);
});

test("with no graph to draw, the frame alone shows and exploring isn't offered", async ({
   page,
   dawn
}) => {
   test.setTimeout(SLOW_WEBGL);
   const fake = await dawn.boot(SCENARIOS.legacyDawn); // a DAWN without memory_graph
   await expectSignedInShell(page);
   expect(fake.requests).not.toContain("get_memory_graph");
   await page.locator(".menu-btn", { hasText: "Display" }).click();
   await expect(page.locator(".menu-row", { hasText: "Core Color" })).toBeVisible();
   await expect(page.locator(".menu-row-action", { hasText: "Explore Memory" })).toHaveCount(0);
   await page.locator(".menu-btn", { hasText: "Display" }).click(); // closed again
   await expect(page.locator(".menu-row", { hasText: "Core Color" })).toBeHidden();
   const size = page.viewportSize() ?? { width: 1280, height: 720 };
   await page.mouse.dblclick(
      size.width / 2,
      size.height / 2 - 0.25 * Math.min(size.width, size.height)
   );
   await page.waitForTimeout(1000); // a mode that opened would have by now
   await expect(page.locator("body.memory-inspect")).toHaveCount(0);
});

test("exploring with memory_items: names in the lists, and what a fact says", async ({
   page,
   dawn
}) => {
   test.setTimeout(SLOW_WEBGL);
   await dawn.boot(SCENARIOS.memoryNames);
   await expectSignedInShell(page);
   const size = page.viewportSize() ?? { width: 1280, height: 720 };
   await expect(async () => {
      await page.mouse.dblclick(
         size.width / 2,
         size.height / 2 - 0.25 * Math.min(size.width, size.height)
      );
      await expect(page.locator("body.memory-inspect")).toHaveCount(1, { timeout: 2000 });
   }).toPass({ timeout: 30_000 });
   const panel = page.locator(".inspect-panel");
   /* Where to start lists entities by name. */
   await expect(panel.getByRole("button", { name: "Acme" })).toBeVisible();
   await panel.getByRole("button", { name: "You" }).click();
   await expect(page.locator(".inspect-heading")).toContainText("ENTITY · YOU");
   /* The user's facts are listed by what they say; one opens with its full text. */
   const fact = panel.locator(".inspect-entry-text").first();
   await expect(fact).toContainText("Placeholder fact");
   await fact.click();
   await expect(page.locator(".inspect-heading")).toContainText("FACT · F·");
   await expect(page.locator(".inspect-body")).toContainText("Placeholder fact");
   await expect(page.locator(".inspect-meta")).toContainText("Told");
   /* A summary labelled on the graph reads by its topics, not its id. */
   await page.keyboard.press("Escape"); // back to where to start
   await panel.getByRole("button", { name: "Acme" }).click();
   await expect(
      page.locator(".inspect-label:visible", { hasText: "plans, notes" })
   ).not.toHaveCount(0);
});

/* The core's center, as a PNG (base64). */
async function coreShot(page: Page, size: number): Promise<string> {
   const vp = page.viewportSize()!;
   const png = await page.screenshot({
      clip: { x: vp.width / 2 - size / 2, y: vp.height / 2 - size / 2, width: size, height: size }
   });
   return png.toString("base64");
}

/* How many pixels are clearly brighter (by more than 20 of 255) in `a` than in `b`. */
async function brighterPixels(page: Page, a: string, b: string): Promise<number> {
   return page.evaluate(
      async ([pa, pb]) => {
         const read = async (b64: string): Promise<Uint8ClampedArray> => {
            const img = new Image();
            img.src = `data:image/png;base64,${b64}`;
            await img.decode();
            const c = document.createElement("canvas");
            c.width = img.width;
            c.height = img.height;
            const g = c.getContext("2d")!;
            g.drawImage(img, 0, 0);
            return g.getImageData(0, 0, c.width, c.height).data;
         };
         const [da, db] = [await read(pa), await read(pb)];
         let n = 0;
         for (let i = 0; i < da.length; i += 4) {
            const la = (da[i] + da[i + 1] + da[i + 2]) / 3;
            const lb = (db[i] + db[i + 1] + db[i + 2]) / 3;
            if (la - lb > 20) n++;
         }
         return n;
      },
      [a, b] as const
   );
}

/* Take the reactor's WebGL context away, as a GPU reset or driver update does. The extension is
   kept on the page: it can't be fetched again while the context is gone. */
async function loseContext(page: Page): Promise<void> {
   await page.evaluate(async () => {
      const canvas = document.getElementById("anchor") as HTMLCanvasElement;
      const ext = canvas.getContext("webgl2")!.getExtension("WEBGL_lose_context")!;
      (window as unknown as { __loseContext: typeof ext }).__loseContext = ext;
      const lost = new Promise((done) =>
         canvas.addEventListener("webglcontextlost", done, { once: true })
      );
      ext.loseContext();
      await lost;
   });
}

/* Give it back, and let a few frames draw. */
async function restoreContext(page: Page): Promise<void> {
   await page.evaluate(async () => {
      const canvas = document.getElementById("anchor") as HTMLCanvasElement;
      const restored = new Promise((done) =>
         canvas.addEventListener("webglcontextrestored", done, { once: true })
      );
      (window as unknown as { __loseContext: WEBGL_lose_context }).__loseContext.restoreContext();
      await restored;
      await new Promise<void>((done) => {
         let n = 10;
         const step = (): void => (--n <= 0 ? done() : void requestAnimationFrame(step));
         requestAnimationFrame(step);
      });
   });
}

/* The mean brightness (0-255) of the reactor's core, from a screenshot: what the page shows, bloom
   and all. Reduced motion holds the reactor still, so two looks at an intact reactor match. */
async function coreBrightness(page: Page, size = 120): Promise<number> {
   const vp = page.viewportSize()!;
   const png = await page.screenshot({
      clip: { x: vp.width / 2 - size / 2, y: vp.height / 2 - size / 2, width: size, height: size }
   });
   return page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
      return sum / (d.length / 4) / 3;
   }, png.toString("base64"));
}

/* The core's brightness once the scene has settled (the first frames still change as it comes
   up): two looks in a row that agree. */
async function settledBrightness(page: Page, size?: number): Promise<number> {
   /* The conversation window comes forward over the reactor as a conversation loads, and leans back
      a few seconds later (sooner or later as the machine is quick or slow). Measure once it has:
      the same either side of a change, rather than one reading with it forward and one without. */
   await expect(page.locator(".convo-window.receded, .convo-window.empty")).toHaveCount(1, {
      timeout: 20_000
   });
   let last = -1;
   let value = 0;
   await expect
      .poll(
         async () => {
            value = await coreBrightness(page, size);
            const steady = last >= 0 && Math.abs(value - last) <= 0.01 * Math.max(last, 1);
            last = value;
            return steady;
         },
         { timeout: 30_000, intervals: [500] }
      )
      .toBe(true);
   return value;
}

for (const [reactor, scenario, lit] of [
   /* How bright its core is at the least, lit: the memory core's nucleus glow, with a graph or
      without one (black would be about 0). */
   ["memory core", SCENARIOS.memoryCore, 6],
   ["memory core without a graph", SCENARIOS.legacyDawn, 6]
] as const) {
   test(`the ${reactor} survives losing its WebGL context and getting it back`, async ({
      page,
      dawn
   }) => {
      test.setTimeout(SLOW_WEBGL); // two settles and a rebuild
      await dawn.boot(scenario);
      await expectSignedInShell(page);
      const before = await settledBrightness(page);
      expect(before, "the reactor's core is lit").toBeGreaterThan(lit);
      await loseContext(page);
      /* A resize while it's gone: the composer's render targets are rebuilt with no context. */
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: size.width - 200, height: size.height - 100 });
      await page.setViewportSize(size);
      await restoreContext(page);
      expect(await reactorIsLive(page), "the reactor's context is back").toBe(true);
      /* Three.js rebuilt its GPU state: the reactor draws as it did, not black or half-built (the
      bloom included: reduced motion holds the scene still, so it matches closely). */
      const after = await settledBrightness(page);
      expect(
         Math.abs(after - before) / before,
         `core brightness ${before} -> ${after}`
      ).toBeLessThan(0.02);
      /* A loss that comes back quickly says nothing. */
      await expect(page.getByText("The animated centerpiece stopped")).toHaveCount(0);
   });
}

test("a context that stays lost: the notice says so, and goes when it's back", async ({
   page,
   dawn
}) => {
   test.setTimeout(90_000);
   await dawn.boot(SCENARIOS.signedIn);
   await expectSignedInShell(page);
   await loseContext(page);
   const notice = page.getByText("The animated centerpiece stopped");
   await expect(notice).toBeVisible({ timeout: 15_000 }); // after a few seconds, not at once
   await restoreContext(page);
   await expect(notice).toHaveCount(0);
   expect(await reactorIsLive(page)).toBe(true);
});
