/*
 * StubIngest: the fake DAWN source (brief S7.4, v1). Implements the same
 * `Ingest` interface the real WebSocket client will, feeding the same four sinks
 * (store, reactor, conversation, telemetry). So swapping in the real client is a
 * one-file change; nothing above ingest can tell the difference.
 *
 * The real client will subscribe to DAWN's { "type", "payload" } frames
 * (dawn/src/webui/webui_broadcasts.c: attention_alert, job_notification,
 * scheduler notifications, message_appended, STAT telemetry, conversation state)
 * and route each to the matching sink. Here we synthesize plausible activity:
 * ambient panel events, reactor state, telemetry, and canned replies.
 */

import type { MemoryKind } from "./memory-browse.ts";
import type { MemoryItem } from "./memory-graph-wire.ts";
import { LocalUserPrefs, type UserPrefs } from "./prefs.ts";
import type {
   Ingest,
   IngestSinks,
   LibraryItem,
   OutImage,
   StockPosition,
   StockPortfolio,
   StockStatus,
   StockWatchlist,
   StockWatchSymbol,
   UploadedDoc,
   UploadedImage,
   WatchItem,
   WatchCatalogEntry,
   WatchFields
} from "./ingest.ts";
import type { ReactorState } from "../anchor/anchor.ts";
import type { Store } from "../state/store.ts";
import { IMPORTANCE } from "../state/types.ts";

/* Resting summary each ambient element returns to after an event recedes. */
const RESTING: Record<string, string> = {
   calendar: "Standup in 42 min",
   subsystems: "All systems nominal",
   email: "Inbox quiet"
};

const CANNED_REPLIES = [
   "Done. Anything else?",
   "On it. I'll surface the result when it's ready.",
   "Noted. I'll keep an eye on that and let you know if it changes.",
   "Here's what I found. Say the word if you want the detail pinned."
];

/* DEMO ONLY: idle reactor state cycle so all states are visible without typing.
   The real client drives reactor state from DAWN's conversation-state stream. */
const DEMO_STATES: ReactorState[] = ["listening", "thinking", "speaking", "idle", "error", "idle"];

export class StubIngest implements Ingest {
   private sinks!: IngestSinks;
   private intervals: number[] = [];
   private timeouts: number[] = [];
   private responding = false;
   private engaged = false;
   private demoIdx = 0;

   start(sinks: IngestSinks): void {
      this.sinks = sinks;
      this.seed(sinks.store);
      this.seedLibrary();
      this.requestWatches(); // populate the Watches panel offline
      this.startPanelEvents();
      this.startTelemetry();
      this.startReactorDemo();
   }

   /* User submitted text: DAWN would think, then speak a reply. Here, canned. */
   submit(_text: string, _attachments?: { images?: OutImage[]; imageIds?: string[] }): void {
      this.responding = true;
      this.sinks.reactor.setState("thinking");
      this.sinks.conversation.setThinking(true);
      this.timeouts.push(
         window.setTimeout(() => {
            this.sinks.reactor.setState("speaking");
            this.sinks.conversation.showReply(
               CANNED_REPLIES[Math.floor(Math.random() * CANNED_REPLIES.length)]
            );
         }, 900)
      );
      this.timeouts.push(
         window.setTimeout(() => {
            this.sinks.reactor.setState(this.engaged ? "listening" : "idle");
            this.responding = false;
         }, 3600)
      );
   }

   /* No DAWN behind the stub, so a dismiss is purely local (the store removes it). */
   dismiss(_id: string): void {}
   noticeAction(_id: string, _action: string, _value?: string): void {}
   deleteMemory(_itemId: string): void {}
   calendarRange(_range: { start: number; end: number } | null): void {}
   jobsHistory(): boolean {
      return false;
   }
   jobAction(): boolean {
      return false;
   }
   openLinked(): void {}
   linkBack(): void {}
   codingReply(): boolean {
      return false;
   }
   codingRefresh(): void {}
   changesOpen(): void {}
   changesAsk(): void {}
   changesClose(): void {}
   changesPreview(): boolean {
      return false;
   }
   changesPublish(): boolean {
      return false;
   }
   changesCloseRun(): boolean {
      return false;
   }
   scheduleCancel(_eventId: number, _occurrence: boolean): boolean {
      return false;
   }
   scheduleClearMissed(_eventId: number): boolean {
      return false;
   }
   scheduleRespond(_eventId: number, _action: "dismiss" | "snooze", _minutes?: number): boolean {
      return false;
   }
   scheduleSetInstructions(_eventId: number, _instructions: string): boolean {
      return false;
   }
   forgetConversationMemories(_id: number): void {}
   /* No memory batches behind the stub (it never advertises memory_batches). */
   listMemoryBatches(_before?: number): number {
      return 0;
   }
   /* Nor memory to browse. */
   memoryStats(): number {
      return 0;
   }
   listMemory(_kind: MemoryKind, _offset: number, _sort?: string): number {
      return 0;
   }
   searchMemory(_query: string): number {
      return 0;
   }
   memoryFactSource(_factId: number): number {
      return 0;
   }
   forgetMemoryRecord(_kind: MemoryKind, _key: number | string, _noNear?: boolean): boolean {
      return false;
   }
   undoMemoryBatch(_batchId: number, _opId: number | null): boolean {
      return false;
   }
   keepMemoryOp(_batchId: number, _opId: number): boolean {
      return false;
   }
   forgetMemoryFact(_factId: number): boolean {
      return false;
   }

   /* No music engine behind the stub. */
   musicControl(_action: string, _params?: Record<string, unknown>): void {}
   musicQueueList(): void {}
   cancelTurn(): void {}
   stopOtherReply(): void {}
   musicSearch(_query: string): void {}
   musicLibrary(_type: string, _params?: Record<string, unknown>): void {}

   /* No Home Assistant behind the stub (the HA board stays "not configured"). */
   refreshHA(): void {}
   haControl(): void {}

   /* A fake SAGE watch set so the Watches panel is exercised offline (stat/suit/component,
      mixed enabled, one with no live reading, one absence rule). */
   private fakeWatches: WatchItem[] = [
      {
         id: 1,
         name: "",
         metric: "stat.system_temp",
         label: "system temperature",
         unit: "°C",
         ruleType: "threshold",
         direction: "above",
         threshold: 80,
         absenceAfterSec: 0,
         notify: "alert",
         enabled: true,
         source: "stat",
         hasCurrent: true,
         current: 61
      },
      {
         id: 2,
         name: "",
         metric: "stat.battery.soc",
         label: "battery level",
         unit: "%",
         ruleType: "threshold",
         direction: "below",
         threshold: 15,
         absenceAfterSec: 0,
         notify: "alert",
         enabled: true,
         source: "stat",
         hasCurrent: true,
         current: 88
      },
      {
         id: 3,
         name: "",
         metric: "stat.cpu_usage",
         label: "CPU usage",
         unit: "%",
         ruleType: "threshold",
         direction: "above",
         threshold: 90,
         absenceAfterSec: 0,
         notify: "ambient",
         enabled: false,
         source: "stat",
         hasCurrent: true,
         current: 34
      },
      {
         id: 4,
         name: "CO2 danger",
         metric: "suit.co2_ppm",
         label: "CO2",
         unit: "ppm",
         ruleType: "threshold",
         direction: "above",
         threshold: 1500,
         absenceAfterSec: 0,
         notify: "alert",
         enabled: true,
         named: true,
         source: "suit",
         hasCurrent: false
      },
      {
         id: 7,
         name: "CO2 elevated",
         metric: "suit.co2_ppm",
         label: "CO2",
         unit: "ppm",
         ruleType: "threshold",
         direction: "above",
         threshold: 1000,
         absenceAfterSec: 0,
         notify: "ambient",
         enabled: true,
         named: true,
         source: "suit",
         hasCurrent: false
      },
      {
         id: 5,
         name: "",
         metric: "component.hud",
         label: "helmet HUD link",
         unit: "s",
         ruleType: "absence",
         direction: "above",
         absenceAfterSec: 120,
         notify: "alert",
         enabled: true,
         source: "component",
         hasCurrent: true,
         current: 3
      },
      {
         id: 6,
         name: "helmet warming fast",
         metric: "suit.temp",
         label: "helmet temperature",
         unit: "°C",
         ruleType: "slope",
         direction: "rising",
         slopePerMin: 2,
         slopeWindowSec: 120,
         absenceAfterSec: 0,
         notify: "ambient",
         enabled: true,
         named: true,
         source: "suit",
         hasCurrent: true,
         current: 24
      }
   ];
   private fakeCatalog: WatchCatalogEntry[] = [
      {
         key: "stat.cpu_usage",
         label: "CPU usage",
         unit: "%",
         ruleType: "threshold",
         defaultDirection: "above",
         defaultThreshold: 90
      },
      {
         key: "stat.system_temp",
         label: "system temperature",
         unit: "°C",
         ruleType: "threshold",
         defaultDirection: "above",
         defaultThreshold: 80
      },
      {
         key: "stat.battery.soc",
         label: "battery level",
         unit: "%",
         ruleType: "threshold",
         defaultDirection: "below",
         defaultThreshold: 15
      },
      {
         key: "stat.memory_usage",
         label: "memory usage",
         unit: "%",
         ruleType: "threshold",
         defaultDirection: "above",
         defaultThreshold: 85
      },
      {
         key: "suit.co2_ppm",
         label: "CO2",
         unit: "ppm",
         ruleType: "threshold",
         defaultDirection: "above",
         defaultThreshold: 1500
      },
      {
         key: "suit.temp",
         label: "helmet temperature",
         unit: "°C",
         ruleType: "threshold",
         defaultDirection: "above",
         defaultThreshold: 35
      },
      {
         key: "component.hud",
         label: "helmet HUD link",
         unit: "s",
         ruleType: "absence",
         defaultDirection: "above",
         defaultThreshold: 120
      }
   ];
   requestWatches(): void {
      this.sinks.watches.setWatches([...this.fakeWatches], this.fakeCatalog);
      this.sinks.watches.setStatus({ ok: true, attentionEnabled: true });
   }
   addWatch(metric: string, fields?: WatchFields): void {
      /* No longer dedups by metric - always creates a new watch, mirroring the server. The
         create modal supplies name + condition in `fields`; a bare add falls back to catalog
         defaults with a descriptive auto-name (which the server would own). */
      const cat = this.fakeCatalog.find((c) => c.key === metric);
      const ruleType = fields?.ruleType ?? (cat?.ruleType === "absence" ? "absence" : "threshold");
      const isAbsence = ruleType === "absence";
      const id = Math.max(0, ...this.fakeWatches.map((w) => w.id)) + 1;
      const dir = fields?.direction ?? cat?.defaultDirection ?? "above";
      const thr = fields?.threshold ?? cat?.defaultThreshold ?? 50;
      const named = !!fields?.name;
      this.fakeWatches.push({
         id,
         name: named
            ? fields.name!
            : isAbsence
              ? `${cat?.label ?? metric} silent`
              : `${cat?.label ?? metric} ${dir} ${thr}`,
         metric,
         label: cat?.label ?? metric,
         unit: cat?.unit ?? "",
         ruleType,
         direction: dir,
         threshold: isAbsence || ruleType === "slope" ? undefined : thr, // a slope rule has no threshold
         slopePerMin: fields?.slopePerMin,
         slopeWindowSec: fields?.slopeWindowSec,
         absenceAfterSec: isAbsence ? (fields?.threshold ?? cat?.defaultThreshold ?? 120) : 0,
         notify: fields?.notify ?? "alert",
         enabled: true,
         named,
         source: metric.split(".")[0],
         hasCurrent: false
      });
      this.requestWatches();
   }
   updateWatch(id: number, fields: WatchFields): void {
      const w = this.fakeWatches.find((x) => x.id === id);
      if (w) {
         if (fields.name !== undefined && fields.name !== "") {
            w.name = fields.name;
            w.named = true; // a supplied name marks it user-named (server behavior)
         }
         if (fields.ruleType !== undefined) w.ruleType = fields.ruleType;
         if (fields.direction !== undefined) w.direction = fields.direction;
         if (fields.threshold !== undefined) w.threshold = fields.threshold;
         if (fields.slopePerMin !== undefined) w.slopePerMin = fields.slopePerMin;
         if (fields.slopeWindowSec !== undefined) w.slopeWindowSec = fields.slopeWindowSec;
         if (fields.notify !== undefined) w.notify = fields.notify;
      }
      this.requestWatches();
   }
   removeWatch(id: number): void {
      this.fakeWatches = this.fakeWatches.filter((w) => w.id !== id);
      this.requestWatches();
   }
   setWatchEnabled(id: number, enabled: boolean): void {
      const w = this.fakeWatches.find((x) => x.id === id);
      if (w) w.enabled = enabled;
      this.requestWatches();
   }
   private watchReadingsTimer = 0;
   /* Fake 1 Hz gauge: jitter the fake readings so the panel visibly ticks offline. */
   watchReadingsSubscribe(enabled: boolean): void {
      window.clearInterval(this.watchReadingsTimer);
      this.watchReadingsTimer = 0;
      if (!enabled) return;
      this.watchReadingsTimer = window.setInterval(() => {
         const readings = this.fakeWatches.map((w) => {
            if (!w.hasCurrent || typeof w.current !== "number") {
               return { id: w.id, hasCurrent: w.hasCurrent, current: w.current, breaching: false };
            }
            const span = w.unit === "%" || w.unit === "°C" ? 1.2 : w.ruleType === "absence" ? 1 : 6;
            const next = Math.max(0, w.current + (Math.random() - 0.5) * span);
            w.current = next;
            /* Fake breach compute (the real bool comes from DAWN): current past the threshold. */
            const t = w.threshold;
            const breaching =
               typeof t === "number" &&
               (w.ruleType === "absence"
                  ? next > t
                  : w.direction === "below"
                    ? next < t
                    : next > t);
            return { id: w.id, hasCurrent: true, current: Math.round(next * 10) / 10, breaching };
         });
         this.sinks.watches.setReadings(readings);
      }, 1000);
   }

   /* --- Stocks portfolio (fake feed so offline dev exercises the panel + every state) ------- */
   private stocksTimer = 0;
   private stocksTick = 0;
   /* cash_equivalent (SWVXX) is a labeled position; settled cash is separate (below), so the
      rows + cash line reconcile to total_value with no double-count (the P0 disjoint assumption). */
   private fakeStockPositions: StockPosition[] = [
      {
         symbol: "AAPL",
         description: "Apple Inc.",
         assetType: "equity",
         qty: 120,
         price: 232.1,
         value: 27852,
         unrealizedPl: 8110,
         unrealizedPlPct: 41.1,
         dayChange: -312,
         dayChangePct: -1.11
      },
      {
         symbol: "NVDA",
         description: "NVIDIA Corporation",
         assetType: "equity",
         qty: 60,
         price: 184.2,
         value: 11052,
         unrealizedPl: 5230,
         unrealizedPlPct: 89.8,
         dayChange: 402,
         dayChangePct: 3.77
      },
      {
         symbol: "VTI",
         description: "Vanguard Total Stock Market ETF",
         assetType: "etf",
         qty: 200,
         price: 298.5,
         value: 59700,
         unrealizedPl: 9400,
         unrealizedPlPct: 18.7,
         dayChange: 118,
         dayChangePct: 0.2
      },
      {
         symbol: "AAPL  260116C00250000",
         description: "AAPL Jan 16 2026 250 Call",
         assetType: "option",
         qty: 5,
         price: 12.4,
         value: 6200,
         unrealizedPl: -800,
         unrealizedPlPct: -11.4,
         dayChange: 210,
         dayChangePct: 3.5
      },
      {
         symbol: "SWVXX",
         description: "Schwab Value Advantage Money Fund",
         assetType: "cash_equivalent",
         qty: 20000,
         price: 1,
         value: 20000,
         unrealizedPl: 0,
         unrealizedPlPct: 0,
         dayChange: 0,
         dayChangePct: 0
      }
   ];
   private readonly FAKE_CASH = 5000;

   /* --- Watchlist (fake feed: non-held tracked symbols, quote-only) ------------ */
   private watchTimer = 0;
   private fakeWatchSymbols: StockWatchSymbol[] = [
      {
         symbol: "TSLA",
         description: "Tesla Inc.",
         assetType: "equity",
         price: 251.4,
         dayChange: 6.2,
         dayChangePct: 2.53
      },
      {
         symbol: "AMD",
         description: "Advanced Micro Devices",
         assetType: "equity",
         price: 168.9,
         dayChange: -3.1,
         dayChangePct: -1.8
      },
      {
         symbol: "QQQ",
         description: "Invesco QQQ Trust",
         assetType: "etf",
         price: 512.7,
         dayChange: 1.4,
         dayChangePct: 0.27
      },
      // A stored-but-unquotable ticker (bad symbol), to exercise the dimmed "no quote" row.
      {
         symbol: "ZVXX",
         assetType: "other",
         price: 0,
         dayChange: 0,
         dayChangePct: 0,
         quotable: false
      }
   ];
   private watchExtHours = false; // last Extended-Hours choice from the watch subscribe/get
   private buildFakeWatchlist(status: StockStatus, asOf: number): StockWatchlist {
      const symbols = this.fakeWatchSymbols.map((s) => {
         const row = { ...s };
         if (this.watchExtHours && s.quotable !== false && s.price > 0) {
            const change = +(s.price * (s.dayChange >= 0 ? 0.0021 : -0.0014)).toFixed(2);
            row.ext = {
               price: +(s.price + change).toFixed(2),
               change,
               changePct: +((change / s.price) * 100).toFixed(2)
            };
         }
         return row;
      });
      return { status, market: this.watchExtHours ? "post" : "regular", asOf, symbols };
   }

   private buildFakePortfolio(
      status: StockStatus,
      asOf: number,
      extHours: boolean
   ): StockPortfolio {
      // With Extended Hours on, pretend it's post-market and overlay a small per-share ext move on
      // the equities (cash gets none), so the ext-hours render is exercisable offline.
      const positions = this.fakeStockPositions.map((p) => {
         const row = { ...p };
         if (extHours && p.assetType !== "cash_equivalent") {
            const change = +(p.price * (p.dayChange >= 0 ? 0.0018 : -0.0012)).toFixed(2);
            row.ext = {
               price: +(p.price + change).toFixed(2),
               change,
               changePct: +((change / p.price) * 100).toFixed(2)
            };
         }
         return row;
      });
      const holdings = positions.reduce((s, p) => s + p.value, 0);
      const totalValue = holdings + this.FAKE_CASH;
      const totalDayChange = positions.reduce((s, p) => s + p.dayChange, 0);
      const totalUnrealizedPl = positions.reduce((s, p) => s + p.unrealizedPl, 0);
      return {
         status,
         market: extHours ? "post" : "regular",
         extHours,
         // Fake Schwab-link expiry ~50h out, so the neutral "expires in 2 days" note shows.
         // Drop the offset under 24h to exercise the amber "reconnect soon" state.
         linkExpiresAt: asOf + 50 * 3600,
         snapshot: {
            asOf,
            totalValue,
            totalDayChange,
            totalDayChangePct: (totalDayChange / Math.max(1, totalValue - totalDayChange)) * 100,
            totalUnrealizedPl,
            totalUnrealizedPlPct:
               (totalUnrealizedPl / Math.max(1, totalValue - totalUnrealizedPl)) * 100,
            accounts: [
               {
                  label: "Brokerage …4417",
                  value: totalValue,
                  cash: this.FAKE_CASH,
                  dayChange: totalDayChange,
                  unrealizedPl: totalUnrealizedPl,
                  unrealizedPlPct:
                     (totalUnrealizedPl / Math.max(1, totalValue - totalUnrealizedPl)) * 100,
                  positions
               }
            ]
         }
      };
   }

   /* Slow feed: jitter the equity/etf/option values, and cycle ok -> rate_limited (stale
      last-known) -> token_expired (state-only) every ~6 ticks so every render path is offline
      exercisable. */
   stocksPortfolioSubscribe(enabled: boolean, extHours: boolean): void {
      window.clearInterval(this.stocksTimer);
      this.stocksTimer = 0;
      if (!enabled) return;
      const push = (): void => {
         this.stocksTick++;
         for (const pos of this.fakeStockPositions) {
            if (pos.assetType === "cash_equivalent") continue;
            const drift = (Math.random() - 0.46) * pos.value * 0.004;
            pos.value = Math.max(1, pos.value + drift);
            pos.dayChange += drift;
            pos.dayChangePct = (pos.dayChange / Math.max(1, pos.value - pos.dayChange)) * 100;
         }
         const now = Math.floor(Date.now() / 1000);
         const phase = Math.floor(this.stocksTick / 6) % 4;
         if (phase === 3) {
            this.sinks.stocks.setPortfolio({
               status: "token_expired",
               market: "regular",
               extHours
            });
            return;
         }
         const status: StockStatus = phase === 2 ? "rate_limited" : "ok";
         const asOf = status === "rate_limited" ? now - 200 : now; // stale as-of for the dim state
         this.sinks.stocks.setPortfolio(this.buildFakePortfolio(status, asOf, extHours));
      };
      push(); // immediate snapshot on subscribe, like DAWN
      this.stocksTimer = window.setInterval(push, 3000);
   }
   refreshStocks(extHours: boolean): void {
      this.sinks.stocks.setPortfolio(
         this.buildFakePortfolio("ok", Math.floor(Date.now() / 1000), extHours)
      );
   }

   /* Watchlist feed: jitter the quotes, push on cadence. Independent of the portfolio feed. */
   stocksWatchSubscribe(enabled: boolean, extHours: boolean): void {
      this.watchExtHours = extHours;
      window.clearInterval(this.watchTimer);
      this.watchTimer = 0;
      if (!enabled) return;
      const push = (): void => {
         for (const s of this.fakeWatchSymbols) {
            if (s.quotable === false) continue; // no quote to jitter
            const drift = (Math.random() - 0.46) * s.price * 0.004;
            s.price = Math.max(0.01, s.price + drift);
            s.dayChange += drift;
            s.dayChangePct = (s.dayChange / Math.max(1, s.price - s.dayChange)) * 100;
         }
         this.sinks.watchlist.setWatchlist(
            this.buildFakeWatchlist("ok", Math.floor(Date.now() / 1000))
         );
      };
      push(); // immediate snapshot on subscribe, like DAWN
      this.watchTimer = window.setInterval(push, 3000);
   }
   refreshWatchlist(extHours: boolean): void {
      this.watchExtHours = extHours;
      this.sinks.watchlist.setWatchlist(
         this.buildFakeWatchlist("ok", Math.floor(Date.now() / 1000))
      );
   }
   /* A small allowlist of "real" tickers; anything else an offline add treats as nonexistent and
      returns unquotable (quotable:false), mirroring DAWN's requested-minus-returned logic so the
      dimmed "no quote" row is testable without the live daemon. */
   private readonly KNOWN_TICKERS = new Set([
      "NVDA",
      "AAPL",
      "TSLA",
      "AMD",
      "QQQ",
      "SPY",
      "MSFT",
      "GOOG",
      "GOOGL",
      "AMZN",
      "META",
      "VTI",
      "INTC",
      "MU",
      "TSM",
      "ARM",
      "AVGO",
      "NFLX",
      "DIS",
      "BA",
      "MRVL",
      "ALAB"
   ]);
   stocksWatchSet(add: string[], remove: string[]): void {
      const rm = new Set(remove.map((s) => s.toUpperCase()));
      this.fakeWatchSymbols = this.fakeWatchSymbols.filter((s) => !rm.has(s.symbol));
      for (const raw of add) {
         const sym = raw.toUpperCase().trim();
         if (!sym || this.fakeWatchSymbols.some((s) => s.symbol === sym)) continue;
         if (this.KNOWN_TICKERS.has(sym)) {
            this.fakeWatchSymbols.push({
               symbol: sym,
               description: sym,
               assetType: "equity",
               price: 50 + Math.random() * 400,
               dayChange: 0,
               dayChangePct: 0
            });
         } else {
            // Unknown -> nonexistent ticker: comes back unquotable, like a real typo.
            this.fakeWatchSymbols.push({
               symbol: sym,
               assetType: "other",
               price: 0,
               dayChange: 0,
               dayChangePct: 0,
               quotable: false
            });
         }
      }
      this.sinks.watchlist.setWatchlist(
         this.buildFakeWatchlist("ok", Math.floor(Date.now() / 1000))
      );
   }

   /* --- Conversation picker (fake data so offline dev shows the panel) ------- */
   listConversations(_opts: { limit: number; offset: number }): void {
      const now = Math.floor(Date.now() / 1000);
      const fake = [
         { id: 1, title: "OASIS build notes", updatedAt: now - 120, isPinned: true },
         { id: 2, title: "Weather for the weekend", updatedAt: now - 3600, origin: "voice" },
         { id: 3, title: "Standup follow-ups", updatedAt: now - 90000 },
         { id: 4, title: "Grocery reminder", updatedAt: now - 500000, origin: "messaging:sms" }
      ].map((c) => ({
         id: c.id,
         title: c.title,
         createdAt: c.updatedAt,
         updatedAt: c.updatedAt,
         messageCount: 4 + c.id,
         isArchived: false,
         isPrivate: false,
         isPinned: Boolean((c as { isPinned?: boolean }).isPinned),
         origin: (c as { origin?: string }).origin ?? "webui"
      }));
      this.sinks.conversationList.setList(fake, {
         total: fake.length,
         append: false,
         searching: false
      });
   }
   searchConversations(_query: string, _content: boolean): void {
      this.sinks.conversationList.setList([], { append: false, searching: true });
   }
   loadConversation(id: number): void {
      this.sinks.conversationList.setActive(id);
   }
   newConversation(_opts?: { private?: boolean }): Promise<boolean> {
      this.sinks.conversation.clear();
      this.sinks.conversationList.setActive(0);
      return Promise.resolve(true);
   }
   renameConversation(_id: number, _title: string): void {}
   deleteConversation(_id: number): void {}
   setPinned(_id: number, _pinned: boolean): void {}

   /* --- Library (fake notes + documents so offline dev shows the panel) ------ */
   private libraryItems: LibraryItem[] = [];
   refreshLibrary(): void {
      this.sinks.library.setItems(this.libraryItems, {
         append: false,
         searching: false,
         hasMore: false
      });
   }
   searchLibrary(query: string): void {
      const q = query.toLowerCase();
      const hits = this.libraryItems.filter(
         (i) => i.filename.toLowerCase().includes(q) || (i.text ?? "").toLowerCase().includes(q)
      );
      this.sinks.library.setItems(hits, { append: false, searching: true, hasMore: false });
   }
   loadMoreLibrary(_offset: number): void {}
   /* No real files behind the stub: hand back a small markdown blob so the reader has
      something to render for a txt/md stub doc (a pdf stub just "downloads" this). */
   fetchDocumentOriginal(_blobId: string): Promise<{ blob: Blob; contentType: string }> {
      const text =
         "# Stub document\n\nFake original text for offline dev.\n\n- alpha\n- beta\n- gamma\n";
      return Promise.resolve({
         blob: new Blob([text], { type: "text/markdown" }),
         contentType: "text/markdown"
      });
   }
   /* No DAWN vendor scripts behind the stub: a chart visual renders without its library. */
   fetchVendorScript(_path: string): Promise<string> {
      return Promise.reject(new Error("no vendor scripts in the stub"));
   }
   /* No real images behind the stub. */
   fetchImage(_id: string): Promise<{ blob: Blob; contentType: string }> {
      return Promise.resolve({ blob: new Blob(), contentType: "" });
   }
   /* Fake a document upload: echo the file with a bit of extracted text. */
   uploadDocument(file: File): Promise<UploadedDoc> {
      return Promise.resolve({
         filename: file.name,
         content: `Stub extracted text for ${file.name}.`,
         size: file.size,
         type: (file.name.split(".").pop() ?? "").toLowerCase()
      });
   }
   /* Fake an image upload. */
   uploadImage(_image: Blob): Promise<UploadedImage> {
      return Promise.resolve({ id: "img_stubstub0001", mimeType: "image/jpeg", size: 0 });
   }
   /* The stub pretends to be vision-capable so the attach path can be exercised offline. */
   isVisionCapable(): boolean {
      return true;
   }
   /* No DAWN memory to describe: the explore panel shows ids. */
   getMemoryItems(): Promise<ReadonlyMap<string, MemoryItem>> {
      return Promise.resolve(new Map());
   }

   /* Fake reassembled full text for any doc (so a no-original stub doc still reads). */
   getDocumentText(
      id: number
   ): Promise<{ text: string; filename: string; filetype: string } | null> {
      const item = this.libraryItems.find((i) => i.id === id);
      if (!item) return Promise.resolve(null);
      return Promise.resolve({
         text: `# ${item.filename}\n\nReassembled full text (stub) for offline dev.\n\nThis stands in for a generated document's body fetched via doc_library_get.`,
         filename: item.filename,
         filetype: item.filetype
      });
   }

   updateNote(id: number, _label: string, text: string): Promise<string | null> {
      const item = this.libraryItems.find((i) => i.id === id);
      if (item) item.text = text; // reflect the edit offline so the reader/list stay consistent
      return Promise.resolve(null);
   }

   updateDocText(_id: number, _text: string): Promise<string | null> {
      return Promise.resolve(null); // stub: no persistence, report success so the dev editor flow works
   }

   /* Focus puts DAWN in listening; blur returns to idle unless mid-response. */
   setEngaged(engaged: boolean): void {
      this.engaged = engaged;
      if (engaged) this.sinks.reactor.setState("listening");
      else if (!this.responding) this.sinks.reactor.setState("idle");
   }

   stop(): void {
      this.intervals.forEach((t) => window.clearInterval(t));
      this.timeouts.forEach((t) => window.clearTimeout(t));
      window.clearInterval(this.watchReadingsTimer);
      this.watchReadingsTimer = 0;
      window.clearInterval(this.stocksTimer);
      this.stocksTimer = 0;
      window.clearInterval(this.watchTimer);
      this.watchTimer = 0;
      this.intervals = [];
      this.timeouts = [];
   }

   private readonly prefs = new LocalUserPrefs();
   userPrefs(): UserPrefs {
      return this.prefs;
   }

   /* No audio in the stub. */
   playMailChime(): void {}

   /* No audio graph in the stub, so teardown is just stop() (and the settings' listeners). */
   dispose(): void {
      this.stop();
      this.prefs.dispose();
   }

   /* --- seed + synthetic activity ------------------------------------------ */

   private seed(store: Store): void {
      /* Calendar (persistent primary glance): rests at its ambient summary. */
      store.upsert({
         id: "calendar",
         kind: "calendar",
         summary: RESTING.calendar,
         detail: "10:00  Daily standup\n11:30  Design review",
         restImportance: IMPORTANCE.ambient,
         importance: IMPORTANCE.ambient,
         position: { x: -0.66, y: -0.5 },
         tone: "nominal"
      });
      /* Subsystems (persistent near-invisible heartbeat): earns attention only
         by failing. Rests just at the mid tier so it is present but quiet. */
      store.upsert({
         id: "subsystems",
         kind: "subsystems",
         summary: RESTING.subsystems,
         detail: "asr · llm · tts · mqtt · ha",
         restImportance: 0.85,
         importance: 0.85,
         position: { x: 0.66, y: -0.5 },
         tone: "nominal"
      });
      /* Email (event-driven): near-invisible at rest. */
      store.upsert({
         id: "email",
         kind: "email",
         summary: RESTING.email,
         restImportance: IMPORTANCE.invisible,
         importance: IMPORTANCE.invisible,
         position: { x: 0.66, y: 0.5 },
         tone: "nominal"
      });
      /* Pinned panels dock to the side rails, always present. */
      store.upsert({
         id: "music",
         kind: "music",
         summary: "Neon Meridian",
         detail: "The Midnight · Monsters",
         pinned: true,
         dock: "left",
         dockOrder: 0,
         dockOnly: true,
         progress: 0.36,
         restImportance: IMPORTANCE.ambient,
         importance: IMPORTANCE.ambient,
         position: { x: 0, y: 0 },
         tone: "nominal"
      });
      store.upsert({
         id: "documents",
         kind: "documents",
         summary: "Recent documents",
         detail: "12 indexed · 4 today",
         items: ["OASIS_build_notes.md", "DAWN_architecture.pdf", "q3_roadmap.docx"],
         pinned: true,
         dock: "right",
         dockOrder: 0,
         dockOnly: true,
         restImportance: IMPORTANCE.ambient,
         importance: IMPORTANCE.ambient,
         position: { x: 0, y: 0 },
         tone: "nominal"
      });
   }

   /* Fake library: two notes with bodies, a couple readable docs, a binary doc, and one
      with no stored original (metadata-only) so every reader branch is exercised offline. */
   private seedLibrary(): void {
      const now = Math.floor(Date.now() / 1000);
      this.libraryItems = [
         {
            id: 1,
            filename: "Kitchen remodel notes",
            filetype: "note",
            isNote: true,
            text: "## Kitchen remodel\n\n- Replace the **backsplash**\n- Pendant lights over the island\n- Call the electrician re: 240V for the range\n\n> Keep it under budget.",
            numChunks: 1,
            isGlobal: false,
            createdAt: now - 3600
         },
         {
            id: 2,
            filename: "Standup scratch",
            filetype: "note",
            isNote: true,
            text: "Yesterday: wired the Library panel.\nToday: reader overlay + document fetch.\nBlockers: none.",
            numChunks: 1,
            isGlobal: false,
            createdAt: now - 90000
         },
         {
            id: 3,
            filename: "q3_roadmap.md",
            filetype: "md",
            isNote: false,
            numChunks: 6,
            isGlobal: true,
            createdAt: now - 200000,
            originalBlobId: "stub-md",
            hasOriginal: true
         },
         {
            id: 4,
            filename: "meeting_transcript.txt",
            filetype: "txt",
            isNote: false,
            numChunks: 3,
            isGlobal: false,
            createdAt: now - 400000,
            originalBlobId: "stub-txt",
            hasOriginal: true
         },
         {
            id: 5,
            filename: "DAWN_architecture.pdf",
            filetype: "pdf",
            isNote: false,
            numChunks: 14,
            isGlobal: false,
            createdAt: now - 800000,
            originalBlobId: "stub-pdf",
            hasOriginal: true
         },
         {
            id: 6,
            filename: "legacy_upload.docx",
            filetype: "docx",
            isNote: false,
            numChunks: 9,
            isGlobal: false,
            createdAt: now - 1000000
         }
      ];
      this.sinks.library.setItems(this.libraryItems, {
         append: false,
         searching: false,
         hasMore: false
      });
   }

   /* Borrow a panel to announce, then hand it back to its resting summary. */
   private announce(
      id: string,
      summary: string,
      detail: string,
      opts: { tone?: "nominal" | "attention"; to?: number; restoreAfter?: number } = {}
   ): void {
      const store = this.sinks.store;
      store.upsert({ id, kind: id, summary, detail });
      store.spike(id, opts.to ?? IMPORTANCE.alert, opts.tone);
      if (opts.restoreAfter) {
         this.timeouts.push(
            window.setTimeout(() => {
               store.upsert({ id, kind: id, summary: RESTING[id] });
               if (opts.tone === "attention") store.spike(id, 0, "nominal");
            }, opts.restoreAfter)
         );
      }
   }

   private startPanelEvents(): void {
      const emailSubjects = [
         "Re: OASIS build",
         "Calendar: invite accepted",
         "Shipment out for delivery",
         "AURA firmware digest"
      ];
      const faults = [
         ["MQTT bridge degraded", "mqtt · reconnecting"],
         ["TTS latency high", "tts · 1.8s"],
         ["Vision model stalled", "mirage · restarting"]
      ];
      let e = 0;
      let f = 0;

      this.intervals.push(
         window.setInterval(() => {
            this.announce("email", emailSubjects[e++ % emailSubjects.length], "1 new · just now", {
               restoreAfter: 9000
            });
         }, 10000)
      );
      this.intervals.push(
         window.setInterval(() => {
            this.announce("calendar", "Standup starting now", "10:00  Daily standup · join", {
               restoreAfter: 9500
            });
         }, 23000)
      );
      this.intervals.push(
         window.setInterval(() => {
            const [summary, detail] = faults[f++ % faults.length];
            this.announce("subsystems", summary, detail, {
               tone: "attention",
               restoreAfter: 10000
            });
         }, 33000)
      );

      /* Music progress advances so the pinned now-playing feels live. */
      let musicProg = 0.36;
      const tracks = [
         ["Neon Meridian", "The Midnight · Monsters"],
         ["Sunset", "The Midnight · Endless Summer"],
         ["Vansire", "Angel Youth · b4"]
      ];
      let track = 0;
      this.intervals.push(
         window.setInterval(() => {
            musicProg += 0.008;
            if (musicProg >= 1) {
               musicProg = 0;
               track = (track + 1) % tracks.length;
               const [title, sub] = tracks[track];
               this.sinks.store.upsert({ id: "music", kind: "music", summary: title, detail: sub });
            }
            this.sinks.store.upsert({ id: "music", kind: "music", progress: musicProg });
         }, 1000)
      );
   }

   /* Telemetry (stands in for DAWN STAT/MQTT). Updated every 4s so the numbers
      do not churn every second and undercut the resting calm. */
   private startTelemetry(): void {
      let uptime = 0;
      const tick = (): void => {
         uptime += 4;
         const lat = 38 + Math.round(Math.sin(uptime * 0.2) * 6 + Math.random() * 4);
         const cpu = 21 + Math.round(Math.sin(uptime * 0.1) * 5 + Math.random() * 3);
         const hh = String(Math.floor(uptime / 3600)).padStart(2, "0");
         const mm = String(Math.floor((uptime % 3600) / 60)).padStart(2, "0");
         const ss = String(uptime % 60).padStart(2, "0");
         this.sinks.telemetry.update({
            link: "ONLINE",
            lat: `${lat}ms`,
            cpu: `${cpu}%`,
            up: `${hh}:${mm}:${ss}`
         });
      };
      tick();
      this.intervals.push(window.setInterval(tick, 4000));
   }

   private startReactorDemo(): void {
      this.intervals.push(
         window.setInterval(() => {
            if (this.responding || this.engaged) return;
            this.sinks.reactor.setState(DEMO_STATES[this.demoIdx % DEMO_STATES.length]);
            this.demoIdx++;
         }, 5000)
      );
   }
}
