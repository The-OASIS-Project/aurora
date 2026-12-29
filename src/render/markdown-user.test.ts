// @vitest-environment jsdom
import { expect, it } from "vitest";
import { renderMarkdown } from "./markdown.ts";

/* What the user typed renders as markdown, as in DAWN's WebUI, and HTML in it shows as typed. */

it("formats the user's markdown", () => {
   const html = renderMarkdown("**bold** and `code`\n\n- one\n- two", { user: true });
   expect(html).toContain("<strong>bold</strong>");
   expect(html).toContain("<code>code</code>");
   expect(html).toContain("<li>one</li>");
});

it("shows HTML the user typed as text, inline and as a block", () => {
   const inline = document.createElement("div");
   inline.innerHTML = renderMarkdown("a <b>tag</b> here", { user: true });
   expect(inline.textContent).toBe("a <b>tag</b> here\n");
   expect(inline.querySelector("b")).toBeNull();
   const block = document.createElement("div");
   block.innerHTML = renderMarkdown('<img src=x onerror="alert(1)">', { user: true });
   expect(block.querySelector("img")).toBeNull();
   expect(block.textContent).toContain("<img src=x");
});

it("a reply's HTML still takes the usual path", () => {
   expect(renderMarkdown("a <b>tag</b> here")).toContain("<b>tag</b>");
});

it("shows an image in a user's message as written, so nothing loads without a click", () => {
   const div = document.createElement("div");
   div.innerHTML = renderMarkdown("look ![x](/api/auth/logout) here", { user: true });
   expect(div.querySelector("img")).toBeNull();
   expect(div.textContent).toContain("![x](/api/auth/logout)");
   expect(renderMarkdown("![x](/api/images/img_Ab12Cd34Ef56)")).toContain("<img"); // a reply's stored image loads
});
