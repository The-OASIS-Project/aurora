/* Relaxes the memory graph's layout off the main thread (memory-layout.ts): a job in, the
   entities' positions back, tagged with the job's number so a stale one can be dropped. */

import { relax, type LayoutJob, type LayoutResult } from "./memory-layout.ts";

self.onmessage = (e: MessageEvent<LayoutJob>): void => {
   const { seq, input, options } = e.data;
   const pos = relax(input, options);
   const result: LayoutResult = { seq, pos };
   (self as unknown as { postMessage(m: LayoutResult, t: Transferable[]): void }).postMessage(
      result,
      [pos.buffer]
   );
};
