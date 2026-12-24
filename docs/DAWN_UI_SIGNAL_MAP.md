# DAWN UI Signal Map

**What a UI can consume from DAWN over WebSocket, today.**

This is the consumer-facing companion to DAWN's canonical
[`WEBSOCKET_PROTOCOL.md`](../../dawn/docs/WEBSOCKET_PROTOCOL.md). That document is
the exhaustive, bidirectional wire reference (every request, every admin verb,
every satellite frame). This one answers a narrower, more useful question for
building dashboards:

> *As a client of DAWN, what signals does DAWN hand me, which ones arrive on their own,
> which ones I have to ask for, and what can I actually build with each?*

Everything below was read out of `dawn/src/webui/` (primarily
`webui_broadcasts.c`, `webui_server.c`, and the per-domain handlers) as of
2026-07-28. Where this disagrees with the canonical doc, this one was checked
against source and the canonical doc has a gap (noted inline).

---

## 1. The one thing to understand first

DAWN's WebSocket surface divides into three tiers from a UI's point of view:

| Tier | You do... | Arrives... | Use it for |
|------|-----------|------------|------------|
| **A. Pushed signals** | Nothing (just connect) | On connect + whenever an event fires | The live, ambient heartbeat: reactor state, notices, jobs, alarms, music, phone |
| **B. Poll (request/response)** | Send a request | Only when you ask | Filling a panel's *contents* (Home Assistant states, memory, metrics snapshots) |
| **C. Control / mutation** | Send a command | Ack only | The user acting (chat, model, schedule, watches, memory, ...), and in time everything DAWN's WebUI does, admin functions included (see §6). |

The dashboard is built almost entirely on **Tier A**, dips into **Tier B** to populate a
few panels, and uses **Tier C** for what the user does. Aurora is headed for parity with DAWN's
own WebUI and then replacing it (§6), so Tier C grows toward everything the WebUI sends.

The subtlety that drives the whole design: **an event and its content often
arrive on different tiers.** A background job *finishing* is pushed (Tier A);
the job *history* is polled (Tier B). Home Assistant does not push at all; you
poll it (Tier B). Some panels have a push trigger but no content feed, and some
have neither. Section 5 spells out exactly which.

---

## 2. Connecting and auth

Same handshake as the existing WebUI. This answers the open wiring question:
**the hero client authenticates exactly like the admin WebUI does. There is no
separate token scheme to reuse. It logs in and rides the resulting cookie.**

1. `GET /api/auth/csrf` -> CSRF token
2. `POST /api/auth/login` (username/password + CSRF) -> sets an HTTP session cookie
3. Open the WebSocket to the same origin. The cookie authenticates it.
4. **Subprotocol `dawn-1.0` is mandatory and fails silently.** libwebsockets routes
   a client that negotiates no subprotocol to the *HTTP* handler: the socket opens,
   `send()` succeeds, and every frame is dropped with no error and no log line. In
   the browser: `new WebSocket(url, "dawn-1.0")`.
5. TLS is required when `[webui] ssl_cert_path` is set, so use `wss://`.

On connect the server sends, unprompted, in order: `session` (your token + auth
state), `config` (e.g. `audio_chunk_ms`), and `state` (current machine state).
After that you are live.

To watch a specific background conversation/job, send `attach_conversation`
(`{conversation_id, last_seq}`, `last_seq: 0` replays everything) and the server
replays history then streams live. This is the entry point for any observe client.

---

## 3. Tier A - pushed signals (the ambient stream)

These land without a request. This is the material a JARVIS-style dashboard is
made of. Grouped by what they feed.

### 3.1 Reactor / conversation core

The center visualization and the conversation console live on these.

| Frame | Payload (key fields) | Fires when |
|-------|----------------------|------------|
| `state` | `state` ∈ idle \| listening \| thinking \| speaking \| summarizing \| error; `detail?`; `tools?[]` | The assistant changes what it is doing. **Directly drives the reactor state machine.** |
| `metrics_update` | `state`, `ttft_ms`, `token_rate` (tokens/sec), `context_percent`; on the final `idle` frame also `input_tokens` / `cached_tokens` / `cache_saved_tokens` and (DAWN 8ed2552d) `cache_state` | During generation, per session. **This is the throughput-gauge feed.** `context_percent` is often `-1` (not populated on that path). `cache_state` (warm, warm_miss, first, ttl, model, tools, system, thinking, images, rewritten, shared, untracked; unknown = untracked) drives the HUD's CACHE STATE row; only `warm_miss` is flagged (gold). The admin-only `cache_alert {message}` becomes an attention notice. |
| `context` | `current`, `max`, `usage` (%), `threshold` | Token budget changes. Feeds a context-fill gauge. |
| `context_compacted` | `tokens_before`, `tokens_after`, `messages_summarized`, `summary` | Auto-compaction ran. |
| `transcript` | `role` (user \| assistant \| satellite_response), `text`, `replay?` | A complete (non-streamed or replayed) message. |
| `stream_start` / `stream_delta` / `stream_end` | `stream_id`, `delta`, `reason` | Live token stream of the assistant's reply. |
| `thinking_start` / `thinking_delta` / `thinking_end` | `stream_id`, `delta`, `provider`, `has_content` | Extended-thinking (reasoning) stream, when the model exposes it. |
| `reasoning_summary` | `stream_id`, `reasoning_tokens` | OpenAI o-series: count only, content withheld. |
| `llm_state_update` | `type`, `provider`, `model`, `*_available` flags | Session LLM config changed. Feeds a "brain" status readout. |
| `error` | `code`, `message`, `recoverable` | Something failed. Drives the reactor error state. **`UNKNOWN_TYPE`** (DAWN bcb0bdc1+, no flag; older daemons send nothing) means this DAWN doesn't handle a type we sent (an older build, or a subsystem like Home Assistant or the calendar not built in): it carries `request_type` + `req` (each only when <=64 bytes, clean UTF-8) and can arrive before replies to earlier requests, so match by `req`. Aurora never shows it: it fails the matching request at once, stops sending that type for the connection (polls stop), and an unsupported `ha_status` reads "Home Assistant isn't available on this DAWN". |

> **Note on `metrics_update`:** it is sent to the session that is generating, not
> broadcast to every tab. A dashboard that is its own session sees the metrics for
> *its own* turns. To visualize another session's generation you would attach to
> that conversation and read its `conversation_event` stream instead.

### 3.2 Proactive attention (SAGE) - the ambient-notice heart

This is the system purpose-built for exactly what the hero UI does: surface a
thing, briefly, without being asked. It is wired and live in
`src/core/attention/attention_core.c`.

| Frame | Payload | Meaning |
|-------|---------|---------|
| `attention_alert` | `summary` (text), `level` ∈ **alert \| ambient** | The banner channel. `alert` = needs you; `ambient` = ambient FYI. **Maps 1:1 onto the dashboard's importance/tone.** Its own channel so it never triggers the scheduler chime. |
| `silent_observation` | `ts`, `category`, `note`, `filter_match` | A quieter FYI/peek primitive (surfaced as a low-importance notice card). WebUI-only; satellites never get it. |
| `context_injection` | `conversation_id`, `turn_id`, `items[]` (each `source_id`, **`item_id`**, `source_type` ∈ internal \| external \| user-content, `text`, `score`, `score_breakdown{semantic,recency,importance,source}`) | What DAWN pulled into context for a turn. **Consumed by the Context panel (§9.6); FLAT AT THE ROOT (no `payload` wrapper).** A paired `context_citations` frame lights up the rows the model actually cited. |
| `memory_extraction_notice` | `level`, `message` | DAWN learned/stored something. |
| `memory_proposals_changed` | `count` | Pending memory proposals count changed. |

`attention_alert.level` is the cleanest mapping you will find: `alert` -> your
`alert` importance/tone, `ambient` -> your `ambient`/`notice` tone. The
spike-forward-then-recede behavior the dashboard already does is exactly the
intended presentation.

### 3.3 Scheduler (alarms / timers / reminders)

| Frame | Payload | Fires when |
|-------|---------|------------|
| `scheduler_notification` | `event_id`, `event_type` ∈ alarm \| timer \| reminder \| task \| **briefing**, `status` ∈ ringing \| dismissed \| snoozed \| cancelled \| fired, `name`, `message`, `fire_at`, `tts_routed`, **`conversation_id?`** | A scheduled event fires or changes state. Broadcast to all the user's clients (system events, `user_id 0`, go to everyone). |
| `scheduler_events_changed` | *(empty)* | The event queue changed. Signal to refetch (`scheduler_action {action:"list"}`, §9.22). |

`ringing` is the actionable state (would show dismiss/snooze). `tts_routed` tells
you DAWN is already speaking the alert, so a silent client should not also chime.

**`conversation_id` (click-to-open key).** A `briefing` event (a morning briefing) creates a
persistent conversation and carries its **`conversation_id`** here (present whenever the event has
an associated conversation; absent / 0 for plain alarms/timers, or a briefing whose conversation
failed to create). Aurora makes such a card tap-to-open -> `load_conversation` (`src/notify/`; the
own-tap distinguishes from a drag). It rides the missed-notification reconnect replay too, so a
briefing missed while offline stays clickable. `fire_at` is epoch seconds, present on every
notification incl. that replay. (Consumed 2026-09-16; documented DAWN-side in
`WEBSOCKET_PROTOCOL.md` the same day.)

### 3.4 Background jobs

A whole observe protocol. See the canonical doc §"Background-Job" for the full
attach/replay contract; the pushed frames a passive UI cares about:

| Frame | Payload | Meaning |
|-------|---------|---------|
| `job_notification` | `text`, `conv_id`, `running` (active count) | A job finished. Silent completion toast. Browsers only. |
| `job_update` | `job{...}` (conversation_id, title, status, spawn_mode, timestamps, ...) | One job's lifecycle transition. **Upsert by `conversation_id`, drop on terminal status.** `resumed: true` marks a job moving back out of terminal. |
| `jobs_snapshot` | `jobs[]`, `truncated` | The complete active set. Reply to `jobs_request`; also on connect. Replaces your whole active set. |
| `conversation_event` | `conversation_id`, `seq`, `kind` ∈ status \| tool_call \| tool_result \| spawn \| complete, `payload` (opaque pre-redacted JSON string) | One step of a running job, live. Dedup against replay by `seq`. |
| `conversation_events` | batch of the above, ASC by `seq` | Durable replay on attach. |
| `message_appended` | `conversation_id`, `message_id`, `role`, `text`, `stream_id`, `session_id?` | A persisted message, with body. The route by which a job's *answer* reaches you live. A streamed reply's row is matched to the bubble that streamed it by (`conversation_id`, `stream_id`); `stream_id` counts per session, so `session_id` (DAWN PR #104; the `session` frame's value, present only when a session's own turn wrote the row) tells a client which rows are its own. Aurora adopts a row only when its `session_id` is the session the bubble streamed on (or either is unnamed), and redraws the bubble from the saved row when it streamed only part of the reply (a reload mid-reply). |
| `conversation_messages_appended` | `conversation_id` | Signal-only "refetch"; less useful than `message_appended`. |
| `conversation_renamed` | `conversation_id`, `title` | Title changed. |
| `jobs_invalidate` | *(refetch signal)* | Ask for a fresh `jobs_snapshot`. |

`status` ∈ queued \| running \| done \| failed \| interrupted \| cancelled. Only
the first two are active; treat everything else as terminal.

### 3.5 Music

| Frame | Payload | Fires when |
|-------|---------|------------|
| `music_state` | `playing`, `paused`, `track{title, artist, album, duration_sec, path}`, `position_sec`, `queue_length`, `queue_index`, `quality`, `bitrate`, `advance?:"auto"`, `loading?:true`, ... | On subscribe, on any control action, on track change. **Everything a now-playing panel needs.** `advance:"auto"` = a natural track end or end-of-queue stop, sent ~2 s before it's heard: Aurora holds it for its buffered depth (`src/ingest/music-hold.ts`). `loading:true` (Plex only; absent = false) = DAWN is fetching the track, no audio or position ticks until the ready state. |
| `music_position` | `position_sec`, `duration_sec` | Periodic progress tick. |
| `music_error` | `code`, `message` | Playback error. |

Aurora's player also has a queue and library section (`src/music/music-library.ts`): reads
`music_queue {action:"list"}` -> `music_queue_response {queue[], current_index}`, `music_search
{query, limit}` -> `music_search_response {query, results[]}` ("source:plex" / "source:local" in the
query narrows it), and `music_library {type: stats|tracks|artists|albums|tracks_by_artist|tracks_by_album,
offset, limit, artist?, album?}` -> `music_library_response {browse_type, ...}`; queue edits ride
`music_control` (add_to_queue, remove_from_queue, clear_queue, add_artist, add_album, play {path},
play_index). Albums (DAWN #138): an `albums` browse entry carries `key` (a string, valid until the
next rescan or Plex sync, so each DAWN restart) with `name`, `artist` and `track_count`; opening
(`tracks_by_album`) and adding (`add_album`) send `album_key` plus `album` and `artist` as the entry
gave them, so two albums sharing a name stay apart and a stale key still finds its album (an older
DAWN without keys gets the name and artist). The opened album's heading shows its artist (the reply
names only the album) and adds it whole. DAWN answers a queue edit with `music_state` (to the sender and the user's other tabs),
never the list, so the list is re-read when the queue moves while it's open: its length, current
index or track, or `music_state.queue_rev` (DAWN PR #91; bumped on every queue edit incl. a
shuffle/repeat change, never on a track advance; absent = 0 on an older DAWN), which catches an edit
that keeps all three (a swap, a replace with the same length and index, a voice edit on the shared
queue). After a reconnect, the first `music_state` flushes the buffered audio unless it's the same
track still playing or paused: a restarted DAWN comes back stopped, and unfreezing a paused buffer
would otherwise play ~2 s of the old track.

**Album art** (DAWN #178, no flag, presence-detected): a track in `music_state`, the queue, search
results and library browses, and an album in an `albums` browse, may carry `art`, the cover's name
(32 lower-case hex digits and an image extension, a hash of its bytes). Aurora puts nothing else in a
URL (`src/ingest/music-wire.ts` `coverUrl`) and shows `GET /api/music/art/<art>` (through `dawnUrl`,
cached for good) beside the now-playing title and in the list rows; an error shows no cover. With
`music_art_sizes` (DAWN #179) it asks for thumbnails, `?size=64` for the rows (128 offered for a screen
denser than 2x) and `?size=128` for now playing; an older DAWN serves the full cover for both.

Requires one setup message: `music_subscribe` (`{quality, audio_codecs}`). After
that the three frames above flow on their own. The binary `MUSIC_DATA` audio
chunks (`0x20`) are a separate concern you can ignore for a display-only panel.

### 3.6 Phone

| Frame | Payload | Fires when |
|-------|---------|------------|
| `phone_call_notification` | `status` (ringing \| active \| ended), `name`, `number`, `call_id`, `elapsed_sec`, `photo?{data,mime}` | A call changes state (owner's browsers only; an outbound call's first frame is `active`). **Consumed (WebUI parity, 2026-10-05, `src/ingest/phone-wire.ts`):** ringing = a critical/urgent notice card with Answer / Reject + a local ring tone (the "Alarm sounds" toggle); active = a sticky in-call card (live duration from `elapsed_sec`, Hang Up, Minimize); ended clears it. Controls: `phone_action {action: answer\|reject\|hangup}` (no reply; the next frame is the result). `phone_status` after every (re)connect (DAWN replies only while a call is live; it does NOT push it on connect despite the protocol doc). Call audio stays on the daemon's modem/speaker; the admin call-audio tuning stays in the WebUI. |

### 3.7 Session / lifecycle

| Frame | Meaning |
|-------|---------|
| `session` | Token + auth state, plus (authenticated frame) **`reconnected: true\|false`** + `session_id`. `reconnected:false` = a FRESH session (restart / idle-expiry / evicted-to-fresh) with an empty LLM history -> issue a full `load_conversation` to rebuild context; `true` = adopted your own live session, a lightweight `set_active_conversation` re-anchor suffices. Sent on connect/reconnect. The authenticated frame also carries **`timezone`**: the IANA zone DAWN reads and speaks this user's times in (their My Settings zone, else the server's); an older DAWN omits it and `get_my_settings` supplies it (`timezone`, else `server_timezone`). |
| `timezone_changed` | `{timezone}`, sent to each of the user's browser connections after every My Settings save (it may repeat the zone in use). Aurora switches every time and day on screen to it (the clock, calendar and its "today" window, picker day groups, each panel's dates) without a reload. Days are worked out in that zone, so a clock-change day runs 23 or 25 hours and a skipped midnight starts at the jump (`src/util/time.ts` `dayStart`). |
| `config` | WebUI config (`audio_chunk_ms`, `music_enabled`/`music_port`). Sent after `session`. |
| `force_logout` | Server revoked your session. Reason in payload. |
| `error` `UNAUTHORIZED` | A revoked login, but DAWN also sends it for any failed login lookup, including every authed verb in the shutdown window after its database closes (before the WebUI stops). The status reply says "not logged in" in that window too, so Aurora signs out only when `/api/auth/status` keeps saying so, asked again 3 times 3 s apart while the socket stays open (a shutdown closes it or stops answering first). Unreachable or still logged in = reconnect (bounded, reset by a pong). If the page couldn't reload after such a sign-out, the login card keeps re-checking the cookie and resumes the same user. A page load that can't reach DAWN waits for it quietly for about a minute, then says "Can't reach DAWN. Still trying…" on the card while it keeps retrying. **`login_unavailable`** (DAWN PR #92): UNAUTHORIZED, `authenticated:false` and `4002` then always mean the login ended (Aurora signs out at once, no re-ask); a login DAWN can't check gets `error` **`SERVICE_UNAVAILABLE`** (connection stays logged in, no pong; Aurora treats it as passing, except that a typed turn it names comes back to the composer like any refusal, and the heartbeat keeps probing until a pong or a second miss reconnects), HTTP 503 (key on the status, the body may be lws's HTML page), and a connect in that state closes `1013`; a shutdown closes every socket `1012` first, then answers HTTP with 503 until it exits. All of those are "DAWN unavailable, reconnect", never a sign-out. While the link is retried, the corner chip reads **Disconnected** (alert tone, pulsing) instead of vanishing. |
| `session_superseded` | Another connection took over this session (one-connection-per-session). Sent to the evicted connection **just before a WS close code `4001`**; the frame is the reliable signal since the dev proxy strips the `4001` code to `1006`. Back off, show the takeover, reconnect only on a user gesture. See §6 / CLAUDE.md gotcha. |
| `conversation_reset` | Context was reset via a tool. |
| `image_url` | NOT a browser frame - it is an internal LLM content-part type. Attached images reach the client as inline `[IMAGE:img_id]` markers in a message's text (fetched from `GET /api/images/:id`); documents as `[ATTACHED DOCUMENT: … blob:id]…[END DOCUMENT]` marker blocks. See §9.6. |

---

## 4. Tier B - poll (request/response)

No push. Send the request, get the `*_response`. Use these to fill panel bodies.
Convention: every response is `{type: "<request>_response", payload: {success, error?, ...}}`.

| Concern | Request | Response | What you get |
|---------|---------|----------|--------------|
| **Home Assistant** | `ha_list_entities` | `ha_entities_response` | **Live entity states**. Each entity is `{entity_id, friendly_name, domain, state, area?}` - the `domain` (light/lock/climate/sensor…) and the optional `area` (room; present only when assigned in HA) are real fields the earlier docs omitted; verified in `serialize_entity_list()` (`webui_homeassistant.c`). `state` is a bare string with no units/attributes. `ha_refresh_entities` bypasses DAWN's 5-min cache and forces a live re-poll (returns the same shape). Cap 512, server-filtered to supported domains. **Admin-only** (all `ha_*` verbs call `conn_require_admin`). |
| **System metrics** | `get_metrics` | `get_metrics_response` | Uptime, sessions, last/avg TTFT, etc. Snapshot to pair with the live `metrics_update` stream. |
| **Scheduler queue** | `scheduler_action {action:"list"}` | `scheduler_events_response` | The pending alarm/timer/reminder list. Refetch on `scheduler_events_changed`. |
| **Attention watches** | `watch_list` | `watch_list_response` | The user's SAGE watch rules (what DAWN is proactively watching for). |
| **Jobs (active)** | `jobs_request` | `jobs_snapshot` | Complete active set (bounded, countable). |
| **Jobs (history)** | `list_jobs` | `list_jobs_response` | Paginated terminal jobs (keyset cursor). |
| **Memory** | `get_memory_stats`, `list_memory_facts`, `search_memory` | matching `*_response` | Fact/preference/summary counts and lists. |
| **Conversation history** | `list_conversations`, `load_conversation`, `search_conversations` | matching `*_response` | Saved conversations, full transcripts. |
| **Music library** | `music_search`, `music_library`, `music_queue` | matching `*_response` | Search, browse, queue contents. |
| **Document library** | `doc_library_list` | `doc_library_list_response` | Notes + documents (paginated; optional `query` = BM25 search). **A NOTE carries its full body inline** (`text`, ≤4KB); a DOCUMENT is metadata only over the WS (see §9.5). Feeds the Library panel. |

---

## 5. Panel feasibility - what you can actually build today

This is the payoff. For each ambient panel the hero UI scaffolds, what does the
current WebSocket actually support?

| Panel | Event trigger (Tier A) | Content feed (Tier B) | Verdict |
|-------|------------------------|-----------------------|---------|
| **Music (now-playing)** | `music_state` / `music_position` push | `music_library` etc. | ✅ **Fully wireable now.** Rich push, complete state. |
| **Subsystems / health** | `metrics_update` push | `get_metrics` snapshot | ✅ **Fully wireable now.** |
| **Home Assistant** | `ha_state_changed` delta push (§9.4 #3) + reconcile broadcast on control | `ha_list_entities` (real states) | ✅ **Built + interactive.** Hero UI's HA board (`src/homeassistant/`) merges the realtime `ha_state_changed` delta by `entity_id` (30s `ha_refresh_entities` poll retained as a backstop), groups by `area`, and diffs each update to briefly spike a changed row. Dims a row only when the entity is **offline** (unavailable/unknown); on/off is carried by the widget + dot. Interactive widgets write via `ha_call_service` (§9.4 #8), a deliberate user action. |
| **Background jobs / tasks** | `job_notification`, `job_update` push | `jobs_request`, `list_jobs` | ✅ **Fully wireable now.** Best-supported observe surface in DAWN. |
| **Alarms / timers / reminders** | `scheduler_notification` push | `scheduler_action` list | ✅ **Built:** the calendar panel's Schedule tab and the clock's line (§9.22). |
| **Ambient notices / attention** | `attention_alert`, `silent_observation` push | `watch_list` for config | ✅ **Fully wireable now.** This is the ambient-spike engine. `level` maps to tone. |
| **Calendar** | `calendar_events_changed` push | `calendar_upcoming_events` + `calendar_list_my_calendars` | ✅ **Wireable now - built.** Hero UI's calendar card consumes it (today's window, per-event color, refetch on the push). §9.1g. |
| **Email** | *(none)* | *(none - WS exposes only account management, not an inbox/message feed)* | ⚠️ **Not wireable as an inbox today.** See gap below. |

### The two gaps (important for the wiring plan)

DAWN's calendar and email integrations are exposed on the WebSocket almost
entirely as **configuration management** (`calendar_list_accounts`,
`calendar_add_account`, `email_list_accounts`, `email_add_account`, enable/toggle,
etc.). There is **no request that returns "today's calendar events" or "recent
email"**, and neither pushes content frames. The actual calendar/email data
reaches the user through the AI conversation and the proactive-attention system
(a `attention_alert` like "meeting in 15 min", or the assistant answering "what's
on my calendar"), not through a dedicated panel feed.

**Implications for the two scaffolded calendar/email panels:**

1. **Surface them through attention, not a feed.** Drive them off
   `attention_alert` / `silent_observation` by category. This fits the read-mostly,
   spike-and-recede model and needs no DAWN changes.
2. **Or add a content request to DAWN** (e.g. `calendar_upcoming_events`,
   `email_recent`) if you want a persistent always-populated panel. That is a DAWN
   server change, out of scope for the UI, but worth a ticket.
3. **Or drop them from v1** and let the six feed-backed panels carry the dashboard.

Recommend (1) for now: it keeps the UI honest about what DAWN actually knows to
tell you, and defers the server work.

---

## 6. Tier C - control / mutation

Aurora is headed for parity with DAWN's own WebUI, admin functions included, and then replacing
it (CLAUDE.md, "Parity with DAWN's WebUI"; this replaced the earlier "user surface, not operator
console" charter on 2026-11-13, so older notes below that call something "over the read-mostly
line" now describe a parity gap, not a rule). No kind of write is off-limits. Every write starts
from a deliberate user gesture (a received frame may complete or restore what the user already
chose, such as a preference re-sent after a reconnect, never start a new action); DAWN's permissions decide who may make it
(admin-only verbs answer only an admin login, and Aurora shows an admin action only to an admin);
and what can't be taken back gets a named confirm, at least wherever the WebUI has one.

- **Wired today:** `text` submit, `music_control`, `scheduler_action` (dismiss/snooze), the
  conversation picker verbs, the Watches verbs, conversation attachments, the session-continuity
  re-anchors, and **memory deletes** (`delete_memory_fact` / `_preference` / `_summary` /
  `_entity`, from the Context panel). The destructive ones (`delete_conversation`,
  `watch_remove`, `delete_memory_*`) are confirm-gated.
- **Not wired yet (parity gaps):** `set_config` / `set_secrets` / `restart`, user management
  (`create_user`, `delete_user`, ...) and the SAGE **global** attention flag.
  (`cancel` and `stop_other_reply` are wired: §9.18. `job_action` is wired: the Work panel, below.)
- **The Work panel** (`src/work/`, `src/ingest/jobs-feed.ts`) reads `jobs_request` (the running set)
  and pages `list_jobs` (finished, newest first by `created_at` then id, 25 a page, keyset cursor),
  follows `job_update` / `jobs_invalidate`, and sends `job_action` cancel / resume / delete on the
  user's own jobs (Cancel and Delete behind DAWN's WebUI confirms). Where the code differs from
  WEBSOCKET_PROTOCOL.md: Resume is allowed for `cancelled` too; `jobs_snapshot` and
  `list_jobs_response` carry `success`; a cancel's `ok` answer is "Cancelling." (the job ends with
  its own `job_update`); `job_notification.conv_id` is the job's own conversation. Follow (Open, once
  finished) opens a job's conversation with `attach_conversation {conversation_id, last_seq: 0}`, as
  DAWN's WebUI View does; Aurora also attaches when the picker opens a job it knows. It is
  `load_conversation` plus the trail (one handler, `webui_history.c`): the load reply, then
  `conversation_events`, then `stream_resume` for a reply still being written, then live
  `conversation_event` and the fanned stream, so it switches the session like any opened
  conversation. Each event is placed by `created_at` among the rows (which carry `created_at`), a
  live one at the end, deduped on `seq`. Drawn: `agent_step` / `agent_request` / `agent_end`,
  `complete`, `resume`, `research_*`, in DAWN's WebUI wording; `tool_call` / `tool_result` /
  `status` are left to the tool pills. `has_more` replay pages aren't asked for (DAWN's WebUI
  doesn't either: 200 events). A coding run's conversation locks the composer and rests always-on,
  since what is said there reaches DAWN's model, not the agent. `stream_resume {conversation_id,
  stream_id, partial}` comes on any load of a conversation with a reply in flight; Aurora uses it
  only for a job, whose stream fans out to viewers (another session's goes only to that session, so
  its reply arrives as `message_appended`), and it replaces an open bubble's text. Trail steps are
  deduped on a set of seen `seq`s (a live step can race the replay; a reconnect replays them all). Following a job beside the user's own conversation would need a read-only observe verb
  (not in DAWN).
- **What a coding run waits on** (`src/ingest/coding-feed.ts`): `coding_pending {jobs}` (16 at
  most) for the running coding runs and the one on screen, asked when that set changes, when one of
  them sends a live `conversation_event` with `kind: "agent_request"` (DAWN sends job steps to every
  tab of the user, attached or not), after a reconnect and when the Work panel comes up; an
  `agent_end` clears what that run waited on. Each request of `coding_pending_response` (to every
  tab) becomes a "needs you" card (persist, never evicted) and a block on the run's Work row:
  a permission offers Allow for this task / Always in `repo` (only with `repo`) / Deny, or Deny
  alone when `line` is empty; a question offers Answer (the panel's reply box, 2000 bytes at most)
  and Decline (`deny`). `coding_reply {job, request_id, decision, line | answer, nonce}`; its
  `coding_reply_response` goes to every tab: `ok` drops the request wherever it shows, and a
  refusal of this tab's `nonce` is said on the request, which is asked about again.

- **A coding run's changes** (`src/ingest/coding-view.ts`, `src/changes/`): `coding_view {job, what,
  scope?, path?, view?, nonce}`, answered to the asking tab only. DAWN keeps one per user in flight
  and drops a waiting one silently when a newer arrives, so Aurora sends one at a time and the newest
  wanted list and file when it answers. The list is read again after a reconnect and when the open
  run's `job_update` changes its status. Opened from a coding run's Work row and from the
  `[View changes for job #N](#coding-job-N)` link DAWN puts at the end of a run's report (a click
  on that link opens the panel; it never navigates). Paths, subjects and text are the agent's:
  textContent only, every hidden or direction-changing character shown as `<U+XXXX>`. The footer is
  DAWN's `job_state` in the WebUI's words, with its actions (`src/ingest/coding-actions.ts`,
  `src/changes/changes-actions.ts`): Publish… (or "Push N new commits…" once published) while
  DAWN's facts say there's unpublished work, Close job unless it runs or is closed.
  `coding_publish_preview` shows exactly what goes out, and is the confirm: Publish sends
  `coding_publish {head, pr_body_sha256}` from it, with `pr_title` / `pr_description` only when the
  user changed them (a new pull request only; a description the gateway cut starts empty),
  checked in UTF-8 bytes against the preview's `pr_title_max` / `pr_description_max` (the
  description without the footer; read from each preview), or 120 / 5,900 from an older DAWN. Close
  arms, then `coding_close`; a `needs_confirm` answer opens a named confirm (Keep it / Publish
  instead / Close anyway), and Close anyway sends `confirm: true` with its `head`, an empty one
  included. One action at a time (the claim is shared with `coding_reply`), 30 s for an answer,
  the run's changes read again after every publish or close (no `job_update` comes: the status
  stays done), and an answer the panel no longer shows becomes a notice.

**`set_tts_enabled`** is a per-connection preference - "don't synthesize voice for MY
socket" - that touches no global state. It matters beyond a local audio drop: while `tts_enabled` is true DAWN
synthesizes each sentence **synchronously on the LLM-token worker thread**
(`webui_text_processing.c:485`, `session_manager_llm.c`), so the whole reply - text
included - is paced to synthesis speed. Muting only client-side leaves that pacing in
place; sending `set_tts_enabled {enabled:false}` is what lets the reply stream at line
speed. DAWN captures the flag once at turn start, so a toggle takes effect from the next
turn. The UI sends it on toggle (`DawnIngest.setTtsEnabled`) and also rides `tts_enabled`
on the init/reconnect handshake for the connect-already-muted case.

The conversation picker (`src/conversation-picker/`) adds three writes:
`rename_conversation` and `set_pinned` (benign metadata flips), and
**`delete_conversation`**, which permanently destroys DAWN-side data. Per `webui_history.c`, delete cascade-deletes the conversation's images
and child background jobs and refuses with `"Cancel the background job before deleting it."`
while a job is running; if the deleted conversation was active, DAWN clears the session
server-side. The UI therefore gates it behind a named, cascade-explicit confirm dialog,
surfaces the running-job refusal as a notice, and only ever fires it from a deliberate row
gesture, never a frame handler. Reads used by the picker (`list_conversations`,
`search_conversations`, `load_conversation`) and `new_conversation` remain Tier A/B and the
existing open path.

The binary audio path is now wired. Outbound, the mic streams `AUDIO_IN` (`0x01`) +
`AUDIO_IN_END` (`0x02`) for push-to-talk. Continuous listening toggles DAWN's server-side
VAD/wake via `always_on_enable` / `always_on_disable` (`always_on_state` comes back, and
enable failures arrive as ordinary `error` frames). Voice input is a deliberate, user-initiated write, like the
`text` submit above. Inbound,
`AUDIO_OUT` (`0x11`) TTS drives the reactor's FFT bars with DAWN's real voice, and the
mic's own analyser drives them while the user speaks (no more state-scaled stand-in).

---

## 7. Suggested wiring order

Ordered by signal richness and independence, so each step is verifiable alone:

1. **`state` -> reactor state machine.** Smallest, highest-value. The center
   visualization comes alive on one frame type.
2. **`metrics_update` + `context` -> reactor gauges.** Throughput arc and context
   fill. Real numbers into the existing hooks.
3. **`attention_alert` / `silent_observation` -> ambient panel spikes.** The heart
   of the dashboard. Wire `level` to tone.
4. **`scheduler_notification` -> alarms/timers panel.** Clean, self-contained push.
5. **`job_notification` / `job_update` -> tasks panel.** Upsert-by-id set logic.
6. **`music_state` -> pinned music panel.** One `music_subscribe`, then it flows.
7. **`ha_list_entities` (poll) -> Home Assistant panel.** First Tier-B panel.
8. **Decide calendar/email** per §5 (recommend: attention-driven, or defer).
9. **Audio/FFT phase** later (port mic capture + TTS playback Web Audio pipeline).

Every one of steps 1 to 7 is implementable against the *current* DAWN with no
server changes. Only calendar/email need a decision, and audio needs a new phase.

---

## 8. Source of truth

| Area | File |
|------|------|
| Push broadcasts (attention, jobs, scheduler, memory, silent-observation, context-injection) | `dawn/src/webui/webui_broadcasts.c` |
| State, metrics, context, streaming | `dawn/src/webui/webui_server.c`, `dawn/src/core/session_manager_llm.c` |
| Proactive attention engine | `dawn/src/core/attention/attention_core.c`, `dawn/src/webui/webui_attention.c` |
| Message dispatch (incoming request routing) | `dawn/src/webui/webui_message_dispatch.c` |
| Home Assistant | `dawn/src/webui/webui_homeassistant.c` |
| Scheduler | `dawn/src/webui/webui_scheduler.c` |
| Music | `dawn/src/webui/webui_music*.c` |
| Phone | `dawn/src/webui/webui_phone.c` |
| Canonical, exhaustive wire reference | `dawn/docs/WEBSOCKET_PROTOCOL.md` |

## 9. Backend additions the UIs want (DAWN-side TODO)

Small emit/expose gaps found while wiring the hero UI. Each makes *every* front-end
better, so they belong in the backend. Ordered roughly by effort.

**Status (updated 2026-07-30, DAWN side).** All four actionable items landed in DAWN
(implemented + live-verified on the wire, committed); the two remaining are proactive-alert
work parked under SAGE. **Read §9.1 for the exact shapes you can now consume and §9.2 for
behaviour you must handle** - several of these changed the wire contract.

| # | Item | Status |
|---|------|--------|
| 1 | `llm_runtime` reasoning fields | ✅ **Shipped + consumed** - hero UI reads `thinking_mode`/`reasoning_effort` from `llm_runtime` on connect and reflects the `set_session_llm_response` echo; the old localStorage reasoning/effort workaround is deleted. §9.1a/d/e |
| 2 | `error` frame severity | ✅ **Shipped + consumed** - hero UI routes on `severity` (INFO_ prefix kept as older-server fallback); info notices surface as an ambient spike, never a reactor flash. §9.1b |
| 5 | Advertise music port | ✅ **Shipped + consumed** - hero UI skips the dedicated music socket when `music_enabled:false`; opens it from the `config` frame. `music_port` is informational (the UI reaches DAWN through the `/music-ws` dev proxy). §9.1c |
| 6 | `music_control` bare `play` starts a stopped session | ✅ **Shipped** - a bare `play` on a stopped-with-queue session now starts the current queue track; the `play_index`-from-stopped workaround is no longer required (harmless to keep). §9.1f |
| 3 | Home Assistant `state_changed` push | ✅ **SHIPPED (backend, 2026-08-01)** - DAWN now subscribes to HA's own `/api/websocket` `state_changed` stream and pushes a coalesced **`ha_state_changed` delta** (only changed entities) to admin browsers. Real-time board updates, no poll. **Needs a small client merge-by-`entity_id`** (delta shape in §9.4). The 30s poll stays as a backstop. Realtime defaults ON (requires an admin HA token; falls back to REST poll if the WS can't connect). *(The SAGE proactive-alert side of #3 is still deferred - this is the board-push half.)* |
| 4 | Calendar / email content feeds | ✅ **Calendar shipped + consumed** - hero UI's calendar card reads `calendar_upcoming_events` (today's window in the user's tz) + `calendar_list_my_calendars` for the color map, and refetches on the `calendar_events_changed` push. §9.1g. **Email pull still deferred**; calendar *proactive* push (vs. this refetch nudge) is still SAGE |
| 7 | Rich HA entity attributes in `ha_entities_response` | ✅ **SHIPPED (backend)** - per-entity `attributes` object, **domain-switched** (only the keys relevant to the entity's domain, not a flat superset): `brightness` (light), `percentage` (fan), `current_position` (cover), `hvac_mode`/`hvac_modes`/`current_temperature`/`temperature` (climate), `unit_of_measurement`/`device_class` (sensor). Emitted on all three `ha_entities_response` sources (list/refresh/reconcile). Additive; absent ⇒ on/off fallback. Exact per-domain shape in §9.4 |
| 8 | HA entity control verb - `ha_call_service` | ✅ **SHIPPED (backend)** - admin-only general verb (`entity_id`/`domain`/`service`/`data`). Server enforces a **write allowlist** (only the board's widget services; anything else ⇒ `"Service not permitted"`) and does **server-authoritative reconcile** (re-polls HA on success and broadcasts a fresh `ha_entities_response` - the UI just renders it, no client re-poll). `data` passed verbatim to HA. UI can flip its stubbed `send()` to live. Full contract + error strings + allowlist in §9.4. **NB:** adding a controllable domain to the UI requires extending the server allowlist (`HA_BOARD_SERVICES[]`) in the same change |
| 9 | Make documents readable over the WS + a real size (Library panel) | ✅ **SHIPPED (backend + consumed, 2026-08-13)** - (a) **`original_blob_id` + `has_original`** now on each `doc_library_list` document row → txt/md **uploads** render inline (via `GET /api/documents/original/<blob_id>`), any type downloads; (b) **`doc_library_get {id}`** full-text verb (owner-scoped, v63+ stored full text) → DAWN-**generated** docs (research reports etc) read inline. Aurora consumes both (blob-id map in `dawn-ws.ts`, promise-correlated get for the reader). ⏳ **still deferred: (c) `size_bytes`** - the panel shows `num_chunks` ("N parts") as a proxy; a real byte size needs a schema migration, held out of this change. Detail in §9.5 |

(Original item write-ups #1–#6 with source cites are preserved below the two new
subsections for reference.)

### 9.1 What shipped - new/changed wire contracts

All additive and back-compat (older servers just omit the fields; keep your fallbacks).

> **Superseded by §9.13 (P1.1b, 2026-09-28):** modes are now `disabled | adaptive | enabled` per model capabilities, and the `INFO_THINKING_*` notices are gone.

**a. `get_config_response.payload.llm_runtime` now carries the session's *effective*
reasoning state.** Two new fields alongside the existing `type`/`provider`/`model`/
`*_available`/`context_max`:
```json
"llm_runtime": { …, "thinking_mode": "disabled", "reasoning_effort": "low" }
```
`thinking_mode` ∈ `disabled | auto | enabled`; `reasoning_effort` ∈ `none | low | medium |
high | xhigh`. These are the resolved session values, not the config default - a fresh
connection can now show the real Reasoning/Effort state. (Previously unavailable except
after a `switch_llm` tool call.)

> **Superseded by §9.13 (P1.1b, 2026-09-28):** modes are now `disabled | adaptive | enabled` per model capabilities, and the `INFO_THINKING_*` notices are gone.

**b. The `error` frame now has a real `severity`.** Route on it; stop sniffing the
`INFO_` prefix (kept only as a fallback for older servers):
```json
"payload": { "code": "…", "message": "…", "severity": "info|warning|error", "recoverable": true }
```
`severity:"info"` = benign notice - do **not** flash the reactor red. Known info codes:
`INFO_THINKING_DISABLED`, `INFO_THINKING_KEPT_ON` (both about reasoning - see §9.2).
`recoverable` is retained but frozen `true`; treat it as legacy, prefer `severity`. Absent
`severity` ⇒ treat as `error`.

**c. The `config` frame (on-connect) now advertises the music-stream server:**
```json
"payload": { "audio_chunk_ms": 100, "music_enabled": true, "music_port": 3001 }
```
Use `music_port` for the `dawn-music` socket instead of assuming `main+1`; skip the socket
entirely when `music_enabled` is `false`. (Fall back to `main+1` only for older servers.)

**d. The `set_session_llm` response now echoes effective `thinking_mode` +
`reasoning_effort`** (alongside `type`/`provider`/`model`). If your UI lets the user change
reasoning, **reflect the value the server *returns*, not the one the user picked** - the
server may clamp it (see §9.2). This is the authoritative post-change state.

**e. Per-conversation LLM settings are never NULL.** `load_conversation`'s `llm_settings`
object and `get_config`'s `llm_runtime` always carry concrete `thinking_mode` /
`reasoning_effort` / `model` (effective defaults are substituted server-side for legacy
rows that predate this). You can trust these fields are populated - no more empty strings
to special-case.

**f. `music_control {action:"play"}` with no `path`/`query` now restarts a *stopped*
session.** Previously a bare `play` only resumed a pause; on a stopped session (after
`stop`) it silently echoed state, so a "press play" button looked dead until the client
sent `play_index`. Now, if the shared queue is non-empty, a bare `play` starts the current
`queue_index` track (clamped into range) and you get the normal `music_state` + audio
stream. No wire-shape change - same request, same `music_state` response; only the stopped
case behaves. An empty queue still just echoes state. **You can drop the
`play_index`-from-stopped workaround** (keeping it is harmless - `play_index` still works).

**g. Calendar panel: pull + live refetch.** Two new surfaces for a calendar/agenda board:

- **Pull** - request `calendar_upcoming_events`, response `calendar_upcoming_events_response`:
  ```json
  { "type": "calendar_upcoming_events", "payload": { "days": 7, "calendar_name": "Work" } }
  ```
  `days` (default 7, clamp 1–90) **or** explicit `start`/`end` epoch (span ≤ 366 days; providing exactly
  one, or `start>=end`, is a `success:false` error). `calendar_name` optional. Response payload:
  `{ success, start, end, truncated, events:[…] }`; each event carries
  `{ id, calendar_id, uid, summary, location, start, end, all_day, start_date, end_date, cancelled,
  is_override }`. Includes **all-day** events (holidays/PTO), ordered by start, capped at 256 with
  `truncated:true` when the cap trips (show a "+N more" affordance). Reads the offline cache - no network.
  - **`calendar_id`** is the per-event grouping/coloring key you asked for. The response intentionally does
    **not** carry the calendar *name* (that needs an extra join); `calendar_id` is the stable key (names
    change/collide).
- **The id→{name,color} map is now one call - `calendar_list_my_calendars`** (no payload), response
  `{ success, calendars:[{ id, account_id, name, color }] }`. This is your grouping map - no more two-hop
  `calendar_list_accounts` + per-account `calendar_list_calendars` bootstrap. Returns **active** calendars
  only, which is exactly the set the pull emits events from (every `calendar_id` you'll see is in the map).
  Fetch once on connect; re-fetch on `calendar_events_changed` (a newly-synced calendar can appear).
- **Push** - `calendar_events_changed` (empty payload, browsers-only, owner-scoped): a background CalDAV
  sync pulled changes; **refetch** via the pull. Signal-only, no event data on the wire. This is a UI-sync
  nudge, **not** a proactive "your standup moved" notice (that stays SAGE, on `silent_observation`/
  `attention_alert`).
- **Empty-vs-error (on record, per your note):** a transient CalDAV read failure returns an empty window,
  not an error. Rendering "Nothing scheduled" and letting the next `calendar_events_changed` self-heal is
  the intended contract.
- **Aurora's two windows.** The panel's Today tab reads today (`start`/`end` = the user's midnights);
  its Month tab reads the 42 days its grid shows, only while the tab is open, with every refetch (connect,
  15-minute timer, `calendar_events_changed`, a time-zone change). Every successful reply echoes its
  `start`/`end`, so each is routed to the window that asked; one for a window no longer open (a month the
  user left, an earlier today) is dropped. In the grid, a timed event marks every day it overlaps, unlike
  DAWN's WebUI, which marks only its start day; an all-day event marks `[start_date, end_date)` (DTEND is
  exclusive). Cancelled occurrences are left out, as in the WebUI.

### 9.2 Behaviour your reasoning controls must handle

> **Superseded by §9.13 (P1.1b, 2026-09-28):** modes are now `disabled | adaptive | enabled` per model capabilities, and the `INFO_THINKING_*` notices are gone. The ratchet below no longer applies.

DAWN now allows changing Reasoning **mode** and **effort** mid-conversation (only *tool
mode* stays frozen after the first message). Two server-authoritative behaviours follow - 
your control should **display the effective value, not the picked one**:

- **Effort** is freely changeable mid-conversation on every provider; it never errors.
- **Thinking mode is a one-way ratchet on Claude.** Once a conversation contains reasoning,
  Claude's API rejects turning thinking *off* ("assistant message cannot contain thinking").
  So if the user picks **Disabled** on such a Claude conversation, the server **keeps thinking
  on**, returns `thinking_mode:"enabled"` in the `set_session_llm` response (§9.1d), and emits
  an `INFO_THINKING_KEPT_ON` `severity:"info"` notice. **Reflect the returned `enabled` and
  surface the info toast; don't hard-block the control.** The inverse (`INFO_THINKING_DISABLED`)
  fires when enabling thinking is incompatible with prior-provider history - same pattern,
  opposite direction. Both are Claude-only; other providers accept either direction freely.

### 9.3 Validation tool

`dawn/scripts/ws_observer.py` - a read-only client that logs in like the WebUI (CSRF →
login → cookie), opens the `dawn-1.0` socket, and dumps every pushed frame. Use it to see
the exact shapes above:
```
DAWN_OBSERVER_PASSWORD=… python3 dawn/scripts/ws_observer.py \
    --get-config --only config,get_config_response,error
```
Password via `$DAWN_OBSERVER_PASSWORD` or a prompt; `--only`/`--attach`/`--compact` flags.
Note it caught a real gotcha we relied on: the `config` frame is emitted from
`queue_init_messages` on connect (a former `send_config_impl` was dead code) - so `config`
is a Tier-A on-connect push, exactly as §3.7 lists it.

### 9.4 Interactive HA board - control verb (#8) + rich attributes (#7) - ✅ SHIPPED (backend)

**Status: both landed on the DAWN backend (`src/webui/webui_homeassistant.c`, `src/tools/homeassistant_service.c`).** The write verb, the rich attributes, and a server-authoritative reconcile are live. The UI can flip its stubbed `send()` to a live one and consume the frames below as specified. Everything is additive/back-compat - an older server just omits `attributes` and rejects the verb.

This section is the **as-built contract**. Where it differs from the original request, the delta is called out inline.

#### #8 - `ha_call_service` (the write path) ✅

One general verb, Admin-only (`conn_require_admin`), same gate as the read verbs.

**Request** - unchanged from the original spec:
```json
{ "type": "ha_call_service",
  "payload": {
     "entity_id": "light.kitchen_table",
     "domain": "light",          // optional; server derives it from the entity_id prefix
     "service": "turn_on",       // required
     "data": { "brightness": 180 }   // optional; passed VERBATIM to HA (see note)
  } }
```

**Response** - `ha_call_service_response`:
```json
{ "success": true, "entity_id": "light.kitchen_table", "error": null }
```
On failure: `{ "success": false, "entity_id": "...", "error": "<reason>" }` (the
`entity_id` field is present on every response except the missing-required-fields one).
`error` is JSON `null` on success, a string on failure. **The exact `error` strings** (so
the UI can branch or surface them):

| `error` string | Cause |
|---|---|
| `"entity_id and service are required"` | one of the two required fields missing/empty (no `entity_id` echoed) |
| `"Not connected"` | HA not reachable (`homeassistant_is_connected()` false) |
| `"Service not permitted"` | the `(domain, service)` pair is not in the server allowlist (see below) |
| `"Invalid service data"` | the `data` object failed to parse server-side (rare; malformed payload) |
| an HA error string | HA itself rejected the call (transport/entity/HA-side failure) |

**`data` is passed to HA verbatim - use HA's own data keys.** The server does not remap;
whatever you put in `data` becomes the HA service body. So send `{ "position": 40 }` for
`cover.set_cover_position`, `{ "brightness": 180 }` for `light.turn_on`, `{ "percentage":
60 }` for `fan.set_percentage`, `{ "hvac_mode": "heat" }` / `{ "temperature": 72 }` for
climate. (`entity_id` is added server-side - don't put it in `data`.)

**⚠️ Server-side write allowlist - the UI can ONLY invoke these `(domain, service)`
pairs.** Anything else HA exposes (`shell_command.*`, `python_script.*`, arbitrary
`automation.trigger`, …) is refused with `error: "Service not permitted"` before any call.
This is a deliberate blast-radius control (a compromised admin session can drive the board
but not run arbitrary HA services). The permitted set **exactly matches the widget map
below** - if you add a controllable domain/service to the UI, the server table
(`HA_BOARD_SERVICES[]` in `webui_homeassistant.c`) **must be extended in the same change**,
or the new widget's `send()` will come back `"Service not permitted"`. Coordinate that edit.

Permitted pairs: `light.turn_on/turn_off`, `switch.turn_on/turn_off`,
`input_boolean.turn_on/turn_off`, `fan.turn_on/turn_off/set_percentage`,
`lock.lock/unlock`, `cover.open_cover/close_cover/set_cover_position`,
`climate.set_hvac_mode/set_temperature`, `media_player.media_play/media_pause`.

**State reconciliation - DONE server-side; the UI does NOT re-poll.** The server closes
the loop on its own. **When realtime (#3) is live (default), a control action produces a
`ha_state_changed` delta** (below) for the changed entity - the same push that reflects an
*external* HA change - so nothing extra is sent on the reconcile path. When realtime is
off/disconnected, the server instead re-polls HA and broadcasts a fresh full
`ha_entities_response`. Either way: keep the optimistic widget flip for snappiness if you
like, but the authoritative truth arrives unsolicited - **just render it**; no
client-orchestrated `ha_refresh_entities` follow-up.

#### Realtime deltas - `ha_state_changed` (#3, SHIPPED backend)

When realtime is on, DAWN pushes an **unsolicited** `ha_state_changed` frame to admin
browsers whenever HA state changes (from any source - a control action, a physical switch,
an HA automation), coalesced (~200 ms) so a scene flip of many entities is **one** frame:

```json
{ "type": "ha_state_changed",
  "payload": { "entities": [
     { "entity_id": "light.kitchen_table", "friendly_name": "Kitchen Table Light",
       "domain": "light", "state": "on", "area": "Kitchen",
       "attributes": { "brightness": 180 } },          // same per-domain shape as #7
     { "entity_id": "sensor.old_thing", "removed": true }  // entity dropped from HA
  ] } }
```

- **Merge by `entity_id`** into your existing entity model: each element is either a full
  entity (same fields + domain-switched `attributes` as an `ha_entities_response` element)
  or `{ entity_id, removed: true }` (drop it).
- **Admin-only**, browsers only (satellites never receive it). Feature-detect the frame
  `type`; a client that ignores it still stays correct via the retained poll backstop.
- **⚠ Bind every string via `textContent` / escaped templating, never `innerHTML`.** These
  fields (`friendly_name`, `state`, `area`, attribute values) are HA-controlled and now
  arrive **unsolicited** (auto-push, no admin gesture) - the daemon JSON-escapes the frame,
  but a hostile HA entity name is still attacker-influenceable text on your DOM.

**Widget map (what the UI sends), by domain:**

| Domain | Widget | `service` | `data` |
|--------|--------|-----------|--------|
| `light` | toggle (+ brightness slider) | `turn_on` / `turn_off` | `{ brightness: 0-255 }` on a slider change |
| `switch`, `input_boolean` | toggle | `turn_on` / `turn_off` | - |
| `fan` | toggle (+ % slider) | `turn_on` / `turn_off` / `set_percentage` | `{ percentage: 0-100 }` |
| `lock` | toggle | `lock` / `unlock` | - |
| `cover` | open/close (+ position slider) | `open_cover` / `close_cover` / `set_cover_position` | `{ position: 0-100 }` |
| `climate` | mode dropdown (+ target temp) | `set_hvac_mode` / `set_temperature` | `{ hvac_mode }` / `{ temperature }` |
| `media_player` | play/pause | `media_play` / `media_pause` | - |
| `sensor`, `binary_sensor`, `weather` | none (display-only) | - | - |

#### #7 - rich `attributes` on `ha_entities_response` ✅

Every `ha_entities_response` entity (from `ha_list_entities`, `ha_refresh_entities`, AND
the reconcile broadcast) now carries a per-entity `attributes` object - **but only the keys
relevant to that entity's domain**, not the flat superset the original spec sketched. If
the whole `attributes` object is absent, render a plain on/off toggle or display row.

**What actually gets emitted, by domain** (this is the real shape - code it against this,
not the original all-keys-in-one-object example):

| Domain | `attributes` emitted | Notes |
|--------|----------------------|-------|
| `light` | `{ "brightness": 0-255 }` | always present for lights. (color_temp/rgb are parsed server-side but **not** emitted yet - brightness only) |
| `fan` | `{ "percentage": 0-100 }` | always present for fans |
| `cover` | `{ "current_position": 0-100 }` | always present for covers |
| `climate` | `{ "hvac_mode"?, "hvac_modes"?: string[], "current_temperature": number, "temperature": number }` | `hvac_mode` omitted if empty; `hvac_modes` (the dropdown options) omitted if none, **capped at 12 entries**; the two temps are always present (doubles) |
| `sensor`, `binary_sensor` | `{ "unit_of_measurement"?, "device_class"? }` | the whole `attributes` object is present **only if at least one** is set; each key omitted individually if empty |
| everything else (`switch`, `input_boolean`, `lock`, `media_player`, `weather`, `scene`, …) | *(no `attributes` key)* | plain toggle / display |

Example (a climate entity):
```json
{ "entity_id": "climate.living_room", "friendly_name": "Living Room",
  "domain": "climate", "state": "heat", "area": "Living Room",
  "attributes": {
     "hvac_mode": "heat",
     "hvac_modes": ["off","heat","cool","auto"],
     "current_temperature": 71,
     "temperature": 72
  } }
```

Treat every `attributes` key as optional and feature-detect - presence is domain- and
value-dependent per the table. An older server omits `attributes` entirely (falls back to
the on/off board).

---

### 9.5 Document library - the Library panel (#9) - consumer contract + backend ask

> ⚠️ **Undocumented family.** The entire `doc_library_*` request family is implemented in
> DAWN (`src/webui/webui_doc_library.c`, dispatch `webui_message_dispatch.c`) but is **absent
> from `WEBSOCKET_PROTOCOL.md`**. Everything below was read from that C source, not the
> protocol doc - flag the gap to whoever owns the protocol doc.

The Library panel (`src/library/`) consumes exactly one verb, **read-only**:

**Request** `doc_library_list` - `{ limit?, offset?, scope?, query? }`. Omitting `scope`
returns notes + documents together; `query` runs a BM25 label/body search. (The panel omits
`show_all`, the admin-only all-users extension.) The panel does **not** wire any of the
library WRITE verbs (`doc_library_note_save`/`note_update`, `doc_library_delete`,
`doc_library_index`, `doc_library_toggle_global`, `doc_library_version_restore`).

**Response** `doc_library_list_response` - `{ success, count, has_more, documents[] }`. Each
`documents[]` row (as read from the serializer):

| Field | Meaning |
|---|---|
| `id` | int64 document/note id |
| `filename` | note label, or the document's filename |
| `filetype` | `"note"` for notes, else the extension (`pdf`/`txt`/`md`/`docx`/…) |
| `is_note` | bool |
| `text` | **notes only** - the full note body inline (single chunk, ≤4096 B). Absent for documents. |
| `num_chunks` | int |
| `is_global` | bool (shared) |
| `created_at` | int64 epoch seconds |

So **notes read fully today** (body inline → rendered as markdown). A **document's body is
not on the wire**: the row is metadata only. The original file *is* served over HTTP at
`GET /api/documents/original/<blob_id>` (a plain read; `Content-Disposition: attachment` +
`nosniff` govern a browser *navigation*, not a `fetch()`), but the list response **never
carries the blob id**, so the client cannot construct that URL.

**Size:** the row carries `num_chunks` but **no byte size**. The panel shows `num_chunks`
as a rough proxy (e.g. "28 parts") for documents and the exact body byte size for notes. A
real per-row **`size_bytes`** is still deferred (it needs a schema migration) - the two
readability pieces below shipped without it.

**Shipped (#9a/#9b, additive + read-only, 2026-08-13):**
- **`original_blob_id` + `has_original`** on each document row of `doc_library_list_response`
  (`webui_doc_library.c` reads it via `document_db_get_original_blob_id()`, an isolated query
  that leaves the shared `row_to_document`/list SELECTs untouched). **Emitted only for docs
  the requester owns** - the blob download (`doc_can_read`) is owner-only, so advertising it on
  a listed *global* doc would offer a download the server always refuses.
- **`doc_library_get {id}`** → `doc_library_get_response` `{ success, id, filename, filetype,
  text }`; owner-scoped and requires stored full text (v63+). A missing, non-owned/global, or
  legacy doc returns one generic `success:false` `error:"Document unavailable"` (id echoed on
  every branch for correlation) - deliberately indistinguishable, so the verb is not a
  document-existence oracle. A payload-less frame gets `"Missing document id"` (never silently
  dropped).

With those, the reader opens a document by priority:
1. a **txt/md upload** → fetch `original_blob_id` via the same-origin `/api` proxy, render inline (exact original);
2. **otherwise** → `doc_library_get` reassembled full text, rendered as markdown (covers generated docs + extracted pdf/docx text); if a binary original also exists, a download is offered alongside;
3. **binary with no readable text** → download the original;
4. **nothing readable** (no full text, no original) → a metadata-only "No preview available" state.

Both reads route through the ingest boundary (`Ingest.fetchDocumentOriginal` over HTTP,
`Ingest.getDocumentText` promise-correlated over the WS), never issued from the view, so the
single-DAWN-boundary rule holds. Bind every row string via `textContent`; fetched/reassembled
text is untrusted (markdown → `renderMarkdown`/DOMPurify, plain text → `textContent`).

**Why both shipped (live finding, 2026-08-13).** Verified against a real library: the bulk of
documents are DAWN-*generated* text (research reports, agendas) with **no uploaded original**, so
`original_blob_id` alone would leave them metadata-only - `doc_library_get` (reassembled full
text) is what makes them readable. `original_blob_id`/`has_original` covers uploaded files (exact
original: txt/md render, any-type download). Together they cover both classes.

---

### 9.6 Consumed this session (Context panel, attachments, session-continuity) - 2026-08-21

Three consumer surfaces wired against DAWN, all verified live.

**a. Context panel (`src/context/`) - the "why did it say that" surface.** Consumes the pushed
`context_injection` frame (§3.2), which is **FLAT AT THE ROOT** (no `payload` wrapper - the earlier
doc implied one; verified in `webui_broadcasts.c`). Scoped server-side to the connection's active
conversation, so it only ever shows the conversation on screen. Each item's unique key is
**`item_id`** (`"fact:8502"`), NOT `source_id` (that is the adapter's per-CATEGORY static string,
not unique per row). **Cited-row gold:** a paired **`context_citations`** frame (also flat at root:
`{conversation_id, turn_id, cited_item_ids[]}`), emitted at turn END, golds the rows the model
actually cited. Match on **`turn_id` alone** (`last_user_msg_id`, globally unique) - the two frames
can derive `conversation_id` from different fields and disagree in a ~47ms fresh-chat window.
DAWN also added: `item_id` on each `context_injection` row, and a `<cited>` streaming leak-fix.

**Item dates (2026-09-29).** Each `context_injection` item may carry `item_timestamp` (unix
seconds, OMITTED when the item has none, like `provenance`). Its meaning depends on the source:
memory_fact = learned, document_chunk = saved, memory_summary = summarized, memory_relation = began
(often absent), memory_entity = last mentioned, calendar_event = when it happens. The model sees
`[M7 memory_fact 2026-09-29]` (dated in the daemon's timezone); Aurora shows YYYY-MM-DD beside the
source tag in the DAWN user's timezone (the same on a single-user install; a finite positive number
only), with the meaning as its tooltip.

**b. Conversation attachments (upload + display).** No structured attachment field and NO `image_url`
frame - attachments ride the message text as inline markers.
- **Documents:** `POST /api/documents` (multipart field `document`) -> `{filename, content
  (extracted text), size, type, original_blob_id?}`; inline into `payload.text` as
  `[ATTACHED DOCUMENT: name (N bytes) blob:id]\n<content>\n[END DOCUMENT]`. Daemon persists it as
  ordinary text (`vision_image_count==0`).
- **Images:** `POST /api/images` (multipart field `image`, client-compressed to ≤1024px JPEG) ->
  `{id, mime_type, size}`. On the turn frame send `payload.images[]` (base64, for the live LLM) PLUS
  the **MANDATORY order-matched `payload.image_ids[]`** (map off the (base64,id) upload pairs, never
  a display view). Daemon persists `\n[IMAGE:<id>]` markers per id and rehydrates them into the LLM
  on reload. **Gate image attach on a vision-capable model** (`get_config` `llm.cloud/local.vision_enabled`,
  resolved by active mode). Fails SAFE-and-silent on a bad id (persists text-only) - the tell is the
  daemon log `WebUI: ignoring invalid image_id in turn frame`.
  **Superseded by `image_turns_by_id` (DAWN 04e6d506 + its flag, 2026-10-01):** a DAWN advertising
  the flag takes images ONLY via `image_ids` (base64 `images[]` is ignored, so Aurora stops sending
  it) and an image turn is all-or-nothing: a malformed/missing/foreign id, too many images, or an
  inline `[IMAGE:data:…]` marker refuses the WHOLE turn with an `error` frame (`IMAGE_UNAVAILABLE`
  / `IMAGE_LIMIT` / `IMAGE_ERROR`, severity error) and saves nothing. Aurora holds each sent turn (in
  order) until DAWN's user `transcript` echo confirms it (the echo carries the sent text, so it
  confirms the oldest held turn with that text). Only one IMAGE turn may be held at a time (a
  second image message waits), so an IMAGE_* refusal names exactly one turn: its bubble comes back
  out, its text + attachments return to the composer (images re-uploaded for fresh ids on
  IMAGE_UNAVAILABLE), and "Message not sent: <reason>" shows. A `TURN_QUEUE_FULL` doesn't say which
  turn it refused (typed, push-to-talk, or always-on), so Aurora only shows "DAWN is busy - a
  message wasn't sent" (and swallows the PROCESSING_ERROR DAWN sends right after it) rather than
  guess. An image-only message (no text) is sent only to a DAWN advertising `image_only_turns` (d226e575;
  the sender's own echo then has empty text, which confirms the held turn whose sent text is
  empty, and the bubble keeps showing the attached images); an older DAWN silently drops a turn with
  empty text, so Aurora asks for a message there. `EMPTY_MESSAGE` (neither text nor images) is a
  plain notice. Holds are
  dropped on a link loss or a conversation switch. **`turn_refs` (DAWN d94f227c):** Aurora tags every
  typed turn with `client_ref` (a short counter); DAWN echoes it on that turn's own user
  `transcript` and on EVERY `error` raised for that turn. Aurora then confirms by ref, and any
  error-severity error naming a turn that hasn't echoed yet is a refusal (it never ran): its draft
  comes back, whatever the code. A ref'd error for a turn that already echoed (LLM_ERROR mid-reply,
  PERSIST_ERROR after it) gets the normal handling. With the flag the one-image-turn limit is gone,
  and a ref-less TURN_QUEUE_FULL (a voice turn's) no longer drops typed holds. `INVALID_CLIENT_REF`
  (carries no ref) restores the newest turn. Without the flag the rules above apply. Against
  an older DAWN (no flag) Aurora still sends `images[]` + `image_ids` as above.
- **Display:** parse `[IMAGE:img_id]` (fetch `GET /api/images/:id`) + `[ATTACHED DOCUMENT: … blob:id]`
  markers out of message text (`src/conversation/attachments.ts`); images render inline (lightbox),
  documents as chips (download original or view extracted text). All strings via `textContent`.

**c. Session-continuity (Tier-1 one-connection-per-session).** DAWN binds one live connection per
session; a second tab evicts the first with a **`session_superseded` frame then WS close `4001`**
(§3.7). The dev proxy strips the `4001` code to `1006`, so the FRAME is the reliable takeover signal.
Client: back off on `session_superseded`/`4001` (no auto-reconnect), show "Use DAWN here", reclaim
only on the gesture; a reclaim does a full re-rendering `load_conversation` to catch the transcript
up. The `session` frame's **`reconnected`** flag drives fresh-session context restore (§3.7). Daemon
side: a close-handler ownership guard + clean reconnect-eviction + pong-to-the-pinging-socket.

---

### 9.7 OpenRouter as a first-class per-session provider (MODEL panel, 2026-08-23)

DAWN promoted OpenRouter from a global gateway to a **first-class per-session provider**, and Aurora
now consumes it as a 4th peer alongside OpenAI / Claude / Gemini. Coordinated with the DAWN-side
agent; verified live end to end.

**What changed on the wire (all additive, back-compat):**
- **`openrouter_available`** now ships from all four runtime builders: `get_config`'s `llm_runtime`,
  `llm_state_update`, and both `set_session_llm` response builders (alongside the existing
  `openai/claude/gemini_available`).
- The curated model list is on the wire in the on-connect config block:
  **`config.llm.cloud.openrouter_models`** (a string[]) + **`openrouter_default_model_idx`** (int).
  It is operator-curated in `dawn.toml`; DAWN deliberately does NOT enumerate OpenRouter's full
  catalog.
- **The `use_openrouter` gateway bool is RETIRED.** DAWN folds a legacy `use_openrouter=true` into
  `provider="openrouter"` via a load-time `config_migrate()`; the resolve predicate now keys on the
  `CLOUD_PROVIDER_OPENROUTER` enum. **Do NOT read `use_openrouter`** (Aurora never did); the enum is
  the single source of truth for "are we on OpenRouter?"

**What Aurora consumes (MODEL panel, `src/model/`, `src/ingest/model-feed.ts`, `src/menu/`):**
- `openrouter` is a value of `LlmProvider`; an `isLlmProvider()` guard replaced the old silent
  coerce-unknown-provider-to-`claude` in every intake path (get_config, llm_state_update,
  set_session_llm_response echo, load_conversation). An unknown provider is rejected loudly, never
  mislabeled.
- Reads `openrouter_available` + `openrouter_models` + `openrouter_default_model_idx`; switches via
  `set_session_llm {provider:"openrouter"}` and snaps to the operator's configured default index on
  switch (parity with the old WebUI).
- **Model strings are kept verbatim.** OpenRouter models are vendor-slugs (`openai/gpt-5.5`) and are
  never rewritten for display or on the wire. `effortOptionsForModel()` strips the vendor prefix
  **detection-only** to pick the right gpt-5.x effort tiers. DAWN keeps a permanent bare-id→slug remap
  on its request path for legacy stored bare ids.
- On conversation restore, the conversation is authoritative about its own stored provider:
  `applyConvLlmSettings()` reads `cloud_provider`/`model`/reasoning out of
  `load_conversation_response`'s `llm_settings` and reflects them (this also fixed the earlier
  "stale connect-time snapshot" bug where the panel showed the connect default instead of the loaded
  conversation's real provider/model).

**Why there is no editor here (yet):** Aurora surfaces + selects OpenRouter models (a per-session
`set_session_llm`). It doesn't build the model-list *editor*: curating `openrouter_models` in
`dawn.toml` is a config write, which the old charter kept in DAWN's WebUI. Under the parity
direction (2026-11-13) it is a parity gap: an admin-only editor, shown only to an admin.

---

**Original item write-ups (source cites preserved):**

1. **`llm_runtime` should include `thinking_mode` and `reasoning_effort`.** ✅ Done (§9.1a).
   `get_config`'s `payload.llm_runtime` (`webui_config.c`) carried the session's resolved
   `type` / `provider` / `model` / `*_available` / `context_max`, but NOT the two reasoning
   fields - so a UI could only show the *config default*. Now serialized from the resolved
   config.

2. **A Home Assistant state-change push** (e.g. an `ha_state_changed` broadcast). ⏸ Deferred
   (SAGE). HA is request/response only today (`ha_list_entities`), so an HA panel must
   poll + diff. DAWN does not subscribe to HA's own `state_changed` stream; rebroadcasting it
   would give crisp, low-latency ambient spikes. See the alerts scope below.

3. **Calendar / email content feeds.** ✅ **Calendar done** (§9.1g) - `calendar_upcoming_events`
   pull + `calendar_events_changed` refetch push; a live calendar/agenda panel is buildable now.
   **Email pull still deferred** (`email_recent`-style request not yet added); calendar *proactive*
   notices (vs. the refetch nudge) remain SAGE. §5.

4. **The `error` frame needs a real severity.** ✅ Done via option (b) - added a `severity`
   field (§9.1b). DAWN sent purely informational notices as `error` frames with hardcoded
   `recoverable: true`; the hero UI had to sniff the `INFO_` code prefix. Now `severity` ∈
   `info | warning | error`; `recoverable` retained for back-compat.

5. **Advertise the dedicated music-stream port.** ✅ Done (§9.1c). The `dawn-music` server
   listens on `webui_server_get_port() + 1`, never announced; the `config` frame now carries
   `music_port` + `music_enabled`.

6. **`music_control` bare `play` should start a stopped session.** ✅ Done (§9.1f). A bare
   `play` used to only resume a pause (`webui_music_handlers.c` ~L334-343); on a stopped
   session it silently echoed state, so a "press play" button looked dead until the client
   sent `play_index`. Now a bare `play` on a stopped-with-non-empty-queue session starts the
   current `queue_index` track (clamped into range), following the same queue→state lock
   discipline as `next`/`previous`. Empty queue still echoes state.

The broad version of #2/#3 - a backend proactive-alert system feeding one alert
channel - is scoped on the DAWN side as an extension of SAGE.

### 9.8 Watches panel (SAGE watch rules) - consumed 2026-08-24 (Phase 1)

The Watches board (`src/watches/`) parallels the HA board over the SAGE watch API. Verified
against `dawn/src/webui/webui_attention.c` + `attention_catalog.c`.

- **Read (poll):** `{type:"watch_list"}` → `watch_list_response` `{success, error?,
  attention_enabled, watches[], catalog[]}`. **Poll-only - no push**; a watch *firing* arrives
  via `attention_alert` / `silent_observation` (already consumed). Each `watches[]` row carries
  `id/name/metric/label/unit/rule_type/direction/threshold?/absence_after_sec/notify/enabled/
  source/has_current/current?` - `threshold`/`current` are omitted when non-finite (read
  independently of `has_current`); `unit` is literal UTF-8 (`°C`). A **failed** list carries
  `{success:false, error}` ONLY (no watches/catalog/attention_enabled) - the panel keeps the
  last rows + shows the error, never an empty state. `catalog[]` is `{key,label,unit}` only (no
  `rule_type`/defaults - a Phase-2 gap; see below). Ingest polls it on connect + a 30s backstop.
- **Write (Phase 1):** `watch_set_enabled {id, enabled}` → `watch_set_enabled_response
  {success, error?}`. A **benign per-watch flip** (sanctioned deliberate-user-action class, like
  `set_pinned`); gated on link-liveness, and the ingest re-lists on the response to reconcile
  (server-authoritative). Grouped in the panel by **metric family** (the `metric` key prefix:
  `stat.*`/`suit.*`/`component.*` → System/Suit/Components), NOT the watch `source` tag (that is
  provenance - seed/other).
- **Display-only:** `attention_enabled` = DAWN's GLOBAL `g_config.attention.enabled`. The panel
  surfaces a disarmed note ("enable in DAWN settings") but doesn't toggle it - that is a
  `set_config`, which the old charter kept in DAWN's WebUI. Under the parity direction
  (2026-11-13) it is a parity gap: an admin-only toggle, shown only to an admin.
- **Phase 2 (shipped):** `watch_add {metric}` (one-watch-per-metric upsert; DAWN templates the
  catalog defaults), `watch_update {id, direction?, threshold?, notify?}` (the edit modal sends
  the FULL field state to avoid clobbering catalog-default resets), and confirm-gated
  `watch_remove {id}`. Chosen the **no-backend add-then-edit flow** (the wire catalog is
  `{key,label,unit}` only - no `rule_type`/defaults): add sends just `metric`, then the panel
  opens the fresh row's edit form (which carries the resolved `rule_type`/values) so the user
  can set the threshold. `absence` watches take a `threshold` override that maps to
  `absence_after_sec` (0..604800) - the edit form shows a "silent for N seconds" field for them.
  Enums: `direction` ∈ above|below|rising, `notify` ∈ alert|ambient|digest. Max 64 watches/user
  (`SAGE_MAX_WATCHES_PER_USER`). *(Optional future polish: a catalog-defaults backend ask would
  enable a one-step add form instead of add-then-edit.)*
- **Backend-doc gap:** the whole `watch_*` family is **absent from `WEBSOCKET_PROTOCOL.md`**
  (same class as the `doc_library_*` gap in §9.5) - flag to the protocol-doc owner.

### 9.9 Living tool pills (`tool_step` + reload rehydration) - consumed 2026-08-29

The conversation surface (`src/conversation/`, driven by `src/ingest/dawn-ws.ts`) renders tool use
as an ordered run of per-call **expandable pills**, consistent across three paths: live own-turn,
live bystander, and reload. Verified against `dawn/src/webui/webui_broadcasts.c`
(`webui_broadcast_tool_step`), `event_payload.c`, `webui_history.c`, `llm_tool_loop.c`.

- **Live push - `tool_step` (Tier A):** `{conversation_id, stream_id, kind:"tool_call"|"tool_result",
  payload}`. `payload` is an **opaque, redacted JSON string** (same redaction as the jobs
  observe-stream - untrusted, bind via `textContent`) carrying `{tool, tool_call_id, iter, args}`
  (tool_call) or `{tool, tool_call_id, result}` (tool_result). `tool_call_id` lives INSIDE the
  payload (byte-identical to `load_conversation`'s key); `iter` is the 0-based tool-loop iteration
  index (present when ≥0, omitted otherwise). `stream_id` is informational - key nothing on it.
- **Origin inclusion is capability-gated.** By default the origin is EXCLUDED (`tool_step` is for a
  bystander watching a conversation it did not start). A client that advertises **`tool_step_origin:
  true`** on its `init`/`reconnect` handshake (a flat bool, sibling to `tts_enabled`/`use_opus`) also
  receives its OWN turn's `tool_step`. Aurora sets it - it has no stream-derived tool render, so this
  is its only live tool signal. Stock www leaves it off (it renders tools inline from its stream) to
  avoid a double-render. This is a benign RECEIVE-capability hint (asks for more inbound data), not a
  control write - within the read-mostly charter, same class as `tts_enabled`.
- **Reload rehydration:** `load_conversation` assistant rows carry a SEPARATE **`tool_calls`** field
  (OpenAI array `[{id, type, function:{name, arguments}}]`), NOT inside `content`; `role:"tool"` rows
  carry `tool_call_id` + `content` (the result). Aurora's `parseToolCalls` builds ordered `ToolCall[]`
  and correlates results by `tool_call_id` - the SAME key as the live path, so ONE pairing
  implementation covers both. (interpretMessage's content-block `tool_use` is now a legacy, name-only
  fallback - the current daemon puts tools in `tool_calls`.)
- **Grouping:** one pill group per tool-loop iteration. Live seals a group when `iter` changes (in
  addition to the existing `stream_start` seal); reload seals per assistant message. A tool-loop
  iteration maps 1:1 to one persisted assistant message (`persist_appended_tool_turn` runs once per
  iteration), so live per-iter and reload per-message grouping agree.
- **View:** ordered per-call pills, **collapse-when-many** to an "N tools" summary, **click-to-expand**
  each pill to colour-coded CALL (args, teal `--accent`) / RESULT (cool-blue `--cool`) sections. Every
  tool string reaches the DOM via `textContent`; detail capped at 4KB.
- **Tool failure status - RED-on-failure SHIPPED (2026-08-31).** DAWN emits **`error: true`** inside
  the `tool_result` `tool_step` payload ONLY on a confirmed hard failure (derived at execute time from
  `!success` OR the tool's own error mark - **never parsed from result text, so it is not
  attacker-forceable**); omitted on success or unknown. Aurora reds the failed pill (`--alert` rail +
  cog + label) and reds the collapsed "N tools" summary if a group contains a failure; success/unknown
  stays NEUTRAL - deliberately no green (fail-safe: a missed failure degrades to neutral, a false-red
  would mislead). **Live-only in v1:** the reload path leaves it unset (a reloaded pill is neutral),
  so no reload change is needed; absent `error` -> neutral, back-compat with an older daemon. NB the
  jobs-observe path persists the payload to `conversation_events`, so a JOB conversation's durable
  replay WOULD show red - not a concern for Aurora today (its pill transcript rehydrates from
  `load_conversation`, not `conversation_events`). Persisting error to interactive reload is a clean
  later follow-up.
- **Backend doc:** the `tool_step` frame is now written up in DAWN's `WEBSOCKET_PROTOCOL.md`.

### 9.10 Live conversation-list sync (`conversation_list_changed`) - consumed 2026-09-16

The conversation picker now updates live from any interface (a second tab, voice, messaging, a
background job/briefing) instead of only on click/reconnect. Verified against
`dawn/src/webui/webui_broadcasts.c` + `auth_db_conv.c` + `webui_history.c`.

- **Frame (Tier A push, payload-wrapped):** `{type:"conversation_list_changed",
  payload:{conversation_id:int64, reason:"created"|"bumped"}}`. `created` fires inside
  `conv_db_create*` (after the autocommit INSERT + unlock, so the row is queryable before the
  frame lands); `bumped` fires from `conv_db_add_message` per NON-tool row (user + one assistant
  row per tool-loop iteration -> **>=2 per normal turn**). Fire-and-forget, never replayed.
- **Consumer (Aurora, `conversation-list-feed.ts`):** debounce ~700ms trailing, then a page-0
  `list_conversations` **replace** (there is no per-conversation metadata verb to patch in place).
  **Self-echo:** ignore `bumped` for the active `this.convId` (covered instead by an own-turn
  refresh at terminal `stream_end`, coalesced one-per-turn not per tool iteration); `created` is
  NOT convId-filtered (convId is still 0 when DAWN emits it on a fresh chat) -
  `new_conversation_response` cancels the debounce to collapse the double-fetch.
- **Latch safety:** `requestConversations()` is now queue-don't-drop (a refresh queued behind an
  in-flight list/search request is drained on the response via `settleListRequest()`), fixing a
  pre-existing race where two page-0 requests could corrupt the list. Reconnect boot list is the
  loss-recovery path for frames dropped while disconnected.
- **Picker guards:** a live replace skips re-render during an inline rename or an active search
  (updating the cache underneath), and preserves scroll position on replace.
- This is list membership/order only; unread-marking stays on `conversation_messages_appended`
  (orthogonal). Charter: a read (`list_conversations`), no new write. Coordinated with the
  daemon-side reconnect+sync hardening; no daemon change
  was needed for the Aurora half (the server already emitted the frame).

### 9.11 Stocks portfolio panel (`stocks_portfolio_*`) - consumed 2026-09-21

A read-only view of the user's OWN Schwab portfolio, pushed over the WS. This is the consumer view of
the wire contract agreed with DAWN. Coordinated with the daemon-side
build (P0 parser, P1 fetch/cache/refresher/verbs/fan-out).

- **Verbs (Tier C, owner-scoped reads, same auth gate as `doc_library_*`):**
  `stocks_portfolio_subscribe { ext_hours?: bool }` (server acks + immediately sends the current
  snapshot, then pushes on cadence), `stocks_portfolio_unsubscribe`, and `stocks_portfolio_get
  { ext_hours?: bool }` (one-shot cached snapshot for the manual refresh). Same sanctioned class as
  `watch_readings_subscribe`; `ext_hours` is a per-connection display/cadence preference (benign,
  like `set_tts_enabled`). No operator/admin/global write; nothing depowers the daemon.
- **Frame `stocks_portfolio_update.payload`:** `status` (`ok | not_connected | rate_limited |
  token_expired | error`), `as_of` (unix), `ext_hours`, `market` (`regular | pre | post | closed`),
  `total_value / total_day_change / total_day_change_pct / total_unrealized_pl /
  total_unrealized_pl_pct`, and `accounts[]` (`label` masked "…1234", `value`, `cash`, `day_change`,
  `unrealized_pl(_pct)`, `positions[]`). Each position: `symbol` (full, incl. an OCC option symbol
  with embedded spaces - `SCHWAB_SYMBOL_MAX=24`), `asset_type` (`equity | etf | option |
  mutual_fund | cash_equivalent | other`), `qty`, `price`, `value`, `unrealized_pl(_pct)`,
  `day_change(_pct)`. All `_pct` are signed (`18.82` = +18.82%); numbers raw (the view formats);
  negatives honest.
- **State model (consumer):** the numeric body is present ONLY when the frame carries numbers -
  `ok` and a **transient error** (`rate_limited`/`error`/`not_connected`-with-a-prior) replay the
  last-known snapshot with its original `as_of` (Aurora dims + shows an "as of HH:MM" stale badge);
  `token_expired` and a cold `not_connected` are **state-only** (no numbers), rendered as distinct
  empty states, never `$NaN`. `token_expired` is transient server-side (self-heals ~5 min after the
  CLI relink `dawn-admin schwab auth`); Aurora only surfaces the state, never performs the OAuth.
  A daemon without the feature silently drops the verb, so the panel shows "feed not available on
  this DAWN" after ~an 8-15s timeout.
- **Cadence + visibility gating:** 30s during regular hours; off-hours only if the user flips the
  Extended Hours switch (`ext_hours:true` on subscribe -> 5-min). Aurora subscribes only while the
  panel is EFFECTIVELY visible (shown AND not standby-asleep AND the tab not hidden for over 3
  minutes; the grace keeps a quick tab hop from dropping and refetching) and unsubscribes
  otherwise, re-subscribing on reconnect - so DAWN fetches from Schwab only while someone is
  watching or just was (the shared rule in `src/util/tab-away.ts`, also used by Watchlist and Mail). A closed-market `get` returns the last
  session's close with a prior-session `as_of` (no live pull), so the stale badge applies.
- **cash_equivalent** renders as an ordinary labeled position with a separate pinned Cash line
  (`Σ accounts[].cash`) so holdings + cash reconcile to `total_value`. No cash-fold (the account
  holds no MMF/sweep and cash/positions reconcile exact-disjoint). Charter: reads only, no new
  write, the user's own data. Consumed in `src/stocks/` + `dawn-ws.ts`; `stocks_portfolio_*`
  undocumented in `WEBSOCKET_PROTOCOL.md` (same class as the `doc_library_*` / `watch_*` gaps).

### 9.12 Forget what a private conversation taught + background-turn frames - consumed 2026-09-27

DAWN's memory-correctness work (branch `adaptive_dwell`, uncommitted at the time; verified against
`dawn/src/webui/webui_conv_memory.c` and the reference client `www/js/ui/settings/forget-learned.js`).

- **`set_private_response`** now carries optional **`also_private: int64[]`** (continuations that went
  private with it). Aurora reconciles with a debounced page-0 picker refresh on success (no per-id
  patch) and surfaces a failure as a notice.
- **`conversation_learned`** (unsolicited, only after `set_private{is_private:true}`):
  `{conversation_id, success, memories, facts, outdated, summaries, preferences, relations}`.
  `memories` = facts + summaries + preferences (what the Memory panel lists). Failure is
  `{success:false, conversation_id, busy}`; on `busy` re-ask with
  `conversation_learned_request {conversation_id}` every 5s, up to 12 tries (that verb only works on a
  PRIVATE conversation). Aurora offers the forget only for the conversation on screen, still private,
  with `memories + outdated + relations > 0`; the dialog starts focused on Keep (it opens unprompted).
- **`forget_conversation_memories {conversation_id}`** (needs only ownership, private or not) ->
  `forget_conversation_memories_response` with the same counts, or `{success:false, conversation_id,
  error}` (user-ready strings). One count/forget per user at a time; the server waits up to ~120s for
  an in-flight extraction, so Aurora shows a sticky "Forgetting..." card and gives up after 150s. A
  failure card offers Retry. Also reachable from the picker's per-row Forget (no count up front).
- **Background-turn frames.** A turn can now finish on a conversation the user switched away from.
  Its tagged frames (`state`, `metrics_update`, `stream_*`, `transcript`, `context_injection`,
  `context_citations`) are dropped when `conversation_id` is set and differs from the one on screen
  (a fresh unbound view counts as different: DAWN always delivers `new_conversation_response` before
  a new conversation's turn streams). `context` is gated too: a DAWN with `memory_graph` tags it with its conversation (left out when
  unknown); an older DAWN sends it untagged, which always passes.
  Every switch/unbind path settles the reactor/chip to idle, since that turn's own idle is now
  dropped. A foreign `speaking`/`idle` still drives the echo-mute: DAWN keeps sending the origin that
  turn's audio whatever it views. A `conversation_reset` (tool) arrives mid-turn and the reply stays
  tagged with the old conversation, so that one turn stays on screen until it goes idle.
  `tool_step` and `message_appended` keep their own checks. Aurora does not consume
  `context_compacted`. Bystander fan `state` frames (`visit_tts_send` / `visit_tts_idle`) used to be
  tagged with the recipient's stale `stream_conversation_id`; DAWN now tags them with the conversation
  being spoken (`webui_send_state_for_conversation`, found in this review, 2026-09-27).
- Not consumed: the two new `memory.focus_injection.*_min_relevance` settings (`set_config`,
  operator territory).

### 9.13 Per-model reasoning capabilities (P1.1b) - consumed 2026-09-28

DAWN's prompt-cache program replaced the client-side effort guess with server-reported
capabilities (DAWN `0472230`, groundwork `c6543f2`). Why: some Claude models are adaptive-only (Opus 5.5,
Fable 5.x reject `thinking.type=disabled`), so the old binary Off/On could show Off while the model
thought at medium effort.

- **caps object:** `{source, modes:[{mode: disabled|adaptive|enabled, efforts[] (lowest first; [] =
  no choice), budget, budget_tokens?}], default:{mode, effort}}`. `modes:[]` = explicitly no
  reasoning control. `efforts` never holds `none` (OpenAI 5.1+ `disabled` IS none).
- **Where:** `get_config_response.payload.reasoning_capabilities` = `{provider:{model:caps}}`, keyed
  exactly like `llm.cloud.*_models` (OpenRouter slugs verbatim); each
  `list_llm_models_response.payload.models[i].reasoning_capabilities` for local models; and
  `reasoning_capabilities` on `llm_runtime`, `set_session_llm_response`, and
  `load_conversation_response.llm_settings` for that frame's model.
- **Effective vs pick:** those three frames' `thinking_mode` / `reasoning_effort` are the
  EFFECTIVE values (while disabled, the effort carries the kept pick); new
  `thinking_mode_pick` / `reasoning_effort_pick` are the stored choice. Aurora shows the effective
  values and a one-line note when the pick differs; it never restores from the pick (DAWN does).
- **Clamp:** `reasoning_adjusted:true` on a successful `set_session_llm_response` = the fields
  this request set were adjusted for the model. DAWN sends no text; Aurora words a notice.
- **Input:** `thinking_mode` disabled|adaptive|enabled|auto, `reasoning_effort`
  none|minimal|low|medium|high|xhigh|max. On an effort change Aurora also sends the shown mode (so a
  stale stored `disabled` on a model that can't disable is replaced).
- **Removed:** `INFO_THINKING_DISABLED` / `INFO_THINKING_KEPT_ON`.
- **Panel:** the model's modes in order (Off / Adaptive / On / Budget), the current mode's efforts
  (None / Minimal / Low / Medium / High / Extra high / Max; "Budget" row + "Thinking budget: 8K
  tokens" hint for a budget mode; no row when a mode has no effort choice), "Unsupported" for
  `modes:[]`. HUD effort reads OFF / ON (no effort choice) / N/A (unsupported) / the effort.

### 9.14 Old voice tool turns saved as text notes (P1.1d migrations) - consumed 2026-09-29

DAWN's v92/v93 migrations rewrote old voice conversations (`origin='voice'`, not jobs). No wire
protocol change; the new `messages.llm_blocks` column is server-only and never reaches a client.
What a `load_conversation` can now hold for those conversations:
- Turns that paired one call with one result: ordinary structured rows (`tool_calls` + `role:"tool"`
  rows); rendered like any tool turn.
- Turns whose calls were never saved: an assistant row ending in `[Tool Call: <name>]` notes
  (blank-line separated, optional lead-in prose; `[Tool Call: its name and arguments weren't saved]`
  when unsaved), then assistant rows of `[Tool Result: <text>]` notes (several per row joined as
  `]\n\n[Tool Result: `; v93 writes an empty result as `(no text)`, v92 omits it, so call and result
  counts can mismatch). No `tool_calls`, no `tool_call_id`.
  Aurora folds them back into the reload pill group (`src/ingest/tool-notes.ts`, mirroring DAWN's
  `www/js/ui/tool-notes.js`): prose bubble + pills paired in order, the result rows consumed.
- A voice turn with nothing to show: `[No text]` (rendered as-is).

### 9.15 Contract versioning: protocol + feature flags - consumed 2026-09-30

Agreed with DAWN (bundled with the logout/session fix). Shape changes stay presence-detected;
BEHAVIOUR changes are now advertised.
- **Fields**, on the `config` frame payload AND `/api/auth/status` (authenticated or not):
  `protocol: 1` and `features: [string]` (short, stable, descriptive snake_case names; DAWN keeps one
  table as the source and a "Feature flags" table in `WEBSOCKET_PROTOCOL.md`). No
  `min_client_protocol` (a bump means the old contract no longer works).
- **Rules:** a missing `features` = an older DAWN (legacy behaviour); anything new or changed in
  behaviour gets a flag; flags start with this branch (no back-fill: an old DAWN can't be told apart
  from "feature absent"); `protocol` bumps only on a removal/incompatible change, after a deprecation
  window. A client that doesn't speak the server's `protocol` says "This DAWN is newer/older than
  this Aurora" instead of half-working.
- **Client self-description:** Aurora sends `client: {name:"aurora", version, protocol}` in the
  init/reconnect payload; DAWN logs it once per connection (no enforcement yet).
- **Flags:** `logout_closes_sockets` - POST /api/auth/logout with the socket open is safe (DAWN
  sends force_logout, closes the main WS with 4002 and the music socket itself, replies 200 at once
  with the cookie cleared + no-store). Aurora logs out socket-open when advertised, else closes the
  socket first (an older DAWN stalls ~30 s and leaks the session otherwise).
- `app_logins` - per-app logins, so Aurora and DAWN's WebUI in one browser don't share (and end) one
  `dawn_session` cookie (cookies ignore the port; prod serves Aurora same-origin under /aurora).
  When advertised: login POSTs `"app":"aurora"` (DAWN sets `dawn_session_aurora`, same attributes),
  and EVERY DAWN URL carries `?app=aurora` - the main WS and music WS upgrade URLs and every
  `/api/*` fetch (a query param, not a header: DAWN reads custom headers only on some lws builds).
  Logout with `?app=aurora` ends only Aurora's login. An invalid app = not logged in. Aurora learns
  the flag from `/api/auth/status` (an untagged probe for the flags, then a tagged ask for its own
  login state) on load and again at login, never mid-connection. Against an older DAWN nothing is
  tagged (the shared cookie).
- `server_features` (`{home_assistant}`: compiled-in subsystems) is a separate frame, unchanged.

### 9.16 What memory learned per batch (the Memory panel) - consumed 2026-11-17

DAWN's `memory_batches` (DAWN #100; `WEBSOCKET_PROTOCOL.md`, "Consolidation: what memory learned
per batch"; batches exist only with `[memory] consolidator = "agent"`). The Memory panel
(`src/memory/memory-panel.ts`, default-off, offered only with the flag) lists them newest first.

- **Reads:** `list_memory_batches {before_batch_id?, limit}` (keyset pages; Aurora asks 20) only
  while the panel is shown; a fresh first page on each connect.
- **Conversation marks:** the conversation on screen reads its own batches
  (`list_memory_batches {conversation_id}`, up to 5 pages) when it opens (and on reconnect) and
  follows pushes for it (`src/ingest/memory-marks.ts`). Each batch is a quiet chip after the
  newest message on screen at or below `after_message_id` (`0` / absent: the list only; messages
  not on screen: not drawn). A batch just pushed waits up to 3 s for its reply's message id, so it
  doesn't land above the reply. A chip opens that batch in the Memory panel (shown, opened and
  lit, even when older than the pages read).
- **Push:** `memory_batch` replaces a batch by id; `{batch_id, removed:true}` drops it. A push
  for what a page on its way will hold waits for that page; the rest apply at once. Hiding the
  panel lets go of the list, and the shown list keeps at most what the pages brought.
- **Writes, from a button only:** `undo_memory_batch` (one op, or the whole batch: "Undo all",
  confirmed), `keep_memory_op`, and Forget = `delete_memory_fact` with the op's `fact_id`
  (confirmed; its reply echoes `fact_id`, which routes it back to the panel). Each change shows
  only the `action` DAWN marks on it. Undo and Keep share one per-user slot at DAWN, so one runs
  at a time; their replies come when DAWN's worker ends, after the changed batch's push. Since
  DAWN #181 an undo can be held back by later work standing on it (`blocked`, and `blocked_by`
  naming the later batches, nearest first, when another batch is what holds it): when everything
  asked was held back, `status` is `stale` with `stale` empty, so the lists say which (a whole
  batch with some held is `partial`), and DAWN's `error` text is shown as is.
  When a later batch holds it, the notice offers "Show it", which reads that one batch
  (`before_batch_id` = its id + 1, `limit` 1, only with `request_refs`) and opens it in the panel.
  A stale change keeps its Undo: DAWN re-checks it on every attempt.
- **Refusals:** with `request_refs` (DAWN #116) the five requests (with the Show it read) carry a `req`; an `error` naming
  one (SERVICE_UNAVAILABLE when DAWN can't check the login, say) is its only answer and settles it
  as failed (the list stops loading, the buttons come back; nothing is resent). Without the flag a
  refused request waits for the next connect.
- **`conversation_title`** (DAWN #120, no flag, presence-detected; <=255 bytes, `""` = untitled,
  null = none): heads the batch and opens its conversation. `conversation_renamed` (since #120
  also sent for every manual rename, possibly before `rename_conversation_response`) patches it.
- Every string (memory text, the model's `reason`, titles) is bound via textContent; a `reason`
  with `reason_by:"model"` reads "Model's reason:".

### 9.17 Matching replies and refusals by request (`request_refs`) - consumed 2026-11-17

DAWN #116: any message may carry `payload.req` (an opaque id); while DAWN handles it, every `error`
it sends carries `req` + `request_type` and every `*_response` carries `req`. Errors are written at
once and replies queued, so an error can arrive ahead of replies to earlier requests: match by
`req`, never by order. Not covered: `text` turns (their errors carry `client_ref`), `session`/the
connect batch, `state`, `pong`, `music_state`, `restart_response`, and anything a worker thread
sends later (Undo/Keep/Forget replies, a turn failing as it runs).

Aurora tags `get_config`, `set_session_llm` and `load_conversation` (`dawn-ws.ts` `send`), and the
Learned list's requests (§9.16). A reply naming a `req` settles that request; one without settles
the oldest sent without one (a connection's first requests go out before the config frame says
the flag). An error naming one is its refusal: a refused open goes back to the conversation on
screen, a refused model change re-reads the session's selection (the panel showed a choice that
didn't happen), a refused read stops being waited for. Without the flag, everything stays matched
in order.

### 9.18 Stop, and a turn waiting for another (`cancel`, `turn_wait`) - consumed 2026-11-17

**Stop (`cancel`).** While this session's own turn runs (it saw `thinking`; a tab that only hears
another tab's fanned `speaking` gets no Stop), the composer's ENTER reads STOP, and Esc in the
composer does the same; Enter still sends (DAWN queues it). DAWN acks at once with an UNTAGGED
`state idle` written ahead of what the turn had queued, so the ack ends nothing: the turn's own end
is its worker's conversation-TAGGED idle (`webui_text_processing.c`, the cancel exit; untagged when
the stop came before a fresh chat's conversation existed, so the second idle ends it too). Until
then Aurora drops the stopped turn's text, tool steps, states and speech. The reply stays on screen,
sealed with a quiet "Stopped" (without `stopped_replies_saved`, below, DAWN keeps the question and
no reply); a reply DAWN finished as the
Stop landed is saved after all, and its `message_appended` redraws the bubble whole and drops the
note. A Stop after the text has finished stops only the speech, and DAWN keeps the reply. Providers
treat the abort as no error, so there is nothing to swallow.

**Saved stopped replies (flag `stopped_replies_saved`).** DAWN keeps a reply the user stopped as far
as it got. The stopped stream ends `reason: "stopped"`, with `will_persist: true` only when a partial
row will be saved; `stopped` alone means nothing was (no reply text yet, or a tool was running). That
row's `message_appended` carries `stopped: true` and the saved text, which is the truth: it can
differ from what was drawn by a few characters either way, so the bubble is redrawn from it and
keeps its "Stopped" mark. `load_conversation` rows (and another tab's `message_appended`) carry
`stopped: true` too, so a reload draws the same mark. A reply that had fully arrived before the Stop
is saved as a normal one, without `stopped`, and loses the mark. The marker is a structured field
only; DAWN tells the model the reply was cut off when it builds the next request, never in content.
A stopped reply DAWN said nothing of saving (no `will_persist` by the turn's end, or an older DAWN
without the flag) reads "Stopped · not saved", since a reload won't show it. Only a Stop the user
pressed saves a partial; DAWN's own cancels (the always-on timeout, a superseded satellite turn)
don't.

**turn_wait (DAWN #121, flag `turn_wait`).** A turn sent while another turn (another app of the
user, a background job, a messaging channel) runs on the same conversation waits for it:
`turn_waiting {conversation_id, client_ref?, waiting:true, holder, stop_after_ms}`, with a `state
thinking` + `detail` for older clients. Aurora shows a line under the held bubble ("Sends when the
reply in progress finishes…", or "…the background job's turn finishes…", DAWN's WebUI wording), and after
`stop_after_ms` a "Stop the other reply" button that sends `stop_other_reply {conversation_id}`, no
confirm (DAWN's WebUI has none: nothing is deleted, the other turn keeps its question and finished
tool steps). `stop_other_reply_response` failing says "That reply already finished." (`NOT_RUNNING`)
or "Couldn't stop the other reply."; on success the grant follows. The other turn's
`message_appended` rows go ABOVE the held bubble. `waiting:false` clears the line, and the turn's
normal frames follow. Stop on a waiting turn sends `cancel`; `turn_unsent {client_ref?}` then
returns a typed turn's words to the composer (merged ahead of any draft, via the held-turn
restore), quietly since the user asked for it; a voice turn (no `client_ref`) shows a "Voice
message" placeholder bubble while it waits. A `turn_unsent` the user didn't ask for (a shutdown,
its connection gone too long, a stop meant for the turn before) says it wasn't sent. DAWN #125 (no new flag) also
sends `turn_unsent` + `state idle` for a turn stopped before it ran (a `cancel` landing on the next
queued turn, which `cancel` can't yet be scoped to avoid), possibly after its grant, and with
`conversation_id` 0 for a new chat's first message: Aurora matches a typed one by its ref, and says
a voice one (no ref) for the conversation on screen. An older DAWN sends nothing there, so such a
turn's bubble stays as sent. `turn_waiting` isn't re-sent after
a reconnect, so a link loss or conversation switch clears the line. Only for the conversation on
screen.

### 9.19 Picking a conversation's model, and following the default (DAWN #137) - consumed 2026-11-20

DAWN uses a cloud API key only for the provider the user selected; it never picks a provider
because its key exists. A conversation with no pick of its own follows the dawn.toml default.

- **One message per pick:** `set_session_llm` `{type:"cloud", provider, model}` or `{type:"local",
  model}`, always `type` with a model (a model alone moves the session only when a dawn.toml cloud
  list names it exactly). A provider change clears the model, so the new provider's model rides in
  the same message (`reconcileModel(pick)` in `model-feed.ts`). Choosing Cloud means the provider
  dawn.toml names (`config.llm.cloud.provider`); with none named, the panel says "Pick a provider"
  and nothing is sent until one is. An older DAWN without that field keeps the last provider. A
  model rides with the pick only when it's in the picked list (or llama.cpp's loaded one): with no
  list the pick goes alone and DAWN names the model, so one vendor's model never reaches another.
  Clicking the mode or provider already picked sends nothing (it would pin the conversation).
  dawn.toml's `anthropic` reads as Claude. On an older DAWN (no `follows_default`) nothing guesses
  it: the "Use default model" control and the llama.cpp guard stay off.
- **`follows_default`** (on `set_session_llm_response`, `llm_runtime`, a loaded conversation's
  `llm_settings`, `llm_state_update`): true = no pick of its own, the values shown are the
  default's. DAWN's restore applies a conversation's selection (or none) to the session itself, so
  Aurora sends nothing on load; the llama.cpp loaded-model sync is skipped while it is true (it
  would give the session a pick of its own: the "pinned until reopened" bug). New Chat sends
  `{type:"reset"}`. **Use default model** (MODEL panel, only while `follows_default` is false)
  sends `{type:"reset"}` with the conversation's reasoning picks, never `from_restore`, which saves
  the conversation as following the default again.
- **Refusals:** a pick that can't run (no API key, an unknown provider) is `success:false` with
  `error` (DAWN's own sentence, shown as the notice) and the session's current settings, which the
  panel resyncs from (key availability included).
- **Provider list:** `*_available` only decide which providers can be picked (dimmed otherwise),
  never which one is chosen. The selected provider stays shown as selected without a key, marked
  (dashed) with "<Provider> has no API key. Add one in DAWN's settings, or pick another provider."
  `provider` "none" on a cloud session = none selected.
- A local conversation with no model of its own reports model `""` in `llm_settings` (Aurora then
  re-reads the session's runtime). `set_llm_runtime` is gone (Aurora never sent it).

### 9.20 The reactor's memory core (`memory_graph`) - consumed 2026-12-01

DAWN's `memory_graph` flag (WEBSOCKET_PROTOCOL.md, Memory graph). Only reads: nothing here
changes memory. Without the flag the memory core isn't offered.

- **Graph:** `get_memory_graph {limit: 10000, facts_per_entity: 0, req}` (every fact) once each
  connection is configured, and again when `memory_graph_changed {version}` or
  `memory_learned {version}` carries a version other than the one held (compared for equality
  only). One read at a time; a push during a read reads once more after it. `MEMORY_DISABLED`
  takes the graph away (the core falls back to classic); `BUSY` asks again after 5 s; `FAILED`
  keeps what's drawn until the next push. Ids stay DAWN's `<prefix>:<id>`.
- **Recall:** `context_injection`'s items with an `item_id` (and `entity_id`, which lights the
  subject of an item outside the graph); `memory_tokens` sizes the gauge's recall slice.
  `context_citations` turns the cited ones gold until the next turn. Both pass the same
  conversation gate as the Context panel.
- **Learning:** a `memory_batch` with `change: "recorded"`: its `added` ops that are `applied`,
  docking on `subject_entity_id`. Re-pushes after an undo, keep or forget aren't learning.
  `memory_learned` (a `remember`) flies its facts in before the re-read places them.
- **Gauge:** the `context` frame's `current` / `max` (dropped when its `conversation_id` names a
  conversation not on screen: a turn that ended after the switch), and a loaded conversation's
  `context_tokens` / `context_max` (left out: never measured, so only the track shows). DAWN's reading is
  the prompt of the turn's last call, without the reply it generated, so the reply (counted from
  the streamed text, about 4 characters a token) is added on top and carried into the next turn. A loaded conversation's stored numbers are
  the prompt only too, so its last reply isn't counted until the next reading.
- **What the conversation carries** (flag `context_items`): every memory the conversation's
  context holds, drawn as a quiet layer (a soft white dot, a faint line, no glow) that stays at
  rest through every turn; a recalled memory settles back to it when recall fades. It comes from
  `context_injection.context_items` (only on a turn this session ran: another tab's has none, and
  the set is kept), `load_conversation_response.context_items` (applied after the switch that
  clears the last conversation's), and `context_items_changed` (fields at the root, not gated by
  conversation: Aurora takes it only for the conversation on screen). A conversation switch, a
  fresh chat and `conversation_reset` empty it. Each turn's recall is weighed by its item's
  `state`: `new` / `changed` in full with the query wave, `in_context` / `referenced` partway,
  `left_out` not lit. A carried memory the reply cites turns gold too.
- **Reconnects with `context_items`:** DAWN doesn't re-send a change to the set missed while
  disconnected, and only `load_conversation_response` carries it, so with the flag every
  reconnect reloads the conversation (`load_conversation`, without redrawing the transcript)
  rather than the lighter `set_active_conversation` re-anchor. It costs DAWN sending the message
  list on each reconnect. If that proves heavy, the alternative is to ask DAWN to add
  `context_items` to `set_active_conversation_response` and go back to the re-anchor.
- Recall, citations and learning reach the core only while it shows; the context reading is kept
  for when it's switched on.
- **Names and text in the explore panel** (flag `memory_items`): each graph entity carries
  `name` (its display name; `canonical_name` elsewhere is DAWN's match key and is never shown)
  and `entity_type`. The explore panel asks `get_memory_items {item_ids (1-50), req}` once per
  panel for the focused memory, the facts and summaries it lists, and the relations behind its
  Related entries:
  - **The reply:** items come back in request order, read by `item_id`: an entity's type and
    history, a fact's `fact_text` and `learned` (shown as given), a summary's text and `topics`,
    a relation's predicate (worded from the focused end).
  - **Missing ids:** an id that's missing, not live, or not the user's is left out, and shows as
    an id.
  - **Caching:** answers are kept by id until the graph's version changes. Only a successful
    reply marks an id missing; a refusal (by `req`), `FAILED` or a 15 s timeout caches nothing.
  - **Without the flag:** ids, and the request is never sent.
  - **Safety:** every string is bound as text, since memory can hold an outsider's words.

### 9.21 The model's reasoning (`thinking_*`, `reasoning_summary`) - consumed 2026-12-09

No flag; the frames are older than the flags. Aurora draws a pill before each step's tools or
reply (`src/conversation/thoughts.ts`).
- **Live:**
  - `thinking_start {stream_id, conversation_id, provider}`, `thinking_delta {…, delta}`,
    `thinking_end {…, has_content}`: sent to the session's own connection only (and job
    viewers). They carry `conversation_id` (the protocol doc leaves it out), so a turn left behind
    is dropped like its stream.
  - `stream_id` before the text is the previous stream's (the stream opens on the first text),
    so nothing keys on it.
  - One or more blocks per tool-loop step, usually before its text or tool calls.
- **`reasoning_summary {reasoning_tokens, conversation_id?}`:** OpenAI and the
  chat-completions providers. It comes after the call's text and before its `stream_end` or
  tool steps, and its count goes on the block just finished, or on a count-only pill. An OpenAI
  block with no summary text ends `has_content:false`, and is kept until its step ends so the
  count can land on it.
- **No end on a provider error:** a failure mid-thought sends neither `thinking_end` nor
  `stream_end`. Aurora ends a live pill whenever this session's turn ends.
- **Saved:**
  - DAWN saves `{provider, content?, tokens?, duration_ms?}` with each reply and tool-loop step
    (`llm_tool_loop.c` `build_reasoning_json`): an object on `load_conversation`'s messages,
    a JSON string on `message_appended` (only the final answer's row is fanned out).
  - `duration_ms` (DAWN #203, no flag: an optional field) is the time the model reasoned in that
    call, present only when measured; a reloaded pill says "Thought for 3.2s", one decimal as
    DAWN's WebUI, and plain "Thought" when it rounds to 0.0 or is absent. Rows DAWN's own page
    saved before it carry `duration` in seconds, a string such as "3.0"; Aurora reads both.
- **Safety:** the reasoning is model output that can echo an outsider's words. It's rendered
  through `renderMarkdown` (DOMPurify); the label is text.

### 9.22 The schedule (`scheduler_action`) - consumed 2026-12-09

No flag (DAWN has had the verb since well before flags). One verb, `scheduler_action {action, …}`
(WEBSOCKET_PROTOCOL.md, scheduler_action; `webui_scheduler.c`). Aurora's feed is
`src/ingest/scheduler-feed.ts`; the view is the calendar panel's Schedule and Today tabs and the
line under the clock.
- **The list:** `list` → `scheduler_events_response {success, events[]}`. It holds active events
  (pending, snoozed, ringing; soonest first, at most 50), then missed ones (newest first, at most
  50). Aurora reads it on connect and again (debounced) on `scheduler_events_changed`, which DAWN
  sends to every connection of the user after any change: a write, a fire, a snooze.
  `success:false`, or the link going, keeps the shown list, marked out of date.
- **Times:** epoch seconds; `effective_fire_at` is when it fires next (the snooze time when
  snoozed) and the one to show and sort on. Days are worked out in the DAWN user's zone.
- **A running task or briefing is `ringing`** while it runs; it needs nothing from the user and
  can't be dismissed (it ends itself), so Aurora shows it as running.
- **Writes, each from a button:**
  - `cancel` ends a series (or a one-off);
  - `cancel_occurrence` skips one occurrence (the next becomes a new row with a new id, so nothing
    is keyed on an id across lists);
  - `clear_missed`;
  - `update {instructions}` (a briefing not yet fired; ≤1023 bytes);
  - `dismiss` / `snooze` (a ringing alarm, timer or reminder).

  Only `list` replies. A refusal is an `error`: with `request_refs` it names the write's `req`,
  and Aurora brings the row's button back and shows DAWN's text. A one-off's Cancel arms for 3 s
  and takes a second click; a repeating one's offers "Skip … only" or "Stop it for good"; none
  further confirmed, as in DAWN's WebUI.
- **Missed replays:** a `scheduler_notification` with `missed:true` carries `missed_notif_id` and
  is replayed on every connect for 24 h until `dismiss_missed {missed_notif_id, event_id}`, which
  Aurora sends when that notice is closed or the event's "Got it" clears it.
- **Safety:** names come from the model and `tool_value` from tools: every string is drawn as
  text.

*Last mapped against source: 2026-07-28. Backend-TODO added 2026-07-30; music items
(#5, #6) added 2026-07-30 while wiring the dedicated audio socket. §9.1–9.3 added
2026-07-30 recording items #1/#2/#5 shipped + the reasoning-control behaviour and
validation tool. Hero UI consumed #1/#2/#5 (verified against `webui_config.c` /
`webui_send.c` / `webui_message_dispatch.c`) 2026-07-30. Item #6 shipped 2026-07-30
(commit on `background-jobs-p2-observe`); §9.1f added. **#4 calendar pull + push shipped
2026-07-31** (§9.1g; `calendar_upcoming_events` + `calendar_events_changed`, per-event
`calendar_id` added at the consumer's request); email pull + #3 HA push remain deferred.
**#7 rich HA attributes + #8 `ha_call_service` shipped 2026-08-01** (§9.4; domain-switched
`attributes`, admin-only write verb with a server-side `(domain,service)` allowlist +
server-authoritative reconcile broadcast). **#3 HA `ha_state_changed` realtime push shipped
2026-08-01** (§9.4; live delta, merge-by-`entity_id`, admin-only). **WS Origin/CSRF check
shipped 2026-08-01** - the WS upgrade is same-origin-checked, closing the cross-origin
admin-cookie ride into the allowlisted `lock`/`cover` writes (browser-shaped origins matched
vs Host; `null`/opaque rejected; native no-Origin clients allowed). The HA board is fully
real-time + hardened. Still deferred: the SAGE *proactive-alert* side of #2/#3 (vs the board
push, which shipped). **Library panel wired 2026-08-13** (§4 + §9.5; consumes the
undocumented `doc_library_list` - notes read inline, documents list as metadata; **#9
requested**: add `original_blob_id`/`has_original` so document bodies render/download).*
**Context panel + cited-gold, conversation attachments (image/document upload + inline
display), and the Tier-1 one-connection-per-session takeover + fresh-session context restore
all shipped 2026-08-21 (§9.6; coordinated with the DAWN + in-repo-WebUI changes: `item_id` +
`context_citations` + `<cited>` leak-fix, `payload.image_ids[]` persistence, and the
`session_superseded` frame / `reconnected` flag / `4001` eviction).*
**OpenRouter promoted to a first-class per-session provider consumed 2026-08-23 (§9.7; coordinated
with the DAWN 2a-0→2a→2b arc: `openrouter_available` on all four runtime builders, curated
`config.llm.cloud.openrouter_models` + `openrouter_default_model_idx`, the `use_openrouter` gateway
retired via `config_migrate()` so the `CLOUD_PROVIDER_OPENROUTER` enum is the sole authority; Aurora
treats it as a 4th provider with verbatim vendor-slug model strings; picker only, no config editor).*
**Living tool pills consumed 2026-08-29 (§9.9; the `tool_step` push - `tool_call`/`tool_result` with an
opaque payload carrying `tool`/`tool_call_id`/`iter`/`args`/`result` - plus the `tool_step_origin`
handshake opt-in for origin inclusion, and reload rehydration from the `tool_calls` column +
`role:tool` rows paired on `tool_call_id`; ordered per-call expandable pills, collapse-when-many,
per-iteration grouping. Coordinated with the DAWN + stock-www halves; both clients at parity.)*
**Tool failure status shipped 2026-08-31 (§9.9; `error:true` on the tool_result payload -> a RED pill,
neutral on success/unknown, no green; server-derived so not attacker-forceable; live-only v1, reload
neutral, back-compat. Aurora `9a3a2eb`.)*
**Stocks portfolio panel consumed 2026-09-21 (§9.11; the `stocks_portfolio_subscribe`/`_unsubscribe`/`_get`
owner-scoped reads + the `stocks_portfolio_update` frame - status/market/as_of + totals + accounts[].positions[];
snapshot-present-iff-numbers so a state-only frame never renders NaN; visibility-gated subscribe so DAWN fetches
from Schwab only while watched; cash_equivalent-as-labeled-position + a Cash line, no fold; default-off. Coordinated
with the DAWN P0/P1 build. Aurora `9f42bb3`.)*

### 9.23 Conversations a reply links (`conversation_refs`) - consumed 2026-12-15

DAWN saves a reply's link to one of the user's conversations as `[words](conversation:ID)` or
`[words](conversation:ID#MSG)`, and lists the ones the user may open now as `conversation_refs`
(`{conversation_id, msg_id?, title, words?}`, at most 8, in order of first appearance) on an
assistant row of `load_conversation_response.messages` and on `message_appended`. Flag
`conversation_refs`; Aurora reads the field wherever it is present.

- **The text.** Any `conversation`-scheme link, in any form or case, shows as its words: the
  sanitizer drops the scheme and the renderer unwraps a link left with no target
  (`src/render/markdown.ts`). A reply's Copy gives an inline link's words and an autolink's text;
  code spans and fenced blocks are left as written (`src/conversation/copy.ts`).
- **The list.** Built only from `conversation_refs`, never from the text: one item per entry under
  the reply, its words over "Chat: <title>" (and "· at a message"), or the title over "Whole
  conversation" / "At a message" when there are no words; an empty title reads "Untitled
  conversation". All set as text, isolated for direction.
- **Following one** (`src/ingest/conversation-links.ts`) is the ordinary `load_conversation`, from
  the user's click. The conversation already on screen only scrolls. Once the linked one is drawn,
  its message (or the next shown one) is scrolled to and marked, one at a time; a "Back to
  <title>" bar above the transcript offers the conversation the link was in while the opened one is
  on screen (one level, gone when the view leaves by any route). The composer's unsent words and
  attachments go aside with the conversation left (not while an upload is on its way) and come back
  when it is shown again with an empty composer. A refused open keeps the view and gives the words
  back.

### 9.24 A question with no reply (`failed_turns_marked`) - consumed 2026-12-23

A question whose turn ended with no reply the user didn't stop is marked by DAWN. A user row of
`load_conversation_response` carries `failed: {reason, reasoning?}` (`unavailable`, `error` or
`no_reply`; `reasoning` only for `no_reply`), and `turn_failed {conversation_id, message_id,
reason}` goes to every browser of the user when DAWN marks a saved question (the sender's copy
also carries the turn's `client_ref`, while the turn runs; a question saved after its turn ended,
a new chat's first, gets none and is found by `message_id`). An unsaved question gets no frame and
keeps its live error.

- **The line** (`src/conversation/conversation.ts` `markFailed`): under the question's words,
  above its chips, in the amber warning tone: "No reply: couldn't reach the model",
  "No reply: the request failed", "No reply: <assistant> ended without answering". A
  `no_reply`'s saved reasoning is drawn as the thinking pill after the question, where the reply
  would have been. No retry control.
- **Stand-ins**: a turn's `LLM_ERROR` / `LLM_TIMEOUT` entry and DAWN's empty-reply notice (the
  assistant `transcript` with `empty_reply: true`, never matched by its words) stand in for the
  mark. `turn_failed` finds the question by `client_ref` (each sent question carries its turn
  reference), else `message_id`, removes the stand-ins between it and the next question, and adds
  the line. The provider's own words from a removed error entry (a bad key, no credit) stay in a
  notice until dismissed, one at a time (`llm-error`: a newer one replaces it).
- An older DAWN sends neither: the error entry stays, as before.
- A messaging turn's failed question (Discord, Slack, Telegram, SMS) is marked too; a viewer of
  that conversation gets `conversation_messages_appended`, not `turn_failed`, and Aurora's reload of
  the conversation on screen draws the line from the row's `failed`.
