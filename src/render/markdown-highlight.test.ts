// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { PALETTE, SYNTAX_SCHEMES, applySyntax, isSyntaxScheme } from "../design/tokens.ts";
import { renderMarkdown } from "./markdown.ts";

const render = (md: string, highlight = true): HTMLElement => {
   const div = document.createElement("div");
   div.innerHTML = renderMarkdown(md, { highlight });
   return div;
};

const PY = '```python\n@dec\ndef f(x):\n   return "a" + 1  # note\n```';

describe("code colouring", () => {
   it("colours a fenced block that names a language, and keeps its text", () => {
      const out = render(PY);
      const code = out.querySelector("pre code")!;
      expect(code.querySelector(".hljs-keyword")?.textContent).toBe("def");
      expect(code.querySelector(".hljs-string")?.textContent).toBe('"a"');
      expect(code.querySelector(".hljs-comment")?.textContent).toBe("# note");
      /* The same text as the plain block, so copying it gives the same code. */
      expect(code.textContent).toBe(render(PY, false).querySelector("pre code")!.textContent);
   });

   it("keeps only the hljs-* part of a class (function_ and the like are dropped)", () => {
      const title = render(PY).querySelector(".hljs-title")!;
      expect(title.getAttribute("class")).toBe("hljs-title");
   });

   it("reads the language from the fence's first word, and knows the aliases", () => {
      expect(render("```py title=x\npass\n```").querySelector(".hljs-keyword")).not.toBeNull();
      expect(render('```sh\necho "x"\n```').querySelector(".hljs-built_in")).not.toBeNull();
   });

   it("leaves an unlabelled or unknown block, and the streaming render, plain", () => {
      expect(render("```\ndef f(): pass\n```").querySelector("span")).toBeNull();
      expect(render("```klingon\ndef f(): pass\n```").querySelector("span")).toBeNull();
      expect(render(PY, false).querySelector("span")).toBeNull();
   });

   it("keeps markup inside code as text", () => {
      const out = render('```html\n</code></pre><img src=x onerror="alert(1)"><b>x</b>\n```');
      expect(out.querySelector("img, b")).toBeNull();
      expect(out.querySelector("pre code")!.textContent).toContain(
         '<img src=x onerror="alert(1)">'
      );
   });

   it("lets a reply's own span keep only hljs-* classes, nothing of the app's", () => {
      const out = render(
         '<span class="hljs-keyword dialog-overlay">a</span> <span class="convo-stopped">b</span> <div class="hljs-keyword">c</div>'
      );
      const spans = out.querySelectorAll("span");
      expect(spans[0].getAttribute("class")).toBe("hljs-keyword");
      expect(spans[1].hasAttribute("class")).toBe(false);
      expect(out.querySelector("div[class]")).toBeNull();
   });
});

/* WCAG contrast. Light text against the lightest code background (groundRaise) is the worst case. */
function contrast(hex: string, bg = PALETTE.groundRaise): number {
   const lum = (h: string): number => {
      const [r, g, b] = [1, 3, 5].map((i) => {
         const v = parseInt(h.slice(i, i + 2), 16) / 255;
         return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
   };
   const [a, b] = [lum(hex), lum(bg)].sort((x, y) => y - x);
   return (a + 0.05) / (b + 0.05);
}

describe("code colour schemes", () => {
   it("every colour reads on the code background", () => {
      for (const [id, s] of Object.entries(SYNTAX_SCHEMES))
         for (const hex of Object.values(s.colors))
            expect(contrast(hex), `${id} ${hex}`).toBeGreaterThanOrEqual(4.5);
   });

   it("applies a scheme's colours and the bold keywords", () => {
      applySyntax("colourblind", true);
      const root = document.documentElement;
      expect(root.style.getPropertyValue("--syn-string")).toBe(
         SYNTAX_SCHEMES.colourblind.colors.string
      );
      expect(root.classList.contains("syntax-bold")).toBe(true);
      applySyntax("aurora", false);
      expect(root.style.getPropertyValue("--syn-string")).toBe(SYNTAX_SCHEMES.aurora.colors.string);
      expect(root.classList.contains("syntax-bold")).toBe(false);
   });

   it("knows its schemes, and nothing else", () => {
      expect(isSyntaxScheme("colourblind")).toBe(true);
      for (const v of ["toString", "constructor", "", 1, null])
         expect(isSyntaxScheme(v)).toBe(false);
   });
});
