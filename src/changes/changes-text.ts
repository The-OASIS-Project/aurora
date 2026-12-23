/* A coding run's text as the Changes panel shows it: a unified diff or a file, line by line, and
   the agent's paths, subjects and words with every hidden or direction-changing character shown as
   `<U+XXXX>` (as DAWN's own viewer does, www/js/ui/coding-viewer.js): this is where the user checks
   the work before publishing it, so nothing may read differently from what it is. All of it is the
   agent's text, set as text. */

/* Control and format characters (bidi controls, zero-width ones), line and paragraph separators,
   default-ignorable code points, the spaces that look like a plain one, and a carriage return
   inside a line. A tab and a line break are kept, and an emoji's own presentation selector. */
const HIDDEN = new RegExp(
   "[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\u00A0\\u2000-\\u200A\\u202F\\u205F\\u2800\\u3000\\r]",
   "gu"
);
const PICTO_END = /\p{Extended_Pictographic}$/u;
const VS16 = String.fromCodePoint(0xfe0f); // an emoji's presentation selector (named: it's invisible)
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const BLOCK_ROWS = 200; // rows per block (and a block per hunk): off-screen blocks cost little

const el = (tag: string, cls: string, text?: string): HTMLElement => {
   const e = document.createElement(tag);
   e.className = cls;
   if (text !== undefined) e.textContent = text;
   return e;
};

/* `text` into `parent` as text, each hidden character as a marker; a line break stays a break
   only where the text is meant to have lines (`lines`: a description), and is marked in a path or a
   subject. True when it had any. */
export function appendShown(parent: HTMLElement, text: string, lines = false): boolean {
   let last = 0;
   let found = false;
   for (const m of text.matchAll(HIDDEN)) {
      const ch = m[0];
      const at = m.index;
      if (
         ch === "\t" ||
         (lines && ch === "\n") ||
         (ch === VS16 && PICTO_END.test(text.slice(0, at)))
      )
         continue; // a tab, a description's line break, an emoji's presentation selector
      if (at > last) parent.appendChild(document.createTextNode(text.slice(last, at)));
      const code = ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
      parent.appendChild(el("span", "chg-hidden", `<U+${code}>`));
      last = at + ch.length;
      found = true;
   }
   if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
   return found;
}

/* A path (or a subject) as a left-to-right span with its hidden characters shown. */
export function shown(cls: string, text: string): HTMLElement {
   const e = el("span", cls);
   e.dir = "ltr";
   appendShown(e, text);
   return e;
}

/* A diff (`diff`) or a file's text drawn as rows: line numbers (in data attributes, so a copy takes
   only the code), a sign, the code. A hunk header, added, removed, unchanged and anything outside a
   hunk ("\ No newline...") each have their class. */
export function renderText(
   text: string,
   diff: boolean
): { frag: DocumentFragment; hidden: boolean; lines: number } {
   const frag = document.createDocumentFragment();
   const lines = text.split("\n");
   if (lines.length && lines[lines.length - 1] === "") lines.pop();
   let block: HTMLElement | null = null;
   let o = 0;
   let n = 0;
   let oLeft = 0; // lines of the hunk still to come, old side and new
   let nLeft = 0;
   let hidden = false;
   const put = (cls: string, oNum: number, nNum: number, sign: string, code: string): void => {
      if (!block || block.childElementCount >= BLOCK_ROWS) {
         block = el("div", "chg-block");
         frag.appendChild(block);
      }
      const row = el("div", `chg-row ${cls}`);
      const oc = el("span", "chg-o");
      const nc = el("span", "chg-n");
      if (oNum) oc.dataset.o = String(oNum);
      if (nNum) nc.dataset.n = String(nNum);
      const c = el("span", "chg-code");
      c.dir = "ltr";
      hidden = appendShown(c, code) || hidden;
      row.append(oc, nc, el("span", "chg-sign", sign), c);
      block.appendChild(row);
   };
   const ended = text.endsWith("\n");
   for (const [i, raw] of lines.entries()) {
      /* CRLF isn't hidden; a carriage return with no newline after it is. */
      const crlf = raw.endsWith("\r") && (i < lines.length - 1 || ended);
      const line = crlf ? raw.slice(0, -1) : raw;
      if (!diff) {
         put("chg-ctx", 0, ++n, "", line);
         continue;
      }
      const m = HUNK.exec(line);
      if (m) {
         o = Number(m[1]);
         n = Number(m[3]);
         oLeft = m[2] === undefined ? 1 : Number(m[2]);
         nLeft = m[4] === undefined ? 1 : Number(m[4]);
         block = null; // a hunk starts its own block
         put("chg-at", 0, 0, "", line);
         continue;
      }
      const inHunk = oLeft > 0 || nLeft > 0;
      if (inHunk && line.startsWith("+")) {
         nLeft--;
         put("chg-plus", 0, n++, "+", line.slice(1));
      } else if (inHunk && line.startsWith("-")) {
         oLeft--;
         put("chg-minus", o++, 0, "−", line.slice(1));
      } else if (inHunk && (line.startsWith(" ") || line === "")) {
         oLeft--;
         nLeft--;
         put("chg-ctx", o++, n++, "", line.slice(1));
      } else put("chg-meta", 0, 0, "", line);
   }
   for (const b of frag.querySelectorAll<HTMLElement>(".chg-block"))
      b.style.setProperty("--rows", String(b.childElementCount));
   return { frag, hidden, lines: lines.length };
}
