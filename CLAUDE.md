# For the Claude setting this up

You are helping someone adapt a cold outreach system that another person built for his own business and ran on his own Mac. Read `README.md` and `docs/HOW-IT-WORKS.md` before you change anything. This file is the order of work and the things that are easy to get wrong.

## What you are looking at

- A snapshot, not a package. It ran for months on one Mac in one timezone (Bali) for one offer (personal-brand video for male coaches, Swedish and English markets). Those choices are written into code, prompts and comments everywhere.
- Scrubbed. Real people, companies, emails, handles and phone numbers were replaced by a script. Names like "Erik Lindqvist", "Clientco", `person-ab12c@example.com`, `handle-1a2b3`, `site-12ab.example` and `hub.yourbrand.example` are stand-ins. A few comments read oddly because of that. Database record ids in comments point at nothing.
- The tests folder was removed (it held real conversations). `package.json` still has `verify:*` scripts; some will need their fixtures rebuilt.
- Comments are the documentation. Almost every file starts with why it exists, the date, and the mistake that caused it. Read the header of a file before editing it.

## Before anything is sent to anyone

Do these with the user, in this order. Do not start a sender, the operator or any launchd job until all of them are done.

1. **Their offer and who it is for.** The ICP lives in the finder prompts and filters: `scripts/dream100/source.mts` (the qualifying prompts and `EXCLUDED_*` rules), `scripts/dream100/harvest.mts`, the name lists in `scripts/dream100/names.ts` and the `*-find.mts` files, `lib/organic-fit.ts`. The original took only men and only Sweden plus English-speaking countries. Rewrite these for the user. Ask them who said yes to them before and build the ICP from that.
2. **Their words.** Every message that goes out comes from a few files: `lib/outreach-templates.ts` (first message, follow-ups), `lib/answer-templates.ts` (answers to replies, call reminders), `lib/email-sequence.ts`, `lib/followups.ts`, and `docs/message-catalog.json` maps each message to its source. They are the original author's words, half of them Swedish. Replace all of them with the user's own, in the user's voice. `lib/words-gate.ts` blocks phrases the author banned; make that list the user's.
3. **Their name and links.** Search for `yourbrand`, `your-handle`, `you@yourbrand.example`, `Bjoorn`, `Bjöörn`, `Adam` and `/Users/you`. Signatures, booking links (Cal.com), the hub's address and the owner's name are all there. Paths that were absolute on the author's Mac now read `/Users/you/outreach-machine` (this repo), `/Users/you/workspace` (his wider workspace, mostly content tools you can drop) and `/Users/you/notes-vault` (his Obsidian vault). Point them at real places or remove the feature.
4. **Timezone and hours.** Send windows are written as Bali hours with Swedish office hours on top (`scripts/sender/operator.mts`, `scripts/sender/orca-send.mts`). Change them to the user's timezone and their prospects' working hours.
5. **Caps.** Daily caps per channel are in the operator and the sender (`SENDER_CAP_*`, `LI_CONNECT_CAP`, `OPERATOR_BURST`). Start far below them on a new or cold account: a handful a day, and raise slowly.
6. **The risks, said out loud.** Tell the user plainly: automated direct messages break Instagram's, Facebook's and LinkedIn's terms and can cost them the account; cold email has legal rules in their country. Let them choose which channels to switch on. Email only is the safest start.

## Setup order

1. `npm install`. Node 24.
2. Create a Supabase project. Run the migrations in `supabase/migrations/` in filename order (`npm run migrate` uses `scripts/migrate.mjs`; read it first). Note: the migrations carry no row-level-security policies for a public client; the app talks to the database with the service-role key from the server only. Keep it that way or add policies.
3. Copy `.env.example` to `.env.local` and fill it. Secrets: the author kept them in the macOS Keychain and ran commands through `scripts/with-secrets.mjs` (service name `bjoorn-<folder name>`). The simple route is a plain `.env.local` and changing the `dev` / `start:worker` scripts in `package.json` to call `next` directly. `scripts/_env.mjs` reads `.env.local` for every script.
4. `npm run dev`, open `http://127.0.0.1:3007`, log in with `APP_PASSWORD`. Get the board (`/people`) and Today (`/today`) rendering with an empty database before going further.
5. Google: OAuth client for Gmail, Drive and Calendar (`scripts/google-auth.mts`). Cal.com API key. Apify token.
6. One person by hand, end to end, with nothing automatic running: add a person on the board, run the value job for them (`npx tsx scripts/dream100/value.mts --id <uuid>`), read the message it wrote, look at the gift. Fix what is wrong for this user's offer. Repeat until the user would be glad to send it.
7. The browser. Read the header of `scripts/sender/browser.mts`: there are four browser modes (`orca`, `chrome`, `t3`, `machine`) because the author changed his mind three times. Use `machine`: the small hidden Electron browser in `scripts/machine-browser/`, chosen by writing `machine` into `~/Library/Application Support/outreach/browser` or setting `MACHINE_BROWSER=machine`. The pages are driven by a separate command-line engine called `agent-browser` (the author's copy came bundled inside another app); install it yourself and point `MACHINE_BROWSER_ENGINE` at the binary. The user logs in to their accounts in that browser once, by hand.
8. The sender, dry first: `npx tsx scripts/sender/orca-send.mts --market en --channels email --dry`. Then one real send to the user's own address. Then one real person.
9. Only then the operator (`scripts/sender/operator.mts`) and launchd. The plists in `machine/launchd/` are the author's with paths blanked: replace `/Users/you/...` and `/PATH/TO/node/bin`. Install them one at a time, starting with `com.outreach.dashboard` (the hub) and `com.outreach.machinebrowser`. launchd on macOS cannot read `~/Documents`, which is why state, logs and helper scripts live under `~/Library/Application Support/outreach` and `~/Library/Logs/outreach`.
10. The loop skill: copy `machine/skill/outreach-loop/` to `~/.claude/skills/` and rewrite its goal, numbers and rules for the user. It refers to memory files that were the author's own; replace those with the user's rules.

## Things that will bite

- **Importing the sender starts it.** Never import or run `orca-send.mts` or `operator.mts` to "check" them. Verify with `npx tsc --noEmit`.
- **Kill switch.** `touch ~/Library/Application\ Support/outreach/sender.STOP` idles the operator and the sender. `pause-<lane>` rests one lane. Tell the user where this is on day one.
- **Never re-send.** A card that says a message was sent is the truth, even if the browser shows nothing. The code is built around this; keep it.
- **A no is final.** `said_no` people are never written to again. Autoreplies and gatekeepers are not a no; an explicit opt-out is.
- **Claude calls cost usage.** The finders and the sweep call `claude -p` many times. `CLAUDE_MAX_CONCURRENT` and `lib/claude.ts` limit it. A full night of sourcing used a whole subscription window more than once.
- **Port 3007 and the built app.** The background jobs talk to the hub at `127.0.0.1:3007`, served by `next start` from `.next`. Do not rebuild while a send run or video job is going.
- **Selectors rot.** The sender finds the message box and Send button on Gmail, Instagram, Messenger and LinkedIn by what the page looked like in late 2026. Expect to fix these first. `scripts/sender/health.mts` flags a lane that went blind.
- **The health check is specific to the author's bugs.** Keep the idea (every bug found by hand becomes a check), prune the checks that do not apply.

## What you can delete

Not part of the outreach machine, safe to remove once the build is green without them: the content planner (`app/(dash)/content`, `lib/content/`, `app/api/content/`), client onboarding and brand kits (`lib/onboarding/`, `app/q/`, brand-kit jobs), the mentor knowledge-base routes (`app/api/alessandro`, `app/(dash)/kb`), invoices and e-signatures (`lib/ledger.ts` invoice parts, `app/api/esignatures`, `app/api/stripe`), and the older email-only pipeline described in `docs/EMAIL_OUTREACH.md` if the user only wants the Dream 100 flow.
