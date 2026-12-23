// @vitest-environment jsdom
/* The Changes panel's text: hidden characters shown, a diff drawn row by row. */

import { describe, expect, it } from "vitest";
import { appendShown, renderText } from "./changes-text.ts";

const shownText = (s: string): { text: string; found: boolean } => {
   const d = document.createElement("div");
   const found = appendShown(d, s);
   return { text: d.textContent ?? "", found };
};

describe("hidden characters", () => {
   it("shows bidi controls, zero-width and look-alike spaces, keeps a tab and an emoji's selector", () => {
      expect(shownText("a\u202Eb\u200Bc\u00A0d")).toEqual({
         text: "a<U+202E>b<U+200B>c<U+00A0>d",
         found: true
      });
      expect(shownText("x\ty ❤\uFE0F")).toEqual({ text: "x\ty ❤\uFE0F", found: false });
      expect(shownText("a\rb").text).toBe("a<U+000D>b");
      /* A line break: kept in a description, marked in a path or subject. */
      const d = document.createElement("div");
      expect(appendShown(d, "line one\nline two", true)).toBe(false);
      expect(d.textContent).toBe("line one\nline two");
      expect(shownText("evil\nname.ts")).toEqual({ text: "evil<U+000A>name.ts", found: true });
   });
});

describe("a diff", () => {
   const rows = (text: string, diff = true) => {
      const d = document.createElement("div");
      d.appendChild(renderText(text, diff).frag);
      return [...d.querySelectorAll(".chg-row")].map((r) => ({
         cls: r.className.replace("chg-row ", ""),
         o: (r.querySelector(".chg-o") as HTMLElement).dataset.o ?? "",
         n: (r.querySelector(".chg-n") as HTMLElement).dataset.n ?? "",
         code: r.querySelector(".chg-code")!.textContent
      }));
   };

   it("numbers a hunk's lines on each side", () => {
      expect(
         rows("diff --git a/x b/x\n@@ -10,2 +10,3 @@\n keep\n-old\n+new\n+more\n\\ No newline\n")
      ).toEqual([
         { cls: "chg-meta", o: "", n: "", code: "diff --git a/x b/x" },
         { cls: "chg-at", o: "", n: "", code: "@@ -10,2 +10,3 @@" },
         { cls: "chg-ctx", o: "10", n: "10", code: "keep" },
         { cls: "chg-minus", o: "11", n: "", code: "old" },
         { cls: "chg-plus", o: "", n: "11", code: "new" },
         { cls: "chg-plus", o: "", n: "12", code: "more" },
         { cls: "chg-meta", o: "", n: "", code: "\\ No newline" }
      ]);
   });

   it("numbers a whole file on the new side, and says when it had hidden characters", () => {
      expect(rows("a\r\nb\n", false).map((r) => [r.n, r.code])).toEqual([
         ["1", "a"],
         ["2", "b"]
      ]);
      expect(renderText("x\u2066y\n", false).hidden).toBe(true);
      /* A carriage return with no newline after it is shown, not taken for a line ending. */
      expect(renderText("x\r", false).hidden).toBe(true);
   });
});
