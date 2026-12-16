/* Following a conversation a reply links: the scroll to its message, the way back while it is on
   screen, the composer's words set aside and brought back, and a refused open leaving nothing. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConversationLinks, toRefs } from "./conversation-links.ts";

const view = {
   markMessage: vi.fn(),
   setBack: vi.fn(),
   setDraftAside: vi.fn(),
   bringDraftBack: vi.fn()
};
let here = { id: 42, title: "Smoke test notes" };
const load = vi.fn();
let online = true;
const links = () =>
   new ConversationLinks(
      () => ({ conversation: view }) as never,
      load,
      () => here,
      () => online
   );
/* The core drawing a conversation, as a load's answer does. */
const shown = (l: ConversationLinks, id: number, title = "") => {
   here = { id, title };
   l.shown(id);
};
const ref = (conversationId: number, msgId = 0) => ({
   conversationId,
   msgId,
   title: "Garden plans",
   words: "the garden chat"
});

beforeEach(() => {
   vi.clearAllMocks();
   here = { id: 42, title: "Smoke test notes" };
   online = true;
});

describe("conversation links", () => {
   it("opens the linked conversation at its message, with the way back", () => {
      const l = links();
      shown(l, 42, "Smoke test notes");
      l.open(ref(7, 5012));
      expect(view.setDraftAside).toHaveBeenCalledWith(42);
      expect(load).toHaveBeenCalledWith(7);
      shown(l, 7, "Garden plans");
      expect(view.markMessage).toHaveBeenCalledWith(5012);
      expect(view.setBack).toHaveBeenLastCalledWith("Smoke test notes");
      /* A reconnect redrawing the same conversation keeps the bar. */
      l.shown(7);
      expect(view.setBack).toHaveBeenLastCalledWith("Smoke test notes");
      /* Back: the words come back, the bar goes. */
      l.goBack();
      expect(load).toHaveBeenLastCalledWith(42);
      shown(l, 42, "Smoke test notes");
      expect(view.bringDraftBack).toHaveBeenLastCalledWith(42);
      expect(view.setBack).toHaveBeenLastCalledWith(null);
   });

   it("a second click while the open is on its way only changes where it lands", () => {
      const l = links();
      shown(l, 42);
      l.open(ref(7));
      l.open(ref(7, 12));
      expect(load).toHaveBeenCalledTimes(1);
      shown(l, 7);
      expect(view.markMessage).toHaveBeenCalledWith(12);
   });

   it("does nothing while DAWN can't be reached: the words stay put", () => {
      const l = links();
      shown(l, 42);
      online = false;
      l.open(ref(7));
      expect(load).not.toHaveBeenCalled();
      expect(view.setDraftAside).not.toHaveBeenCalled();
   });

   it("only scrolls for the conversation already on screen", () => {
      const l = links();
      shown(l, 42);
      l.open(ref(42, 9));
      expect(load).not.toHaveBeenCalled();
      expect(view.markMessage).toHaveBeenCalledWith(9);
   });

   it("drops the way back once the view leaves by any route", () => {
      const l = links();
      shown(l, 42, "Smoke test notes");
      l.open(ref(7));
      shown(l, 7);
      shown(l, 99); // the picker
      expect(view.setBack).toHaveBeenLastCalledWith(null);
      expect(view.markMessage).not.toHaveBeenCalled();
   });

   it("a refused open keeps the view and gives the words back", () => {
      const l = links();
      shown(l, 42);
      l.open(ref(7, 3));
      l.refused(7);
      expect(view.bringDraftBack).toHaveBeenCalledWith(42);
      /* Opened later from the picker: no mark, no bar. */
      shown(l, 7);
      expect(view.markMessage).not.toHaveBeenCalled();
      expect(view.setBack).toHaveBeenLastCalledWith(null);
   });

   it("reads DAWN's list: ids above zero, at most eight", () => {
      expect(
         toRefs([
            { conversation_id: 7, msg_id: 12, title: "Garden plans", words: "there" },
            { conversation_id: 0, title: "x" },
            { conversation_id: 9 }
         ])
      ).toEqual([
         { conversationId: 7, msgId: 12, title: "Garden plans", words: "there" },
         { conversationId: 9, msgId: 0, title: "", words: "" }
      ]);
      expect(
         toRefs(Array.from({ length: 12 }, (_, i) => ({ conversation_id: i + 1 })))
      ).toHaveLength(8);
      expect(toRefs("nope")).toEqual([]);
   });
});
