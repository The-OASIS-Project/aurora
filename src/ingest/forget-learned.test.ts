// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DawnIngest } from "./dawn-ws.ts";
import { setAppLogins } from "../util/dawn-app.ts";

/* Forgetting what a conversation taught memory, driven the way the dialogs and DAWN's frames
   drive it: the offer after a conversation goes private (conversation_learned, re-asked while
   DAWN is busy), and the forget itself (forget_conversation_memories): its sticky card, its
   reply, its failure with Retry, and the reply that never comes. */

type Sent = { type: string; payload?: Record<string, unknown> };
type Call = { sink: string; method: string; args: unknown[] };
type Notice = {
   id: string;
   summary: string;
   sticky?: boolean;
   persist?: boolean;
   tone?: string;
   actions?: Array<{ id: string; label: string }>;
};
let ing: Record<string, any> | null = null;
let sent: Sent[] = [];
let calls: Call[] = [];

beforeEach(() => {
   vi.useFakeTimers();
   localStorage.clear();
   setAppLogins(false);
   sent = [];
   calls = [];
   vi.spyOn(console, "debug").mockImplementation(() => {});
   vi.spyOn(console, "warn").mockImplementation(() => {});
   vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
   ing?.dispose();
   ing = null;
   vi.useRealTimers();
   vi.restoreAllMocks();
});

const sinks = new Proxy(
   {},
   {
      get: (_t, sink) =>
         new Proxy(
            {},
            {
               get:
                  (_u, method) =>
                  (...args: unknown[]) => {
                     calls.push({ sink: String(sink), method: String(method), args });
                     return undefined;
                  }
            }
         )
   }
);

/* Connected, the handshake confirmed, viewing conversation 42 (private unless said). */
function connect(opts: { private?: boolean } = {}): void {
   ing = new DawnIngest();
   ing.start(sinks);
   ing.ws = {
      readyState: WebSocket.OPEN,
      send: (t: unknown) => {
         if (typeof t === "string") sent.push(JSON.parse(t) as Sent);
      },
      close: () => {}
   };
   ing.capsSynced = true;
   ing.serverFeatures = new Set<string>();
   ing.loadConversation(42);
   ing.isPrivate = opts.private ?? true; // as DAWN's set_private_response leaves it
   sent = [];
   calls = [];
}
const frame = (type: string, payload: Record<string, unknown>): void =>
   ing!.onFrame(JSON.stringify({ type, payload }));
const called = (sink: string, method: string): unknown[][] =>
   calls.filter((c) => c.sink === sink && c.method === method).map((c) => c.args);
const notices = (): Notice[] => called("notifications", "notify").map((a) => a[0] as Notice);
const sentOf = (type: string): Sent[] => sent.filter((m) => m.type === type);
const learned = (payload: Record<string, unknown>): void =>
   frame("conversation_learned", { conversation_id: 42, success: true, ...payload });

describe("the offer to forget what a private conversation taught", () => {
   it("is made for the conversation on screen, with its counts and the assistant's name", () => {
      connect();
      frame("get_config_response", { config: { general: { ai_name: "friday" } } });
      calls = [];
      learned({
         memories: 3,
         facts: 2,
         outdated: 0,
         summaries: 1,
         preferences: 0,
         relations: 0,
         restored: 0
      });
      const offers = called("memoryForget", "offerForgetLearned");
      expect(offers).toHaveLength(1);
      const [cid, counts, name, stillValid] = offers[0] as [number, unknown, string, () => boolean];
      expect([cid, counts, name]).toEqual([
         42,
         { memories: 3, outdated: 0, relations: 0 },
         "Friday"
      ]);
      /* It asks again as the dialog acts: still this conversation, still private. */
      expect(stillValid()).toBe(true);
      ing!.isPrivate = false;
      expect(stillValid()).toBe(false);
   });

   it("isn't made when nothing was learned, for another conversation, or once it's public", () => {
      connect();
      learned({ memories: 0, outdated: 0, relations: 0 });
      learned({ conversation_id: 7, memories: 2 });
      ing!.isPrivate = false;
      learned({ memories: 2 });
      expect(called("memoryForget", "offerForgetLearned")).toEqual([]);
   });

   it("counts outdated versions and connections too", () => {
      connect();
      learned({ memories: -1, outdated: 1 }); // a bad count reads as none
      learned({ memories: "x", relations: 2 });
      expect(called("memoryForget", "offerForgetLearned").map((a) => a[1])).toEqual([
         { memories: 0, outdated: 1, relations: 0 },
         { memories: 0, outdated: 0, relations: 2 }
      ]);
   });

   it("a failed count offers nothing and sends nothing", () => {
      connect();
      frame("conversation_learned", { conversation_id: 42, success: false });
      vi.advanceTimersByTime(60_000);
      expect(called("memoryForget", "offerForgetLearned")).toEqual([]);
      expect(sent).toEqual([]);
   });

   it("while DAWN is busy, re-asks every 5 s, at most 12 times", () => {
      connect();
      const busy = (): void =>
         frame("conversation_learned", { conversation_id: 42, success: false, busy: true });
      for (let i = 0; i < 12; i++) {
         busy();
         vi.advanceTimersByTime(4_999);
         expect(sentOf("conversation_learned_request")).toHaveLength(i);
         vi.advanceTimersByTime(1);
         expect(sentOf("conversation_learned_request")).toHaveLength(i + 1);
      }
      expect(sentOf("conversation_learned_request")[0].payload).toEqual({ conversation_id: 42 });
      busy(); // the 13th busy: given up
      vi.advanceTimersByTime(60_000);
      expect(sentOf("conversation_learned_request")).toHaveLength(12);
      /* The answer that finally comes still offers, and a new chain starts with the full budget. */
      learned({ memories: 1 });
      expect(called("memoryForget", "offerForgetLearned")).toHaveLength(1);
      busy();
      vi.advanceTimersByTime(5_000);
      expect(sentOf("conversation_learned_request")).toHaveLength(13);
   });

   it("a re-ask due on a dead link isn't sent", () => {
      connect();
      frame("conversation_learned", { conversation_id: 42, success: false, busy: true });
      ing!.capsSynced = false;
      vi.advanceTimersByTime(5_000);
      expect(sent).toEqual([]);
      /* Back on the link, the chain starts with the full budget. */
      ing!.capsSynced = true;
      for (let i = 0; i < 12; i++) {
         frame("conversation_learned", { conversation_id: 42, success: false, busy: true });
         vi.advanceTimersByTime(5_000);
      }
      expect(sentOf("conversation_learned_request")).toHaveLength(12);
   });

   it("a count that comes through mid-chain resets the budget", () => {
      connect();
      const busy = (): void =>
         frame("conversation_learned", { conversation_id: 42, success: false, busy: true });
      for (let i = 0; i < 3; i++) {
         busy();
         vi.advanceTimersByTime(5_000);
      }
      learned({ memories: 1 });
      for (let i = 0; i < 13; i++) {
         busy();
         vi.advanceTimersByTime(5_000);
      }
      expect(sentOf("conversation_learned_request")).toHaveLength(3 + 12);
   });
});

describe("forgetting what a conversation taught", () => {
   it("shows a sticky card and sends the forget", () => {
      connect();
      ing!.forgetConversationMemories(42);
      expect(sentOf("forget_conversation_memories")).toEqual([
         { type: "forget_conversation_memories", payload: { conversation_id: 42 } }
      ]);
      expect(notices()).toEqual([
         { id: "memory-forget", kind: "memory", summary: "Forgetting…", sticky: true }
      ]);
   });

   it("a second forget while one runs isn't sent; it says why", () => {
      connect();
      ing!.forgetConversationMemories(42);
      calls = [];
      ing!.forgetConversationMemories(7);
      expect(sentOf("forget_conversation_memories")).toHaveLength(1);
      expect(notices().at(-1)).toMatchObject({
         id: "memory-forget-busy",
         summary: "A forget is already running; try again when it finishes"
      });
      expect(called("notifications", "remove")).toEqual([]); // the running one's card stays
      calls = [];
      frame("forget_conversation_memories_response", {
         conversation_id: 42,
         success: true,
         memories: 2
      });
      expect(notices().map((n) => n.summary)).toEqual(["Forgot 2 memories"]);
   });

   it("says what it forgot, replacing the card", () => {
      connect();
      const reply = (r: Record<string, unknown>): void => {
         ing!.forgetConversationMemories(42);
         calls = [];
         frame("forget_conversation_memories_response", {
            conversation_id: 42,
            success: true,
            ...r
         });
      };
      reply({ memories: 1 });
      expect(called("notifications", "remove")).toContainEqual(["memory-forget"]);
      expect(notices().map((n) => n.summary)).toEqual(["Forgot 1 memory"]);
      reply({ memories: 4, outdated: 1 });
      expect(notices().map((n) => n.summary)).toEqual(["Forgot 4 memories"]);
      reply({ memories: 0, relations: 2 });
      expect(notices().map((n) => n.summary)).toEqual(["Forgot older versions and connections"]);
      reply({ memories: 0 });
      expect(notices().map((n) => n.summary)).toEqual(["Nothing left to forget"]);
   });

   it("a refused forget shows DAWN's reason with Retry, and Retry sends the same forget", () => {
      connect();
      ing!.forgetConversationMemories(42);
      calls = [];
      frame("forget_conversation_memories_response", {
         conversation_id: 42,
         success: false,
         error: "Still working on a previous request; try again shortly"
      });
      expect(notices()).toEqual([
         expect.objectContaining({
            id: "memory-forget",
            summary: "Still working on a previous request; try again shortly",
            tone: "attention",
            persist: true,
            actions: [
               { id: "retry", label: "Retry" },
               { id: "dismiss", label: "Dismiss" }
            ]
         })
      ]);
      sent = [];
      ing!.noticeAction("memory-forget", "retry");
      expect(sentOf("forget_conversation_memories")).toEqual([
         { type: "forget_conversation_memories", payload: { conversation_id: 42 } }
      ]);
   });

   it("Dismiss on a failed forget sends nothing, and a later Retry has nothing to resend", () => {
      connect();
      ing!.forgetConversationMemories(42);
      frame("forget_conversation_memories_response", {
         conversation_id: 42,
         success: false,
         error: "Memory is still being saved from this conversation; try again in a minute"
      });
      sent = [];
      ing!.noticeAction("memory-forget", "dismiss");
      ing!.noticeAction("memory-forget", "retry");
      expect(sent).toEqual([]);
   });

   it("a refusal without a reason still says it failed", () => {
      connect();
      ing!.forgetConversationMemories(42);
      frame("forget_conversation_memories_response", { conversation_id: 42, success: false });
      expect(notices().at(-1)?.summary).toBe("Could not forget memories");
   });

   it("on a dead link it isn't sent, and offers Retry", () => {
      connect();
      ing!.capsSynced = false;
      ing!.forgetConversationMemories(42);
      expect(sentOf("forget_conversation_memories")).toEqual([]);
      expect(notices().at(-1)).toMatchObject({
         summary: "Cannot forget memories: not connected",
         actions: [
            { id: "retry", label: "Retry" },
            { id: "dismiss", label: "Dismiss" }
         ]
      });
      ing!.capsSynced = true; // back on the link
      ing!.noticeAction("memory-forget", "retry");
      expect(sentOf("forget_conversation_memories")).toEqual([
         { type: "forget_conversation_memories", payload: { conversation_id: 42 } }
      ]);
   });

   it("a reply for a forget this tab didn't send is ignored", () => {
      connect();
      ing!.forgetConversationMemories(42);
      calls = [];
      frame("forget_conversation_memories_response", {
         conversation_id: 7,
         success: true,
         memories: 3
      });
      expect(calls).toEqual([]);
   });

   it("no reply in 150 s says so, and another forget may then go out", () => {
      connect();
      ing!.forgetConversationMemories(42);
      vi.advanceTimersByTime(149_999);
      expect(notices()).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(notices().at(-1)).toMatchObject({
         summary: "No reply to the forget request; check the Memory panel before retrying",
         persist: true
      });
      expect(notices().at(-1)?.actions).toBeUndefined();
      ing!.noticeAction("memory-forget", "retry"); // nothing to resend
      expect(sentOf("forget_conversation_memories")).toHaveLength(1);
      /* It's no longer running: another forget may go out. */
      ing!.forgetConversationMemories(7);
      expect(sentOf("forget_conversation_memories")).toHaveLength(2);
      calls = [];
      /* The first one's late reply, while the new one runs, is no longer its to answer. */
      frame("forget_conversation_memories_response", {
         conversation_id: 42,
         success: true,
         memories: 5
      });
      expect(calls).toEqual([]);
      frame("forget_conversation_memories_response", {
         conversation_id: 7,
         success: true,
         memories: 2
      });
      expect(notices().map((n) => n.summary)).toEqual(["Forgot 2 memories"]);
   });

   it("the late reply to a timed-out forget still confirms it", () => {
      connect();
      ing!.forgetConversationMemories(42);
      vi.advanceTimersByTime(150_000);
      calls = [];
      frame("forget_conversation_memories_response", {
         conversation_id: 42,
         success: true,
         memories: 5
      });
      expect(notices().map((n) => n.summary)).toEqual(["Forgot 5 memories"]);
   });

   it("a timed-out forget's late reply doesn't answer a new forget that couldn't go out", () => {
      connect();
      ing!.forgetConversationMemories(42);
      vi.advanceTimersByTime(150_000);
      ing!.capsSynced = false;
      ing!.forgetConversationMemories(7); // "not connected", with Retry
      calls = [];
      frame("forget_conversation_memories_response", {
         conversation_id: 42,
         success: true,
         memories: 5
      });
      expect(calls).toEqual([]);
   });

   it("closing Aurora ends its timers: no late card or re-ask", () => {
      connect();
      frame("conversation_learned", { conversation_id: 42, success: false, busy: true });
      ing!.forgetConversationMemories(42);
      ing!.dispose();
      expect(vi.getTimerCount()).toBe(0);
      calls = [];
      sent = [];
      vi.advanceTimersByTime(200_000);
      expect(calls).toEqual([]);
      expect(sent).toEqual([]);
      ing = null;
   });
});
