# Email Outreach — the Interview Method machine

Cold-email pipeline in the outreach dashboard (`:3007`), built around the **Interview Method**: you
don't pitch — you invite founders onto a short interview series ("Behind the Brand"), record the
call, clip it into content they keep, and the call itself builds rapport + surfaces the pain (anchor
question) → books a discovery call → close. Adam's product (content) is also the lead magnet and a
live demo, so this fits his business better than a normal cold pitch.

Sending infra = the warmed Zoho mailboxes (`bjoorn-ventures.com` / `yourbrand.example`). LinkedIn
outreach is left untouched — this is email-only. Recording tool = **Riverside** (separate 4K tracks,
zero guest friction, crops to vertical). Everything AI runs $0 via `claude -p`.

## The funnel (email section of the dashboard)

1. **Source** — Import CSV, or Apify engines: **Google Maps**, **LinkedIn + email finder**, and
   **Meta Ad Library** (finds businesses *actively running ads* = they have budget + value marketing;
   ad count boosts their score). Same ICP as LinkedIn; rotation grids so it never repeats.
2. **Score** — `claude -p` ranks each lead 0–100 on ICP fit + budget signals (5-cat rubric). Tier
   C / off-ICP / competing agencies drop to `disqualified`. Only survivors continue.
3. **Value (Generate)** — writes the personalized **interview invite** + 4-email sequence per lead
   (invite → bump d2 → reframe d5 → close d9), in the prospect's language. Hook is one real,
   specific observation about them — not a pitch.
4. **Send** — plain-text, from the assigned mailbox (one inbox owns each prospect, no cross-inbox
   dupes), within each warm-up cap, paced. Durable server-side runner.
5. **Replies & bounces** — IMAP sync: a reply → **Responded** (stops sequence), hard bounce →
   suppressed.
6. **Responded → relentless nurture** — a positive reply that hasn't booked gets chased every ~3
   days with AI-drafted, human-approved nudges (one-click send) until they book or say no.
7. **Booked (Calendly)** — "Sync Calendly" matches invitee emails → marks prospects `booked`,
   stops the chase.
8. **Call prep** — per booked (or responded) prospect, `claude -p` researches them (their site text)
   and writes tailored **interview questions** (story/journey — the content) + **discovery
   questions** (goals/pain — the sell) + the **anchor question**. Shown in the expanded row.
9. **Recording → clips** — after the Riverside call, paste the recording link on the prospect. The
   clip editing runs through Adam's existing video pipeline (see "Video" below).
10. **Concept page (Call-2 close)** — per booked prospect, "Generate concept" (Calls tab) auto-writes
    a personalized close page (à la Alessandro's Abelify page) from their **Call-1 Fathom transcript**
    + scraped accent + Studio clips: `lib/concept.ts` → route `/api/email/concept/[id]` → scaffolds
    `concept-<slug>` (template at `../concept-page`). Preview on :4320, deploy Netlify, open on Call 2.
    See [[project_concept_page]]. Decision "Option B": the page is the CLOSE asset (after the call, with
    real clips + real pain), not a before-first-call opener (that's a separate dream-client play).

## The human behind a brand (`lib/brand-people.ts`)
23 of the first 29 brands came back with `info@` / `hello@`, and a first touch that lands in a shop
mailbox never reaches anyone who can approve 50k/mån. So brand sourcing (`sourceBrands` and
`sourceFromRegistry`) now finishes with `attachDecisionMakers`: brand → LinkedIn company page
(**accepted only if the page's own website domain matches the domain we already hold** — the Mondo
trap) → its decision-makers with work emails, best contact per company (founder > marketing lead).
The record gets a name, a title, the work email (only if it isn't risky/catch-all — the domains are
still warming) and, the part the day-7 touch needs, **the LinkedIn PROFILE URL**, ready to open and
connect. Bounded by `BRAND_PEOPLE_PER_RUN` (default 12) and only tried on brands still holding a
generic inbox; pass `people: false` to skip it.

## Files
- Schema: `0006_email_pipeline.sql` (prospects/messages/suppression + mailbox SMTP), `0007_email_interview.sql` (call_prep, nurture, booking, recording).
- Sourcing: `email-source.ts` (gmaps / linkedin-email / **meta ads** / domains / apollo-legacy) + `email-targeting.ts` (rotation grids).
- Scoring: `email-scoring.ts`. Copy: `email-copy.ts` (invite + nurture drafts) + `email-sequence.ts` (4-touch, SERIES name). Call prep: `email-callprep.ts`.
- Send/inbox: `email-send.ts`, `email-inbox.ts`. Booking: `email-calendly.ts`. Pipeline: `email-pipeline.ts` (score/generate/send batches).
- Routes: `/api/email/{summary, prospects, prospects/[id], import, source, run, sync, calendly, generate}` + `mailboxes/[id]/verify`.
- UI = 4 step-by-step stages (nav: Leads · Outreach · Calls · Studio · Domains), shared building blocks in `components/email-shared.tsx`:
  - `/email/leads` — Step 1: find leads (import/Apify) + score + explore. `/email` — Step 2 (Outreach): generate invites + send + sync replies + in-flight table (to-send/in-sequence/responded-nurture).
  - `/email/calls` — Step 3: Calendly sync + booked list with call-prep. `/email/studio` — Step 4: recording ingest + processing handoff.
  - `/email/domains` — mailboxes + SMTP config. (`/email/prospects` now redirects to `/email/leads`.)

## Video (Studio) — the one-click handoff
Paste the Riverside/Drive link on a booked prospect → **Process** (`/api/email/process/[id]`,
`lib/email-recording.ts`): downloads the file into `~/Documents/Claude/outreach-recordings/<id>/`,
extracts a mono-16k WAV, runs the **video_kit Silero-VAD silence map** (via `/usr/bin/python3` —
where the deps live; override `VIDEO_KIT_PYTHON`), and marks it `ready_to_edit` with the staging path
+ the silence summary. Status flows downloading → analyzing → ready_to_edit (Studio shows it; big
files run in the background). The **final captioned clip render** (title hooks, captions, b-roll /
stock / AI images) is one command from there — the Studio note gives it verbatim:
`/video-editing "<staged file>" --client interview --accent <hex>` — reusing Adam's existing Remotion
engine. **Interview caption preset** = `video_kit/presets/interview.json` (neutral/clean, Inter, no
custom fonts → zero per-prospect setup, deliberately NOT Adam's brand). The prospect's **brand
accent** is auto-scraped from their website (`lib/email-brand.ts`, theme-color/CSS-var/frequency
heuristic, $0) during call-prep + surfaced as a swatch; scaffold.py's new backward-compatible
`--accent <hex>` flag tints the caption highlight to their color — feels tailored, no brand kit
needed. Font neutral, only the accent varies (auto). Drive *folder* links can't be auto-downloaded → it
flags "drop the file in staging and re-process". For client interviews use the premium caption/b-roll
settings vs the fast one for your own brand.

## Autopilot (launchd)
`/api/email/cron` (token-gated, `lib/email-cron.ts`) runs the whole loop hands-off, and it is the
SAME code path as the "Run today" button — both go through `runEmailDayTracked`, both write the same
`email_day` run row. Per tick: sync replies + bounces, sync bookings, **top the lead pool up** if the
runway is under two days of new-send budget (`registry` / `brands`, alternating — the paid step, so
it only fires when actually low), score → generate a bounded batch, send the due batch within
warm-up caps + kill-switch, and **pre-draft** the next nurture nudge for every replier (you still
click send — drafts only, to protect deliverability).

Both segments ride this one run: brands live in `email_prospects` under `segment = 'brand'`, so the
Brands tab's button and the Email tab's button are the same button. Two runners would double-send,
which is why the cron carries the same "a run is already in flight" guard the UI does.

Install / reinstall: **`./scripts/install-email-cron.sh`**.

> ⚠ **TCC.** launchd agents get no Full Disk Access, so anything the agent execs, reads or writes
> inside `~/Documents` fails with `Operation not permitted`. The original plist pointed straight at
> `scripts/email-cron.sh` in the repo and **every tick from 2026-08-12 to 2026-08-22 died with exit
> 126 before running a single line** — ten silent days. The installer therefore mirrors the script,
> the token and the logs out to `~/Library/Application Support/outreach-cron/` and
> `~/Library/Logs/outreach/`. Edit the copy in the repo, then re-run the installer. Nothing on the
> launchd path may live under `~/Documents`.

Because nothing on screen ever changed when a tick failed, the dashboard now shows the schedule's
own heartbeat: `GET /api/email/day` returns `autopilot.lastCronAt` + `stale`, and `AutopilotBadge`
renders it on both `/email` and `/brands` — amber the moment the newest tick is over 26h old.

Flags: `?score=0` / `?generate=0` / `?source=0` skip a step; `?send=0` is the plumbing dry run
(everything happens, no mail leaves) — that's how a fresh install gets proved without mailing a
prospect to find out. Needs `CRON_TOKEN` in `.env.local`. Auto-sourcing modes:
`EMAIL_AUTOSOURCE_MODES` (`off` disables it).

## Cost
~$5–25/mo: Zoho mailboxes (~$4) + Apify per source run + Riverside (~$24 Pro). LLM = $0. All Apify
steps run only on click. Actor ids overridable: `GMAPS_APIFY_ACTOR`, `LINKEDIN_EMAIL_APIFY_ACTOR`,
`META_ADS_APIFY_ACTOR`, `DOMAIN_EMAIL_APIFY_ACTOR`.

## What I need from you
1. **Run migrations** `0006_email_pipeline.sql` AND `0007_email_interview.sql` on the outreach
   Supabase project (`hnrjtxaprfdcyfgvalxr`). Until then email APIs 500.
2. **Add the 4 mailboxes** in `/email/domains`, warming + app passwords in `.env.local` (env var name
   shown in the gear panel), Test SMTP each.
3. **Booking provider** → `CALCOM_API_KEY` (Cal.com, recommended) and/or `CALENDLY_TOKEN` in
   `.env.local`. **Cal.com is the better fit**: install its native **Riverside app** → every booking
   auto-creates a unique Riverside room + emails the guest the link (no manual link). The dashboard's
   "Sync bookings" (Calls tab) + cron poll whichever provider(s) are set and mark prospects booked.
   Cal.com API: `api.cal.com/v2`, `Authorization: Bearer cal_…`, header `cal-api-version: 2026-05-01`.
   Booking flow: install Riverside app in Cal.com → make an "Interview" event type with Riverside as
   the location → send prospects that Cal.com link → they book → auto Riverside room + dashboard sync.
4. **Series name** — default "Behind the Brand" / "Bakom Varumärket" (override `EMAIL_SERIES_NAME_EN/SV`).
5. **Buy Riverside Pro** (~$24/mo) for the recordings.
6. **Import your Apollo CSV** → Score → Generate → (send once mailboxes warm, ~2–3 wks).
7. Optional decisions later: fully-autonomous nurture send (currently human-approved), the phase-2
   Riverside→pipeline auto-clip handoff, and a cron to auto-sync replies + Calendly + send daily.
