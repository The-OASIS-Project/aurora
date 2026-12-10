import { expect, it } from "vitest";
import { parseScheduleEvents } from "./schedule-wire.ts";

it("reads DAWN's events, and drops what it can't use", () => {
   const out = parseScheduleEvents([
      {
         id: 42,
         event_type: "briefing",
         status: "pending",
         name: "Morning briefing",
         fire_at: 100,
         effective_fire_at: 160,
         recurrence: "custom",
         recurrence_days: "Mon, wed",
         instructions: "Keep it short.",
         say_aloud: 2,
         deliver_to: "telegram",
         steps: [
            { tool_name: "weather", tool_action: "forecast", tool_value: "home" },
            { tool_name: "" },
            null
         ]
      },
      { id: 0, event_type: "alarm", status: "pending" },
      { id: 3, event_type: "meeting", status: "pending" },
      { id: 4, event_type: "alarm", status: "fired" },
      "garbage"
   ]);
   expect(out).toHaveLength(1);
   expect(out[0]).toMatchObject({
      id: 42,
      kind: "briefing",
      effectiveFireAt: 160,
      recurrenceDays: ["mon", "wed"],
      runs: [{ tool: "weather", action: "forecast", value: "home" }],
      sayAloud: "never",
      deliverTo: "telegram"
   });
   expect(parseScheduleEvents({})).toEqual([]);
   /* A task runs one action, from its own fields. */
   const [task] = parseScheduleEvents([
      {
         id: 5,
         event_type: "task",
         status: "pending",
         tool_name: "lights",
         tool_action: "off",
         tool_value: "porch"
      }
   ]);
   expect(task.runs).toEqual([{ tool: "lights", action: "off", value: "porch" }]);
});
