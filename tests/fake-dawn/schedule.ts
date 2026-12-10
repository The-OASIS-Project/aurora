/* The fake DAWN's scheduler: the user's events and `scheduler_action` (WEBSOCKET_PROTOCOL.md,
   scheduler_action; webui_scheduler.c). Only `list` replies; a change is announced with
   `scheduler_events_changed` to every connection, the sender included; a refusal is an `error`.
   Times are set from when the store is made, so a timer is always running. */

interface FakeEvent {
   id: number;
   event_type: "timer" | "alarm" | "reminder" | "task" | "briefing";
   status: "pending" | "ringing" | "snoozed" | "missed";
   name: string;
   fire_at: number;
   effective_fire_at: number;
   duration_sec: number;
   recurrence: string;
   recurrence_days: string;
   instructions: string;
   steps: Array<{ tool_name: string; tool_action: string; tool_value: string }>;
}

export const CHANGED = { type: "scheduler_events_changed", payload: {} };

const error = (code: string, message: string): object => ({
   type: "error",
   payload: { code, message, severity: "error", recoverable: true }
});

export class ScheduleStore {
   private events: FakeEvent[] = [];
   private nextId = 100;

   /* An empty schedule, or the one the schedule's smoke test reads (its times from now). */
   constructor(seeded: boolean) {
      if (!seeded) return;
      const now = Math.floor(Date.now() / 1000);
      const ev = (o: Partial<FakeEvent> & Pick<FakeEvent, "event_type" | "name">): FakeEvent => ({
         id: this.nextId++,
         status: "pending",
         fire_at: now + 3600,
         effective_fire_at: 0,
         duration_sec: 0,
         recurrence: "once",
         recurrence_days: "",
         instructions: "",
         steps: [],
         ...o
      });
      this.events = [
         ev({
            event_type: "alarm",
            name: "Take medication",
            status: "missed",
            fire_at: now - 7200
         }),
         ev({ event_type: "timer", name: "Pasta", fire_at: now + 252, duration_sec: 600 }),
         ev({ event_type: "reminder", name: "Call the vet", fire_at: now + 1800 }),
         ev({ event_type: "alarm", name: "Wake up", fire_at: now + 86400, recurrence: "weekdays" }),
         ev({
            event_type: "briefing",
            name: "Morning briefing",
            fire_at: now + 90000,
            recurrence: "daily",
            instructions: "Keep it short.",
            steps: [
               { tool_name: "weather", tool_action: "forecast", tool_value: "Atlanta" },
               { tool_name: "calendar", tool_action: "today", tool_value: "" },
               { tool_name: "email", tool_action: "unread", tool_value: "" }
            ]
         })
      ].map((e) => ({ ...e, effective_fire_at: e.fire_at }));
   }

   /* One scheduler_action: the reply to the sender, and whether every tab hears of a change. */
   handle(payload: Record<string, unknown>): { reply: object[]; changed: boolean } {
      const action = payload.action;
      if (action === "list")
         return {
            reply: [
               {
                  type: "scheduler_events_response",
                  payload: { success: true, events: this.events.map((e) => ({ ...e })) }
               }
            ],
            changed: false
         };
      const id = Number(payload.event_id);
      const at = this.events.findIndex((e) => e.id === id);
      const e = this.events[at];
      if (!e) return { reply: [error("NOT_FOUND", "Event not found")], changed: false };
      switch (action) {
         case "cancel":
         case "cancel_occurrence": {
            if (e.status !== "pending" && e.status !== "snoozed")
               return {
                  reply: [error("ALREADY_RESOLVED", "Event already fired or cancelled")],
                  changed: false
               };
            this.events.splice(at, 1);
            /* Skipping one of a repeating event schedules the next, as a new row (scheduler.c). */
            if (action === "cancel_occurrence" && e.recurrence !== "once") {
               const next = e.fire_at + (e.recurrence === "weekly" ? 7 : 1) * 86400;
               this.events.push({
                  ...e,
                  id: this.nextId++,
                  fire_at: next,
                  effective_fire_at: next
               });
            }
            return { reply: [], changed: true };
         }
         case "clear_missed":
            if (e.status !== "missed")
               return {
                  reply: [error("ALREADY_RESOLVED", "Event was not in 'missed' state")],
                  changed: false
               };
            this.events.splice(at, 1);
            return { reply: [], changed: true };
         case "update":
            if (e.event_type !== "briefing")
               return {
                  reply: [
                     error(
                        "INVALID_PARAM",
                        `Instructions can only be set on a briefing (this is a ${e.event_type})`
                     )
                  ],
                  changed: false
               };
            e.instructions = typeof payload.instructions === "string" ? payload.instructions : "";
            return { reply: [], changed: true };
         case "dismiss":
         case "snooze":
            if (e.status !== "ringing")
               return { reply: [error("NOT_FOUND", "No ringing event to snooze")], changed: false };
            this.events.splice(at, 1);
            return { reply: [], changed: true };
         default:
            return { reply: [error("INVALID_PARAM", "Unknown scheduler action")], changed: false };
      }
   }
}
