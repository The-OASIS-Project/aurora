// @vitest-environment jsdom
/* Publishing and closing a coding run: one action at a time, bound to the preview, "Close anyway"
   always with its head, the run's changes read again after a write, a notice for an answer the panel
   no longer shows, and an answer that never comes let go. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodingActions } from "./coding-actions.ts";

let sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
let shown = true;
const actionResult = vi.fn((_r: unknown) => shown);
const refresh = vi.fn();
const notice = vi.fn();
const feed = () =>
   new CodingActions(
      (m) => (sent.push(m as (typeof sent)[number]), true),
      () => ({ changes: { actionResult } }) as never,
      refresh,
      notice
   );
const answer = (f: CodingActions, type: string, extra: object) =>
   f.onFrame(type, { job: sent.at(-1)!.payload.job, nonce: sent.at(-1)!.payload.nonce, ...extra });

beforeEach(() => {
   sent = [];
   shown = true;
   vi.clearAllMocks();
   vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => vi.useRealTimers());

describe("publish and close", () => {
   it("publishes bound to the preview, the user's own text only when given", () => {
      const f = feed();
      expect(f.preview(9)).toBe(true);
      expect(f.close(9)).toBe(false); // one at a time
      answer(f, "coding_publish_preview_response", {
         ok: true,
         preview: {
            head: "h",
            pr_body: "b",
            pr_body_sha256: "s",
            pr_title_by_agent: true,
            pr_description_max: 65502
         }
      });
      expect(actionResult.mock.calls[0][0]).toMatchObject({
         kind: "preview",
         preview: { head: "h", prTitleByAgent: true, prDescriptionMax: 65502, prTitleMax: 0 }
      });
      expect(refresh).not.toHaveBeenCalled(); // a preview writes nothing
      f.publish(9, { head: "h", prBodySha256: "s", prTitle: "Mine" });
      expect(sent.at(-1)!.payload).toMatchObject({
         head: "h",
         pr_body_sha256: "s",
         pr_title: "Mine"
      });
      expect("pr_description" in sent.at(-1)!.payload).toBe(false);
      answer(f, "coding_publish_response", {
         ok: true,
         message: "Published.",
         pr_url: "https://github.com/o/r/pull/3"
      });
      expect(actionResult).toHaveBeenLastCalledWith({
         kind: "publish",
         job: 9,
         ok: true,
         message: "Published.",
         prUrl: "https://github.com/o/r/pull/3"
      });
      expect(refresh).toHaveBeenCalledWith(9);
   });

   it("closes; Close anyway always sends its head, even an empty one", () => {
      const f = feed();
      f.close(9);
      expect(sent.at(-1)!.payload).toEqual({ job: 9, nonce: sent.at(-1)!.payload.nonce });
      answer(f, "coding_close_response", {
         ok: true,
         closed: false,
         message: "It would delete...",
         needs_confirm: { commits: 0, files: 2, branch: "b", head: "" }
      });
      expect(actionResult.mock.calls[0][0]).toMatchObject({
         kind: "close",
         confirmed: false,
         needsConfirm: { files: 2, head: "" }
      });
      f.close(9, "");
      expect(sent.at(-1)!.payload).toMatchObject({ confirm: true, head: "" });
      answer(f, "coding_close_response", { ok: false, error: "The work changed." });
      expect(actionResult.mock.calls[1][0]).toMatchObject({
         kind: "close",
         confirmed: true,
         ok: false,
         message: "The work changed."
      });
   });

   it("an answer the panel no longer shows becomes a notice", () => {
      const f = feed();
      shown = false;
      f.publish(9, { head: "h", prBodySha256: "s" });
      answer(f, "coding_publish_response", { ok: false, error: "The branch moved." });
      expect(notice).toHaveBeenCalledWith(
         "coding-action",
         "coding",
         "Not published: The branch moved.",
         {}
      );
      f.close(9);
      answer(f, "coding_close_response", {
         ok: true,
         closed: false,
         needs_confirm: { commits: 2, files: 0, branch: "b", head: "h" }
      });
      expect(notice).toHaveBeenLastCalledWith(
         "coding-action",
         "coding",
         "Not closed: closing would delete unpublished work. Open its changes to decide.",
         {}
      );
   });

   it("a publish answered after its 30 s still says how it went, and the run is read again", () => {
      const f = feed();
      f.publish(9, { head: "h", prBodySha256: "s" });
      const late = sent.at(-1)!.payload;
      vi.advanceTimersByTime(30_000);
      refresh.mockClear();
      f.preview(9); // the user moved on
      f.onFrame("coding_publish_response", {
         job: 9,
         nonce: late.nonce,
         ok: true,
         message: "Published coding job #9."
      });
      expect(notice).toHaveBeenCalledWith(
         "coding-action",
         "coding",
         "Published coding job #9.",
         {}
      );
      expect(refresh).toHaveBeenCalledWith(9);
      expect(f.close(9)).toBe(false); // the newer preview is still the one in flight
   });

   it("lets go of an answer that doesn't come, and of one after a drop", () => {
      const f = feed();
      f.preview(9);
      vi.advanceTimersByTime(30_000);
      expect(actionResult).toHaveBeenLastCalledWith({ kind: "timeout", job: 9, action: "preview" });
      expect(f.close(9)).toBe(true); // free again
      f.linkDown();
      expect(actionResult).toHaveBeenLastCalledWith({ kind: "timeout", job: 9, action: "close" });
      expect(f.preview(9)).toBe(true);
   });
});
