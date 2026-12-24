/*
 * Composition root. Wires the layers together and runs the one frame loop. This
 * is the only place that knows every part exists; each layer knows only the one
 * below it (brief S7, downward-only dependencies):
 *
 *   ingest  ->  state  ->  choreography  ->  render
 *
 * Ingest is a single boundary (src/ingest/ingest.ts) that fans DAWN data out to
 * four sinks: the store, the reactor (anchor), the conversation view, and the
 * HUD telemetry. The fake StubIngest and the real WebSocket client are two
 * implementations of it, so wiring DAWN swaps ONE line below (`new StubIngest`).
 * Nothing else in this file changes. The anchor runs alongside on the same clock.
 */

/* Self-hosted fonts (bundled by Vite, no runtime CDN). Latin subset only, and
   only the weights the UI uses, so we do not ship Cyrillic/Greek we never draw. */
import { arePanelsLocked, setPanelsLocked } from "./render/panel-lock.ts";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/orbitron/latin-500.css"; // the clock face (--font-clock)
import "@fontsource/orbitron/latin-600.css";

import "./styles/main.css";
import "./styles/panels.css";
import "./styles/login.css";
import "./styles/convo.css";
import "./styles/model.css";
import "./styles/list-card.css";
import "./styles/music.css";
import "./styles/calendar.css";
import "./styles/homeassistant.css";
import "./styles/watches.css";
import "./styles/stocks.css";
import "./styles/email.css";
import "./styles/watchlist.css";
import "./styles/library.css";
import "./styles/docview.css";
import "./styles/syntax.css";
import "./styles/context.css";
import "./styles/memory.css";
import "./styles/work.css";
import "./styles/changes.css";
import "./styles/notifications.css";
import "./styles/dialog.css";
import "./styles/conversations.css";
import "./styles/standby.css";
import "./styles/inspect.css";

import {
   CONVO_PANEL,
   SYNTAX_SCHEMES,
   applyPalette,
   applySyntax,
   isSyntaxScheme,
   type SyntaxScheme
} from "./design/tokens.ts";
import {
   CORE_HUE_DEFAULT,
   CORE_HUE_MAX,
   CORE_HUE_MIN,
   coreColorAt
} from "./anchor/core-palette.ts";
import {
   applyUiScale,
   formatUiScale,
   getUiScale,
   setUiScale,
   UI_SCALE_DEFAULT,
   UI_SCALE_STEPS
} from "./design/ui-scale.ts";
import { Store } from "./state/store.ts";
import { Choreographer } from "./choreography/choreographer.ts";
import { Css3dRenderer } from "./render/css3d.ts";
import { PanelDrag } from "./render/panel-drag.ts";
import { createReactor } from "./anchor/reactor.ts";
import { DawnIngest } from "./ingest/dawn-ws.ts";
import type { Ingest, MicCaptureState, ReactorSink } from "./ingest/ingest.ts";
import { mountStandby } from "./standby/standby.ts";
import { mountMemoryInspect, type MemoryInspectView } from "./inspect/memory-inspect.ts";
import {
   STANDBY_STEPS,
   STANDBY_DEFAULT,
   getStandbyMin,
   setStandbyMin,
   formatStandbyMin
} from "./standby/standby-timeout.ts";
import { mountHud } from "./hud/hud.ts";
import { mountConversation } from "./conversation/conversation.ts";
import { mountMenu, type MenuSlider } from "./menu/menu.ts";
import { openDialog, closeDialog } from "./menu/dialog.ts";
import { mountLogin } from "./auth/login-panel.ts";
import { mountMusicPlayer } from "./music/music-player.ts";
import { mountCalendarPanel } from "./calendar/calendar-panel.ts";
import { mountHAPanel } from "./homeassistant/ha-panel.ts";
import { mountWatchesPanel } from "./watches/watches-panel.ts";
import { mountStocksPanel } from "./stocks/stocks-panel.ts";
import { mountEmailPanel } from "./email/email-panel.ts";
import { registerRaisable } from "./render/movable.ts";
import { OPACITY_STEPS, applyPanelOpacity, opacityAt, toOffset } from "./render/panel-opacity.ts";
import type { EmailSource } from "./ingest/email.ts";
import { mountWatchlistPanel } from "./watchlist/watchlist-panel.ts";
import { mountLibraryPanel } from "./library/library-panel.ts";
import { mountContextPanel } from "./context/context-panel.ts";
import { mountMemoryPanel } from "./memory/memory-panel.ts";
import { mountConversationPicker } from "./conversation-picker/conversation-picker.ts";
import { mountWorkPanel } from "./work/work-panel.ts";
import { mountChangesPanel } from "./changes/changes-panel.ts";
import { mountForgetLearned } from "./memory/forget-memories.ts";
import { Notifications } from "./notify/notifications.ts";

/* 1. Design foundation: mirror the palette into CSS custom properties so the
      stylesheets and the anchor shader share one tunable source. */
applyPalette();
/* User's persisted UI-size multiplier, applied before first paint so type/spacing
   settle at the chosen scale with no reflow flash. */
applyUiScale();

/* 2. The layers + views. */
const store = new Store();
const choreographer = new Choreographer(
   window.matchMedia("(prefers-reduced-motion: reduce)").matches
);

const field = document.getElementById("field") as HTMLElement;
const docks = document.getElementById("docks") as HTMLElement;
const canvas = document.getElementById("anchor") as HTMLCanvasElement;
const stage = document.getElementById("stage") as HTMLElement;
/* Closing a notification removes it and notifies ingest (a ringing alarm needs a real
   dismiss to DAWN); the hook is assigned once the ingest exists further down. This is
   the × control's handler now, not a tap. */
let notifyDismiss: (id: string) => void = () => {};
const closePanel = (id: string): void => {
   store.remove(id);
   notifyDismiss(id);
};
/* A tap (no drag): notifications do nothing on tap now (× closes, drag docks); a
   non-notification ambient panel still pins on tap. */
const tapPanel = (id: string): void => {
   const el = store.get(id);
   if (!el || el.closeable) return;
   store.togglePin(id);
};
/* A panel dropped off the rails: if it was docked, float it back; a floating one just
   stays floating. */
const floatPanel = (id: string): void => {
   if (store.get(id)?.pinned) store.togglePin(id);
};

const renderer = new Css3dRenderer(
   field,
   docks,
   tapPanel,
   (id, over) => store.setHovered(id, over),
   closePanel
);
/* The center reactor, or a stand-in that does nothing when this browser has no WebGL2: Aurora
   still starts, and says why the center is empty (below, once notices can show). */
const { reactor: anchor, live: reactorLive } = createReactor(canvas);
const hud = mountHud(stage);
/* Exploring the memory core: it leaves when the core stops showing, on standby, and when a notice
   opens something the faded dashboard holds. */
let dawnTimezone: string | undefined; // the DAWN user's zone, for the explore panel's dates
const inspect: MemoryInspectView = mountMemoryInspect(stage, canvas, anchor, {
   items: (ids) => ingest.getMemoryItems(ids),
   timezone: () => dawnTimezone
});

/* Top-centre settings menu: enable/disable which panels the dashboard shows. */
/* Store-backed ambient panels the Panels menu can enable/disable. The music player
   and calendar card are not here: they are standalone views (mounted below) toggled
   through their own controllers, appended to the Panels list separately. */
const PANEL_LABELS: Record<string, string> = {
   email: "Email",
   subsystems: "Subsystems",
   documents: "Documents"
};
/* Display kill switches double as a profiling tool (bloom is the real GPU cost;
   star field and clouds are cheap but exposed for comparison). Persisted so a chosen
   profile survives a reload; the anchor applies it (below, and on each toggle). */
const DISPLAY_KEY = "aurora.display";
const display = ((): {
   starfield: boolean;
   clouds: boolean;
   bloom: boolean;
   memoryCore: boolean;
   coreHue: number;
   codeColours: SyntaxScheme;
   boldKeywords: boolean;
   /* How solid the backgrounds are (render/panel-opacity.ts offsets), and whether the two
      sliders move together. */
   panelOpacity: number;
   convoOpacity: number;
   opacityTogether: boolean;
} => {
   const d = {
      starfield: true,
      clouds: true,
      bloom: true,
      memoryCore: false,
      coreHue: CORE_HUE_DEFAULT,
      codeColours: "aurora" as SyntaxScheme,
      boldKeywords: false,
      panelOpacity: 0,
      convoOpacity: 0,
      opacityTogether: true
   };
   try {
      const saved = JSON.parse(localStorage.getItem(DISPLAY_KEY) ?? "{}") as Record<
         string,
         unknown
      >;
      for (const k of [
         "starfield",
         "clouds",
         "bloom",
         "memoryCore",
         "boldKeywords",
         "opacityTogether"
      ] as const) {
         if (typeof saved[k] === "boolean") d[k] = saved[k];
      }
      const hue = saved.coreHue;
      if (
         typeof hue === "number" &&
         Number.isInteger(hue) &&
         hue >= CORE_HUE_MIN &&
         hue <= CORE_HUE_MAX
      )
         d.coreHue = hue;
      if (isSyntaxScheme(saved.codeColours)) d.codeColours = saved.codeColours;
      d.panelOpacity = toOffset(saved.panelOpacity);
      d.convoOpacity = toOffset(saved.convoOpacity);
   } catch {
      /* corrupt/absent -> defaults (all on) */
   }
   return d;
})();
const saveDisplay = (): void => localStorage.setItem(DISPLAY_KEY, JSON.stringify(display));
/* Push the persisted layer state onto the anchor now (its own defaults are all-on, so a
   saved-off layer would otherwise flash on until first toggled). */
anchor.setStarfield(display.starfield);
anchor.setClouds(display.clouds);
anchor.setBloom(display.bloom);
applySyntax(display.codeColours, display.boldKeywords);
anchor.setCoreColor(coreColorAt(display.coreHue));
/* The backgrounds' opacity: the panels', and the conversation's (the reactor dims behind it to
   match). Together, a move of either moves both. */
const applyOpacity = (): void => {
   applyPanelOpacity("panel", display.panelOpacity);
   applyPanelOpacity("convo", display.convoOpacity);
   anchor.setConvoAlpha(opacityAt(CONVO_PANEL.alpha, display.convoOpacity));
};
const setOpacity = (which: "panelOpacity" | "convoOpacity", v: number): void => {
   display[which] = v;
   if (display.opacityTogether) display.panelOpacity = display.convoOpacity = v;
   applyOpacity();
   saveDisplay();
};
const opacitySlider = (
   label: string,
   which: "panelOpacity" | "convoOpacity",
   base: number
): MenuSlider => ({
   label,
   steps: OPACITY_STEPS,
   get: () => display[which],
   format: (v) => `${Math.round(opacityAt(base, v) * 100)}%`,
   valueText: (v) => `${Math.round(opacityAt(base, v) * 100)}%`,
   onChange: (v) => setOpacity(which, v),
   reset: () => setOpacity(which, 0)
});
applyOpacity();
/* The memory core draws DAWN's memory graph, so it's offered only once there is one to draw. In
   development, ?reactor=standin draws a generated graph shaped like a real store instead of
   DAWN's (loaded only in development builds). */
let memoryGraphReady = false;
const standIn =
   import.meta.env.DEV && new URLSearchParams(window.location.search).get("reactor") === "standin";
if (standIn) {
   const { standInGraphData } = await import("./anchor/graph-standin.ts");
   anchor.setMemoryGraph(standInGraphData());
   memoryGraphReady = true;
}
const applyReactorStyle = (): void => {
   const memory = display.memoryCore && memoryGraphReady;
   if (!memory) inspect.leave();
   anchor.setStyle(memory ? "memory" : "classic");
   /* The memory core has its own frame; the classic reactor's reticle would cross it. */
   document.body.classList.toggle("reactor-memory", memory);
};
applyReactorStyle();
/* TTS toggle is backed by the ingest (DAWN), which exists further down; wired once it
   does. (New Chat now lives in the conversation picker's header, not the System menu.) */
const ttsControl = { get: (): boolean => false, toggle: (): void => {} };

/* 3. Ingest: the single DAWN boundary. Created here (before the menu) so the MODEL
      panel can bind to it; the rest of the app sees only the `Ingest` interface.
      Started at the end, once all four sinks exist. */
const dawn = new DawnIngest();
const ingest: Ingest = dawn;

/* Notification layer: self-owned movable notice cards (they snap like the instruments).
   The x closes a notice and propagates to DAWN (a ringing alarm needs a real dismiss). */
const notifications = new Notifications(
   stage,
   (id) => ingest.dismiss(id),
   (id, action, value) => ingest.noticeAction(id, action, value),
   /* Tap a briefing card to open its conversation (same load path the picker uses), or a
      new-mail card to open its message in the Mail panel. */
   (target) => {
      inspect.leave(); // what it opens is in the dashboard
      if (target.kind === "conversation") ingest.loadConversation(target.id);
      else if (target.kind === "job") workPanel.showJob(target.id);
      else emailPanel.openMessage(target.accountId, target.messageId);
   }
);

/* A context the browser takes away while running (a GPU reset, a driver update) usually comes back
   within a moment, and the reactor carries on. One that stays gone (repeated GPU resets, a GPU
   that went away) would leave the center black with no reason given, so after a few seconds the
   same notice says so, until it comes back. */
const CONTEXT_LOST_NOTICE_MS = 5000;
let contextLostTimer = 0;
anchor.onLiveChange((live) => {
   window.clearTimeout(contextLostTimer);
   if (live) {
      notifications.remove("no-webgl");
      return;
   }
   contextLostTimer = window.setTimeout(
      () =>
         notifications.notify({
            id: "no-webgl",
            kind: "notice",
            summary: "The animated centerpiece stopped",
            detail:
               "The browser lost its graphics context (a GPU reset or a driver problem) and hasn't given it back. Everything else works. Reloading the page usually brings it back.",
            tone: "nominal",
            persist: true
         }),
      CONTEXT_LOST_NOTICE_MS
   );
});

if (!reactorLive)
   notifications.notify({
      id: "no-webgl",
      kind: "notice",
      summary: "The animated centerpiece is off",
      detail:
         "It needs WebGL, which this browser has turned off or can't use. Everything else works. A browser setting, an extension or a privacy mode may be blocking it.",
      tone: "nominal",
      /* Kept until closed: a toast would expire while a signed-out user is still on the login card. */
      persist: true
   });

/* Ambient standby (screensaver): after the configured inactivity it fades the chrome and
   dims the reactor to a resting ember; input / a live alert wakes it. Constructed here so the
   reactor + notification sinks (below) and the mic subscription can be decorated to feed it. */
const standby = mountStandby({
   onStandby: (on) => {
      if (on) inspect.leave(); // the screensaver shows the dashboard's resting state
      anchor.setStandby(on);
      /* Standby is "nobody watching": suspend the portfolio push so DAWN stops fetching from
         Schwab while the screensaver is up (resume gets a fresh snapshot instantly on wake). */
      stocksPanel.setSuspended(on);
      watchlistPanel.setSuspended(on);
      emailPanel.setSuspended(on); // the panel half only; opt-in new-mail notices keep listening
   },
   isAlarmRinging: () => dawn.isAlarmRinging()
});
dawn.onVoiceWake(() => standby.wakeOnVoice()); // a wake-word match wakes the display

/* The music player: a dedicated interactive view (like the conversation console).
   It reflects DAWN's music_state/position and sends transport through the ingest;
   its spectrum meter reads the music AudioNode's own analyser. Mounted here (before
   the menu) so the Panels menu can bind to its show/hide. */
const musicPlayer = mountMusicPlayer(stage, {
   audio: dawn.getMusicAudio(),
   control: (action, params) => ingest.musicControl(action, params),
   queueList: () => ingest.musicQueueList(),
   search: (query) => ingest.musicSearch(query),
   library: (type, params) => ingest.musicLibrary(type, params)
});

/* The calendar panel: a standalone movable view (like the music player) with three tabs. Today is
   the day's calendar events and DAWN's own items in one timeline, Month the month ahead (both
   read-only, the Month tab's window read while it shows); Schedule is DAWN's
   whole schedule, with the writes DAWN allows on each event, each from a button. The clock's line
   under the time reads the same schedule and opens the Schedule tab. */
const calendarPanel = mountCalendarPanel(
   stage,
   {
      cancel: (id, occurrence) => ingest.scheduleCancel(id, occurrence),
      clearMissed: (id) => ingest.scheduleClearMissed(id),
      respond: (id, action, minutes) => ingest.scheduleRespond(id, action, minutes),
      setInstructions: (id, text) => ingest.scheduleSetInstructions(id, text)
   },
   (range) => ingest.calendarRange(range)
);
hud.setSchedule({
   events: () => calendarPanel.scheduleEvents(),
   open: () => calendarPanel.showSchedule()
});

/* The Home Assistant board: a standalone movable view showing DAWN's HA entity
   snapshot grouped by room, with interactive widgets. The ingest polls HA and feeds it
   the entity set + connection status; manual refresh forces a live re-poll; control
   intents route to ingest.haControl (a deliberate user action -> ha_call_service,
   signal-map §9.4). */
const haPanel = mountHAPanel(stage, {
   onRefresh: () => ingest.refreshHA(),
   onControl: (call) => ingest.haControl(call),
   /* A control fired at a dead/half-open link would silently vanish, so gate the widgets
      on the ingest's heartbeat-backed liveness: block + notify instead of a lying flip. */
   isLive: () => dawn.isLinkLive(),
   notify: (m) => dawn.notifyUser(m)
});

/* The Watches board: DAWN's SAGE proactive-alert rules (what it's watching + live readings),
   the config side of the attention notices. The ingest polls watch_list (no push); the enable
   toggle is a benign per-watch flip (watch_set_enabled), gated on liveness like the HA board.
   The global attention flag is display-only for now (toggling it is a set_config: an admin-only
   parity gap with DAWN's WebUI). */
const watchesPanel = mountWatchesPanel(stage, {
   onRefresh: () => ingest.requestWatches(),
   onToggle: (id, enabled) => ingest.setWatchEnabled(id, enabled),
   /* Opt the 1 Hz live-readings stream in/out with the panel's visibility (subscribe-gated
      server-side, so DAWN only streams while the board is on screen). */
   onReadingsSubscribe: (enabled) => ingest.watchReadingsSubscribe(enabled),
   /* Phase-2 CRUD - deliberate per-user rule edits (remove is confirm-gated in the panel). */
   onAdd: (metric, fields) => ingest.addWatch(metric, fields),
   onUpdate: (id, fields) => ingest.updateWatch(id, fields),
   onRemove: (id) => ingest.removeWatch(id),
   isLive: () => dawn.isLinkLive(),
   notify: (m) => dawn.notifyUser(m)
});

/* The Stocks panel: a read-only view of the user's OWN Schwab portfolio, pushed over the WS.
   The subscription is gated on effective visibility (shown AND not standby/hidden), so DAWN
   only fetches from Schwab while someone is actually looking. Reads only (subscribe/get); the
   Schwab OAuth re-auth stays with DAWN's CLI. */
const stocksPanel = mountStocksPanel(stage, {
   onPortfolioSubscribe: (enabled, extHours) => ingest.stocksPortfolioSubscribe(enabled, extHours),
   onRefresh: (extHours) => ingest.refreshStocks(extHours),
   isLive: () => dawn.isLinkLive(),
   notify: (m) => dawn.notifyUser(m)
});

/* The Watchlist panel: the user's tracked (NOT held) Schwab symbols, its OWN standalone panel and
   its OWN subscription, independent of and gated separately from the portfolio (Portfolio = held,
   Watchlist = tracked). Quote reads + the user's watchlist writes (add/remove, like the Watches
   panel verbs); no OAuth surface. */
const watchlistPanel = mountWatchlistPanel(stage, {
   onWatchSubscribe: (enabled, extHours) => ingest.stocksWatchSubscribe(enabled, extHours),
   onRefresh: (extHours) => ingest.refreshWatchlist(extHours),
   onWatchSet: (add, remove) => ingest.stocksWatchSet(add, remove),
   isLive: () => dawn.isLinkLive(),
   notify: (m) => dawn.notifyUser(m)
});

/* The Mail panel: the user's own inboxes (list, read, triage, hand a message to the assistant).
   It depends only on the EmailSource boundary: DawnIngest's, whose availability follows DAWN's
   `email_client` flag, or - in dev only, with ?email=sim - a simulated mailbox. The sim is a
   dynamic import behind import.meta.env.DEV, so a production build never contains it. */
let emailSource: EmailSource = dawn.emailSource();
if (import.meta.env.DEV) {
   const params = new URLSearchParams(window.location.search);
   if (params.get("email") === "sim") {
      const { EmailSim } = await import("./ingest/email-sim.ts");
      emailSource = new EmailSim({ revoked: params.has("revoked") });
   }
}
const emailPanel = mountEmailPanel(stage, {
   source: emailSource,
   prefs: ingest.userPrefs(),
   playChime: () => ingest.playMailChime(),
   /* "Discuss": the email goes into the composer as a chip (a reference; DAWN fetches and wraps
      the content itself). "Privately" starts a new chat marked private first. */
   /* Discuss appears only once DAWN takes an email in a chat turn (`email_refs`, P1.4). */
   canDiscuss: () => dawn.supportsEmailRefs(),
   onDiscuss: (ref, { newChat }) => {
      if (!newChat) {
         conversation.addEmailRef(ref);
         return;
      }
      /* The chip is armed only once DAWN has confirmed the new conversation private. */
      void ingest.newConversation({ private: true }).then((ok) => {
         if (ok) conversation.addEmailRef(ref);
         else dawn.notifyUser("Couldn't start a private chat - the email wasn't added.");
      });
   },
   notify: (notice) => notifications.notify(notice),
   removeNotice: (id) => notifications.remove(id)
});

/* The Library panel: a standalone movable view listing DAWN's notes + documents, opening
   any item in a large centered reading overlay. Read-only; the ingest polls doc_library_list
   and the panel fetches a document's original through the ingest (never DAWN directly). */
const libraryPanel = mountLibraryPanel(stage, {
   onRefresh: () => ingest.refreshLibrary(),
   onSearch: (query) => ingest.searchLibrary(query),
   onLoadMore: (offset) => ingest.loadMoreLibrary(offset),
   fetchOriginal: (blobId) => ingest.fetchDocumentOriginal(blobId),
   getFullText: (id) => ingest.getDocumentText(id),
   saveEdit: (item, text) =>
      item.isNote
         ? ingest.updateNote(item.id, item.filename, text)
         : ingest.updateDocText(item.id, text)
});

/* The Context panel: a standalone movable view showing what DAWN pulled into context for
   the latest turn (the pushed context_injection frame). Read-only, no controller options -
   it is a pure sink. Defaults hidden; summoned from the Panels menu. */
const contextPanel = mountContextPanel(stage, {
   onDeleteMemory: (itemId) => ingest.deleteMemory(itemId)
});

/* The Memory panel: what memory learned, a batch at a time, with undo / keep / forget on the
   user's own memory (memory_batches). Offered only by a DAWN that records batches; defaults
   hidden, summoned from the Panels menu. */
const memoryPanel = mountMemoryPanel(stage, {
   list: (before) => ingest.listMemoryBatches(before),
   undo: (batchId, opId) => ingest.undoMemoryBatch(batchId, opId),
   keep: (batchId, opId) => ingest.keepMemoryOp(batchId, opId),
   forget: (factId) => ingest.forgetMemoryFact(factId),
   open: (conversationId) => ingest.loadConversation(conversationId)
});

/* The conversation picker: fixed menu-band chrome (top band, between the clock and the
   center menu) that lists / searches / opens the user's conversations and does the
   sanctioned conversation writes (new, rename, pin, and confirm-gated delete). It reaches
   DAWN only through the ingest; the ingest feeds it the list + active id + live pushes. */
const conversationPicker = mountConversationPicker(stage, {
   onLoad: (id) => ingest.loadConversation(id),
   onNew: () => void ingest.newConversation(),
   onSearch: (query, content) => ingest.searchConversations(query, content),
   onRename: (id, title) => ingest.renameConversation(id, title),
   onDelete: (id) => ingest.deleteConversation(id),
   onPin: (id, pinned) => ingest.setPinned(id, pinned),
   onForgetMemories: (id) => ingest.forgetConversationMemories(id),
   onLoadMore: (offset) => ingest.listConversations({ limit: 50, offset })
});

/* The Work panel: DAWN's background jobs and coding runs, running and finished, with what DAWN
   allows on each (Cancel, Resume, Delete; the destructive two behind a named confirm), and what a
   coding run waits on from the user (a permission or a question, also a card). It replaces
   the old running-jobs card; the Started and Finished notices open it on their job. */
const workPanel = mountWorkPanel(stage, {
   history: (before) => ingest.jobsHistory(before),
   action: (action, id) => ingest.jobAction(action, id),
   open: (id) => {
      inspect.leave();
      ingest.loadConversation(id);
   },
   titleOf: (id) => conversationPicker.titleOf(id),
   reply: (job, request, decision, answer) => ingest.codingReply(job, request, decision, answer),
   refreshRequests: () => ingest.codingRefresh(),
   changes: (id, opener) => changesPanel.show(id, opener)
});

/* A coding run's changes: its files, commits and diffs (coding_view), opened from its Work row or
   the link at the end of its report, and closed again. */
const changesPanel = mountChangesPanel(stage, {
   open: (id) => ingest.changesOpen(id),
   ask: (want) => ingest.changesAsk(want),
   close: () => ingest.changesClose(),
   preview: (id) => ingest.changesPreview(id),
   publish: (id, args) => ingest.changesPublish(id, args),
   closeRun: (id, confirmHead) => ingest.changesCloseRun(id, confirmHead),
   titleOf: (id) => workPanel.jobTitle(id)
});

/* The offer to forget what a conversation taught once it goes private (DAWN counts it after
   set_private). A named confirm; only its Forget button reaches the destructive write. */
const forgetLearned = mountForgetLearned({
   onForget: (id) => ingest.forgetConversationMemories(id)
});

/* System > About: what this is, the daemon + interface versions, and the project link.
   DAWN's version is feature-detected (shows "—" until the daemon advertises one). */
const openAbout = (): void => {
   const dawnVer = dawn.getConnectionInfo().dawnVersion;
   openDialog({
      title: "D.A.W.N.",
      sub: "The OASIS Project",
      rows: [
         { label: "DAWN", value: dawnVer ? `v${dawnVer}` : "—" },
         { label: "Interface", value: `Aurora v${__APP_VERSION__}` }
      ],
      link: { label: "oasisproject.net", href: "https://oasisproject.net/" }
   });
};

/* System > Connection: live link state, the server the browser talks to, and a
   Log out action (ends the login server-side, clears the user's stored state, reloads to the
   login card). */
const openConnection = (): void => {
   const info = dawn.getConnectionInfo();
   const linked = info.status === "connected";
   const statusLabel = linked
      ? "Linked"
      : info.status.charAt(0).toUpperCase() + info.status.slice(1);
   openDialog({
      title: "Connection",
      rows: [
         {
            label: "Status",
            value: statusLabel,
            tone: linked ? "ok" : info.status === "error" ? "alert" : undefined
         },
         { label: "Server", value: info.server },
         ...(info.detail ? [{ label: "Detail", value: info.detail }] : [])
      ],
      actions: linked ? [{ label: "Log out", onClick: () => void dawn.logout(), danger: true }] : []
   });
};

/* System > Microphone: pick the input device voice uses. getUserMedia defaults to the
   system input, which can be the wrong one; this lets the user choose and remembers it.
   Device labels populate only after mic permission has been granted. */
const openMicDevice = async (): Promise<void> => {
   const mic = dawn.getMicControl();
   const [devices, current] = [await mic.listDevices(), mic.currentDevice()];
   openDialog({
      title: "Microphone",
      sub: "Voice input device",
      choices: devices.map((d) => ({ label: d.label, value: d.id, selected: d.id === current })),
      onChoose: (id) => mic.setDevice(id)
   });
};

/* System > "Always on (this browser)" toggle. Turning it OFF applies immediately when the link
   is live, and otherwise converges on the next reconnect (the ingest re-asserts the desired
   state on the session frame, so an offline "turn off" is never lost). Turning it ON weakens
   login-expiry (the browser stays signed in + connected in the background, no password re-prompt,
   up to 30 days), so gate it behind an explicit, fail-closed consent dialog: only the "Turn on"
   action enables it - Cancel, Escape, and a backdrop click all leave it off. */
const toggleKeepalive = (): void => {
   if (dawn.isKeepaliveEnabled()) {
      dawn.setKeepalive(false);
      return;
   }
   openDialog({
      title: "Always on",
      body:
         "Keep this browser signed in and connected while it stays open. It won't ask for your " +
         "password again (up to 30 days) and it stays connected in the background. Only turn this " +
         "on for a device you personally trust and control; anyone with access to it stays signed " +
         "in as you.",
      actions: [
         { label: "Turn on", onClick: () => dawn.setKeepalive(true) },
         { label: "Cancel", onClick: () => {} }
      ]
   });
};

const menu = mountMenu(stage, {
   onConnection: openConnection,
   onMicDevice: () => void openMicDevice(),
   onAbout: openAbout,
   /* System-menu preference: gate the client alarm chime + ringing loop (the spoken alarm
      rides the general TTS mute). Backed by the ingest, persisted there. */
   systemToggles: [
      {
         label: "Alarm sounds",
         get: () => dawn.alarmSoundsEnabled(),
         toggle: () => dawn.setAlarmSounds(!dawn.alarmSoundsEnabled())
      },
      {
         label: "Always on (this browser)",
         get: () => dawn.isKeepaliveEnabled(),
         toggle: toggleKeepalive
      }
   ],
   /* Screen saver: after this inactivity the display enters ambient standby (Off = disabled).
      A pure client display preference - persisted locally, no DAWN verb. */
   systemSlider: {
      label: "Screen saver",
      steps: STANDBY_STEPS,
      get: () => getStandbyMin(),
      format: (v) => formatStandbyMin(v),
      onChange: (v) => {
         setStandbyMin(v);
         standby.setTimeoutMinutes(v);
      },
      reset: () => {
         setStandbyMin(STANDBY_DEFAULT);
         standby.setTimeoutMinutes(STANDBY_DEFAULT);
      }
   },
   model: dawn.getModelControl(),
   /* Store-backed panels, plus the standalone calendar + music views appended. */
   getPanels: () =>
      [
         ...store
            .snapshot()
            .filter((e) => PANEL_LABELS[e.id])
            .map((e) => ({ id: e.id, label: PANEL_LABELS[e.id], enabled: e.enabled !== false })),
         {
            id: "calendar",
            label: "Calendar and schedule",
            enabled: calendarPanel.isVisible()
         },
         { id: "homeassistant", label: "Home Assistant", enabled: haPanel.isVisible() },
         { id: "watches", label: "Watches", enabled: watchesPanel.isVisible() },
         { id: "stocks", label: "Stocks", enabled: stocksPanel.isVisible() },
         { id: "mail", label: "Mail", enabled: emailPanel.isVisible() },
         { id: "watchlist", label: "Watchlist", enabled: watchlistPanel.isVisible() },
         { id: "library", label: "Library", enabled: libraryPanel.isVisible() },
         { id: "context", label: "Context", enabled: contextPanel.isVisible() },
         { id: "work", label: "Work", enabled: workPanel.isVisible() },
         /* Only on a DAWN that records what memory learned. */
         ...(memoryPanel.isAvailable()
            ? [{ id: "memory", label: "Memory", enabled: memoryPanel.isVisible() }]
            : []),
         { id: "music", label: "Music", enabled: musicPlayer.isVisible() },
         { id: "clock", label: "Clock", enabled: hud.clock.isVisible() },
         { id: "telemetry", label: "Telemetry", enabled: hud.status.isVisible() }
      ].sort((a, b) => a.label.localeCompare(b.label)),
   panelToggles: [
      {
         label: "Lock all panels",
         get: arePanelsLocked,
         toggle: () => setPanelsLocked(!arePanelsLocked())
      }
   ],
   onTogglePanel: (id) => {
      if (id === "music") musicPlayer.setVisible(!musicPlayer.isVisible());
      else if (id === "calendar") calendarPanel.setVisible(!calendarPanel.isVisible());
      else if (id === "homeassistant") haPanel.setVisible(!haPanel.isVisible());
      else if (id === "watches") watchesPanel.setVisible(!watchesPanel.isVisible());
      else if (id === "stocks") stocksPanel.setVisible(!stocksPanel.isVisible());
      else if (id === "mail") emailPanel.setVisible(!emailPanel.isVisible());
      else if (id === "watchlist") watchlistPanel.setVisible(!watchlistPanel.isVisible());
      else if (id === "library") libraryPanel.setVisible(!libraryPanel.isVisible());
      else if (id === "context") contextPanel.setVisible(!contextPanel.isVisible());
      else if (id === "memory") memoryPanel.setVisible(!memoryPanel.isVisible());
      else if (id === "work") workPanel.setVisible(!workPanel.isVisible());
      else if (id === "clock") hud.clock.setVisible(!hud.clock.isVisible());
      else if (id === "telemetry") hud.status.setVisible(!hud.status.isVisible());
      else store.toggleEnabled(id);
   },
   displayToggles: [
      {
         label: "Star Field",
         get: () => display.starfield,
         toggle: () => {
            anchor.setStarfield((display.starfield = !display.starfield));
            saveDisplay();
         }
      },
      {
         label: "Nebula Clouds",
         get: () => display.clouds,
         toggle: () => {
            anchor.setClouds((display.clouds = !display.clouds));
            saveDisplay();
         }
      },
      {
         label: "Bloom (glow)",
         get: () => display.bloom,
         toggle: () => {
            anchor.setBloom((display.bloom = !display.bloom));
            saveDisplay();
         }
      },
      {
         label: "Memory Core",
         get: () => display.memoryCore,
         available: () => memoryGraphReady,
         toggle: () => {
            display.memoryCore = !display.memoryCore;
            applyReactorStyle();
            saveDisplay();
         }
      }
   ],
   /* A place to go, not a setting: enters the mode (the menu closes behind it). */
   displayActions: [
      {
         label: "Explore Memory",
         available: () => memoryGraphReady && display.memoryCore,
         onClick: () => inspect.enter()
      }
   ],
   /* The memory core's colour, by hue: the bar shows the hues offered, computed like the core. */
   displayColor: {
      label: "Core Color",
      steps: Array.from({ length: CORE_HUE_MAX - CORE_HUE_MIN + 1 }, (_, i) => CORE_HUE_MIN + i),
      get: () => display.coreHue,
      format: (v) => (v === CORE_HUE_DEFAULT ? "Default" : "Reset"),
      onChange: (v) => {
         display.coreHue = v;
         anchor.setCoreColor(coreColorAt(v));
         saveDisplay();
      },
      reset: () => {
         display.coreHue = CORE_HUE_DEFAULT;
         anchor.setCoreColor(coreColorAt(CORE_HUE_DEFAULT));
         saveDisplay();
      },
      track: `linear-gradient(to right, ${Array.from({ length: 10 }, (_, i) =>
         coreColorAt(CORE_HUE_MIN + ((CORE_HUE_MAX - CORE_HUE_MIN) * i) / 9)
      ).join(", ")})`,
      available: () => memoryGraphReady && display.memoryCore
   },
   displayChoice: {
      choice: {
         label: "Code colours",
         options: Object.entries(SYNTAX_SCHEMES).map(([value, s]) => ({ value, label: s.label })),
         get: () => display.codeColours,
         set: (v) => {
            if (!isSyntaxScheme(v)) return;
            display.codeColours = v;
            applySyntax(display.codeColours, display.boldKeywords);
            saveDisplay();
         }
      },
      toggles: [
         {
            label: "Bold keywords",
            get: () => display.boldKeywords,
            toggle: () => {
               display.boldKeywords = !display.boldKeywords;
               applySyntax(display.codeColours, display.boldKeywords);
               saveDisplay();
            }
         }
      ]
   },
   /* The panels' figure is a 34% panel's (most of them); a denser one moves in proportion. */
   displayOpacity: {
      heading: "Background Opacity",
      panels: opacitySlider("Panels", "panelOpacity", 0.34),
      conversation: opacitySlider("Conversation", "convoOpacity", CONVO_PANEL.alpha),
      together: {
         label: "Move both together",
         get: () => display.opacityTogether,
         toggle: () => {
            display.opacityTogether = !display.opacityTogether;
            if (display.opacityTogether) setOpacity("panelOpacity", display.panelOpacity);
            else saveDisplay();
         }
      }
   },
   displaySlider: {
      label: "Text Size",
      steps: UI_SCALE_STEPS,
      get: () => getUiScale(),
      format: (v) => formatUiScale(v),
      onChange: (v) => setUiScale(v),
      reset: () => setUiScale(UI_SCALE_DEFAULT)
   }
});

/* Pointer taps and drags for panels: drag to a rail docks (foreground), drop off the
   rails leaves it floating (or floats a docked card back). Reports intent; the store
   resolves. Notifications dock like any panel now. */
const panelDrag = new PanelDrag(stage, {
   onTap: tapPanel,
   onDrop: (id, side, index) => store.dockTo(id, side, index),
   onFloat: floatPanel
});

/* Now that ingest exists, route panel dismissals to it (real alarm dismiss, etc)
   and back the TTS toggle with it. */
notifyDismiss = (id) => ingest.dismiss(id);
ttsControl.get = () => dawn.isTtsEnabled();
ttsControl.toggle = () => dawn.setTtsEnabled(!dawn.isTtsEnabled());

/* Voice (TTS) toggle: a small speaker icon on the composer, next to the mic. It is
   a frequently-reached control, so it lives by the input rather than in a menu.
   Reflects the persisted/live TTS state and drives dawn.setTtsEnabled. */
const ttsBtn = document.getElementById("composer-tts") as HTMLButtonElement;
const paintTts = (): void => {
   const on = ttsControl.get();
   ttsBtn.classList.toggle("tts-off", !on);
   ttsBtn.setAttribute("aria-pressed", on ? "true" : "false");
   ttsBtn.setAttribute("aria-label", on ? "Mute DAWN's voice" : "Unmute DAWN's voice");
};
const onTtsClick = (): void => {
   ttsControl.toggle();
   paintTts();
};
ttsBtn.addEventListener("click", onTtsClick);
paintTts();

/* Voice input: the mic dot on the composer. Hold to speak (push-to-talk); the reactor's
   bar ring lights with your voice while held, and the utterance is sent to DAWN on
   release. A quick tap latches continuous listening (DAWN's wake word). Pointer capture
   keeps the release/cancel on the button even if the pointer drifts off; Space/Enter
   mirror hold-to-talk for the keyboard. */
const micCtl = dawn.getMicControl();
const micBtn = document.getElementById("composer-mic") as HTMLButtonElement;
let micState: MicCaptureState = "idle";
let micHolding = false;
const paintMic = (): void => {
   const rec = micState === "recording";
   const listen = micState === "listening";
   const unavailable = !micCtl.available() || micState === "unavailable";
   micBtn.classList.toggle("recording", rec);
   micBtn.classList.toggle("listening", listen);
   micBtn.classList.toggle("mic-off", unavailable);
   micBtn.disabled = unavailable;
   micBtn.setAttribute("aria-pressed", rec || listen ? "true" : "false");
   micBtn.setAttribute(
      "aria-label",
      unavailable
         ? "Microphone unavailable"
         : rec
           ? "Release to send"
           : listen
             ? "Stop listening"
             : "Hold to speak to DAWN"
   );
};
micCtl.onState((s) => {
   micState = s;
   paintMic();
   standby.onMicState(s); // "recording" (PTT) is a user wake + a don't-sleep guard
});
/* One button, two gestures. Capture starts immediately on press (so the first word is
   never clipped) but buffers locally; if the press crosses the hold threshold it is a
   push-to-talk utterance (commit + send on release), and if it is released sooner it was
   a tap (discard the buffer, toggle continuous listening). A hold while continuous is
   latched auto-unlatches it, then runs push-to-talk. */
/* Tap-vs-hold threshold. Measured clicks in a relayed/remote input path land near ~750ms
   (a fixed input-latency floor, not a fast tap), so a click and a short hold are otherwise
   indistinguishable - the cutoff sits at 1000ms so those clicks read as taps (latch
   continuous) and only a deliberate >1s hold is push-to-talk. Capture starts on pointerdown
   regardless (first word kept), so a longer threshold never delays a real hold; it only
   classifies the gesture on release. */
const MIC_HOLD_MS = 1000;
let micHoldTimer = 0;
let micHeld = false; // this gesture crossed the hold threshold (a real utterance)
let micFromListening = false; // the press began while continuous listening was latched
const micHoldStart = (): void => {
   /* Block only while the mic is mid-teardown after a prior PTT (state "recording" but the
      gesture already ended): starting here would arm a "holding" UI over a dropped pttStart.
      A press while idle OR while continuous-listening ("listening") is handled below. */
   if (micBtn.disabled || micHolding || micState === "recording") return;
   micHolding = true;
   micHeld = false;
   micFromListening = micState === "listening";
   if (micFromListening) {
      /* Continuous is on: capture nothing yet. A quick tap turns it OFF; crossing the hold
         threshold auto-unlatches continuous and runs a push-to-talk utterance instead. */
      micHoldTimer = window.setTimeout(() => {
         micHeld = true;
         micCtl.toggleContinuous(); // unlatch (synchronous stop)
         micCtl.pttStart();
         micCtl.pttCommit();
      }, MIC_HOLD_MS);
   } else {
      micCtl.pttStart(); // capture-from-pointerdown (first word kept)
      micHoldTimer = window.setTimeout(() => {
         micHeld = true;
         micCtl.pttCommit();
      }, MIC_HOLD_MS);
   }
};
const micHoldEnd = (): void => {
   if (!micHolding) return;
   micHolding = false;
   window.clearTimeout(micHoldTimer);
   if (micHeld) {
      micCtl.pttEnd(); // a hold (from idle, or after an auto-unlatch) -> send the utterance
   } else if (micFromListening) {
      micCtl.toggleContinuous(); // a tap while listening -> turn continuous OFF
   } else {
      micCtl.pttCancel(); // a tap while idle -> discard the brief capture...
      micCtl.toggleContinuous(); // ...and latch continuous ON
   }
};
const micHoldCancel = (): void => {
   if (!micHolding) return;
   micHolding = false;
   window.clearTimeout(micHoldTimer);
   /* A committed hold that lost the pointer/focus still has valid audio -> send it; an
      uncommitted idle press discarded; an uncommitted listening press left continuous as-is. */
   if (micHeld) micCtl.pttEnd();
   else if (!micFromListening) micCtl.pttCancel();
};
const onMicPointerDown = (e: PointerEvent): void => {
   if (micBtn.disabled) return;
   e.preventDefault();
   micBtn.setPointerCapture(e.pointerId); // so pointerup/cancel land here even off-target
   micHoldStart();
};
const onMicPointerUp = (): void => micHoldEnd();
const onMicPointerCancel = (): void => micHoldCancel();
const onMicKeyDown = (e: KeyboardEvent): void => {
   if (e.repeat || (e.key !== " " && e.key !== "Enter")) return;
   e.preventDefault(); // Space would otherwise scroll
   micHoldStart();
};
const onMicKeyUp = (e: KeyboardEvent): void => {
   if (e.key !== " " && e.key !== "Enter") return;
   micHoldEnd();
};
micBtn.addEventListener("pointerdown", onMicPointerDown);
micBtn.addEventListener("pointerup", onMicPointerUp);
micBtn.addEventListener("pointercancel", onMicPointerCancel);
micBtn.addEventListener("keydown", onMicKeyDown);
micBtn.addEventListener("keyup", onMicKeyUp);
micBtn.addEventListener("blur", onMicPointerCancel); // focus lost mid-hold -> cancel
paintMic();

/* Login overlay: collects credentials, hands them to the ingest, and reflects the
   connection status the ingest reports back. Connect is user-driven, so nothing
   talks to DAWN until the operator logs in. */
const login = mountLogin(stage, {
   onConnect: (username, password) => dawn.connect(username, password),
   /* The linked chip opens System > Connection, whose Log out is the deliberate second click
      (one click on the chip used to be a harmless socket close; now it would end the login). */
   onLogout: () => openConnection(),
   /* Reclaim the session for this tab after another tab superseded it (Tier-1 takeover). */
   onReclaim: () => dawn.reclaim()
});
/* The conversation view emits user intent to ingest; ingest pushes replies back
   to it. Focus also recedes the ambient field + dims the chrome (S3.3). */
const conversation = mountConversation(stage, {
   onSubmit: (text, attachments) => ingest.submit(text, attachments),
   onCancel: () => ingest.cancelTurn(),
   onCover: (rect) => anchor.setOcclusion(rect),
   onStopOther: () => ingest.stopOtherReply(),
   /* An offline Enter keeps the draft and says why, instead of clearing it into the void. */
   canSubmit: () => dawn.canSendTurn(),
   onSubmitBlocked: () => dawn.notifyUser("Not connected to DAWN - message not sent."),
   /* An email chip rides the turn only once DAWN can take the reference (`email_refs`). */
   emailRefsSupported: () => dawn.supportsEmailRefs(),
   onEmailRefBlocked: () =>
      dawn.notifyUser("This DAWN can't take an email in chat yet - message not sent."),
   /* A chat bubble's email chip opens that message in the Mail panel (it shows + expands the panel;
      a message since moved reads "moved or deleted" there). */
   onOpenEmail: (ref) => emailPanel.openMessage(ref.accountId, ref.messageId),
   /* A memory mark in the conversation: that batch, open in the Memory panel. */
   onOpenMemoryBatch: (batch) => memoryPanel.focusBatch(batch),
   onOpenChanges: (id, link) => changesPanel.show(id, link),
   /* A conversation a reply links (the user's click: an ordinary open), and the way back. */
   onOpenConversation: (ref) => {
      inspect.leave();
      dawn.openLinked(ref);
   },
   onBack: () => dawn.linkBack(),
   /* One image message in flight at a time (so a refusal can only mean that one): hold the next. */
   onImageTurnBusy: () =>
      dawn.notifyUser("Your last image message is still sending - try again in a moment."),
   onImageNeedsText: () => dawn.notifyUser("Add a message to send with the image."),
   imageOnlyTurns: () => dawn.supportsImageOnlyTurns(),
   turnRefs: () => dawn.supportsTurnRefs(),
   /* A visual's prompt goes only to a DAWN that refuses confirms in it (`visual_prompt_guard`). */
   visualPrompts: () => dawn.supportsVisualPromptGuard(),
   onVisualPromptBlocked: () =>
      dawn.notifyUser("This DAWN can't safely take a prompt from a visual - type it instead."),
   structuredDocs: () => dawn.supportsStructuredDocs(),
   documentLimits: () => dawn.documentLimits(),
   notify: (m) => dawn.notifyUser(m),
   /* Inline attachment display: images + doc originals are fetched through the ingest
      boundary (never a direct DAWN call from the view). */
   fetchImage: (id) => ingest.fetchImage(id),
   fetchVendorScript: (path) => ingest.fetchVendorScript(path),
   fetchDocument: (blobId) => ingest.fetchDocumentOriginal(blobId),
   /* Composer uploads (sanctioned conversation-input writes): documents (POST /api/documents)
      and images (POST /api/images); image attach is gated on the model being vision-capable. */
   uploadDocument: (file) => ingest.uploadDocument(file),
   uploadImage: (image) => ingest.uploadImage(image),
   isVisionCapable: () => dawn.isVisionCapable(),
   onEngage: (engaged) => {
      choreographer.setEngaged(engaged);
      notifications.setEngaged(engaged);
      document.body.classList.toggle("engaged", engaged);
      ingest.setEngaged(engaged);
   }
});

/* The conversation window joins click-to-front: a press on it brings it in front of any panel
   covering it (it isn't movable, so it registers directly). */
const consoleEl = document.getElementById("console");
const disposeConsoleRaise = consoleEl ? registerRaisable(consoleEl) : (): void => {};

/* Link status drives the login card AND the composer's offline state. Registered after the
   conversation view exists (onStatus is single-slot, and tryResume can emit right away). */
dawn.onStatus((status, detail) => {
   login.setStatus(status, detail);
   /* Online only when a send would actually go out (the open->session handshake gap reads
      offline; the session frame re-announces "connected" once it's live). */
   conversation.setLinked(status === "connected" && dawn.isLinkLive());
});

/* If the auth cookie is still valid (e.g. after an F5), reconnect without asking
   for credentials again; otherwise the login card stays up. */
void dawn.tryResume();

/* Decorate the reactor sink so standby learns DAWN's activity (busy guard - a non-idle
   reactor never sleeps; NOT a wake, so an ambient FYI can't light the display). */
const reactorSink: ReactorSink = {
   setState: (s) => {
      standby.onReactorState(s);
      anchor.setState(s);
   },
   setLevels: (b) => anchor.setLevels(b),
   setStrain: (l) => anchor.setStrain(l),
   setHesitation: (l) => anchor.setHesitation(l),
   setMemoryGraph: (data) => {
      if (standIn) return; // the stand-in is drawn instead
      anchor.setMemoryGraph(data);
      memoryGraphReady = data !== null;
      applyReactorStyle(); // offered (and shown, if chosen) only while there's a graph
   },
   /* The stand-in's made-up ids aren't DAWN's: its turns would light whatever happened to match. */
   setRecall: (items, memoryTokens) => {
      if (!standIn) anchor.setRecall(items, memoryTokens);
   },
   setCitations: (ids) => {
      if (!standIn) anchor.setCitations(ids);
   },
   setCarried: (ids) => {
      if (!standIn) anchor.setCarried(ids);
   },
   noteLearned: (items) => {
      if (!standIn) anchor.noteLearned(items);
   },
   setContextReading: (current, max) => anchor.setContextReading(current, max),
   conversationChanged: () => anchor.conversationChanged(),
   setReplyTokens: (tokens) => anchor.setReplyTokens(tokens)
};

/* Decorate the notify sink so an `urgent` notice (ringing alarm / live timer|reminder|briefing
   / SAGE alert) peeks the standby display; then forward to the notification layer as usual. */
const rawNotify = notifications.notify.bind(notifications);
notifications.notify = (notice) => {
   if (notice.urgent) standby.wakeForAlert();
   rawNotify(notice);
};

ingest.start({
   store,
   reactor: reactorSink,
   conversation,
   telemetry: {
      update: (values) => hud.updateTelemetry(values),
      setTimezone: (tz) => {
         hud.setTimezone(tz);
         standby.setTimezone(tz); // the standby clock renders in the DAWN user's tz too
         stocksPanel.setTimezone(tz); // the portfolio "as of" stamp too
         watchlistPanel.setTimezone(tz); // and the watchlist "as of" stamp
         contextPanel.setTimezone(tz); // and the Context panel's item dates
         dawnTimezone = tz; // and the explore panel's
         memoryPanel.setTimezone(tz); // and when each batch was learned
         emailPanel.setTimezone(tz); // and the Mail panel's dates
         libraryPanel.setTimezone(tz); // and the Library's item dates
      }
   },
   music: musicPlayer,
   calendar: calendarPanel,
   schedule: calendarPanel.schedule,
   ha: haPanel,
   watches: watchesPanel,
   stocks: stocksPanel,
   watchlist: watchlistPanel,
   library: libraryPanel,
   context: contextPanel,
   notifications,
   conversationList: conversationPicker,
   memoryForget: forgetLearned,
   memoryBatches: memoryPanel,
   work: workPanel,
   changes: changesPanel
});

/* 5. Resize: the render layer and anchor own pixels, so they resize; nothing
      above them cares about the viewport. */
function onResize(): void {
   renderer.resize(window.innerWidth, window.innerHeight);
   anchor.resize();
}
window.addEventListener("resize", onResize);

/* 6. The single frame loop. dt clamped so a paused/background tab does not
      resume with a giant jump. */
let last = performance.now();
const start = last;
let running = true;

function frame(now: number): void {
   if (!running) return;
   const dt = Math.min((now - last) / 1000, 0.05);
   last = now;

   store.tick(dt); // state evolves (importance decays: the recede)
   const nodes = choreographer.tick(store.snapshot(), dt); // state -> coordinates
   renderer.render(nodes); // coordinates -> pixels
   notifications.tick(dt); // notice importance -> depth recede + contention + engagement
   anchor.frame((now - start) / 1000); // the center light
   /* Skip the music player's (purely visual) spectrum + progress draw while in standby - the
      card is faded out and invisible; audio playback is independent. Recomputes on wake. */
   if (!standby.isAsleep()) musicPlayer.frame();
   standby.tick(dt); // screensaver: evaluate the inactivity timeout + peek return

   requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

/* Development only: ?bench measures the reactor's frame time and the reconnect cost on this
   machine (src/bench/), never in a build. */
if (import.meta.env.DEV && new URLSearchParams(window.location.search).has("bench")) {
   const { mountBench } = await import("./bench/bench.ts");
   mountBench({
      anchor,
      dawn,
      restore: () => {
         applyReactorStyle();
         anchor.setBloom(display.bloom);
      }
   });
}

/* 7. Boot cinematic (the cold open, beats 1+2). Let the background nebula linger alone
      for a beat while the chrome sits hidden-but-in-layout (opacity:0, NOT display:none, so
      fonts rasterize, layout settles, and the reactor's Three shaders compile behind the
      still-dark reactor while the frame loop runs) - so the reveal is crisp, not janky. Then
      ignite the reactor, then fade the chrome in over it. Reduced motion skips straight to
      fully-on (frame() forces bootGain to 1; no class, no delay). */
let bootLeadTimer = 0;
let bootRevealTimer = 0;
let bootCleanupTimer = 0;
/* The `boot-intro`/`boot-anim` classes are set on <body> in index.html so the chrome is
   hidden from the very first paint (no item glimmer); this only removes them. */
if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
   /* Reduced motion: no cinematic. The chrome-hide is already disabled for this user by the
      motion-OK media query (index.html); drop the classes and hold the reactor fully on. */
   document.body.classList.remove("boot-intro", "boot-anim");
   anchor.startBoot(); // no-op ramp; the reactor is already held fully on
} else {
   const BOOT_LEAD_MS = 1200; // background lingers alone before the reactor ignites (demo cold open)
   const BOOT_REVEAL_MS = 2000; // chrome begins assembling in (reactor well into its ramp, still leading)
   const BOOT_ANIM_MS = 700; // MUST match the .boot-anim chrome fade DURATION in main.css
   const BOOT_STAGGER_MAX_MS = 520; // MUST match the LARGEST .boot-anim transition-delay in main.css (#console)
   bootLeadTimer = window.setTimeout(() => anchor.startBoot(), BOOT_LEAD_MS);
   bootRevealTimer = window.setTimeout(
      () => document.body.classList.remove("boot-intro"),
      BOOT_REVEAL_MS
   );
   /* Drop the temporary intro transition once the LAST staggered tier has finished fading
      (reveal + max stagger delay + fade), so each chrome element returns to its own opacity
      transition (e.g. the console's engage-recede) instead of being snapped mid-fade. */
   bootCleanupTimer = window.setTimeout(
      () => document.body.classList.remove("boot-anim"),
      BOOT_REVEAL_MS + BOOT_STAGGER_MAX_MS + BOOT_ANIM_MS
   );
}

/* Teardown so hot-module reloads (and any future unmount) do not stack WebGL
   contexts, listeners, timers, and rAF loops on top of the old ones. */
function dispose(): void {
   running = false;
   window.removeEventListener("resize", onResize);
   ttsBtn.removeEventListener("click", onTtsClick);
   micBtn.removeEventListener("pointerdown", onMicPointerDown);
   micBtn.removeEventListener("pointerup", onMicPointerUp);
   micBtn.removeEventListener("pointercancel", onMicPointerCancel);
   micBtn.removeEventListener("keydown", onMicKeyDown);
   micBtn.removeEventListener("keyup", onMicKeyUp);
   micBtn.removeEventListener("blur", onMicPointerCancel);
   window.clearTimeout(micHoldTimer); // a hold in progress at teardown leaves a pending one-shot
   window.clearTimeout(bootLeadTimer); // pending boot-cinematic one-shots
   window.clearTimeout(bootRevealTimer);
   window.clearTimeout(bootCleanupTimer);
   closeDialog(); // an open (or queued) dialog would outlive the reload, wired to the old ingest
   ingest.dispose(); // full teardown: also closes the audio graphs so HMR doesn't stack AudioContexts
   disposeConsoleRaise();
   conversation.destroy();
   musicPlayer.destroy();
   inspect.destroy();
   calendarPanel.destroy();
   haPanel.destroy();
   watchesPanel.destroy();
   stocksPanel.destroy();
   emailPanel.destroy();
   watchlistPanel.destroy();
   libraryPanel.destroy();
   contextPanel.destroy();
   memoryPanel.destroy();
   workPanel.destroy();
   changesPanel.destroy();
   conversationPicker.destroy();
   notifications.dispose();
   standby.destroy(); // remove the global activity listeners + overlay (or HMR stacks them)
   hud.destroy();
   menu.destroy();
   login.destroy();
   window.clearTimeout(contextLostTimer);
   anchor.dispose();
   renderer.dispose();
   panelDrag.dispose();
}
if (import.meta.hot) {
   import.meta.hot.dispose(dispose);
}
