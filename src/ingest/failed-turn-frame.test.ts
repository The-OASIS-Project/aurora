// @vitest-environment jsdom
/* failed_turns_marked: a user row's `failed`, and turn_failed for the conversation on screen, its
   provider's words kept in a notice once their stand-in goes. */

import { describe, expect, it, vi } from "vitest";
import { DawnIngest } from "./dawn-ws.ts";
import { toFailed } from "./reasoning-wire.ts";

describe("a user row's failed", () => {
   it("reads the reason, and a wordless ending's reasoning only", () => {
      expect(toFailed({ reason: "error" })).toEqual({ reason: "error" });
      expect(
         toFailed({ reason: "no_reply", reasoning: { provider: "claude", content: "Hmm." } })
            ?.reasoning
      ).toBeDefined();
      expect(
         toFailed({ reason: "error", reasoning: { provider: "claude", content: "x" } })
      ).toEqual({
         reason: "error"
      });
      expect(toFailed({ reason: "nope" })).toBeUndefined();
      expect(toFailed(undefined)).toBeUndefined();
   });
});

describe("turn_failed", () => {
   function setup() {
      const turnFailed = vi.fn(() => ["Invalid API key"]);
      const notify = vi.fn();
      const sink = (name: string): unknown =>
         new Proxy(
            {},
            {
               get: (_t, k) =>
                  name === "conversation" && k === "turnFailed"
                     ? turnFailed
                     : name === "notifications" && k === "notify"
                       ? notify
                       : vi.fn()
            }
         );
      const ing = new DawnIngest() as unknown as Record<string, any>;
      ing.sinks = new Proxy({}, { get: (_t, k) => sink(String(k)) });
      ing.drawnConvId = 7;
      const frame = (payload: object) =>
         ing.onFrame(JSON.stringify({ type: "turn_failed", payload }));
      return { turnFailed, notify, frame };
   }

   it("marks the question on screen and keeps the provider's words in a notice", () => {
      const t = setup();
      t.frame({ conversation_id: 7, message_id: 21, reason: "error", client_ref: "p-3" });
      expect(t.turnFailed).toHaveBeenCalledWith(21, "error", "p-3");
      expect(t.notify).toHaveBeenCalledWith(
         expect.objectContaining({ id: "llm-error", summary: "Invalid API key", persist: true })
      );
   });

   it("leaves another conversation's, and an unknown reason, alone", () => {
      const t = setup();
      t.frame({ conversation_id: 8, message_id: 21, reason: "error" });
      t.frame({ conversation_id: 7, message_id: 21, reason: "later" });
      expect(t.turnFailed).not.toHaveBeenCalled();
   });
});
