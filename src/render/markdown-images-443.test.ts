// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://dawn.example/"}
import { expect, it } from "vitest";
import { renderMarkdown } from "./markdown.ts";

/* An https page on the default port: an http image is upgraded to https (port 80 or none becomes
   443; another port is kept), so these all reach this server. */

const render = (md: string): HTMLElement => {
   const div = document.createElement("div");
   div.innerHTML = renderMarkdown(md);
   return div;
};

it("refuses this server however the scheme and default port are written", () => {
   expect(window.location.host).toBe("dawn.example");
   for (const src of [
      "http://dawn.example:443/api/auth/logout",
      "http://dawn.example/api/auth/logout",
      "http://dawn.example:80/api/auth/logout",
      "https://dawn.example:443/api/auth/logout"
   ]) {
      const root = render(`![gone](${src})`);
      expect(root.querySelector("img, .md-img-blocked"), src).toBeNull();
      expect(root.textContent, src).toContain("gone");
   }
});

it("another port is another server: it waits for a click", () => {
   const root = render("![x](http://dawn.example:8080/a.png)");
   expect(root.querySelector(".md-img-blocked")).not.toBeNull();
});
