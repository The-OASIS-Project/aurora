/* The warning before this login ends. DAWN ends a login about a week after its last real use, and
   never more than 30 days after sign-in. It names the end (`expires_at`, epoch seconds) on the
   session frame, on a pong, and in a login_expiry frame when use moves it. Ten minutes before, a
   card says when. Use moves the end on (at most once a day), so in practice this shows only at
   the 30-day cap or on a screen left alone for days; when the end moves, the card goes. */

import type { IngestSinks } from "./ingest.ts";
import { safeTimeZone } from "../util/tz.ts";

const WARN_BEFORE_MS = 10 * 60 * 1000;
/* The clock is checked once a minute rather than with one long timer: a timer doesn't run while
   the computer sleeps, so it would fire late after a sleep (maybe past the end), and nothing else
   reliably says the computer woke (a busy link pongs only hourly). */
const CHECK_EVERY_MS = 60 * 1000;
const NOTICE_ID = "login-expiry";

export interface LoginExpiryCore {
   sinks: () => Pick<IngestSinks, "notifications">;
   /* The user's zone, so the time shown is the one DAWN speaks ("" = the browser's). */
   timeZone: () => string;
}

export class LoginExpiry {
   private endsAt = 0; // epoch ms, 0 = unknown
   private timer = 0;
   private shown = false;

   constructor(private readonly core: LoginExpiryCore) {}

   /* The login's end from a DAWN frame. Absent, 0 or not a number (an older DAWN) is ignored. */
   note(expiresAt: unknown): void {
      if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt) || expiresAt <= 0) return;
      const ms = expiresAt * 1000;
      if (ms === this.endsAt) return;
      this.endsAt = ms;
      /* Used since the warning: the end it named no longer holds. */
      if (this.shown) this.core.sinks().notifications.remove(NOTICE_ID);
      this.shown = false;
      if (!this.timer) this.timer = window.setInterval(() => this.check(), CHECK_EVERY_MS);
      this.check();
   }

   dispose(): void {
      window.clearInterval(this.timer);
      this.timer = 0;
   }

   private check(): void {
      const left = this.endsAt - Date.now();
      if (left > WARN_BEFORE_MS) return;
      this.dispose(); // shown, or already past: nothing more until a new end
      if (left <= 0) return;
      const at = new Date(this.endsAt).toLocaleTimeString([], {
         hour: "numeric",
         minute: "2-digit",
         timeZone: safeTimeZone(this.core.timeZone())
      });
      this.shown = true;
      this.core.sinks().notifications.notify({
         id: NOTICE_ID,
         kind: "login",
         summary: `Your login ends at ${at}`,
         detail: "You'll be asked to sign in again then.",
         tone: "attention",
         persist: true
      });
   }
}
