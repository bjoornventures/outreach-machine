// The booking links, in one place.
//
// These were literals buried inside two copy generators — lib/loom-followup.ts (the post-Loom
// sequence) and lib/concept.ts (the concept page) — which meant the one URL the entire funnel
// converges on existed nowhere in the interface. The whole point of a reply is to get a call in
// the diary, and the link that does that was not on any card, in any queue, on any screen. Adam
// had to go and find it in his own copy.
//
// Both are safe in a client component: plain string constants, no server imports. The env
// overrides are read at build time by Next, which is why they are NEXT_PUBLIC_ prefixed with the
// server-side names kept as a fallback so an existing .env keeps working.

/** Call 1 — the intro / discovery call. This is the link that goes to a warm reply.
 *
 * ⚠ CHANGED 2026-09-07. It was `/introduktion`, which by then returned **404** — the event type had
 * been renamed in cal.com and nothing here followed it, so every Loom follow-up, value page and
 * concept page in the funnel was sending warm replies to a dead page. Check this link resolves
 * before trusting any booking number.
 *
 * The slot is 20 minutes again, with three start times an hour (5 Nov 2026; it was 25 from 2026-09-08). The slug never changed, so
 * every link already sent still resolves: renaming it 404s them. */
export const BOOKING_URL =
  process.env.NEXT_PUBLIC_CALCOM_BOOKING_URL ||
  process.env.CALCOM_BOOKING_URL ||
  "https://cal.com/your-handle/20-min-intro";

/** The slot booked from a concept page — the Call-2 walkthrough, not a cold reply.
 *
 * ⚠ CHANGED 2026-09-08, same failure as BOOKING_URL above. This pointed at `/intervju`, which has
 * never existed on the account: cal.com serves exactly three event types — `20-min-intro`,
 * `koncept` ("Walkthrough concept") and `zoom-samtal` — so every concept page built since this
 * constant was introduced carried a booking button to a 404. It was flagged on 7 Sept and left
 * unfixed for a day. `koncept` is what `/intervju` was reaching for.
 *
 * Verify with `curl -o /dev/null -w '%{http_code}' -L <url>` before trusting any booking number;
 * cal.com renames are silent and nothing here follows them. */
export const INTERVIEW_URL =
  process.env.NEXT_PUBLIC_CALCOM_INTERVIEW_URL ||
  process.env.CALCOM_INTERVIEW_URL ||
  "https://cal.com/your-handle/koncept";
