// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DawnIngest } from "./dawn-ws.ts";
import { setAppLogins } from "../util/dawn-app.ts";
import {
   CONVERSATION_ID,
   SCENARIOS,
   answerFrame,
   connectFrames
} from "../../tests/fake-dawn/scenarios.ts";

/* What the conversation's context carries (DAWN's context_items) reaches the reactor: from a
   loaded conversation, after the switch that clears the last one's, and from a
   context_items_changed only for the conversation on screen. */

class FakeSocket {
   static last: FakeSocket | null = null;
   static readonly OPEN = 1;
   readyState = 0;
   binaryType = "";
   readonly sent: Array<{ type: string; payload?: Record<string, unknown> }> = [];
   onopen: (() => void) | null = null;
   onmessage: ((ev: { data: string }) => void) | null = null;
   onclose: ((ev: unknown) => void) | null = null;
   onerror: (() => void) | null = null;
   constructor(
      readonly url: string,
      readonly protocol: string
   ) {
      FakeSocket.last = this;
   }
   send(t: string): void {
      this.sent.push(JSON.parse(t));
   }
   close(): void {}
}

let ing: Record<string, any> | null = null;
let carried: string[][] = [];
beforeEach(() => {
   localStorage.clear();
   setAppLogins(false);
   carried = [];
   vi.stubGlobal("WebSocket", FakeSocket);
   vi.stubGlobal("__APP_VERSION__", "0.0.0-test");
   vi.spyOn(console, "debug").mockImplementation(() => {});
});
afterEach(() => {
   ing?.dispose();
   ing = null;
   vi.restoreAllMocks();
   vi.unstubAllGlobals();
});

/* Sinks that accept every call; the reactor's carried sets are recorded. */
const noop = new Proxy({}, { get: () => () => undefined });
const sinks = new Proxy(
   {},
   {
      get: (_t, name) =>
         name === "reactor"
            ? new Proxy(
                 {},
                 {
                    get: (_r, m) =>
                       m === "setCarried" ? (ids: string[]) => carried.push([...ids]) : () => {}
                 }
              )
            : noop
   }
);

function connected(): FakeSocket {
   ing = new DawnIngest();
   ing.start(sinks);
   ing.openSocket();
   const ws = FakeSocket.last!;
   ws.readyState = FakeSocket.OPEN;
   ws.onopen!();
   for (const f of connectFrames(SCENARIOS.signedIn)) ws.onmessage!({ data: JSON.stringify(f) });
   return ws;
}

function deliver(ws: FakeSocket, frame: object): void {
   ws.onmessage!({ data: JSON.stringify(frame) });
}

function loaded(id: number, items: string[]): object {
   /* The fake's conversation, under the id asked for (its store holds only the one). */
   const [frame] = answerFrame("load_conversation", { conversation_id: CONVERSATION_ID }) as Array<{
      payload: Record<string, unknown>;
   }>;
   frame.payload.conversation_id = id;
   frame.payload.context_items = items;
   return frame;
}

it("a loaded conversation's set survives the switch that clears the last one's", () => {
   const ws = connected();
   deliver(ws, loaded(CONVERSATION_ID, ["fact:1"]));
   deliver(ws, loaded(CONVERSATION_ID + 1, ["fact:9"]));
   expect(carried.slice(-2)).toEqual([[], ["fact:9"]]);
});

it("reloads the conversation on a reconnect to its own session, to read the set again", () => {
   const ws = connected();
   deliver(ws, loaded(CONVERSATION_ID, ["fact:1"]));
   ing!.openSocket();
   const again = FakeSocket.last!;
   again.readyState = FakeSocket.OPEN;
   again.onopen!();
   const session = { token: "0".repeat(32), reconnected: true, sessionId: 2 };
   for (const f of connectFrames(SCENARIOS.signedIn, session)) deliver(again, f);
   const types = again.sent.map((m) => m.type);
   expect(types).toContain("load_conversation");
   expect(types).not.toContain("set_active_conversation");
   expect(ws).not.toBe(again);
});

it("takes context_items_changed only for the conversation on screen", () => {
   const ws = connected();
   deliver(ws, loaded(CONVERSATION_ID, ["fact:1"]));
   const before = carried.length;
   deliver(ws, { type: "context_items_changed", conversation_id: 999, context_items: [] });
   expect(carried.length).toBe(before);
   deliver(ws, {
      type: "context_items_changed",
      conversation_id: CONVERSATION_ID,
      context_items: ["fact:3"]
   });
   expect(carried.at(-1)).toEqual(["fact:3"]);
});

it("keeps what's known when a turn or a load says nothing of the set", () => {
   const ws = connected();
   deliver(ws, loaded(CONVERSATION_ID, ["fact:1"]));
   const before = carried.length;
   /* Another tab's turn on this conversation: its context_injection has no context_items. */
   deliver(ws, {
      type: "context_injection",
      conversation_id: CONVERSATION_ID,
      turn_id: 7,
      items: [{ item_id: "fact:5", score: 0.5 }]
   });
   expect(carried.length).toBe(before);
});
