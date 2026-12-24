/* The model's reasoning in the conversation: a quiet pill, in the tool pills' style, before the
   step's tools or reply it led to. "Thinking… 3s" while it streams, "Thought for 3.2s" when done
   (one decimal, as DAWN's own page; no time when it rounds to 0.0),
   "Reasoned · 4,096 tokens" when the provider gives only a count (OpenAI, Gemini). Collapsed; a
   click opens the reasoning as sanitised markdown. While an open pill streams, it and the
   conversation stay scrolled to the newest text; a finished pill opens where it is.

   Live, from thinking_start / delta / end and reasoning_summary (this session's own turn only),
   and from the reasoning DAWN saved with a reply (a reload, another tab), with the time DAWN
   measured (`duration_ms`) when the row has it. */

import type { Reasoning } from "../ingest/ingest.ts";
import { renderMarkdown } from "../render/markdown.ts";

interface Thought {
   root: HTMLElement;
   label: HTMLElement;
   detail: HTMLElement | null; // null: a count-only pill (nothing to open)
   text: string;
   tokens?: number;
   seconds?: number;
   started: number; // performance.now() when live; 0 for a saved one
   live: boolean;
}

export interface Thoughts {
   start(): void;
   delta(text: string): void;
   end(): void;
   tokens(n: number): void;
   /* The step finished (its reply ended, or its tools ran): an empty block goes, and a count
      arriving later is no longer this step's. */
   settle(): void;
   saved(r: Reasoning): void;
   /* The transcript was wiped (a load, a new chat): forget the live block. */
   reset(): void;
   destroy(): void;
}

export function createThoughts(deps: {
   /* Put a new pill in the transcript (before an open reply, or a waiting message). */
   place: (el: HTMLElement) => void;
   /* Keep the conversation scrolled to the end. */
   follow: () => void;
}): Thoughts {
   let live: Thought | null = null;
   let lastDone: Thought | null = null; // the block a reasoning_summary count belongs to
   let tick = 0;
   let raf = 0;
   /* An open live pill re-renders all its text: long reasoning (a local model's runs to tens of
      KB) waits about four times as long as its last render took before the next, so it never
      takes over the frame. */
   let nextRender = 0;

   const labelOf = (t: Thought): string => {
      const count = t.tokens ? `${t.tokens.toLocaleString("en-US")} tokens` : "";
      if (t.live) return `Thinking… ${Math.floor((performance.now() - t.started) / 1000)}s`;
      const shown = t.seconds !== undefined ? t.seconds.toFixed(1) : "0.0";
      const head = shown !== "0.0" ? `Thought for ${shown}s` : t.text ? "Thought" : "Reasoned";
      return count ? `${head} · ${count}` : head;
   };

   const render = (t: Thought): void => {
      if (!t.detail || t.detail.hidden) return;
      const began = performance.now();
      t.detail.innerHTML = renderMarkdown(t.text);
      nextRender = began + 4 * (performance.now() - began);
      if (t.live) {
         t.detail.scrollTop = t.detail.scrollHeight; // its own scroll on the newest text
         deps.follow(); // and the conversation's
      }
   };

   /* A count-only pill has nothing to open: its chip is plain text, not a button. */
   const refresh = (t: Thought): void => {
      t.label.textContent = labelOf(t);
      t.root.classList.toggle("live", t.live);
      const chip = t.label.parentElement!;
      const openable = t.live || t.text !== "";
      chip.toggleAttribute("disabled", !openable);
      if (!openable && t.detail) t.detail.hidden = true;
   };

   const make = (text: string, isLive: boolean): Thought => {
      const root = document.createElement("div");
      root.className = "convo-tools convo-thought";
      const pill = document.createElement("div");
      pill.className = "convo-tool";
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "convo-tool-chip";
      const icon = document.createElement("span");
      icon.className = "convo-thought-icon";
      icon.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      chip.append(icon, label);
      const detail = document.createElement("div");
      detail.className = "convo-tool-detail convo-thought-detail";
      detail.hidden = true;
      pill.append(chip, detail);
      root.appendChild(pill);
      const t: Thought = {
         root,
         label,
         detail,
         text,
         started: isLive ? performance.now() : 0,
         live: isLive
      };
      chip.addEventListener("click", () => {
         detail.hidden = !detail.hidden;
         chip.setAttribute("aria-expanded", String(!detail.hidden));
         render(t); // a finished one opens where it is; a live one follows its text
      });
      chip.setAttribute("aria-expanded", "false");
      deps.place(root);
      return t;
   };

   const stopTicking = (): void => {
      window.clearInterval(tick);
      tick = 0;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
   };

   const end = (): void => {
      const t = live;
      if (!t) return;
      live = null;
      stopTicking();
      render(t); // still live: its last words land, and an open one follows them down
      t.live = false;
      t.seconds = (performance.now() - t.started) / 1000;
      refresh(t);
      lastDone = t;
   };

   const remove = (t: Thought): void => {
      t.root.remove();
      if (lastDone === t) lastDone = null;
   };

   const settle = (): void => {
      if (lastDone && !lastDone.text && !lastDone.tokens) remove(lastDone);
      lastDone = null;
   };

   return {
      start(): void {
         end(); // one live block at a time
         settle(); // and the step before it is done with
         live = make("", true);
         refresh(live);
         tick = window.setInterval(() => live && refresh(live), 1000);
         deps.follow();
      },
      delta(text: string): void {
         if (!live) return;
         live.text += text;
         if (live.detail && !live.detail.hidden && !raf) {
            const frame = (): void => {
               if (performance.now() < nextRender) {
                  raf = requestAnimationFrame(frame); // the last render was costly: not yet
                  return;
               }
               raf = 0;
               if (live) render(live);
            };
            raf = requestAnimationFrame(frame);
         }
      },
      end,
      tokens(n: number): void {
         if (!(n > 0)) return;
         const t = lastDone;
         if (t && t.tokens === undefined) {
            t.tokens = n;
            refresh(t);
            lastDone = null;
            return;
         }
         const only = make("", false);
         only.tokens = n;
         refresh(only);
      },
      settle,
      saved(r: Reasoning): void {
         const t = make(r.content ?? "", false);
         t.tokens = r.tokens;
         t.seconds = r.duration;
         refresh(t);
      },
      reset(): void {
         stopTicking();
         live = null;
         lastDone = null;
      },
      destroy(): void {
         stopTicking();
      }
   };
}
