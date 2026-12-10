/* A small pop-over for the Schedule tab: a repeating event's Cancel menu, and a briefing's or a
   task's details. It floats above everything, on the page rather than inside the panel's
   scrolling list, so opening it never moves a row and the list can't clip it. Escape or a press
   outside closes it, and the caller puts the keyboard back (its anchor may have been redrawn). */

export interface Popover {
   el: HTMLElement;
   /* Place it again against this anchor (the list was redrawn: a new element for the same row). */
   follow(anchor: HTMLElement): void;
   close(): void;
}

export function openPopover(opts: {
   anchor: HTMLElement;
   /* "below": under the anchor, right-aligned to it (a menu); "beside": next to `beside` (the
      panel), level with the anchor's row, on whichever side has room (details). */
   place: "below" | "beside";
   beside?: HTMLElement;
   label: string;
   content: HTMLElement;
   onClose: () => void;
}): Popover {
   const el = document.createElement("div");
   el.className = `sched-pop sched-pop-${opts.place}`;
   el.setAttribute("role", "dialog");
   el.setAttribute("aria-label", opts.label);
   el.tabIndex = -1; // focusable itself, for one with nothing in it to press
   el.appendChild(opts.content);
   document.body.appendChild(el);
   let anchor = opts.anchor;

   const position = (): void => {
      const a = anchor.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const gap = 6;
      let left: number;
      let top: number;
      if (opts.place === "below") {
         left = a.right - w;
         top = a.bottom + gap;
      } else {
         const side = (opts.beside ?? anchor).getBoundingClientRect();
         left = side.right + gap + w <= window.innerWidth ? side.right + gap : side.left - gap - w;
         top = a.top;
      }
      el.style.left = `${Math.max(gap, Math.min(left, window.innerWidth - w - gap))}px`;
      el.style.top = `${Math.max(gap, Math.min(top, window.innerHeight - h - gap))}px`;
   };
   position();
   /* Its own size changes too (the instructions box is resized): placed again, kept on screen. */
   const sized = new ResizeObserver(() => position());
   sized.observe(el);

   let closed = false;
   const close = (): void => {
      if (closed) return;
      closed = true;
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", position);
      sized.disconnect();
      el.remove();
      opts.onClose();
   };
   const onDown = (e: MouseEvent): void => {
      const t = e.target as Node;
      if (!el.contains(t) && !anchor.contains(t)) close();
   };
   /* The list under it scrolled: it would float away from its row, so it goes (its own scroll,
      a long details, is fine). */
   const onScroll = (e: Event): void => {
      if (!el.contains(e.target as Node)) close();
   };
   const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation(); // the pop-over, not anything under it
      close();
   };
   document.addEventListener("mousedown", onDown, true);
   document.addEventListener("keydown", onKey, true);
   document.addEventListener("scroll", onScroll, true);
   window.addEventListener("resize", position);
   (el.querySelector<HTMLElement>("textarea, button") ?? el).focus();

   return {
      el,
      follow: (next) => {
         anchor = next;
         position();
      },
      close
   };
}
