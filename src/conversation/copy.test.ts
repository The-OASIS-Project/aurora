// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText } from "../util/clipboard.ts";
import { addCodeCopy, conversationLinksAsWords, copyButton, messageCopyText } from "./copy.ts";

const writeText = vi.fn<(t: string) => Promise<void>>();
const announce = vi.fn<(t: string) => void>();

function withClipboard(): void {
   Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true
   });
}

function withoutClipboard(): void {
   Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
}

afterEach(() => {
   writeText.mockReset();
   announce.mockReset();
   vi.useRealTimers();
   vi.restoreAllMocks();
   document.body.replaceChildren();
});

describe("messageCopyText", () => {
   it("copies a user's words as they are", () => {
      expect(messageCopyText("user", "  a <b> line\n\nanother  ")).toBe("a <b> line\n\nanother");
   });

   it("keeps a reply's own blank lines, which can matter in code", () => {
      const text = "```py\ndef a():\n   pass\n\n\ndef b():\n   pass\n```";
      expect(messageCopyText("assistant", text)).toBe(text);
   });

   it("cuts a visual still arriving only while the reply streams", () => {
      const quoted = 'Use:\n\n```js\nconst tag = "<dawn-visual";\nfind(tag);\n```';
      expect(messageCopyText("assistant", quoted)).toBe(quoted);
      expect(
         messageCopyText("assistant", 'Here:\n\n<dawn-visual title="A" type="svg"><sv', true)
      ).toBe("Here:");
   });

   it("drops a reply's visuals and the blank lines they leave", () => {
      const text =
         'Before\n\n<dawn-visual title="Chart" type="svg"><svg></svg></dawn-visual>\n\nAfter';
      expect(messageCopyText("assistant", text)).toBe("Before\n\nAfter");
   });
});

describe("conversationLinksAsWords", () => {
   it("copies a conversation link as its words, in any case; code is left as written", () => {
      expect(
         conversationLinksAsWords(
            "See [the garden chat](conversation:7), [there](CONVERSATION:7#12) and <conversation:3>.\n" +
               "`[x](conversation:1)`\n\n```\n[y](conversation:2)\n```\n[web](https://e.com)"
         )
      ).toBe(
         "See the garden chat, there and conversation:3.\n" +
            "`[x](conversation:1)`\n\n```\n[y](conversation:2)\n```\n[web](https://e.com)"
      );
   });
   it("is what a reply's Copy gives", () => {
      expect(messageCopyText("assistant", "In [that chat](conversation:7).")).toBe("In that chat.");
   });
});

describe("copyButton", () => {
   it("copies what it's given when clicked, shows it, then goes back", async () => {
      vi.useFakeTimers();
      withClipboard();
      writeText.mockResolvedValue();
      let text = "first";
      const b = copyButton("convo-copy", "Copy message", () => text, announce);
      text = "the text now";
      b.click();
      await vi.waitFor(() => expect(b.classList.contains("is-done")).toBe(true));
      expect(writeText).toHaveBeenCalledWith("the text now");
      expect(b.title).toBe("Copied");
      expect(announce).toHaveBeenCalledWith("Copied");
      expect(b.textContent).toBe("");
      vi.advanceTimersByTime(2000);
      expect(b.classList.contains("is-done")).toBe(false);
      expect(b.title).toBe("Copy message");
   });

   it("says so when the copy fails", async () => {
      withClipboard();
      writeText.mockRejectedValue(new Error("denied"));
      const b = copyButton("convo-copy", "Copy message", () => "words", announce);
      b.click();
      await vi.waitFor(() => expect(b.classList.contains("is-failed")).toBe(true));
      expect(b.title).toBe("Couldn't copy");
      expect(announce).toHaveBeenCalledWith("Couldn't copy");
   });

   it("copies nothing when there's nothing to copy, and says so", () => {
      withClipboard();
      const b = copyButton("convo-copy", "Copy message", () => "", announce);
      b.click();
      expect(writeText).not.toHaveBeenCalled();
      expect(b.classList.contains("is-failed")).toBe(true);
   });
});

describe("addCodeCopy", () => {
   it("gives each code block one button, which copies its code", async () => {
      withClipboard();
      writeText.mockResolvedValue();
      const body = document.createElement("div");
      body.innerHTML = "<p>x</p><pre><code>git tag v1\n</code></pre><pre><code>two</code></pre>";
      addCodeCopy(body, announce);
      addCodeCopy(body, announce);
      const wraps = body.querySelectorAll(".convo-code");
      expect(wraps).toHaveLength(2);
      expect(body.querySelectorAll(".convo-code-copy")).toHaveLength(2);
      wraps[0].querySelector<HTMLButtonElement>(".convo-code-copy")!.click();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("git tag v1"));
   });
});

describe("copyText without the clipboard API (plain HTTP)", () => {
   it("uses the copy command, and leaves nothing behind", async () => {
      withoutClipboard();
      let copied = "";
      document.execCommand = vi.fn(() => {
         copied = document.querySelector("textarea")?.value ?? "";
         return true;
      });
      /* A browser's select() moves focus to the textarea; jsdom's doesn't. */
      vi.spyOn(HTMLTextAreaElement.prototype, "select").mockImplementation(function (
         this: HTMLTextAreaElement
      ) {
         this.focus();
      });
      const button = document.body.appendChild(document.createElement("button"));
      button.focus();
      await copyText("line one\nline two");
      expect(copied).toBe("line one\nline two");
      expect(document.querySelector("textarea")).toBeNull();
      expect(document.activeElement).toBe(button);
   });

   it("fails when the copy command is refused", async () => {
      withoutClipboard();
      document.execCommand = vi.fn(() => false);
      await expect(copyText("x")).rejects.toThrow();
      expect(document.querySelector("textarea")).toBeNull();
   });
});
