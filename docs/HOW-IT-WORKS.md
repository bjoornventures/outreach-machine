# How the machine works

One Mac, one database, one small web app (the hub), a handful of background jobs, and Claude doing the reading and writing. This page follows one person through it, start to finish, with the file for each step.

## The idea

Cold messages get ignored. A message that opens with something made for that one person gets answered. So every first message leads with a gift: a short edited clip cut from a video they are already in, or a carousel built from their own photos and words. The message offers a free breakdown of their content. If they say yes, the owner records a Loom for them, the machine sends it on a page of its own, and the follow-ups lead to a booked call.

The owner does two things: records Looms and takes calls. Everything else is the machine's.

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| Hub | `app/`, `lib/`, port 3007 | The database's face: the board of people, Today, conversations, Looms, settings. Also serves the public gift and breakdown pages |
| Database | Supabase, `supabase/migrations/` | Every person (`contacts`), company (`accounts`), message, touch, job (`work_orders`) and event |
| Finders | `scripts/dream100/` | Find people who fit, and their contact details |
| Worker jobs | `lib/worker/` | The things Claude makes: research, the clip, the carousel, the words, the answers |
| Operator | `scripts/sender/operator.mts` | The loop that runs the day, one lane at a time |
| Sender | `scripts/sender/orca-send.mts` | Opens the right page in the browser, types the words, presses send, checks it went |
| Browser | `scripts/sender/browser.mts`, `scripts/machine-browser/` | A hidden browser holding the owner's logins |
| Guards | `scripts/sender/health.mts`, `sweep.mts`, `audit.mts`, `thread-gate.mts` | Catch what went wrong before the owner does |
| Loop | `machine/skill/outreach-loop/` | A Claude Code skill, run twice a day: read the numbers, run tests, change approach |
| State on disk | `~/Library/Application Support/outreach/` | Switches, daily counts, health and sweep results, the test board |
| Logs | `~/Library/Logs/outreach/` | One log per job; `sender.jsonl` is every send |

## One person, start to finish

### 1. Found

`scripts/dream100/source.mts` asks Claude (through the `claude -p` command, with web search) for candidates, one source "lane" at a time: podcast guests, YouTube channels, course sellers, communities and so on. Every candidate is then checked in code, not trusted: required evidence for each claim, not an agency, a follower ceiling, and the video link must really exist. Then it is de-duplicated against everyone already known and against the reject list.

`scripts/dream100/harvest.mts` works the other way round: it starts from videos (every episode of filmed podcasts, talks, the channels of people who already said yes), pulls the guest's name out of the title, and hands those to the sourcer to check. Every name arrives with footage of them talking, which is what the gift needs.

The other finders (`ig-find`, `li-find`, `yt-find`, `ig-similar`, `li-similar`, `fb-groups`, `hitta-find`, `universe-sv`) are sources that were tested one after another. Most were killed. They are kept because the next market may need them.

`scripts/dream100/find_contacts.mts` then finds how to reach each person: email, Instagram, Facebook, LinkedIn.

A person who passes lands on the board (`/people`) as a card.

### 2. The gift is made

`lib/worker/value-jobs.ts` (run by the hub's worker, or by hand with `scripts/dream100/value.mts`) takes a card and:

- finds the best moment in their footage, cuts it, captions it and checks the result (the clip engine; `lib/worker/video-audit.ts` has Gemini watch the result)
- if there is no footage, `lib/worker/carousel-jobs.ts` and `scripts/carousel/` build a carousel from their own public photos and captions
- writes the first message in the owner's words around that gift (`lib/outreach-templates.ts`)
- publishes a small public page for them (`app/v/[slug]`, `app/c/[slug]`)

A clip that fails a check is held with a note on the card instead of going out. A held clip gets one fix, then the person gets the next best gift.

### 3. Approved

The operator's `approve` lane lets clean first messages go live without a tap. Anything with a warning waits on the Today page for the owner.

### 4. Sent

The operator (`scripts/sender/operator.mts`, kept alive by launchd) looks at the clock and the caps every few minutes and runs the next lane that is due: email, Instagram, Facebook, LinkedIn messages, LinkedIn connects. One lane at a time, one tab at a time, at a human pace with random gaps.

Each send lane calls the sender (`scripts/sender/orca-send.mts`). It asks the hub what is due (`/api/send`), opens the person's thread in the hidden browser, checks it is the right person (`thread-gate.mts`, `row-match.mts`), types the words with real keystrokes, reads the box back, presses send, checks the message is in the thread, and tells the hub it was sent. If any check fails it stops and logs why.

Follow-ups are touches on the same card with dates. The sender picks them up the same way. The words for each step are in `lib/outreach-templates.ts` and `lib/followups.ts`.

### 5. Replies read

Email replies are read by the hub every five minutes (`lib/value-mail.ts`, through the Gmail API). Instagram, Facebook and LinkedIn inboxes are read by the operator's reader lanes (`ig_inbox`, `fb_inbox`, `li_inbox`).

Every reply is classified by `lib/email-reply.ts`:

- an explicit yes: the card moves to the Looms tab
- an explicit opt-out: `said_no`, never written to again
- anything else: the card says they wrote back, and Claude drafts the answer

Simple replies (thanks, "what do you do", "we're sorted", a gatekeeper) are answered by the machine from a fixed catalog (`lib/answer-templates.ts`, `lib/worker/talk-jobs.ts`). Anything about price, a deal, a booked call or someone the owner knows goes to the owner's list, "Your moves" (`lib/moves.ts`).

### 6. The Loom

For each yes the hub writes speaker notes for the Loom (`lib/loom-notes.ts`). The owner records it. The moment the Loom link is on the card, the machine sends the breakdown page (the operator's `breakdown` job, every minute). After that, follow-ups continue until the person books or says no (`lib/loom-followup.ts`, `lib/conversation-check.ts`).

### 7. The call

Bookings come in from Cal.com. The `reminders` job sends reminders 24 hours and 1 hour before, with the time, length and link read live from the booking, never from a constant (`lib/call-reminders.ts`).

## The background jobs

In `machine/launchd/`, as they ran. Times were the author's local time.

| Job | When | What |
| --- | --- | --- |
| `dashboard` | always | The hub on port 3007 |
| `machinebrowser` | always | The hidden browser |
| `operator` | always | The day loop: approve, send lanes, readers, health |
| `breakdown` | every minute | Sends a breakdown the moment its Loom is ready |
| `reminders` | every minute | Call reminders |
| `liaccept` | every 10 minutes | Notices accepted LinkedIn connections |
| `valuedrain` | every 5 minutes | Works the queue of gift jobs; watchdog for a dead hub or operator |
| `hourly` | hourly | The hub's hourly tick |
| `sweep` | every 3 hours | The leak sweep |
| `supplysv`, `sourcer.en` | always / nightly | Keep new people coming in per market |
| `contactfinder` | nightly | Fills in missing contact details |
| `emailcron`, `emailcron.catchup`, `research` | set times | The older email-only pipeline (`docs/EMAIL_OUTREACH.md`) |
| `clipoffload` | every 10 minutes | Moves finished clips off the disk |
| `nightawake` | evening | Keeps the Mac awake overnight |
| `t3switch` | every 10 seconds | Specific to the author's setup; drop it |

## The guards

These exist because of real mistakes. They are the most reusable idea in the repo.

- **Kill switch.** A file named `sender.STOP` in the state folder idles everything that sends.
- **Caps and windows.** Per channel, per day, with random gaps, inside working hours.
- **Thread gate.** Before typing, the sender proves the open thread belongs to the person on the card.
- **Never re-send.** What a card says was sent is never sent again, whatever the browser shows.
- **Words gate.** `lib/words-gate.ts` blocks banned phrases in code, so a writing rule does not depend on a model remembering it.
- **Health.** `scripts/sender/health.mts`, hourly. Every bug found by hand was turned into a check: a lane that never finished, an inbox that reads empty six times in a row, a follow-up a day late, a breakdown marked sent with no send on record.
- **Sweep.** `scripts/sender/sweep.mts`. Claude reads each live person's whole record and asks what a good assistant would see is left undone. It catches what no rule named yet.
- **Audit.** `scripts/sender/audit.mts` compares what the hub believes with what is really in the threads.
- **Alerts.** `scripts/sender/alert.mts` pushes to the owner's phone only when a prospect did something: said yes, booked, wrote.

## The loop

`machine/skill/outreach-loop/SKILL.md` is a Claude Code skill that ran twice a day. Each run:

1. Counts the funnel (`scripts/sender/funnel.mts`): new right people a day, yeses, Looms out, calls booked. Compares with 3 and 7 days ago and says honestly whether what it changed moved anything.
2. Checks sending works.
3. Acts on health and sweep findings, inside a time box.
4. Runs the test board (`test-board.json` in the state folder): small tests of 20 people each, with a kill rule and a scale rule written before the test starts.
5. Keeps supply up: at least two days of people ready to send.
6. Writes a six-line report.

The lesson behind it: a loop that only fixes bugs and reports never changes direction. This one must start or change a test whenever the numbers are behind.

## What was learned

- The person and the gift decide the result. Hand-picked people with a clip of themselves said yes about one time in three. Wide sourcing in a second market said yes about one time in twenty-five.
- Almost every yes came straight after the first message. Reminders added very little.
- Most of the code is guards. Sending is easy. Not sending the wrong thing to the wrong person twice is the work.
- Browser automation breaks often. Expect selectors, logins and page layouts to need fixing every few weeks.
