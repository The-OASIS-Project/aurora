/* A development-only benchmark (?bench), run in the browser on the machine being measured:
   - frame time: the reactor (classic and memory core, bloom on and off, and the memory core under
     a realistic turn) measured on this GPU: frame intervals, the reactor's CPU time per frame,
     and its GPU time when the browser exposes WebGL's timer query;
   - reconnect cost: the conversation re-anchored after a dropped link, by a full reload (what
     Aurora does with DAWN's context_items) and by the light re-anchor, timed from the session
     frame to the reply handled, with the reply's size and parse time.
   main.ts loads it only in development, so it never reaches a build. It reaches into the reactor
   and the ingest through casts: a measuring tool, not part of the app. The turn it lights goes
   to the reactor only: nothing is sent to DAWN but the re-anchors a reconnect makes anyway. */

import type { Reactor, ReactorStyle } from "../anchor/anchor.ts";
import type { RecallItem } from "../anchor/memory-core.ts";

const WARM_MS = 3000;
const MEASURE_MS = 10_000;
const RECONNECTS = 5;
const RECONNECT_TIMEOUT_MS = 20_000;
const SESSION = /"type"\s*:\s*"session"/;
const REANCHOR_REPLY =
   /"type"\s*:\s*"(load_conversation_response|set_active_conversation_response)"/;
/* Each mode's re-anchor and the reply that answers it. */
const MODES = [
   { mode: "light re-anchor (B)", contextItems: false, reply: "set_active_conversation_response" },
   { mode: "reload (A, today)", contextItems: true, reply: "load_conversation_response" }
] as const;

interface FrameRun {
   name: string;
   frames: number;
   intervalMs: { p50: number; p95: number; p99: number };
   cadenceMs: number; // this configuration's own pace (its fastest frames)
   budgetMs: number; // the refresh budget: the fastest pace any configuration reached
   missedPct: number; // intervals over 1.5x the budget (one or more refreshes missed)
   cpuMs: { p50: number; p95: number }; // the reactor's frame, on the main thread
   gpuMs: { p50: number; p95: number } | "unavailable";
   note?: string;
}

interface ReconnectRun {
   mode: "reload (A, today)" | "light re-anchor (B)";
   runs: number;
   replyBytes: { median: number; max: number }; // UTF-8 bytes
   parseMs: { median: number; max: number };
   settleMs: { median: number; max: number }; // the session frame to the reply handled, less the bench's own parse
   note?: string;
}

interface Opts {
   anchor: Reactor;
   dawn: object; // main.ts's DawnIngest: reached through DawnInside below
   /* Put the display settings back (the reactor style and bloom the user chose). */
   restore: () => void;
}

/* The parts of the reactor and the ingest the benchmark reaches into. */
type AnchorInside = Reactor & {
   memoryGraph: { ids: string[] } | null;
   carried: readonly string[];
};
type DawnInside = {
   convId: number;
   ws: WebSocket | null;
   onFrame(raw: string): void;
   hasFeature(flag: string): boolean;
};

export function mountBench(opts: Opts): void {
   const results: { frames: FrameRun[]; reconnects: ReconnectRun[]; ua: string } = {
      frames: [],
      reconnects: [],
      ua: navigator.userAgent
   };
   const panel = document.createElement("div");
   panel.style.cssText =
      "position:fixed;left:16px;bottom:16px;z-index:100000;max-width:min(720px,calc(100vw - 32px));" +
      "max-height:60vh;overflow:auto;padding:12px 14px;font:12px var(--font-mono);" +
      "color:var(--text);background:var(--ground-raise);border:1px solid var(--accent-soft)";
   const status = document.createElement("div");
   status.textContent =
      "Benchmark: keep this tab in front and don't chat while it runs. The turn run clears the " +
      "last turn's recall from the memory core until your next message.";
   const buttons = document.createElement("div");
   buttons.style.cssText = "display:flex;gap:8px;margin:8px 0";
   const out = document.createElement("pre");
   out.style.cssText = "margin:0;white-space:pre-wrap";
   const button = (label: string, run: () => Promise<void>): HTMLButtonElement => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText =
         "font:inherit;color:var(--text);background:var(--ground);border:1px solid var(--accent-soft);padding:4px 8px;cursor:pointer";
      b.addEventListener("click", () => {
         for (const x of buttons.querySelectorAll("button")) x.disabled = true;
         run()
            .catch((e: unknown) => (status.textContent = `Failed: ${String(e)}`))
            .finally(() => {
               for (const x of buttons.querySelectorAll("button")) x.disabled = false;
               out.textContent = summary(results);
            });
      });
      return b;
   };
   buttons.append(
      button("Frame time", () => frameBench(opts, results.frames, status)),
      button("Reconnect cost", () => reconnectBench(opts, results.reconnects, status)),
      button("Copy results", async () => {
         await navigator.clipboard.writeText(JSON.stringify(results, null, 2));
         status.textContent = "Results copied.";
      })
   );
   panel.append(status, buttons, out);
   document.body.append(panel);
}

/* --- Frame time ------------------------------------------------------------------------------ */

async function frameBench(opts: Opts, into: FrameRun[], status: HTMLElement): Promise<void> {
   const anchor = opts.anchor as AnchorInside;
   const graph = anchor.memoryGraph;
   into.length = 0;
   const configs: Array<{ name: string; style: ReactorStyle; bloom: boolean; turn?: boolean }> = [
      { name: "classic, bloom on", style: "classic", bloom: true },
      { name: "classic, bloom off", style: "classic", bloom: false },
      { name: "memory core, bloom on", style: "memory", bloom: true },
      { name: "memory core, bloom off", style: "memory", bloom: false },
      { name: "memory core, bloom on, during a turn", style: "memory", bloom: true, turn: true }
   ];
   const timer = gpuTimer();
   const carriedBefore = [...anchor.carried];
   const intervalsOf = new Map<FrameRun, number[]>();
   try {
      for (const c of configs) {
         if (c.style === "memory" && !graph) {
            into.push(emptyRun(c.name, "skipped: no memory graph (DAWN without memory_graph?)"));
            continue;
         }
         status.textContent = `Measuring ${c.name}…`;
         anchor.setStyle(c.style);
         anchor.setBloom(c.bloom);
         const note = c.turn && graph ? lightTurn(anchor, graph.ids) : undefined;
         try {
            const [measured, intervals] = await measure(c.name, anchor, timer);
            const run = note ? { ...measured, note } : measured;
            intervalsOf.set(run, intervals);
            into.push(run);
         } finally {
            if (c.turn) endTurn(anchor, carriedBefore);
         }
      }
      /* Missed frames count against the refresh budget, the fastest pace any configuration
         reached, so a configuration that can't keep up shows it. But a display can also lower its
         rate mid-run (Windows' dynamic refresh rate, a power plan): where one ran slower, say so,
         and what its GPU and CPU time suggest about the cause. */
      const fastest = Math.min(
         ...[...intervalsOf.keys()].map((r) => r.cadenceMs).filter((v) => v > 0)
      );
      for (const [run, intervals] of intervalsOf) {
         const own = run.cadenceMs;
         run.budgetMs = fastest;
         run.missedPct = intervals.length
            ? round((100 * intervals.filter((v) => v > fastest * 1.5).length) / intervals.length)
            : 0;
         if (own > fastest * 1.25) {
            const hz = (ms: number): number => Math.round(1000 / ms);
            const change = `ran at ${hz(own)} fps here, ${hz(fastest)} elsewhere`;
            const cause =
               run.gpuMs === "unavailable"
                  ? "no GPU timing, so the display or the reactor could be the cause"
                  : run.gpuMs.p95 + run.cpuMs.p95 < fastest
                    ? "the reactor fits the faster frame, so likely the display lowered its rate"
                    : "the reactor doesn't fit the faster frame: likely the reactor";
            run.note = [run.note, `${change}: ${cause}`].filter(Boolean).join("; ");
         }
      }
      status.textContent = "Frame time done.";
   } finally {
      opts.restore();
   }
}

/* A realistic turn on the memory core: 15 memories recalled (fresh) and 200 carried, real ids
   from the graph. The reactor only: nothing goes to DAWN. */
function lightTurn(anchor: Reactor, ids: string[]): string | undefined {
   const facts = ids.filter((id) => id.startsWith("fact:"));
   /* n facts spread evenly across the graph, each once. */
   const pick = (n: number, offset: number): string[] => {
      const take = Math.min(n, facts.length);
      return Array.from(
         { length: take },
         (_, i) => facts[(offset + Math.floor((i * facts.length) / take)) % facts.length]
      );
   };
   const carried = pick(200, 11);
   anchor.setCarried(carried);
   anchor.setState("thinking");
   const recall: RecallItem[] = pick(15, 3).map((itemId, i) => ({
      itemId,
      score: 1 - i * 0.04,
      state: "new"
   }));
   anchor.setRecall(recall);
   return carried.length < 200
      ? `${carried.length} carried (the graph has fewer facts)`
      : undefined;
}

function endTurn(anchor: Reactor, carried: string[]): void {
   anchor.setRecall([]);
   anchor.setState("idle");
   anchor.setCarried(carried);
}

/* One configuration's numbers, and its frame intervals (to count missed frames once the
   display's refresh is known from every configuration). */
async function measure(
   name: string,
   anchor: Reactor,
   timer: GpuTimer
): Promise<[FrameRun, number[]]> {
   const cpu: number[] = [];
   const intervals: number[] = [];
   let measuring = false;
   const frame = anchor.frame.bind(anchor);
   anchor.frame = (t: number): void => {
      if (!measuring) return frame(t);
      timer.begin();
      const t0 = performance.now();
      frame(t);
      cpu.push(performance.now() - t0);
      timer.end();
   };
   try {
      await sleep(WARM_MS);
      timer.reset();
      measuring = true;
      const until = performance.now() + MEASURE_MS;
      let last = 0;
      await new Promise<void>((done) => {
         const tick = (now: number): void => {
            if (last) intervals.push(now - last);
            last = now;
            timer.poll();
            if (now < until) requestAnimationFrame(tick);
            else done();
         };
         requestAnimationFrame(tick);
      });
      measuring = false;
      await sleep(300); // the last GPU results land
      timer.poll();
   } finally {
      anchor.frame = frame;
   }
   const gpu = timer.results();
   const run: FrameRun = {
      name,
      frames: intervals.length,
      intervalMs: { p50: pct(intervals, 50), p95: pct(intervals, 95), p99: pct(intervals, 99) },
      cadenceMs: pct(intervals, 5), // this one's fastest frames
      budgetMs: 0, // set once every configuration has run
      missedPct: 0,
      cpuMs: { p50: pct(cpu, 50), p95: pct(cpu, 95) },
      gpuMs: gpu.length ? { p50: pct(gpu, 50), p95: pct(gpu, 95) } : "unavailable"
   };
   return [run, intervals];
}

function emptyRun(name: string, note: string): FrameRun {
   return {
      name,
      frames: 0,
      intervalMs: { p50: 0, p95: 0, p99: 0 },
      cadenceMs: 0,
      budgetMs: 0,
      missedPct: 0,
      cpuMs: { p50: 0, p95: 0 },
      gpuMs: "unavailable",
      note
   };
}

/* GPU time per frame from EXT_disjoint_timer_query_webgl2, when the browser exposes it (many
   don't: it can be turned off to blunt timing attacks). */
interface GpuTimer {
   begin(): void;
   end(): void;
   poll(): void;
   reset(): void;
   results(): number[];
}

function gpuTimer(): GpuTimer {
   const canvas = document.getElementById("anchor") as HTMLCanvasElement | null;
   const gl = canvas?.getContext("webgl2") ?? null;
   const ext = gl?.getExtension("EXT_disjoint_timer_query_webgl2") as {
      TIME_ELAPSED_EXT: number;
      GPU_DISJOINT_EXT: number;
   } | null;
   let pending: WebGLQuery[] = [];
   let open: WebGLQuery | null = null;
   let done: number[] = [];
   if (!gl || !ext) return { begin() {}, end() {}, poll() {}, reset() {}, results: () => [] };
   return {
      begin() {
         if (open) return;
         open = gl.createQuery();
         if (open) gl.beginQuery(ext.TIME_ELAPSED_EXT, open);
      },
      end() {
         if (!open) return;
         gl.endQuery(ext.TIME_ELAPSED_EXT);
         pending.push(open);
         open = null;
      },
      poll() {
         if (gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean) {
            /* The GPU's clock jumped: nothing in flight can be trusted. */
            for (const q of pending) gl.deleteQuery(q);
            pending = [];
            return;
         }
         const still: WebGLQuery[] = [];
         for (const q of pending) {
            if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
               still.push(q);
               continue;
            }
            done.push((gl.getQueryParameter(q, gl.QUERY_RESULT) as number) / 1e6);
            gl.deleteQuery(q);
         }
         pending = still;
      },
      reset() {
         for (const q of pending) gl.deleteQuery(q); // a slow one from the last run doesn't count here
         pending = [];
         done = [];
      },
      results: () => done
   };
}

/* --- Reconnect cost -------------------------------------------------------------------------- */

async function reconnectBench(
   opts: Opts,
   into: ReconnectRun[],
   status: HTMLElement
): Promise<void> {
   const dawn = opts.dawn as DawnInside;
   into.length = 0;
   if (!(dawn.convId > 0)) {
      status.textContent = "Open a conversation first (a long one shows the cost best).";
      return;
   }
   /* The light re-anchor first, so the run ends on a reload that reads the carried set again.
      Each mode is forced (the reload is what Aurora does with context_items), and a sample counts
      only when DAWN answered with that mode's reply (an older DAWN can fall back). */
   for (const { mode, contextItems, reply } of MODES) {
      const bytes: number[] = [];
      const parse: number[] = [];
      const settle: number[] = [];
      const hasFeature = dawn.hasFeature.bind(dawn);
      dawn.hasFeature = (f: string): boolean =>
         f === "context_items" ? contextItems : hasFeature(f);
      let note: string | undefined;
      try {
         for (let i = 0; i < RECONNECTS; i++) {
            status.textContent = `Reconnect ${i + 1} of ${RECONNECTS}: ${mode}…`;
            const r = await oneReconnect(dawn);
            if (!r) {
               note = "a reconnect didn't settle in time";
               break;
            }
            if (r.type !== reply) {
               note = `DAWN answered with ${r.type}, not this mode's ${reply}`;
               break;
            }
            bytes.push(r.bytes);
            parse.push(r.parseMs);
            settle.push(r.settleMs);
            await sleep(1500);
         }
      } finally {
         dawn.hasFeature = hasFeature;
      }
      into.push({
         mode,
         runs: settle.length,
         replyBytes: { median: pct(bytes, 50), max: Math.max(0, ...bytes) },
         parseMs: { median: pct(parse, 50), max: round(Math.max(0, ...parse)) },
         settleMs: { median: pct(settle, 50), max: round(Math.max(0, ...settle)) },
         ...(note ? { note } : {})
      });
   }
   status.textContent = "Reconnect cost done.";
}

/* Drop the link and time the re-anchor that follows: from the session frame to the
   load_conversation or set_active_conversation reply handled. */
function oneReconnect(
   dawn: DawnInside
): Promise<{ type: string; bytes: number; parseMs: number; settleMs: number } | null> {
   return new Promise((resolve) => {
      const onFrame = dawn.onFrame.bind(dawn);
      let sessionAt = 0;
      const finish = (
         r: { type: string; bytes: number; parseMs: number; settleMs: number } | null
      ): void => {
         dawn.onFrame = onFrame;
         window.clearTimeout(timeout);
         resolve(r);
      };
      const timeout = window.setTimeout(() => finish(null), RECONNECT_TIMEOUT_MS);
      dawn.onFrame = (raw: string): void => {
         /* DAWN writes some frames with spaces after the colons, some without. */
         if (SESSION.test(raw)) sessionAt = performance.now();
         const reply = sessionAt > 0 ? REANCHOR_REPLY.exec(raw) : null;
         if (!reply) return onFrame(raw);
         const t0 = performance.now();
         JSON.parse(raw);
         const parseMs = performance.now() - t0;
         onFrame(raw);
         /* Settled as soon as Aurora handled it: the bench's own parse and size count are left out
            (the app's own parse stays in). */
         const settleMs = performance.now() - sessionAt - parseMs;
         finish({ type: reply[1], bytes: new TextEncoder().encode(raw).length, parseMs, settleMs });
      };
      dawn.ws?.close();
   });
}

/* --- Helpers --------------------------------------------------------------------------------- */

function pct(values: number[], p: number): number {
   if (!values.length) return 0;
   const s = [...values].sort((a, b) => a - b);
   return round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
}

function round(v: number): number {
   return Math.round(v * 100) / 100;
}

function sleep(ms: number): Promise<void> {
   return new Promise((done) => window.setTimeout(done, ms));
}

function summary(r: { frames: FrameRun[]; reconnects: ReconnectRun[] }): string {
   const lines: string[] = [];
   for (const f of r.frames) {
      lines.push(
         !f.frames
            ? `${f.name}: ${f.note ?? "no frames"}`
            : `${f.name}${f.note ? ` (${f.note})` : ""}: interval p50 ${f.intervalMs.p50} / p95 ${f.intervalMs.p95} / p99 ${f.intervalMs.p99} ms (pace ${f.cadenceMs}, budget ${f.budgetMs}), ` +
                 `missed ${f.missedPct}%, CPU p50 ${f.cpuMs.p50} / p95 ${f.cpuMs.p95} ms, GPU ` +
                 (f.gpuMs === "unavailable"
                    ? "unavailable"
                    : `p50 ${f.gpuMs.p50} / p95 ${f.gpuMs.p95} ms`)
      );
   }
   for (const c of r.reconnects) {
      lines.push(
         `${c.mode}: ${c.runs} runs, reply ${c.replyBytes.median} B (max ${c.replyBytes.max}), ` +
            `parse ${c.parseMs.median} ms (max ${c.parseMs.max}), settled ${c.settleMs.median} ms ` +
            `(max ${c.settleMs.max})${c.note ? `, ${c.note}` : ""}`
      );
   }
   return lines.join("\n");
}
