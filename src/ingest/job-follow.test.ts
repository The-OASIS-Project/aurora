// @vitest-environment jsdom
/* Following a job's conversation: its trail drawn once per step however the replay and live steps
   interleave, and a reply in flight resumed only for a job (another session's stream never reaches
   this tab). */

import { describe, expect, it, vi } from "vitest";
import { DawnIngest } from "./dawn-ws.ts";

/* Every sink method a spy, so a frame's other effects are inert. */
const spies = new Map<string, ReturnType<typeof vi.fn>>();
const sink = (name: string): unknown =>
   new Proxy(
      {},
      {
         get: (_t, k) => {
            const key = `${name}.${String(k)}`;
            if (!spies.has(key)) spies.set(key, vi.fn());
            return spies.get(key);
         }
      }
   );
const sinks = new Proxy({}, { get: (_t, k) => sink(String(k)) });

function setup() {
   spies.clear();
   const ing = new DawnIngest() as unknown as Record<string, any>;
   ing.sinks = sinks;
   const sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
   ing.ws = {
      readyState: WebSocket.OPEN,
      send: (m: string) => sent.push(JSON.parse(m)),
      close: () => {}
   };
   const frame = (type: string, payload: object) => ing.onFrame(JSON.stringify({ type, payload }));
   frame("jobs_snapshot", {
      success: true,
      truncated: false,
      jobs: [{ conversation_id: 9001, title: "Fix it", status: "running", kind: "coding" }]
   });
   ing.convId = 9001;
   ing.showConversation(9001);
   const drawn = (): number[] =>
      (spies.get("conversation.jobEvent")?.mock.calls ?? []).map(
         (c) => (c[0] as { seq: number }).seq
      );
   return { ing, frame, drawn, sent };
}
const step = (seq: number) => ({
   seq,
   kind: "agent_step",
   payload: JSON.stringify({ gw: "progress", text: `step ${seq}` }),
   created_at: 100 + seq
});

describe("following a job", () => {
   it("draws a live step that raced the replay, and the replayed ones before it, once each", () => {
      const { frame, drawn } = setup();
      frame("conversation_event", { conversation_id: 9001, ...step(3) });
      frame("conversation_events", {
         conversation_id: 9001,
         events: [step(1), step(2), step(3)],
         has_more: false,
         last_seq: 3
      });
      expect(drawn()).toEqual([3, 1, 2]);
   });

   it("a reconnect's re-anchor, replaying the trail again, adds nothing already drawn", () => {
      const { ing, frame, drawn } = setup();
      const replay = { conversation_id: 9001, events: [step(1), step(2)], has_more: false };
      frame("conversation_events", replay);
      ing.showConversation(9001); // the re-anchor shows the same conversation again
      frame("conversation_events", { ...replay, events: [step(1), step(2), step(3)] });
      expect(drawn()).toEqual([1, 2, 3]);
   });

   it("resumes a reply in flight only for a job", () => {
      const { ing, frame } = setup();
      frame("stream_resume", { conversation_id: 9001, stream_id: 4, partial: "Half" });
      expect(spies.get("conversation.resumeReply")?.mock.calls).toEqual([["Half"]]);
      ing.convId = 12;
      ing.showConversation(12);
      frame("stream_resume", { conversation_id: 12, stream_id: 2, partial: "Other tab" });
      expect(spies.get("conversation.resumeReply")?.mock.calls).toHaveLength(1);
   });

   it("a reconnect with a job on screen reloads it whole: it may have finished meanwhile", () => {
      const { frame, sent } = setup();
      sent.length = 0;
      frame("session", { token: "t", reconnected: true });
      expect(sent.find((m) => m.type === "attach_conversation")?.payload).toMatchObject({
         conversation_id: 9001,
         last_seq: 0
      });
   });
});
