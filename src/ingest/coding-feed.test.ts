// @vitest-environment jsdom
/* What coding runs wait on: asked about when the running set changes or one of them asks, shown as a
   card and in the Work panel, and answered with the user's choice (this tab's refusal said, another
   tab's answer taken). */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { CodingFeed } from "./coding-feed.ts";
import type { CodingRequest, Notice } from "./ingest.ts";

let sent: Array<{ type: string; payload: Record<string, unknown> }> = [];
let online = true;
const cards = new Map<string, Notice>();
const notify = vi.fn((n: Notice) => void cards.set(n.id, n));
const remove = vi.fn((id: string) => void cards.delete(id));
const setRequests = vi.fn<(job: number, r: CodingRequest[]) => void>();
const askAnswer = vi.fn();
let shown = 0;

const feed = () =>
   new CodingFeed(
      (m) => (online ? (sent.push(m as (typeof sent)[number]), true) : false),
      () => ({ notifications: { notify, remove }, work: { setRequests, askAnswer } }) as never,
      (id) => (id === 7 ? "Fix the login redirect" : ""),
      () => shown
   );
const pending = (job: number, requests: object[]) => ({
   jobs: [{ job, agent: "Claude Code", requests }]
});
const permission = { request_id: 12, kind: "permission", line: "reach `pypi.org`", repo: "aurora" };
const question = { request_id: 13, kind: "question", line: "", question: "Which branch?" };

beforeEach(() => {
   sent = [];
   online = true;
   shown = 0;
   cards.clear();
   vi.clearAllMocks();
});

describe("the coding feed", () => {
   it("asks about the running coding runs when the set changes, not again for the same set", () => {
      const f = feed();
      f.track([7]);
      f.track([7]);
      expect(sent).toEqual([{ type: "coding_pending", payload: { jobs: [7] } }]);
      /* Asked when one of them asks something, not for another job. */
      f.noteEvent({ conversation_id: 7, kind: "agent_request" });
      f.noteEvent({ conversation_id: 9, kind: "agent_request" });
      expect(sent).toHaveLength(2);
   });

   it("puts each request on a card that needs the user, and in the panel", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [permission, question]));
      const p = cards.get("coding:7:12")!;
      expect(p.summary).toBe("Fix the login redirect");
      expect(p.detail).toBe("Claude Code wants to reach `pypi.org`.");
      expect(p.actions!.map((a) => a.label)).toEqual([
         "Allow for this task",
         "Always in aurora",
         "Deny"
      ]);
      expect(p.critical && p.persist && p.tone === "attention").toBe(true);
      expect(cards.get("coding:7:13")!.actions!.map((a) => a.label)).toEqual(["Answer", "Decline"]);
      expect(setRequests).toHaveBeenLastCalledWith(7, expect.any(Array));
      /* Only Deny when DAWN can't show what is asked. */
      f.onFrame("coding_pending_response", pending(7, [{ ...permission, line: "", repo: "" }]));
      expect(cards.get("coding:7:12")!.actions!.map((a) => a.label)).toEqual(["Deny"]);
      expect(cards.has("coding:7:13")).toBe(false);
   });

   it("doesn't bring a card forward again when a re-read finds it unchanged", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [permission]));
      f.onFrame("coding_pending_response", pending(7, [permission]));
      expect(notify).toHaveBeenCalledTimes(1);
   });

   it("sends the choice with the card's line, and drops the card when DAWN takes it", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [permission]));
      f.onNoticeAction("coding:7:12", "allow");
      const reply = sent.at(-1)!;
      expect(reply.type).toBe("coding_reply");
      expect(reply.payload).toMatchObject({
         job: 7,
         request_id: 12,
         decision: "allow",
         line: "reach `pypi.org`"
      });
      expect(cards.get("coding:7:12")!.actions![0]).toMatchObject({
         label: "Sending…",
         disabled: true
      });
      /* One choice at a time. */
      expect(f.reply(7, 12, "deny")).toBe(false);
      f.onFrame("coding_reply_response", {
         job: 7,
         request_id: 12,
         nonce: reply.payload.nonce,
         ok: true
      });
      expect(cards.has("coding:7:12")).toBe(false);
      expect(setRequests).toHaveBeenLastCalledWith(7, []);
   });

   it("says a refusal of this tab's choice, gives the buttons back, and asks again", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [permission]));
      f.reply(7, 12, "deny");
      const nonce = sent.at(-1)!.payload.nonce;
      sent = [];
      f.onFrame("coding_reply_response", {
         job: 7,
         request_id: 12,
         nonce,
         ok: false,
         message: "That request was already answered."
      });
      const card = cards.get("coding:7:12")!;
      expect(card.detail).toContain("That request was already answered.");
      expect(card.actions!.every((a) => !a.disabled)).toBe(true);
      expect(sent).toEqual([{ type: "coding_pending", payload: { jobs: [7] } }]);
   });

   it("holds a run's other requests while one reply is on its way (DAWN takes one at a time)", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [permission, question]));
      f.reply(7, 12, "allow");
      expect(cards.get("coding:7:13")!.actions!.every((a) => a.disabled)).toBe(true);
      expect(f.reply(7, 13, "deny")).toBe(false);
      f.onFrame("coding_reply_response", {
         job: 7,
         request_id: 12,
         nonce: sent.at(-1)!.payload.nonce,
         ok: true
      });
      expect(cards.get("coding:7:13")!.actions!.every((a) => !a.disabled)).toBe(true);
   });

   it("takes another tab's answer, and ignores another tab's refusal", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [permission, question]));
      f.onFrame("coding_reply_response", { job: 7, request_id: 13, nonce: "x", ok: false });
      expect(cards.get("coding:7:13")!.detail).toBe("Claude Code asks: Which branch?");
      f.onFrame("coding_reply_response", { job: 7, request_id: 13, nonce: "x", ok: true });
      expect(cards.has("coding:7:13")).toBe(false);
      expect(cards.has("coding:7:12")).toBe(true);
   });

   it("a question's Answer opens the panel on it; an ended run's requests go", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [question]));
      f.onNoticeAction("coding:7:13", "answer");
      expect(askAnswer).toHaveBeenCalledWith(7, 13);
      expect(sent.some((m) => m.type === "coding_reply")).toBe(false);
      f.noteEvent({ conversation_id: 7, kind: "agent_end" });
      expect(cards.size).toBe(0);
   });

   it("after a reconnect, asks about the run on screen even with nothing running", () => {
      const f = feed();
      shown = 7;
      f.track([7]);
      f.onFrame("coding_pending_response", pending(7, [permission]));
      f.linkDown();
      sent = [];
      f.track([]); // it ended while the link was down
      expect(sent).toEqual([{ type: "coding_pending", payload: { jobs: [7] } }]);
      f.onFrame("coding_pending_response", pending(7, []));
      expect(cards.size).toBe(0);
   });

   it("lets go of a finished run's requests, but keeps the one on screen's", () => {
      const f = feed();
      f.track([7, 8]);
      f.onFrame("coding_pending_response", pending(7, [permission]));
      f.onFrame("coding_pending_response", pending(8, [question]));
      shown = 8;
      f.track([]);
      expect(cards.has("coding:7:12")).toBe(false);
      expect(cards.has("coding:8:13")).toBe(true);
   });

   it("not connected: says so on the request, and asks again once back", () => {
      const f = feed();
      f.onFrame("coding_pending_response", pending(7, [permission]));
      online = false;
      expect(f.reply(7, 12, "allow")).toBe(false);
      expect(cards.get("coding:7:12")!.detail).toContain("Not connected");
      f.track([7]); // asked while offline: not remembered
      online = true;
      f.linkDown();
      f.track([7]);
      expect(sent).toEqual([{ type: "coding_pending", payload: { jobs: [7] } }]);
      /* Back: DAWN's answer clears the offline note. */
      f.onFrame("coding_pending_response", pending(7, [permission]));
      expect(cards.get("coding:7:12")!.detail).not.toContain("Not connected");
   });
});
