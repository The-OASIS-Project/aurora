/* Copying from the conversation: a whole message, or one code block in a reply (as DAWN's WebUI
   does). Icon-only buttons; the label is in aria-label and title, so a bubble's text stays its
   words. The result is said through `announce` (the conversation's status line) as well as shown. */

import { copyText } from "../util/clipboard.ts";
import { splitVisualSegments } from "./visual.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const FEEDBACK_MS = 2000;

const ICONS = {
   copy: ["M9 9h11v11H9z", "M5 15H4V4h11v1"],
   done: ["M5 12.5l4.5 4.5L19 7.5"]
};

function icon(name: keyof typeof ICONS): SVGSVGElement {
   const svg = document.createElementNS(SVG_NS, "svg");
   svg.setAttribute("viewBox", "0 0 24 24");
   svg.setAttribute("aria-hidden", "true");
   svg.setAttribute("fill", "none");
   svg.setAttribute("stroke", "currentColor");
   svg.setAttribute("stroke-width", "1.7");
   svg.setAttribute("stroke-linecap", "round");
   svg.setAttribute("stroke-linejoin", "round");
   for (const d of ICONS[name]) {
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
   }
   return svg;
}

/* A reply's `conversation:` links as their words (DAWN lists them under the reply; a copy carries
   no link to them): an inline link in any case of the scheme, and an autolink as its text. Code
   spans and fenced blocks are left as written. */
export function conversationLinksAsWords(text: string): string {
   return text
      .split(/(^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)[ \t]*$|`[^`\n]*`)/m)
      .map((part, i) =>
         i % 2
            ? part
            : part
                 .replace(
                    /\[((?:\\.|[^\]\\])*)\]\(\s*<?conversation:[^)\s>]*>?(?:\s+"[^"]*")?\s*\)/gi,
                    "$1"
                 )
                 .replace(/<(conversation:[^>\s]*)>/gi, "$1")
      )
      .join("");
}

/* What a message copies: the user's words as they are; a reply's markdown without its generated
   visuals (their code is no use pasted; each visual has its own download), and, while it streams,
   without one still arriving (a finished reply's code may quote the tag). Only the edges where a visual was are tidied: the text keeps its own blank lines, which
   can matter in code. */
export function messageCopyText(
   role: "user" | "assistant",
   text: string,
   streaming = false
): string {
   if (role === "user") return text.trim();
   return splitVisualSegments(conversationLinksAsWords(text))
      .flatMap((seg) =>
         seg.kind === "text"
            ? [
                 (streaming
                    ? seg.content.replace(/<dawn-visual[\s\S]*$/, "")
                    : seg.content
                 ).replace(/^\n+|\s+$/g, "")
              ]
            : []
      )
      .filter(Boolean)
      .join("\n\n");
}

/* A copy button: a click copies what getText() gives then, shows it worked (or didn't) for 2 s. */
export function copyButton(
   cls: string,
   label: string,
   getText: () => string,
   announce: (text: string) => void
): HTMLButtonElement {
   const b = document.createElement("button");
   b.type = "button";
   b.className = cls;
   b.setAttribute("aria-label", label);
   b.title = label;
   b.appendChild(icon("copy"));
   let timer = 0;
   const show = (state: "done" | "failed" | null): void => {
      window.clearTimeout(timer);
      b.classList.toggle("is-done", state === "done");
      b.classList.toggle("is-failed", state === "failed");
      b.title = state === "done" ? "Copied" : state === "failed" ? "Couldn't copy" : label;
      if (state) announce(b.title);
      b.replaceChildren(icon(state === "done" ? "done" : "copy"));
      if (state) timer = window.setTimeout(() => show(null), FEEDBACK_MS);
   };
   b.addEventListener("click", () => {
      const text = getText();
      if (!text) {
         show("failed"); // a reply that's only a visual: nothing to copy (the visual has a download)
         return;
      }
      copyText(text).then(
         () => show("done"),
         () => show("failed")
      );
   });
   return b;
}

/* Give each code block in a drawn reply its own copy button, in a wrapper so the button stays
   put when the block scrolls sideways. Safe to call again on the same body. */
export function addCodeCopy(container: HTMLElement, announce: (text: string) => void): void {
   for (const pre of container.querySelectorAll("pre")) {
      if (pre.parentElement?.classList.contains("convo-code")) continue;
      const wrap = document.createElement("div");
      wrap.className = "convo-code";
      pre.replaceWith(wrap);
      wrap.append(
         pre,
         copyButton(
            "convo-code-copy",
            "Copy code",
            () => (pre.querySelector("code") ?? pre).textContent.replace(/\n$/, ""),
            announce
         )
      );
   }
}
