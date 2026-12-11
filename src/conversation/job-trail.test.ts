// @vitest-environment jsdom
/* A followed job's trail: DAWN's own wording for each step, everything set as text. */

import { describe, expect, it } from "vitest";
import { trailElement, trailLine } from "./job-trail.ts";

const ev = (kind: string, payload: Record<string, unknown> | null, live = false) => ({
   seq: 1,
   kind,
   payload,
   createdAt: 0,
   live
});

describe("job trail", () => {
   it("words a coding run's steps, questions and answers as DAWN's page does", () => {
      expect(trailLine("agent_step", { gw: "tool", tool: "Edit", brief: "a.ts" })?.text).toBe(
         "Edit a.ts"
      );
      expect(trailLine("agent_request", { gw: "request", line: "reach pypi.org" })?.text).toBe(
         "Asked to reach pypi.org"
      );
      expect(trailLine("agent_request", { gw: "reply", decision: "deny" })?.text).toBe("Denied");
      expect(trailLine("agent_request", { gw: "input_required" })?.tone).toBe("mark");
      expect(trailLine("complete", { disposition: "failed", error: "boom" })?.text).toBe(
         "Background job failed: boom"
      );
      /* Tool calls are the conversation's pills, not trail lines. */
      expect(trailLine("tool_call", { tool: "search" })).toBeNull();
   });

   it("shows a pull request link only in GitHub's form", () => {
      expect(
         trailLine("agent_request", { gw: "published", pr_url: "https://github.com/o/r/pull/7" })
            ?.text
      ).toBe("Published: https://github.com/o/r/pull/7");
      expect(
         trailLine("agent_request", { gw: "published", pr_url: "javascript:alert(1)" })?.text
      ).toBe("Published");
   });

   it("sets everything as text, and announces only milestones", () => {
      const step = trailElement(ev("agent_step", { gw: "progress", text: "<img src=x>" }, true))!;
      expect(step.textContent).toBe("<img src=x>");
      expect(step.querySelector("img")).toBeNull();
      expect(step.getAttribute("role")).toBeNull();
      const end = trailElement(
         ev("agent_end", { gw: "completed", summary: "<b>done</b>", to_check: "a.ts\tnew" }, true)
      )!;
      expect(end.querySelector("b")).toBeNull();
      expect(end.textContent).toContain("Files to check before publishing: a.ts (new)");
      expect(end.getAttribute("role")).toBe("status");
      const expired = trailElement(ev("agent_step", null))!;
      expect(expired.textContent).toContain("expired");
      expect(expired.classList.contains("convo-trail")).toBe(true);
      expect(expired.dataset.seq).toBe("1");
      expect(trailElement(ev("status", null))).toBeNull();
   });
});
