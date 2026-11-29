// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginExpiry } from "./login-expiry.ts";
import { DawnIngest } from "./dawn-ws.ts";
import { setAppLogins } from "../util/dawn-app.ts";

/* The warning before this login ends: a card ten minutes before DAWN's expires_at, gone when the
   end moves. */

type Notice = { id: string; summary: string; detail?: string; tone?: string; persist?: boolean };
let notified: Notice[] = [];
let removed: string[] = [];
const notifications = {
   notify: (n: Notice) => notified.push(n),
   remove: (id: string) => removed.push(id)
};

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0); // 12:00 UTC
const MIN = 60_000;
const sec = (ms: number): number => ms / 1000;

beforeEach(() => {
   vi.useFakeTimers();
   vi.setSystemTime(NOW);
   notified = [];
   removed = [];
});
afterEach(() => {
   vi.useRealTimers();
   vi.restoreAllMocks();
});

const make = (tz = "UTC"): LoginExpiry =>
   new LoginExpiry({ sinks: () => ({ notifications }), timeZone: () => tz });

describe("the login-expiry warning", () => {
   it("shows ten minutes before the end, not before, with the time in the user's zone", () => {
      const le = make("America/New_York");
      le.note(sec(NOW + 60 * MIN)); // ends 13:00 UTC = 8:00 AM in New York
      vi.advanceTimersByTime(49 * MIN);
      expect(notified).toEqual([]);
      vi.advanceTimersByTime(MIN);
      expect(notified).toHaveLength(1);
      expect(notified[0]).toMatchObject({
         id: "login-expiry",
         tone: "attention",
         persist: true,
         detail: "You'll be asked to sign in again then."
      });
      expect(notified[0].summary).toMatch(/^Your login ends at 8:00\sAM$/);
      le.dispose();
   });

   it("shows at once when the end is already under ten minutes away, and not once it's past", () => {
      const le = make();
      le.note(sec(NOW + 5 * MIN));
      vi.advanceTimersByTime(0);
      expect(notified).toHaveLength(1);
      const late = make();
      late.note(sec(NOW - MIN));
      vi.advanceTimersByTime(60 * MIN);
      expect(notified).toHaveLength(1); // nothing more from the past one
      le.dispose();
      late.dispose();
   });

   it("a far end (the 30-day cap) warns on time, and then nothing keeps running", () => {
      const le = make();
      le.note(sec(NOW + 30 * 24 * 60 * MIN));
      vi.advanceTimersByTime(30 * 24 * 60 * MIN - 11 * MIN);
      expect(notified).toEqual([]);
      vi.advanceTimersByTime(MIN);
      expect(notified).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
      le.dispose();
   });

   it("when the end moves on, the card goes and the new end is what counts", () => {
      const le = make();
      le.note(sec(NOW + 5 * MIN));
      vi.advanceTimersByTime(0);
      expect(notified).toHaveLength(1);
      le.note(sec(NOW + 7 * 24 * 60 * MIN)); // used: a week on
      expect(removed).toEqual(["login-expiry"]);
      vi.advanceTimersByTime(24 * 60 * MIN);
      expect(notified).toHaveLength(1);
      le.dispose();
   });

   it("a moved end before the warning only reschedules it", () => {
      const le = make();
      le.note(sec(NOW + 60 * MIN));
      le.note(sec(NOW + 120 * MIN));
      expect(removed).toEqual([]);
      vi.advanceTimersByTime(60 * MIN);
      expect(notified).toEqual([]); // the old warning time passed quietly
      vi.advanceTimersByTime(50 * MIN);
      expect(notified).toHaveLength(1);
      le.dispose();
   });

   it("the same end again changes nothing: a dismissed card stays dismissed", () => {
      const le = make();
      le.note(sec(NOW + 5 * MIN));
      vi.advanceTimersByTime(0);
      for (let i = 0; i < 20; i++) {
         le.note(sec(NOW + 5 * MIN)); // every pong repeats it
         vi.advanceTimersByTime(10_000);
      }
      expect(notified).toHaveLength(1);
      expect(removed).toEqual([]);
      le.dispose();
   });

   it("after the computer sleeps through the warning time, it shows within a minute of waking", () => {
      const le = make();
      le.note(sec(NOW + 3 * 24 * 60 * MIN));
      vi.advanceTimersByTime(60 * MIN);
      /* Asleep: the wall clock jumps, the timers don't run. No frame says it woke. */
      vi.setSystemTime(NOW + 3 * 24 * 60 * MIN - 5 * MIN);
      expect(notified).toEqual([]);
      vi.advanceTimersByTime(MIN);
      expect(notified).toHaveLength(1);
      le.dispose();
   });

   it("ignores a missing, zero or garbled end (an older DAWN)", () => {
      const le = make();
      for (const v of [undefined, null, 0, -5, NaN, Infinity, "1795000000"]) le.note(v);
      vi.advanceTimersByTime(40 * 24 * 60 * MIN);
      expect(notified).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
      le.dispose();
   });

   it("an unknown zone falls back to the browser's", () => {
      const le = make("Not/AZone");
      le.note(sec(NOW + 5 * MIN));
      vi.advanceTimersByTime(0);
      const local = new Date(NOW + 5 * MIN).toLocaleTimeString([], {
         hour: "numeric",
         minute: "2-digit"
      });
      expect(notified[0].summary).toBe(`Your login ends at ${local}`);
      le.dispose();
   });

   it("dispose leaves no timer", () => {
      const le = make();
      le.note(sec(NOW + 60 * MIN));
      le.dispose();
      expect(vi.getTimerCount()).toBe(0);
   });
});

describe("where DAWN names the end", () => {
   let ing: Record<string, any> | null = null;
   const sinks = new Proxy(
      {},
      {
         get: (_t, sink) =>
            sink === "notifications" ? notifications : new Proxy({}, { get: () => () => undefined })
      }
   );
   const connect = (): void => {
      localStorage.clear();
      setAppLogins(false);
      vi.spyOn(console, "debug").mockImplementation(() => {});
      vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
      ing = new DawnIngest();
      ing.start(sinks);
      ing.ws = { readyState: WebSocket.OPEN, send: () => {}, close: () => {} };
      notified = [];
   };
   const frame = (type: string, payload: Record<string, unknown>): void =>
      ing!.onFrame(JSON.stringify({ type, payload }));
   const warnings = (): Notice[] => notified.filter((n) => n.id === "login-expiry");
   afterEach(() => {
      ing?.dispose();
      ing = null;
   });

   it("the session frame", () => {
      connect();
      frame("session", { authenticated: true, expires_at: sec(NOW + 5 * MIN) });
      vi.advanceTimersByTime(0);
      expect(warnings()).toHaveLength(1);
   });

   it("a pong, and the login_expiry frame that moves it on", () => {
      connect();
      ing!.pendingPingSeq = 3;
      frame("pong", { seq: 3, expires_at: sec(NOW + 5 * MIN) });
      vi.advanceTimersByTime(0);
      expect(warnings()).toHaveLength(1);
      frame("login_expiry", { expires_at: sec(NOW + 7 * 24 * 60 * MIN) });
      expect(removed).toContain("login-expiry");
   });

   it("closing Aurora ends its timer", () => {
      connect();
      frame("login_expiry", { expires_at: sec(NOW + 60 * MIN) });
      ing!.dispose();
      ing = null;
      vi.advanceTimersByTime(60 * MIN);
      expect(warnings()).toEqual([]);
   });
});
