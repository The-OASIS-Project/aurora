// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DawnIngest } from "./dawn-ws.ts";
import { setAppLogins } from "../util/dawn-app.ts";

/* A typed turn going out, and what comes back for it, driven the way the composer and DAWN's
   frames drive them: the turn itself (a new chat's first message opening its conversation, the
   conversation it's tagged with, its turn ref), its echo, each way DAWN refuses a turn (the draft
   given back, or a plain notice when DAWN doesn't say which turn), and the live tool steps. */

type Sent = { type: string; payload?: Record<string, unknown> };
type Call = { sink: string; method: string; args: unknown[] };
let ing: Record<string, any> | null = null;
let sent: Sent[] = [];
let calls: Call[] = [];
/* What the conversation view's rejectTurn answers: the held turn's text it gave back, or null. */
let held: string | null = "hello there";

beforeEach(() => {
   localStorage.clear();
   setAppLogins(false);
   sent = [];
   calls = [];
   held = "hello there";
   vi.spyOn(console, "debug").mockImplementation(() => {});
   vi.spyOn(console, "warn").mockImplementation(() => {});
   vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
   ing?.dispose();
   ing = null;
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
                     if (method === "rejectTurn") return held;
                     return undefined;
                  }
            }
         )
   }
);

/* Connected, the handshake confirmed, with these behaviour flags. */
function connect(features: string[] = []): void {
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
   ing.serverFeatures = new Set(features);
   calls = []; // start()'s own link-status setup isn't what's tested
}
const frame = (type: string, payload: Record<string, unknown>): void =>
   ing!.onFrame(JSON.stringify({ type, payload }));
const called = (sink: string, method: string): unknown[][] =>
   calls.filter((c) => c.sink === sink && c.method === method).map((c) => c.args);
const refusals = (): unknown[] => called("conversation", "noteRefusal").map((a) => a[0]);
const textSent = (): Sent[] => sent.filter((m) => m.type === "text");

describe("a typed turn going out", () => {
   it("isn't sent on a dead link, and says why", () => {
      connect();
      ing!.capsSynced = false; // the socket is open, but DAWN hasn't confirmed the session
      ing!.submit("hello");
      expect(textSent()).toEqual([]);
      expect(
         called("notifications", "notify").map((a) => (a[0] as { summary: string }).summary)
      ).toEqual(["Not connected to DAWN - message not sent."]);
   });

   it("a new chat's first message opens its conversation first, titled from the message", () => {
      connect();
      ing!.submit("Plan the garden for spring");
      expect(sent.map((m) => m.type)).toEqual(["new_conversation", "text"]);
      expect(sent[0].payload).toMatchObject({
         save_current: true,
         title: "Plan the garden for spring"
      });
      expect(sent[1].payload).toEqual({ text: "Plan the garden for spring" }); // no id: DAWN fills it
   });

   it("is tagged with the conversation on screen, and carries its ref only where DAWN reads it", () => {
      connect(["turn_refs"]);
      ing!.loadConversation(42);
      sent = [];
      ing!.submit("next", { turnRef: "5" });
      expect(textSent()[0].payload).toEqual({ text: "next", conversation_id: 42, client_ref: "5" });
      ing!.dispose();
      sent = [];
      connect(); // an older DAWN, no turn refs
      ing!.loadConversation(42);
      ing!.submit("next", { turnRef: "6" });
      expect(textSent()[0].payload).toEqual({ text: "next", conversation_id: 42 });
   });

   it("its own echo isn't drawn twice; a spoken turn's is drawn", () => {
      connect();
      ing!.loadConversation(42);
      ing!.submit("hello there");
      frame("transcript", {
         role: "user",
         text: "hello there",
         message_id: 10,
         conversation_id: 42
      });
      expect(called("conversation", "showUser")).toEqual([]);
      expect(called("conversation", "noteMessageId")).toContainEqual([10]);
      frame("transcript", {
         role: "user",
         text: "what's the weather",
         message_id: 11,
         conversation_id: 42
      });
      expect(called("conversation", "showUser")).toEqual([["what's the weather", 11, undefined]]);
   });
});

/* DAWN's own TURN_QUEUE_FULL text (webui_text_processing.c); built so this source has no em dash. */
const QUEUE_FULL = `You have too many messages queued ${String.fromCharCode(0x2014)} wait for the current reply.`;

/* After a refusal, the refused turn's echo record is gone: the same words spoken next are drawn,
   not swallowed as the refused turn's echo. */
function expectEchoDropped(): void {
   calls = [];
   frame("transcript", { role: "user", text: "hello there", message_id: 99, conversation_id: 42 });
   expect(called("conversation", "showUser")).toEqual([["hello there", 99, undefined]]);
}

describe("DAWN refusing a turn", () => {
   it("names a held turn: its draft comes back with the reason, not a red error", () => {
      connect(["turn_refs"]);
      ing!.loadConversation(42);
      ing!.submit("hello there", { turnRef: "5" });
      calls = [];
      frame("error", {
         code: "IMAGE_LIMIT",
         message: "Too many images",
         client_ref: "5",
         severity: "error"
      });
      expect(called("conversation", "rejectTurn")).toEqual([[{ ref: "5" }, false]]);
      expect(refusals()).toEqual(["Message not sent: Too many images"]);
      expect(called("reactor", "setState")).not.toContainEqual(["error"]);
      expectEchoDropped();
      calls = [];
      frame("error", { code: "INFO_X", message: "fyi", client_ref: "5", severity: "info" });
      expect(called("conversation", "rejectTurn")).toEqual([]); // a notice is never a refusal
   });

   it("with turn refs, one naming no held turn only says a message wasn't sent", () => {
      connect(["turn_refs"]);
      held = null; // its hold is gone (a link loss, a switch), or it was a voice turn
      frame("error", {
         code: "TURN_QUEUE_FULL",
         message: QUEUE_FULL,
         client_ref: "9",
         severity: "error"
      });
      expect(refusals()).toEqual([`A message wasn't sent: ${QUEUE_FULL}`]);
      expect(called("conversation", "releaseTurns")).toEqual([]);
   });

   it("a busy DAWN without turn refs: every hold released, its trailing error swallowed once", () => {
      connect();
      const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
      frame("error", { code: "TURN_QUEUE_FULL", message: QUEUE_FULL, severity: "error" });
      expect(called("conversation", "releaseTurns")).toHaveLength(1);
      expect(refusals()).toEqual(["DAWN is busy - a message wasn't sent. Try again in a moment."]);
      now.mockReturnValue(10_500); // DAWN's follow-up, right after
      frame("error", { code: "PROCESSING_ERROR", message: "Failed to process", severity: "error" });
      expect(called("conversation", "showError")).toEqual([]);
      now.mockReturnValue(11_000); // another one: a real error, shown
      frame("error", { code: "PROCESSING_ERROR", message: "Failed to process", severity: "error" });
      expect(called("conversation", "showError")).toEqual([
         ["Failed to process", false, undefined]
      ]);
      frame("error", { code: "TURN_QUEUE_FULL", message: QUEUE_FULL, severity: "error" });
      now.mockReturnValue(13_500); // a processing error well after a busy refusal isn't its follow-up
      frame("error", { code: "PROCESSING_ERROR", message: "Late failure", severity: "error" });
      expect(called("conversation", "showError").at(-1)).toEqual([
         "Late failure",
         false,
         undefined
      ]);
   });

   it("an empty turn gives back the newest turn", () => {
      connect();
      ing!.loadConversation(42);
      ing!.submit("hello there");
      calls = [];
      frame("error", { code: "EMPTY_MESSAGE", message: "Message is empty", severity: "error" });
      expect(called("conversation", "rejectTurn")).toEqual([["newest", false]]);
      expect(refusals()).toEqual(["Message not sent: it was empty."]);
      expectEchoDropped();
   });

   it("a bad turn ref (it names no turn) gives back the newest turn", () => {
      connect(["turn_refs"]);
      ing!.loadConversation(42);
      ing!.submit("hello there", { turnRef: "5" });
      calls = [];
      frame("error", {
         code: "INVALID_CLIENT_REF",
         message: "client_ref must be 1 to 64 printable ASCII characters",
         severity: "error"
      });
      expect(called("conversation", "rejectTurn")).toEqual([["newest", false]]);
      expect(refusals()).toEqual(["Message not sent - please try again."]);
      expectEchoDropped();
   });

   it("an image refusal gives back the image turn, re-uploading when the upload expired", () => {
      connect();
      ing!.loadConversation(42);
      ing!.submit("hello there");
      calls = [];
      frame("error", { code: "IMAGE_UNAVAILABLE", message: "Image expired", severity: "error" });
      expect(called("conversation", "rejectTurn")).toEqual([["image", true]]);
      expect(refusals()).toEqual(["Message not sent: Image expired"]);
      expectEchoDropped();
      calls = [];
      frame("error", {
         code: "IMAGE_ERROR",
         message: "Couldn't read the image",
         severity: "error"
      });
      expect(called("conversation", "rejectTurn")).toEqual([["image", false]]);
   });
});

describe("live tool steps", () => {
   it("draw pills for the conversation on screen only", () => {
      connect();
      ing!.loadConversation(42);
      const step = (conv: number, kind: string, body: unknown): void =>
         frame("tool_step", {
            conversation_id: conv,
            kind,
            payload: typeof body === "string" ? body : JSON.stringify(body)
         });
      step(42, "tool_call", { tool: "search", tool_call_id: "t1", iter: 0, args: { q: "rain" } });
      step(42, "tool_result", { tool: "search", tool_call_id: "t1", result: "wet", error: true });
      step(7, "tool_call", { tool: "elsewhere", tool_call_id: "t2" }); // another conversation's
      step(42, "tool_call", "not json"); // garbled: a generic pill, no detail
      expect(called("conversation", "toolCall")).toEqual([
         [{ id: "t1", name: "search", args: '{"q":"rain"}', iter: 0 }],
         [{ id: "", name: "tool", args: undefined, iter: undefined }]
      ]);
      expect(called("conversation", "toolResult")).toEqual([["t1", "wet", true]]);
   });
});
