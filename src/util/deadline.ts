/* A deadline for a request: an AbortSignal that aborts `ms` from now. If the timer that would
   abort it runs late, this page was the slow part (a busy machine drawing its first frames, say),
   not the server: the reply may already be waiting to be read, so the request gets one more second
   (once: a page whose timers keep running late, a throttled background tab, still times out). A
   server that doesn't answer still times out. `done()` stops the timer. */

const LATE_MS = 500; // a timer this late means the page was busy, not that time ran out
const GRACE_MS = 1000;

export function deadline(ms: number): { signal: AbortSignal; done: () => void } {
   const ac = new AbortController();
   const due = performance.now() + ms;
   let timer = 0;
   const abort = (): void => ac.abort(new DOMException("The request timed out", "TimeoutError"));
   const check = (): void => {
      if (performance.now() - due > LATE_MS) timer = window.setTimeout(abort, GRACE_MS);
      else abort();
   };
   timer = window.setTimeout(check, ms);
   return { signal: ac.signal, done: () => window.clearTimeout(timer) };
}
