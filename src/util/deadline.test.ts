// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deadline } from "./deadline.ts";

describe("a request's deadline", () => {
   let now = 0;
   beforeEach(() => {
      vi.useFakeTimers();
      now = 0;
      vi.spyOn(performance, "now").mockImplementation(() => now);
   });
   afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
   });

   it("aborts when the time runs out with the page keeping up", () => {
      const d = deadline(5000);
      now = 5000;
      vi.advanceTimersByTime(5000);
      expect(d.signal.aborted).toBe(true);
      expect((d.signal.reason as DOMException).name).toBe("TimeoutError");
   });

   it("gives the reply another second when the page was too busy to time it", () => {
      const d = deadline(5000);
      now = 7500; // the timer ran 2.5 s late: the page was busy
      vi.advanceTimersByTime(5000);
      expect(d.signal.aborted).toBe(false);
      now = 8500; // on time now: this one counts
      vi.advanceTimersByTime(1000);
      expect(d.signal.aborted).toBe(true);
   });

   it("grants that second only once, however late the page keeps running", () => {
      const d = deadline(5000);
      now = 7500;
      vi.advanceTimersByTime(5000); // late: the one grace
      now = 12_000; // late again (a throttled tab): no second grace
      vi.advanceTimersByTime(1000);
      expect(d.signal.aborted).toBe(true);
   });

   it("stops when the request is done, after a grace too", () => {
      const d = deadline(5000);
      now = 7500;
      vi.advanceTimersByTime(5000); // late: a grace
      d.done();
      now = 8500;
      vi.advanceTimersByTime(1000);
      expect(d.signal.aborted).toBe(false);
   });

   it("stops when the request is done", () => {
      const d = deadline(5000);
      d.done();
      now = 5000;
      vi.advanceTimersByTime(5000);
      expect(d.signal.aborted).toBe(false);
   });
});
