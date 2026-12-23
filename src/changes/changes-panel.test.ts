// @vitest-environment jsdom
/* The Changes panel: the run's state in DAWN's words, the list kept (and the open file) when
   nothing changed, the work moving, a scope falling back to everything. */

import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { CodingChanges, CodingJobState } from "../ingest/ingest.ts";
import { mountChangesPanel, stateLine } from "./changes-panel.ts";

beforeAll(() => {
   Object.assign(window, {
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
   });
   class NoopObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
   }
   Object.assign(globalThis, { ResizeObserver: NoopObserver });
});

let destroy: (() => void) | null = null;
afterEach(() => {
   destroy?.();
   destroy = null;
   document.body.replaceChildren();
   localStorage.clear();
});

const js = (o: Partial<CodingJobState> = {}): CodingJobState => ({
   status: "done",
   closed: false,
   prUrl: "",
   unpublished: 0,
   published: false,
   ...o
});
const changes = (o: Partial<CodingChanges> = {}): CodingChanges => ({
   head: "h1",
   baseName: "main",
   files: [
      { path: "src/a.ts", added: 2, removed: 1, toCheck: false, why: "", includesMain: false }
   ],
   filesTotal: 1,
   commits: [{ hash: "a".repeat(40), subject: "Fix it", merge: false }],
   scope: "all",
   scopeCommits: [],
   scopeMerge: false,
   mergeRecorded: false,
   sincePushAvailable: false,
   nothingSincePush: false,
   jobState: js(),
   ...o
});

function mount() {
   const ask = vi.fn();
   const panel = mountChangesPanel(document.body, {
      open: vi.fn(),
      ask,
      close: vi.fn(),
      preview: vi.fn(() => true),
      publish: vi.fn(() => true),
      closeRun: vi.fn(() => true),
      titleOf: () => "Fix the login"
   });
   destroy = () => panel.destroy();
   panel.show(42);
   return { panel, ask };
}

describe("the run's state", () => {
   it("says what DAWN's facts say, as DAWN's own viewer words it", () => {
      expect(stateLine(js({ closed: true }))).toBe("Closed");
      expect(stateLine(js({ status: "running" }))).toBe("Running: publish or close when it stops");
      expect(stateLine(js({ status: "failed" }))).toBe("Failed");
      expect(stateLine(js({ published: true, unpublished: 1 }))).toBe(
         "1 new commit since publishing"
      );
      expect(stateLine(js({ published: true }))).toBe("Published");
      expect(stateLine(js({ unpublished: 3 }))).toBe("Not published");
      expect(stateLine(js({ unpublished: -1 }))).toBe("Couldn't tell what is unpublished");
      expect(stateLine(js())).toBe("Nothing to publish");
   });
});

describe("the Changes panel", () => {
   it("keeps the open file when a re-read finds the same work; says when the work moved", () => {
      const { panel, ask } = mount();
      panel.changesShown({ what: "changes", scope: "all" }, changes());
      document.querySelector<HTMLButtonElement>(".changes-file")!.click();
      const want = ask.mock.calls.at(-1)![0];
      panel.fileShown(want, {
         path: "src/a.ts",
         view: "diff",
         text: "@@ -1 +1 @@\n-a\n+b\n",
         tooLarge: 0,
         binary: false,
         missing: false
      });
      const code = document.querySelector(".changes-code");
      expect(code).not.toBeNull();
      /* The run finished meanwhile: the same work, only the state changes. */
      panel.changesShown(
         { what: "changes", scope: "all" },
         changes({ jobState: js({ unpublished: 1 }) })
      );
      expect(document.querySelector(".changes-code")).toBe(code);
      expect(document.querySelector(".changes-state")!.textContent).toBe("Not published");
      /* New commits: said, and the file read again. */
      ask.mockClear();
      panel.changesShown({ what: "changes", scope: "all" }, changes({ head: "h2" }));
      expect(document.querySelector(".changes-nav")!.textContent).toContain(
         "The work changed since you opened it."
      );
      expect(ask).toHaveBeenCalledWith({
         what: "file",
         scope: "all",
         path: "src/a.ts",
         view: "diff"
      });
   });

   it("falls back to everything when nothing is newer than the push, or a scope fails", () => {
      const { panel, ask } = mount();
      panel.changesShown({ what: "changes", scope: "all" }, changes({ sincePushAvailable: true }));
      [...document.querySelectorAll<HTMLButtonElement>(".changes-scope")]
         .find((b) => b.textContent === "Since last push")!
         .click();
      expect(ask).toHaveBeenLastCalledWith({ what: "changes", scope: "since_push" });
      panel.changesShown(
         { what: "changes", scope: "since_push" },
         changes({ nothingSincePush: true })
      );
      expect(document.querySelector(".changes-nav")!.textContent).toContain(
         "Everything is pushed; showing all changes."
      );
      expect(panel.scope()).toBe("all");
      panel.viewFailed({ what: "changes", scope: "a".repeat(40) }, "Gone.");
      expect(ask).toHaveBeenLastCalledWith({ what: "changes", scope: "all" });
   });

   it("keeps the keyboard on the clicked file, so Escape still closes the panel", () => {
      const { panel } = mount();
      panel.changesShown({ what: "changes", scope: "all" }, changes());
      const file = document.querySelector<HTMLButtonElement>(".changes-file")!;
      file.focus();
      file.click();
      const again = document.activeElement as HTMLElement;
      expect(again.classList.contains("changes-file")).toBe(true);
      again.dispatchEvent(
         new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
      expect(document.querySelector<HTMLElement>("#changes")!.hidden).toBe(true);
   });

   it("gives the keyboard back to the opener's twin when the Work panel redrew it", () => {
      const ask = vi.fn();
      const panel = mountChangesPanel(document.body, {
         open: vi.fn(),
         ask,
         close: vi.fn(),
         preview: vi.fn(() => true),
         publish: vi.fn(() => true),
         closeRun: vi.fn(() => true),
         titleOf: () => ""
      });
      destroy = () => panel.destroy();
      const opener = document.createElement("button");
      opener.dataset.key = "42:changes";
      document.body.appendChild(opener);
      panel.show(42, opener);
      opener.remove();
      const twin = document.createElement("button");
      twin.dataset.key = "42:changes";
      document.body.appendChild(twin);
      document
         .querySelector(".changes-close")!
         .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(document.activeElement).toBe(twin);
   });

   it("gives the keyboard back to a scope picked by keyboard once its list comes", () => {
      const { panel } = mount();
      panel.changesShown({ what: "changes", scope: "all" }, changes());
      const commit = [...document.querySelectorAll<HTMLButtonElement>(".changes-scope")].find((b) =>
         b.textContent?.includes("Fix it")
      )!;
      commit.focus();
      commit.click();
      panel.changesShown(
         { what: "changes", scope: "a".repeat(40) },
         changes({ scope: "a".repeat(40) })
      );
      expect((document.activeElement as HTMLElement).dataset.key).toBe(`s:${"a".repeat(40)}`);
   });

   it("keeps the keyboard on Close as it arms, so the second press and Escape both work", () => {
      const { panel } = mount();
      panel.changesShown(
         { what: "changes", scope: "all" },
         changes({ jobState: js({ unpublished: 0 }) })
      );
      const close = [...document.querySelectorAll<HTMLButtonElement>(".changes-act")].find(
         (b) => b.textContent === "Close job"
      )!;
      close.focus();
      close.click();
      expect((document.activeElement as HTMLElement).textContent).toBe("Close it?");
      document.activeElement!.dispatchEvent(
         new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      );
      expect((document.activeElement as HTMLElement).textContent).toBe("Close job");
      expect(document.querySelector<HTMLElement>("#changes")!.hidden).toBe(false); // only disarmed
   });

   it("gives the keyboard back to Close when DAWN's loss confirm is dismissed", () => {
      const { panel } = mount();
      panel.changesShown(
         { what: "changes", scope: "all" },
         changes({ jobState: js({ unpublished: 2 }) })
      );
      const find = (label: string) =>
         [...document.querySelectorAll<HTMLButtonElement>("button")].find(
            (b) => b.textContent === label
         )!;
      find("Close job").click();
      find("Close it?").click();
      panel.actionResult({
         kind: "close",
         job: 42,
         confirmed: false,
         ok: true,
         closed: false,
         message: "",
         needsConfirm: { commits: 2, files: 0, branch: "b", head: "h" }
      });
      find("Keep it").click();
      expect((document.activeElement as HTMLElement).textContent).toBe("Close job");
   });

   it("shows a closed run's note, and the agent's hidden characters in a path", () => {
      const { panel } = mount();
      panel.changesShown(
         { what: "changes", scope: "all" },
         changes({
            files: [
               {
                  path: "a\u202Eb.ts",
                  added: 1,
                  removed: 0,
                  toCheck: true,
                  why: "secrets",
                  includesMain: false
               }
            ]
         })
      );
      expect(document.querySelector(".changes-file")!.textContent).toContain("a<U+202E>b.ts");
      expect(document.querySelector(".changes-file")!.textContent).toContain("Check: secrets");
      panel.changesShown(
         { what: "changes", scope: "all" },
         changes({ jobState: js({ closed: true }) })
      );
      expect(document.querySelector(".changes-nav")!.textContent).toBe(
         "Closed: its clone and branch are gone."
      );
   });
});
