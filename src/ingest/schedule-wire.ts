/* The user's scheduled events from DAWN's `scheduler_events_response` (webui_scheduler.c
   serialize_event). Untrusted: a row without a usable id, kind or status is dropped, and strings
   are kept as data (the view draws them as text). */

import type { ScheduleEvent, ScheduleKind, ScheduleStatus, ScheduleStep } from "./ingest.ts";
import { str } from "./wire.ts";

const KINDS: readonly ScheduleKind[] = ["timer", "alarm", "reminder", "task", "briefing"];
const STATUSES: readonly ScheduleStatus[] = ["pending", "ringing", "snoozed", "missed"];

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function parseScheduleEvent(raw: unknown): ScheduleEvent | null {
   if (!raw || typeof raw !== "object") return null;
   const r = raw as Record<string, unknown>;
   const id = num(r.id);
   const kind = str(r.event_type) as ScheduleKind;
   const status = str(r.status) as ScheduleStatus;
   if (!(id > 0) || !KINDS.includes(kind) || !STATUSES.includes(status)) return null;
   const fireAt = num(r.fire_at);
   const step = (s: Record<string, unknown> | null | undefined): ScheduleStep | null => {
      const tool = str(s?.tool_name);
      return tool ? { tool, action: str(s?.tool_action), value: str(s?.tool_value) } : null;
   };
   /* A briefing's steps, or a task's one action. */
   const runs = (
      Array.isArray(r.steps)
         ? r.steps.map((st) => step(st as Record<string, unknown> | null))
         : [step(r)]
   ).filter((s): s is ScheduleStep => s !== null);
   const say = num(r.say_aloud);
   return {
      id,
      kind,
      status,
      name: str(r.name),
      message: str(r.message),
      fireAt,
      effectiveFireAt: num(r.effective_fire_at) || fireAt,
      durationSec: num(r.duration_sec),
      recurrence: str(r.recurrence),
      recurrenceDays: str(r.recurrence_days)
         .split(",")
         .map((d) => d.trim().toLowerCase())
         .filter(Boolean),
      instructions: str(r.instructions),
      runs,
      deliverTo: str(r.deliver_to),
      sayAloud: say === 1 ? "always" : say === 2 ? "never" : ""
   };
}

export function parseScheduleEvents(list: unknown): ScheduleEvent[] {
   if (!Array.isArray(list)) return [];
   return list.map(parseScheduleEvent).filter((e): e is ScheduleEvent => e !== null);
}
