/* A coding run's changes: one coding_view in flight (DAWN drops a waiting one), the newest wanted
   sent next, an older run's or request's answer dropped, read again on reconnect and on a status
   change. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodingView } from "./coding-view.ts";

let sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
let online = true;
const view = {
   changesShown: vi.fn(),
   fileShown: vi.fn(),
   viewFailed: vi.fn(),
   scope: vi.fn(() => "all"),
   loadingFile: vi.fn(() => null as null | { what: "file"; scope: string; path: string }),
   actionResult: vi.fn(() => true)
};
const feed = () =>
   new CodingView(
      (m) => (online ? (sent.push(m as (typeof sent)[number]), true) : false),
      () => ({ changes: view })
   );
const answer = (f: CodingView, i: number, result: object = { head: "h", files: [] }) =>
   f.onFrame({
      job: sent[i].payload.job,
      what: sent[i].payload.what,
      nonce: sent[i].payload.nonce,
      ok: true,
      result
   });

beforeEach(() => {
   sent = [];
   online = true;
   vi.clearAllMocks();
});

describe("coding_view", () => {
   it("keeps one request in flight and sends the newest wanted when it answers", () => {
      const f = feed();
      f.open(42, "done");
      f.ask({ what: "file", scope: "all", path: "a.ts", view: "diff" });
      f.ask({ what: "file", scope: "all", path: "b.ts", view: "diff" });
      expect(sent.map((m) => m.payload.what)).toEqual(["changes"]);
      answer(f, 0, { head: "h", files: [{ path: "a.ts", added: 1, removed: null }] });
      expect(view.changesShown.mock.calls[0][1].files[0]).toMatchObject({
         path: "a.ts",
         added: 1,
         removed: null
      });
      expect(sent.map((m) => m.payload.path)).toEqual([undefined, "b.ts"]);
      answer(f, 1, { path: "b.ts", view: "diff", text: "@@" });
      expect(view.fileShown).toHaveBeenCalledWith(
         { what: "file", scope: "all", path: "b.ts", view: "diff" },
         { path: "b.ts", view: "diff", text: "@@", tooLarge: 0, binary: false, missing: false }
      );
   });

   it("drops an answer for another run or an older request", () => {
      const f = feed();
      f.open(42, "done");
      const old = sent[0].payload.nonce;
      f.open(43, "done");
      f.onFrame({ job: 42, nonce: old, ok: true, result: {} });
      expect(view.changesShown).not.toHaveBeenCalled();
      expect(sent.at(-1)!.payload.job).toBe(43);
   });

   it("sends a scope only when it isn't everything, and says a refusal", () => {
      const f = feed();
      f.open(42, "done");
      answer(f, 0);
      f.ask({ what: "changes", scope: "since_push" });
      expect(sent[1].payload.scope).toBe("since_push");
      f.onFrame({ job: 42, nonce: sent[1].payload.nonce, ok: false, error: "Gone." });
      expect(view.viewFailed).toHaveBeenCalledWith(
         { what: "changes", scope: "since_push" },
         "Gone."
      );
   });

   it("reads again when the run's status changes, and after a reconnect", () => {
      const f = feed();
      f.open(42, "running");
      answer(f, 0);
      f.jobChanged(42, "running");
      f.jobChanged(9, "done");
      expect(sent).toHaveLength(1);
      f.jobChanged(42, "done");
      expect(sent).toHaveLength(2);
      answer(f, sent.length - 1); // nothing in flight, so a re-read would go at once
      const before = sent.length;
      f.reconnected(); // a running set read for another reason (a job deleted): nothing again
      expect(sent).toHaveLength(before);
      f.linkDown();
      view.loadingFile.mockReturnValueOnce({ what: "file", scope: "all", path: "a.ts" });
      f.reconnected();
      expect(sent.at(-1)!.payload.what).toBe("changes");
      answer(f, sent.length - 1);
      expect(sent.at(-1)!.payload.path).toBe("a.ts");
   });

   it("not connected, or a DAWN without it: says so instead of waiting", () => {
      const f = feed();
      online = false;
      f.open(42, "done");
      expect(view.viewFailed).toHaveBeenCalledWith(
         { what: "changes", scope: "all" },
         "Not connected."
      );
      online = true;
      f.ask({ what: "changes", scope: "all" });
      f.unsupported();
      expect(view.viewFailed).toHaveBeenLastCalledWith(
         { what: "changes", scope: "all" },
         "This DAWN can't show a run's changes."
      );
   });
});
