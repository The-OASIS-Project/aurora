/* Put text on the clipboard. Call it from the click itself: the fallback needs the gesture.

   `navigator.clipboard` exists only in a secure context. DAWN without a certificate serves Aurora
   over plain HTTP on the LAN, where it's undefined, so the old copy command stands in there. */
export async function copyText(text: string): Promise<void> {
   if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text);
   const area = document.createElement("textarea");
   area.value = text;
   area.readOnly = true;
   /* Fixed and off-screen: selecting it scrolls nothing. */
   area.style.position = "fixed";
   area.style.top = "0";
   area.style.left = "-9999px";
   const back = document.activeElement; // selecting moves focus; a keyboard user gets it back
   document.body.appendChild(area);
   try {
      area.select();
      if (!document.execCommand("copy")) throw new Error("The copy command was refused");
   } finally {
      area.remove();
      if (back instanceof HTMLElement) back.focus({ preventScroll: true });
   }
}
