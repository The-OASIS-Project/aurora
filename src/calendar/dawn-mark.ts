/* DAWN's mark (its favicon): a circle with an inverted triangle inscribed. Marks DAWN's own
   items (alarms, reminders, tasks, briefings) beside calendar events, which carry their
   calendar's colour dot. Drawn in currentColor. */

const SVG_NS = "http://www.w3.org/2000/svg";

export function dawnMark(className: string): SVGSVGElement {
   const svg = document.createElementNS(SVG_NS, "svg");
   svg.setAttribute("viewBox", "0 0 64 64");
   svg.setAttribute("aria-hidden", "true");
   svg.setAttribute("class", className);
   const circle = document.createElementNS(SVG_NS, "circle");
   circle.setAttribute("cx", "32");
   circle.setAttribute("cy", "32");
   circle.setAttribute("r", "27");
   const tri = document.createElementNS(SVG_NS, "polygon");
   tri.setAttribute("points", "32,59 8.6,18.5 55.4,18.5"); // inscribed in the circle
   for (const el of [circle, tri]) {
      el.setAttribute("fill", "none");
      el.setAttribute("stroke", "currentColor");
      el.setAttribute("stroke-width", "5");
      el.setAttribute("stroke-linejoin", "round");
      svg.appendChild(el);
   }
   return svg;
}
