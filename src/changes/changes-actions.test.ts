// @vitest-environment jsdom
/* The Changes panel's actions: what DAWN's facts allow, the preview as the confirm (never focusing
   Publish), the user's own text sent only when changed, Close's arm and DAWN's loss confirm. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingJobState, CodingPreview } from "../ingest/ingest.ts";
import { closeDialog } from "../menu/dialog.ts";
import { editableDescription, makeChangesActions, offer } from "./changes-actions.ts";

const js = (o: Partial<CodingJobState> = {}): CodingJobState => ({
   status: "done",
   closed: false,
   prUrl: "",
   unpublished: 2,
   published: false,
   ...o
});
const FOOTER = "\n\n---\nOpened by DAWN.";
const preview = (o: Partial<CodingPreview> = {}): CodingPreview => ({
   head: "h".repeat(40),
   repo: "o/r",
   branch: "agent/x",
   base: "main",
   commits: 2,
   commitsMore: false,
   files: 1,
   filesTotal: 1,
   toCheck: [],
   historyOnly: [],
   workflows: false,
   prTitle: "fix: it",
   prTitleByAgent: true,
   prBody: `Body.${FOOTER}`,
   prBodySha256: "sha",
   mentions: [],
   closes: [],
   prFooter: FOOTER,
   prUrl: "",
   prTitleMax: 0,
   prDescriptionMax: 0,
   ...o
});

describe("what the footer offers", () => {
   it("follows DAWN's facts about the run", () => {
      expect(offer(js({ status: "running" }))).toEqual({ publish: "", close: false });
      expect(offer(js({ closed: true }))).toEqual({ publish: "", close: false });
      expect(offer(js({ status: "failed" }))).toEqual({ publish: "", close: true });
      expect(offer(js())).toEqual({ publish: "Publish…", close: true });
      expect(offer(js({ published: true, unpublished: 1 }))).toEqual({
         publish: "Push 1 new commit…",
         close: true
      });
      expect(offer(js({ published: true, unpublished: 0 }))).toEqual({ publish: "", close: true });
   });

   it("edits the agent's description without the gateway's footer, or nothing when it was cut", () => {
      expect(editableDescription(preview())).toBe("Body.");
      expect(editableDescription(preview({ prBody: `Long [...]${FOOTER}` }))).toBe("");
   });
});

describe("the actions", () => {
   let host: Parameters<typeof makeChangesActions>[0];
   let foot: HTMLElement;
   const act = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>("button")].find(
         (b) => b.textContent === label
      );
   const redraw = (): void => foot.replaceChildren(...actions.buttons(js()));
   let actions: ReturnType<typeof makeChangesActions>;

   beforeEach(() => {
      document.body.innerHTML = `<div id="b"></div><div id="s" hidden></div><div id="f"></div>`;
      foot = document.getElementById("f")!;
      host = {
         body: document.getElementById("b")!,
         sheet: document.getElementById("s")!,
         job: () => 9,
         preview: vi.fn(() => true),
         publish: vi.fn(() => true),
         close: vi.fn(() => true),
         redrawFoot: () => redraw(),
         target: () => document.body,
         say: vi.fn(),
         closePanel: vi.fn()
      };
      actions = makeChangesActions(host);
      redraw();
   });
   afterEach(() => {
      closeDialog();
      actions.dispose();
   });

   it("shows the preview without focusing Publish, and sends only what the user changed", () => {
      act("Publish…")!.click();
      actions.result({ kind: "preview", job: 9, preview: preview(), error: "" });
      expect((document.activeElement as HTMLElement).tagName).toBe("H3");
      act("Edit title and description")!.click();
      const title = document.querySelector<HTMLInputElement>("input")!;
      title.value = "fix: it, properly";
      title.dispatchEvent(new Event("input"));
      act("Publish")!.click();
      expect(host.publish).toHaveBeenCalledWith(9, {
         head: "h".repeat(40),
         prBodySha256: "sha",
         prTitle: "fix: it, properly"
      });
   });

   it("checks the user's description against the limit DAWN states, in bytes", () => {
      act("Publish…")!.click();
      actions.result({
         kind: "preview",
         job: 9,
         preview: preview({ prDescriptionMax: 10 }),
         error: ""
      });
      act("Edit title and description")!.click();
      const desc = document.querySelector<HTMLTextAreaElement>("textarea")!;
      desc.value = "é".repeat(6); // 12 bytes
      act("Publish")!.click();
      expect(host.publish).not.toHaveBeenCalled();
      expect(document.body.textContent).toContain("The description is over 10 bytes.");
      desc.value = "é".repeat(5); // 10 bytes
      act("Publish")!.click();
      expect(host.publish).toHaveBeenCalledWith(
         9,
         expect.objectContaining({ prDescription: desc.value })
      );
   });

   it("an older DAWN that states no limit: today's 5,900 bytes", () => {
      act("Publish…")!.click();
      actions.result({ kind: "preview", job: 9, preview: preview(), error: "" });
      act("Edit title and description")!.click();
      const desc = document.querySelector<HTMLTextAreaElement>("textarea")!;
      desc.value = "x".repeat(5901);
      act("Publish")!.click();
      expect(document.body.textContent).toContain("The description is over 5900 bytes.");
   });

   it("warns when the description is the agent's report, and offers no Publish for workflows", () => {
      act("Publish…")!.click();
      actions.result({
         kind: "preview",
         job: 9,
         preview: preview({ prTitleByAgent: false, workflows: true }),
         error: ""
      });
      expect(document.body.textContent).toContain("not written as a pull request description");
      expect(act("Publish")).toBeUndefined();
   });

   it("arms Close, then DAWN's loss confirm; Close anyway sends its head", () => {
      act("Close job")!.click();
      expect(host.close).not.toHaveBeenCalled();
      act("Close it?")!.click();
      expect(host.close).toHaveBeenCalledWith(9, undefined);
      actions.result({
         kind: "close",
         job: 9,
         confirmed: false,
         ok: true,
         closed: false,
         message: "",
         needsConfirm: { commits: 0, files: 2, branch: "b", head: "" }
      });
      expect(document.querySelector(".dialog-body")!.textContent).toContain(
         "2 files with uncommitted changes"
      );
      expect(act("Publish instead")).toBeUndefined(); // nothing committed to publish
      act("Close anyway")!.click();
      expect(host.close).toHaveBeenLastCalledWith(9, "");
      /* Refused (the work changed): ask afresh. */
      actions.result({
         kind: "close",
         job: 9,
         confirmed: true,
         ok: false,
         closed: false,
         message: "Changed.",
         needsConfirm: null
      });
      act("Check again")!.click();
      expect(host.close).toHaveBeenLastCalledWith(9, undefined);
   });
});
