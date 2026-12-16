# Aurora - Architecture

## Overview

Aurora is a single-page, vanilla-TypeScript + Vite application. It renders a calm
ambient dashboard from the data DAWN broadcasts over its WebSocket. There is no web
framework by design: the architecture owns a thin, swappable render layer, and a
framework would want to own rendering itself.

## Design goals

- **Ambient, and a full client.** An instrument you leave running that also does the work: it
  reflects DAWN's streams and lets the user act on them. The direction is parity with DAWN's own
  WebUI, admin functions included, and then replacing it: parity of capability, never of form.
  Aurora stays a state-of-the-art ambient interface, not a tool like the WebUI; every feature,
  admin ones included, is designed the Aurora way rather than ported. Every write comes from a deliberate
  user gesture, DAWN's permissions decide who may make it, and what can't be taken back is
  confirm-gated (see below).
- **Purpose, not eye candy.** Every moving element encodes a real signal. The center
  reactor is a reinterpretation of DAWN's own ring visualizer: the bars are the voice
  spectrum, the gauges are throughput, the core is conversation state.
- **Calm.** Elements rest at a quiet summary, spike forward on a relevant event, and
  recede. Cool phosphor for nominal, warm amber reserved strictly for "needs you."
- **A render seam that survives a rewrite.** Logic writes abstract coordinates;
  rendering reads them. The CSS-3D renderer today can be swapped for WebGL without
  touching anything above it.

## The four layers

Data flows downward only. Each layer knows only the one below it.

```
ingest  ->  state  ->  choreography  ->  render
```

- **ingest** (`src/ingest/`) is the single boundary to DAWN. An `Ingest` implementation
  feeds a set of sinks: the four that drive the seam below (store, reactor, conversation,
  HUD telemetry) plus the self-owned interactive views it feeds directly (music, calendar, watches,
  stocks, Home Assistant, library, context, notifications, conversation list, memory batches, work, and the memory-forget
  offer). `DawnIngest` is the real WebSocket client. `StubIngest` (fake data) was its
  stand-in, but no longer matches what `main.ts` needs; it is being replaced by a fake DAWN
  the real client talks to (`tests/fake-dawn/`, see docs/FAKE_DAWN_PLAN.md).
- **state** (`src/state/`) is the `Store` of `ElementState`: what is true right now
  (summary, importance, planar position, tone), with zero notion of pixels. `spike()`
  raises importance; `tick()` decays it back toward a floor. That is the whole "spike
  then recede" behavior expressed as pure data.
- **choreography** (`src/choreography/`) turns state into `RenderNode`s: it decides
  depth (back / mid / front tiers, eased), presence, and front-slot contention from
  importance. It is the only place that maps importance to depth.
- **render** (`src/render/`) is the only code that knows what a pixel is. The CSS-3D
  renderer maps depth 0..1 to translateZ + perspective + blur, presence to opacity,
  tone to a palette token.

Not everything flows through this seam. Store-backed ambient elements do (they earn depth
and front-slot contention from the choreographer). The standalone interactive views - the
music player, calendar, Home Assistant board, library, context panel, conversation picker,
and the **notification
layer** - are self-owned: ingest feeds each its own sink, and the view owns its DOM and
position directly (see the notification-layer and conventions sections). In the live DAWN
path today nothing drives the store - notices moved to the notification layer - so the seam is exercised only by `StubIngest`. It remains the spine and the
extension point for any future store-backed panel.

### The render seam

`src/render/renderer.ts` defines `RenderNode`: `depth` is 0..1 (not translateZ pixels),
`x`/`y` are roughly -1..1 (not left/top), plus `presence`, `emphasis`, `tone`, and a few
panel fields. This is the contract. Nothing above render emits pixels; nothing in render
decides importance or timing. Because the seam is abstract, a WebGL renderer is a later
class swap, not a rewrite. In strict TypeScript, "logic touched a CSS property" is a
compile error, which is the main reason the stack is TypeScript.

## The center reactor (`src/anchor/`)

The one place real 3D earns its keep. Three.js (~137KB gzipped) lives ONLY here and
never crosses the render seam. It is a volumetric reinterpretation of DAWN's SVG ring
visualizer and keeps that signal vocabulary:

- bar ring = voice FFT, driven by the live TTS spectrum while DAWN speaks (an idle
  shimmer otherwise),
- gauge arcs = throughput and hesitation (from `metrics_update`),
- fresnel core = conversation state plus a heartbeat.

It is a shell (`anchor.ts`: renderer, bloom, nebula, boot ramp, standby, context loss) around one
of two cores, chosen in the Display menu. The classic core (`classic-core.ts`) is the reactor
above. The memory core (`memory-reactor.ts`, its model in `memory-core.ts`) draws DAWN's memory
instead: the graph of entities, facts, relations and summaries (`get_memory_graph`), lit by what
each turn recalls (`context_injection`), gold where the reply cites it (`context_citations`), new
memories flying in as DAWN learns them (`memory_batch`, `memory_learned`), the context window as a
gauge, and the ids it touched on a ring. It is offered only while DAWN sends a graph, and keeps
the reactor dim enough behind the raised conversation panel for its text to stay readable. The
graph's layout (`memory-graph.ts`) relaxes its entities so related ones sit together; the
relaxation (`memory-layout.ts`) runs in a worker the anchor owns, and a re-read relaxes only new
entities, so what's there doesn't move; once the new ones reach a tenth of the graph (at least 25), the next
re-read relaxes them all from where they are, so the groups don't slowly loosen.

The memory core can be explored in place (`src/inspect/`): a double-click on the reactor, or Display >
Explore Memory, fades the dashboard back and gives the pointer to the graph. The wheel zooms, a drag
turns it, a middle drag pans, and a click focuses a memory: it glides to the centre, its links and
neighbours come forward, and a panel lists what it connects to. With nothing focused the panel offers
where to start (You, then the most-connected entities), so the mode works from the keyboard too.
Over the panel the wheel scrolls it, on purpose, so a long list stays reachable; elsewhere it zooms.
Where DAWN names memories and says what they hold (`memory_items`), the panel shows names, fact and
summary text and relation predicates (`src/inspect/inspect-panel.ts`), and labels summaries on the
graph by their topics; otherwise ids.
Escape lets go of the focus, then leaves. The camera rules (`inspect-view.ts`) and what a focus
shows (`memory-focus.ts`) are plain functions; the reactor reaches the mode only through the anchor's
`inspect()` facade, in client px.

The anchor is a full-screen canvas that also holds the drifting particle nebula, so
there is no compositing seam between the background and the reactor. (The bloom pass
outputs opaque black with no alpha, which is why the ground token is pure black by
design.)

The reactor needs WebGL2, which a browser can lack: a privacy-hardened browser (LibreWolf, or Tor
and Mullvad at their safest), an extension or IT policy blocking it, or an older browser without
WebGL2 (Safari before 15). Turning off hardware acceleration doesn't do it: Chrome then renders
WebGL in software. `createReactor`
(`src/anchor/reactor.ts`) then hands the composition root a stand-in that does nothing, so
Aurora starts without its centerpiece and a notice says why; the page behind it is the same
ground color. A context lost while running (a GPU reset, a driver update) is Three.js's to
recover: it skips rendering while it's gone and rebuilds its GPU state when the browser gives it
back. The anchor pauses its own per-frame work meanwhile and reports the loss (`onLiveChange`), so
a loss that lasts more than a few seconds gets the same notice until it ends. The smoke test covers
all three.

## The notification layer (`src/notify/`)

Notices (proactive alerts, ringing alarms, job/observation toasts, and the sticky call
bar) are NOT store-backed ambient panels. They are self-owned movable cards, fed by the
`notifications` ingest sink and owning their own DOM, position, and lifecycle - so they
snap exactly like the instruments (music/calendar/HA) via `makeMovable`, including the
central dead zone around the reactor (a drop over the atom un-snaps a notice).

Their motion is a self-contained importance model, ticked from the frame loop and kept
orthogonal to `makeMovable`: `makeMovable` owns X/Y (placement), the model owns Z / blur /
opacity (translateZ + depth-of-field blur + presence). A notice spikes forward, holds,
then recedes into depth as its importance decays - the same "spike then recede" the store
does, reimplemented here because one card cannot be positioned by both `makeMovable` and
the choreographer at once. Front-slot contention (with severity preemption so a real alert
jumps ahead), engagement dim (notices recede while the chat input is focused), and a ~60s
hover-resettable toast life all fall out of that model. A notice is transient - a toast
recedes to a visible floor and is then removed; a persist alert settles to a dim float -
until it is SNAPPED, which makes it persistent like an instrument. `prefers-reduced-motion`
drops the depth slide + blur, leaving opacity alone.

## The ingest boundary (`src/ingest/`)

`Ingest` is the seam between DAWN and everything above it. `main.ts` builds the sinks
and calls `ingest.start(sinks)`. `DawnIngest` (`dawn-ws.ts`) owns the WebSocket: login,
session reuse, and translating DAWN's `{type, payload}` frames into sink calls. Which
DAWN signals map to what is documented in `docs/DAWN_UI_SIGNAL_MAP.md`.

The writes Aurora makes (see "Parity with DAWN's WebUI" in CLAUDE.md for the rules every write
follows) include: submitting a chat message,
`set_session_llm` (the model panel), `set_private`, `set_tts_enabled` (a per-connection
voice-mute preference; it also stops DAWN synthesizing each sentence on the LLM-token
thread, so a client-side audio drop alone leaves the reply paced to synthesis speed),
dismissing / snoozing an alarm (`scheduler_action`), `new_conversation` plus final-answer
persistence for the UI's own conversation, music transport (`music_subscribe` plus
`music_control` from the player), voice input (the mic streams `AUDIO_IN` / `AUDIO_IN_END`
binary frames for push-to-talk; continuous listening toggles `always_on_enable` /
`always_on_disable`), the conversation picker's management verbs (`rename_conversation`,
`set_pinned`, and the confirm-gated `delete_conversation`), the Watches panel's watch verbs,
Stop (`cancel`, this session's own reply) and `stop_other_reply` (a message waiting for another
turn on its conversation stops that turn),
and **memory deletes** (`delete_memory_*`, the user's own memory, from the Context panel; and
`forget_conversation_memories`, everything one conversation taught, offered after marking it
private or from the picker).
Every one starts from a deliberate user gesture: a received frame may complete or restore what
the user already chose (a preference re-sent after a reconnect, a deferred setting, the
re-anchor), never start a new action. The ones that can't be
taken back (`delete_conversation` - which cascade-deletes the conversation's images + child
background jobs server-side; `watch_remove`; `delete_memory_*`; `forget_conversation_memories`)
are gated behind a named confirm. DAWN's own WebUI still holds what Aurora doesn't do yet (its
admin functions: config, secrets, restart, users, the global SAGE flag; account setup): those
are parity gaps to close, with DAWN's permissions deciding who may use them.

## Directory structure

```
src/
  main.ts            composition root: wires the layers, runs the one frame loop
  design/tokens.ts   palette + feel + type scale, mirrored to CSS custom properties
  ingest/            the DAWN boundary (Ingest, DawnIngest, StubIngest, sinks)
  state/             Store + ElementState
  choreography/      importance -> depth / presence
  render/            css3d renderer, RenderNode contract, makeMovable + makeResizable, panel drag,
                     the sanitizing markdown renderer (markdown.ts) + the document viewer
  anchor/            the Three.js reactor (the only WebGL)
  inspect/           exploring the memory core in place (gestures, the detail panel, labels)
  conversation/      the front window, the 3D-lean recede, generated visuals, attachment
                     display + the composer's attach/upload (attachments.ts), and the
                     ordered/expandable tool-use pills (live tool_step + reload rehydration),
                     and the model's reasoning as a pill before each step (thoughts.ts), and a
                     followed background job's trail (job-trail.ts)
  conversation-picker/  the top-band history panel
  memory/            the movable Memory panel (what memory learned per batch: undo / keep /
                     forget, memory_batches; default-off) + the "forget what a conversation
                     taught" confirms (the post-private offer sink + the picker's per-row Forget)
  context/           the movable "why did it say that" panel (context_injection + gold)
  library/           the movable notes + documents viewer
  notify/            the self-owned movable notification cards + importance model
  music/             the movable music player view
  calendar/          the movable calendar panel: Today (calendar events and DAWN's own items in
                     one timeline), Month (a month grid and the month ahead, with each event's
                     details) and Schedule (DAWN's alarms, timers, reminders and briefings,
                     to act on), whose line under the clock (hud/) reads the same schedule
  homeassistant/     the movable Home Assistant board
  watches/           the movable Watches board (SAGE proactive-alert rules + live readings)
  work/              the movable Work panel: DAWN's background jobs and coding runs, running and
                     finished, with cancel / resume / delete (it replaced the running-jobs card),
                     and what a coding run waits on (a permission or a question, also a card)
  changes/           the Changes panel: a coding run's files, commits and diffs (coding_view),
                     opened from its Work row or its report's link, closed again
  stocks/            the movable Stocks panel (read-only Schwab portfolio; default-off, opt-in)
  email/             the movable, resizable Mail panel (docs/EMAIL_PANEL_DESIGN.md; fed by the
                     EmailSource boundary in ingest/email.ts, not IngestSinks; default-off) + its
                     email-only HTML -> markdown -> sanitize body pipeline
  audio/             TTS playback + FFT tap to the reactor
  hud/               clock + telemetry readout (both movable + Panels-menu toggleable)
  menu/              top menu: panels, display, model, system
  auth/              login panel (+ the "another tab took over" takeover card)
  model/             LLM-selection types + effort rules
  util/              small shared helpers (time formatting, image compression, ...)
  styles/            CSS (driven by the design tokens via custom properties)
docs/                the DAWN signal map
```

## Frame loop

`main.ts` runs one `requestAnimationFrame` loop:

```
store.tick(dt)                    // importance decays (the recede)
nodes = choreographer.tick(...)   // state -> coordinates
renderer.render(nodes)            // coordinates -> pixels
notifications.tick(dt)            // notice importance -> depth recede + contention
anchor.frame(t)                   // the center light
```

The store is polled each frame rather than being an event emitter: a 60fps dashboard
has no use for change-notification plumbing, and polling has no ordering surprises.

## Extending

- **Swap the renderer to WebGL.** Implement `Renderer` against `RenderNode` and wire it
  in `main.ts`. Nothing above the seam changes.
- **Consume a new DAWN signal.** Handle its frame in `DawnIngest` and route it to a sink
  (a store spike, the reactor, the conversation, telemetry, or a view sink such as
  `notifications`). See the signal map.
- **Add an ambient panel kind.** `store.upsert({ id, kind, ... })`; the renderer is
  data-driven and renders unknown kinds generically. (For an attention-style card, prefer
  the notification layer's `notify()` instead - see `src/notify/`.)

## Conventions

- Three-space indentation everywhere.
- No em dashes in prose.
- Colors and feel come only from `src/design/tokens.ts` (the single source of truth,
  mirrored to CSS custom properties). Do not hardcode colors in components.
- **Views are user-arrangeable, not glued to a corner.** The standalone interactive views
  (music player, calendar, Home Assistant board) and the notification cards are grab-to-move
  with a persisted position, via `makeMovable` (`src/render/movable.ts`), each with a position
  padlock (`src/render/panel-lock.ts`, plus "Lock all panels" in the Panels menu) - all sharing one
  snap set (they snap to each other and the viewport, with a central dead zone around the
  reactor). A panel the user hasn't placed yet finds its own spot (`src/render/flow.ts`): panels fill
  the screen like a page, in one fixed order, down the left edge, then the right edge, then a column
  inside each; then a gap with the list shortened; else the middle under the menubar, bordered as
  needing a home until it's dragged somewhere. Fixed chrome drawn above them (the menubar) registers as a keep-out (`registerKeepOut`), and no movable view is placed under it: one in its column stops just below it. This is distinct from the store-backed ambient panels, which drag onto the side
  rails through `PanelDrag` (a path only `StubIngest` exercises today). The clock and the
  telemetry readout are also movable + toggleable (grab-to-move + a Panels-menu show/hide,
  wired in `hud.ts`); the only fixed HUD chrome left is the frame corners and the reticle. The
  conversation picker is movable too (grab its header bar; keeps its top-band spot until dragged),
  leaving the menubar as the only fixed top-band chrome. The conversation window's height is
  grab-to-resize (a top-edge grip), persisted like the positions.
