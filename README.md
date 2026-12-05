# Outreach Machine

A cold outreach system that runs on one Mac with Claude Code. It finds the right people, makes each one a personal gift (a short edited clip of them, or a carousel from their own photos), sends the first message and the follow-ups from your own logged-in accounts, reads the replies, answers the simple ones, and leaves you only two jobs: record a Loom for the people who said yes, and take the calls.

It was built by Adam Bjöörn (Bjoorn Ventures) with Claude Code between June and December 2026 and ran every day until it was switched off in December 2026. This repo is a snapshot of it, shared as it is.

## Read this first

- This is a working system lifted out of one person's Mac, not a product. Nothing here installs with one command. Expect your Claude to spend a few sessions adapting it to you.
- There is no support. Issues and pull requests are not watched. Fork it and make it yours.
- Every real person, company, email, handle and phone number has been replaced with a made-up one. Names in comments and examples (Erik, Jonas, "Clientco") are stand-ins. The tests were removed because they were built on real conversations.
- The words it sends (the message templates, follow-ups and answers) are Adam's, written for his offer and partly in Swedish. Rewrite them before you send anything. Do not send his copy under your name.
- It sends direct messages on Instagram, Facebook and LinkedIn from a browser that is logged in as you. That is against those platforms' terms and can get an account limited or closed. It also sends cold email, which has legal rules that differ by country (GDPR, CAN-SPAM, the Swedish marketing act). You carry that risk, not the author. The caps and pacing in the code lower the risk. They do not remove it.

## How to use this repo

Give it to your Claude. Clone it, open the folder in Claude Code and say:

> Read CLAUDE.md and docs/HOW-IT-WORKS.md, then walk me through setting this up for my business.

`CLAUDE.md` tells your Claude what the system is, what must be changed before anything is sent, and the order to set it up in. `docs/HOW-IT-WORKS.md` explains the whole machine in plain words with the file for each part.

## What it does, in one picture

```
 FIND               GIFT                 SEND                 READ                YOU
 people who   →     a clip or      →     first message  →     replies      →      record a Loom
 fit your ICP       carousel made        + follow-ups         classified          for each yes
 (finders +         for each one         from your own        yes / no /          ↓
 Claude checks)     (worker jobs)        accounts, paced      "they wrote"        breakdown page goes out
                                                                                  ↓
                                                              reminders  ←        they book a call
```

Around that loop sit three guards: a health check (every bug found by hand became a check), a leak sweep (Claude re-reads every live conversation looking for something left undone), and a twice-daily loop skill that looks at the numbers, runs small tests and changes approach when the numbers do not move.

## What you need

- A Mac that stays on (the background jobs are macOS launchd jobs)
- Claude Code with a Claude subscription (the finders, writers and checks call the `claude` command)
- Node 24, Python 3, ffmpeg
- A Supabase project (free tier works to start): the database for everything
- An Apify account (scraping Instagram, LinkedIn and others)
- A Google account with Gmail (sending and reading email, Drive, Calendar)
- Cal.com for bookings, Loom for the videos
- Optional: Gemini API key (video checks), ntfy (phone alerts), Vercel (hosting the public gift pages)

## What is in here

| Path | What it is |
| --- | --- |
| `app/`, `components/`, `lib/` | The hub: a Next.js app on port 3007. The board of people, today's sends, conversations, Looms, the public gift pages (`/v/[slug]`, `/c/[slug]`) |
| `scripts/dream100/` | The finders: who to contact, and their contact details |
| `lib/worker/` | The jobs Claude runs: research, clip, carousel, message words, answers |
| `scripts/sender/` | The operator (runs the day), the sender (types and sends), the readers, health, sweep, funnel |
| `scripts/machine-browser/` | A small hidden browser that holds your logins for the sender |
| `scripts/carousel/`, `scripts/concept/` | Gift carousel builder, and the sales-call concept page builder |
| `supabase/migrations/` | The database, 86 migrations in order |
| `machine/launchd/` | The 18 background jobs as they ran, with paths to fill in |
| `machine/cron/` | The shell scripts some of those jobs call |
| `machine/skill/outreach-loop/` | The Claude Code skill that runs the daily review loop |
| `docs/` | How it works, the email pipeline notes, the map of every message to its source |

The hub also carries parts that are not the outreach machine (a content planner, client onboarding, a CRM). They share the database, so they came along. Ignore them or delete them.

## Results it produced

Honest numbers from the last weeks it ran, so you know what to expect: Swedish market about 25 yeses from 76 first messages when the people were hand-picked and the gift was a clip of them; English market about 9 from 224. Yeses turned into Looms watched, and a handful of booked calls. The gift and the choice of person did the work. Volume alone did not.

## Licence

MIT. See `LICENSE`.
