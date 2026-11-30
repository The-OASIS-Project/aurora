// @vitest-environment jsdom
import { expect, it } from "vitest";
import { renderMarkdown } from "./markdown.ts";

/* A reply that mentions DAWN's citation tag (DAWN removes the real one, which only ends a reply)
   shows the tag as written, instead of losing it as an unknown element. */

const text = (md: string): string => (render(md).textContent ?? "").trim();
const render = (md: string): HTMLElement => {
   const div = document.createElement("div");
   div.innerHTML = renderMarkdown(md);
   return div;
};

it("a mention of the tag shows as written", () => {
   expect(text("Write <cited> then the ids.")).toBe("Write <cited> then the ids.");
   expect(text("It ends with </cited>.")).toBe("It ends with </cited>.");
});

it("an example tag quoted mid-reply shows whole", () => {
   expect(text("A citation looks like <cited>M7</cited> in the reply.")).toBe(
      "A citation looks like <cited>M7</cited> in the reply."
   );
});

it("a tag on its own lines keeps them", () => {
   const out = render("Before.\n\n<cited>\nM7, M9\n</cited>\n\nAfter.");
   expect(out.textContent).toContain("<cited>");
   expect(out.textContent).toContain("M7, M9");
   expect(out.textContent).toContain("</cited>");
   expect(out.querySelectorAll("br").length).toBeGreaterThan(0);
   expect(out.textContent).toContain("After.");
});

it("markup inside a block that starts with the tag stays text", () => {
   const out = render('<cited>\n<img src=x onerror="alert(1)"><b>bold</b>\n</cited>\n\nAfter.');
   expect(out.querySelector("img")).toBeNull();
   expect(out.querySelector("b")).toBeNull();
   expect(out.querySelector("[onerror]")).toBeNull();
   expect(out.textContent).toContain('<img src=x onerror="alert(1)">');
});

it("other HTML and code take the usual path", () => {
   const out = render("Some <b>bold</b>, and `<cited>` in code.");
   expect(out.querySelector("b")?.textContent).toBe("bold");
   expect(out.querySelector("code")?.textContent).toBe("<cited>");
   expect(text("The model ends with <end_of_turn> when done.")).toBe(
      "The model ends with <end_of_turn> when done."
   );
});
