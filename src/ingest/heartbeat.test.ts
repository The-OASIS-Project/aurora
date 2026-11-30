// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DawnIngest } from "./dawn-ws.ts";

/* The heartbeat's ping. On a quiet link it pings after 8 s of silence; on a link that's never
   quiet (a Watches panel's readings every second) it still pings once an hour, since DAWN moves
   an "always on" login's end on only when it answers a ping. */

let ing: Record<string, any> | null = null;
let pings: number[] = []; // seconds since start, one per ping sent

beforeEach(() => {
   vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"]
   });
   pings = [];
   const start = performance.now();
   ing = new DawnIngest();
   ing.emit = () => {};
   ing.ws = {
      readyState: WebSocket.OPEN,
      send: (t: unknown) => {
         if (typeof t === "string" && (JSON.parse(t) as { type: string }).type === "ping")
            pings.push(Math.round((performance.now() - start) / 1000));
      },
      close: () => {}
   };
   ing.startHeartbeat(); // as on the session frame: pings once at once
   pong();
});
afterEach(() => {
   ing?.stopHeartbeat();
   ing = null;
   vi.useRealTimers();
});

/* DAWN answers the ping in flight. */
function pong(): void {
   ing!.onPong(ing!.pendingPingSeq);
}
/* Run the link for `seconds`, a frame arriving every second when busy, answering each ping. */
function run(seconds: number, busy: boolean): void {
   for (let i = 0; i < seconds; i++) {
      vi.advanceTimersByTime(1000);
      if (busy) ing!.lastInboundAt = performance.now(); // as any frame does (onmessage)
      if (ing!.pendingPingSeq) pong();
   }
}

describe("the heartbeat's ping", () => {
   it("on a busy link, still goes out once an hour", () => {
      run(2 * 3600 + 60, true);
      expect(pings[0]).toBe(0); // the connect's own ping
      expect(pings).toHaveLength(3);
      expect(pings[1]).toBeGreaterThanOrEqual(3600);
      expect(pings[1]).toBeLessThanOrEqual(3610); // the next heartbeat tick after the hour
      expect(pings[2] - pings[1]).toBeGreaterThanOrEqual(3600);
      expect(pings[2] - pings[1]).toBeLessThanOrEqual(3610);
   });

   it("on a quiet link, pings after the silence as before", () => {
      run(60, false);
      expect(pings.length).toBeGreaterThanOrEqual(5); // every tick, 10 s apart
      expect(pings[1]).toBe(10);
   });

   it("on a busy link, doesn't ping between the hourly ones", () => {
      run(3500, true);
      expect(pings).toEqual([0]);
   });
});
