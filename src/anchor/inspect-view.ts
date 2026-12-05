/* The memory core's inspect view: zoom, pan, rotation and focus. In the reactor's design pixels (y
   down, the graph's centre at 0,0); pure numbers, so the camera rules are tested without WebGL. The
   reactor draws from it and the inspect mode feeds it gestures.

   At rest the graph turns slowly by itself. While inspecting (zoomed in, a memory focused, a drag in
   progress, or panned away) it holds still, so nothing drifts under the pointer: `calm` eases to 1
   and the reactor scales its wobble and breathing by 1 - calm. A focused memory glides to the centre
   and stays there through turning and zooming (`lock`) until the view is panned. */

export const ZOOM_MAX = 8;
const FOCUS_ZOOM = 2.6; // a focus zooms in at least this far
const EASE = 8; // per second: zoom and pan toward their targets
const CALM_EASE = 3;
const FOCUS_EASE = 5;
const SPIN_X = 0.06; // radians per second of motion time, at rest
const SPIN_Y = 0.11;
const TURN = 0.008; // radians per design px dragged
const WHEEL = 0.0015; // zoom factor per wheel unit (exponential)

export class InspectView {
   zoom = 1; // current, eased toward tz
   tz = 1;
   panX = 0; // current, eased toward tpx / tpy
   panY = 0;
   tpx = 0;
   tpy = 0;
   rotX = 0;
   rotY = 0;
   focus = -1; // node index, or -1
   lock = false; // the focus is held at the centre
   private held: number[] | null = null; // where the locked focus sat last frame, at 1x and no pan
   focusAmt = 0; // eased 0..1 toward a focus
   calm = 0; // eased 0..1 toward inspecting
   drag = false;

   get inspecting(): boolean {
      return (
         this.tz > 1.02 ||
         this.zoom > 1.02 ||
         this.focus >= 0 ||
         this.drag ||
         Math.abs(this.tpx) + Math.abs(this.tpy) > 1
      );
   }

   /* How much of the instruments (ring, frame, gauge, field, orbits) to draw: gone by about 1.7x. */
   get instA(): number {
      return Math.min(1, Math.max(0, 1 - (this.zoom - 1) * 1.4));
   }

   /* One frame: `dt` seconds, `dmt` seconds of motion time (which standby slows and reduced motion
      stops), so the turning at rest keeps both. Under reduced motion the view snaps. */
   tick(dt: number, dmt: number, reduced: boolean): void {
      const ease = (rate: number): number => (reduced ? 1 : Math.min(1, dt * rate));
      const k = ease(EASE);
      this.zoom += (this.tz - this.zoom) * k;
      this.panX += (this.tpx - this.panX) * k;
      this.panY += (this.tpy - this.panY) * k;
      const inspecting = this.inspecting;
      this.calm += ((inspecting ? 1 : 0) - this.calm) * ease(CALM_EASE);
      this.focusAmt += ((this.focus >= 0 ? 1 : 0) - this.focusAmt) * ease(FOCUS_EASE);
      if (!inspecting) {
         this.rotX += dmt * SPIN_X;
         this.rotY += dmt * SPIN_Y;
      }
   }

   /* The wheel at (ax, ay), design px from the centre. With a focus, it zooms about where the focus
      will sit once the easing settles (`focusAt`: its drawn point now), so the focus stays put;
      otherwise about the cursor. Out to 1x with nothing focused, the view recentres. */
   wheel(ax: number, ay: number, deltaY: number, focusAt?: readonly number[]): void {
      if (this.focus >= 0 && focusAt) {
         ax = this.tpx + (focusAt[0] - this.panX) * (this.tz / this.zoom);
         ay = this.tpy + (focusAt[1] - this.panY) * (this.tz / this.zoom);
      }
      let nz = Math.min(ZOOM_MAX, Math.max(1, this.tz * Math.exp(-deltaY * WHEEL)));
      if (nz <= 1.001 && this.focus < 0) {
         nz = 1;
         this.tpx = 0;
         this.tpy = 0;
      } else {
         this.tpx = (this.tpx - ax) * (nz / this.tz) + ax;
         this.tpy = (this.tpy - ay) * (nz / this.tz) + ay;
      }
      this.tz = nz;
   }

   /* A left drag, in design px: turns the graph (about a locked focus, which lockStep keeps
      centred). */
   turn(dx: number, dy: number): void {
      this.rotY += dx * TURN;
      this.rotX -= dy * TURN;
   }

   /* A middle (or Shift) drag, in design px: moves the view by exactly that, and lets go of the
      focus's centring. */
   pan(dx: number, dy: number): void {
      this.tpx += dx;
      this.tpy += dy;
      this.panX += dx;
      this.panY += dy;
      this.lock = false;
      this.held = null;
   }

   /* Focus node i, drawn now at `at` (design px, pan included): zoom to at least FOCUS_ZOOM and aim
      the pan so it ends at the centre. */
   focusOn(i: number, at: readonly number[]): void {
      const tz = Math.max(this.tz, FOCUS_ZOOM);
      this.focus = i;
      this.lock = true;
      this.held = null;
      this.tpx = -(at[0] - this.panX) * (tz / this.zoom);
      this.tpy = -(at[1] - this.panY) * (tz / this.zoom);
      this.tz = tz;
   }

   /* Each frame while locked, with the focus drawn at `at` before this frame's pan is used: aim
      the pan at it, and move the pan itself by however far turning moved it since the last frame,
      so it stays centred during a drag, not only once the easing catches up. Only the glide in
      (and zooming) eases. */
   lockStep(at: readonly number[]): void {
      if (this.focus < 0 || !this.lock) return;
      const x = (at[0] - this.panX) / this.zoom;
      const y = (at[1] - this.panY) / this.zoom;
      if (this.held) {
         this.panX -= (x - this.held[0]) * this.zoom;
         this.panY -= (y - this.held[1]) * this.zoom;
      }
      this.held = [x, y];
      this.tpx = -x * this.tz;
      this.tpy = -y * this.tz;
   }

   clearFocus(): void {
      this.focus = -1;
      this.lock = false;
      this.held = null;
   }

   /* Back to the whole graph: no focus, 1x, centred. */
   reset(): void {
      this.clearFocus();
      this.tz = 1;
      this.tpx = 0;
      this.tpy = 0;
   }
}

/* The nearest of `count` points to (x, y) within its own reach, or -1. `at(i)` gives a point's drawn
   position (or null to skip it), `reach(i)` how near a click must land. Ties go to the nearer. */
export function nearestPoint(
   count: number,
   at: (i: number) => readonly number[] | null,
   reach: (i: number) => number,
   x: number,
   y: number
): number {
   let best = -1;
   let bestD = Infinity;
   for (let i = 0; i < count; i++) {
      const p = at(i);
      if (!p) continue;
      const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
      const r = reach(i);
      if (d < r * r && d < bestD) {
         bestD = d;
         best = i;
      }
   }
   return best;
}

/* A pointer's client px to the core's design px: from the viewport's centre (where the core is
   drawn), y down like the design (the reactor's root flips Three's y up), `pxPerDesign` CSS px to a
   design px. */
export function clientToDesign(
   clientX: number,
   clientY: number,
   width: number,
   height: number,
   pxPerDesign: number
): [number, number] {
   return [(clientX - width / 2) / pxPerDesign, (clientY - height / 2) / pxPerDesign];
}
