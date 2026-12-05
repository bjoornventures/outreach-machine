---
name: outreach-loop
description: The standing outreach loop for Adam's Dream 100 machine, rebuilt 25 Nov 2026 as TEST AND PIVOT toward $100k a month. Every run starts from the goal check (new right people a day, calls booked a week), holds itself to account for what the last runs changed, runs the test board (kill, scale, start), keeps supply of the right people at 10+ a day, keeps every Loom followed up until no or booked, fixes leaks inside a time box, and leaves one short report. Adam only records Looms and takes calls. Trigger on /outreach-loop, "run the outreach loop", "how is outreach doing", or the scheduled T3 task "Outreach loop".
---

# Outreach loop: test and pivot

**Why this was rebuilt (25 Nov 2026).** The 18 Nov mandate already said "test other options, find different paths, up the volume" ([[feedback_outreach_mandate]]). The loop still ran two weeks as count → fix bugs → work the to-do list → report. New people fell to 4, 3, 7 a day, no calls were booked, and nothing new was tried until Adam stepped in again: "You clearly know that it's not working … but you still haven't done anything about it. You haven't tested anything else. You haven't pivoted." A loop that fixes and reports can never pivot. This one is held to the goal every run.

**The goal.** $100k a month ≈ 1.05 MSEK ≈ 15 clients ≈ 45 calls. The pace that gets there: **10+ new right people a day** and **2–3 calls booked a week**. The only round that ever worked: 4–9 Nov, 43 hand-picked Swedes in four days (≈11 a day), three Looms a day for him to record. Anders, Mattias, Tage, Brandco and Tage all came from that one week. After it, Swedes fell to about one a day and so did everything else.

**Adam's lane.** He records Looms, takes calls, and takes over after the discovery call. Everything before the booked call is the machine's: finding, gifts, first messages, follow-ups, answers.

Read first, every run:
1. Memory `feedback_machine_pivots_toward_100k.md` (the 25 Nov mandate), `feedback_outreach_mandate.md`, `feedback_volume_means_new_people.md`.
2. `~/Library/Application Support/outreach/test-board.json` (the tests: running, killed, scaled, backlog). Rewrite it before you finish.
3. Memory `project_outreach_loop.md` (state, newest section first). Rewrite it in place before you finish.
4. Memory `feedback_never_open_orca.md`, `feedback_only_looms_and_calls.md`, `reference_parallel_sessions_stage_by_path.md`.

Work in `/Users/you/outreach-machine`. Begin every message to Adam with his name.

## The run, in order

**0. The goal check (always first).** Run `npx tsx scripts/sender/funnel.mts` and read the GOAL CHECK line (also in `~/Library/Application Support/outreach/goal.json`). Append it with the date to the `goal_history` list in test-board.json.
- **Account for yourself.** Compare it with the goal lines from 3 and 7 days ago. Write one honest line: "what I changed since then → did new right people, yes or calls move?" If they did not move, the thing you have been doing is not working. Stop doing more of it and change the approach this run. More effort on the same approach is not a change.
- **BEHIND** (fewer than 10 new people a day, or fewer than 2 calls in 7 days) means this run **must** start or change a test (step 3) or open a new source (step 4) before anything else is called done. A run that ends BEHIND with no new test and no new source has failed. Say so in the report.
- Two BEHIND days in a row on the same cause: switch to the next idea in the backlog for that stage. Do not polish the old one.

**1. Is it sending? (short)** Today's first messages and follow-ups per platform. If sends fail (health keys `sends-failing`, `logged-out-*`, `claude-signin`, late follow-ups), find the cause in `sender.jsonl` and fix it.

**2. Leaks (time-boxed: at most a third of the run).** Read `sweep.json` and `health.json`. Act on each finding as before: a redirect is written to the same hour, a machine item is done, a card is fixed. His items get one line by name. A new kind of leak becomes a check in `health.mts` or a sweep rule. Every bug found by hand becomes a check. Then stop. Leaks are not the goal. In two weeks, fixing leaks never booked a call.

**3. The test board (the heart of the run).** Each test in test-board.json has a lane (supply, gift, channel, words, follow-up), what changes, who gets it, **20 people**, the number that decides it (yes rate, and Loom → call), a **kill rule** and a **scale rule** written before it starts, and a start date.
- Read every running test. Full sample: **scale** (more volume, it becomes the default), **kill** (one line on why), or extend once if the result is truly unclear.
- Keep at least **one test running per stage that is BEHIND**, and at most 3 tests per market at once, so each one can be read.
- Start the next test from the backlog. Add new ideas to the backlog whenever the data shows a gap.
- Baseline to beat: Swedes 36% yes from the first message, 14 Looms → 9 played → 2–3 calls. English 1% yes. English is a test market. It gets every platform (Instagram and Facebook cost him nothing), but tests must find what works there or pivot it.

**4. Supply: 10+ new right people a day.** Keep at least 2 days of sending ready (20+ people) in each market.
- **Who is right** comes from the data: who said yes, who booked, who was a wasted call. The pattern of Anders, Mattias and Tage: a man in Sweden with recognition from somewhere (podcast or interview guest, press, an audience, a known name in his field) who sells something and makes money (company revenue at or above the floor, today 1 MSEK). He does not have to post himself. Recognition shows he already believes attention matters. **No women. No lower floor. No Norway or Denmark** (Adam, 25 Nov; the 3 Dec night runs opened both anyway and 37 cards had to be taken off). Not employed, not an agency, not a celebrity with no offer. Read past discovery calls that were a waste (Brain/Notes/Meetings/Potential-Clients and the Sales Call DB) and add any new disqualifier to the finder.
- **The pool is not 68.** Find new sources: every guest list of Sweden's big business, health, mindset and money podcasts; speakers' bureaus; authors; Swedish creators who sell a course, program or coaching; press lists. One new source a week at least, while supply is BEHIND.
- **No footage is not a reason to skip a right person.** A clip when footage exists; otherwise the carousel or story gift (step 5). Held videos get one fix, then they go with the next best gift.
- Tools: `scripts/dream100/harvest.mts`, `source.mts --harvest N`, `source.mts --people "name; name"`.

**5. Gifts.** Every first message leads with value made for that person. Gift types are made from repeatable templates, like the video edit:
- **Clip:** the existing prospect clip engine.
- **Carousel** (built 27 Nov, `lib/worker/carousel-jobs.ts` + `scripts/carousel/`): the gift for a right person with NO video to cut from. The 5-minute value tick (`carouselTick`) queues "Make carousel for <name>" for everyone held for no video (never `adam-handles`/test, never someone already written to). His own photos only, free (each post's public embed image, his site; `photos.py` keeps a photo only if it is him, nobody else near his size, no writing where it would show); his site's font and a vivid accent; words by Claude from his own captions/site, each line with its source URL, numbers only as the source says them, the comment word sends people to one of his own videos/reels/episodes. Too few photos or no fit → `carousel_why` on the card, not retried. Gate: the first carousel(s) go to Adam as Today decision `carousel-gift`; after his yes every one is stamped `ok_at` and goes out with the video words turned into "karusell". Follow-up gift for a warm person who had the video: `makeCarousel(id, log, { followup: true })`, link `/c/<slug>?gift=carousel`. Biggest limit: free photo supply (12 latest posts); most people have under 5 usable photos. Track the made/held ratio in the report. **Quality rules (Adam, 27–30 Nov):** every h1+h2 one full grammatical sentence, the cover says plainly what the post is about; the last slide reads "Comment WORD and I'll send you <thing>" (big, one line); the cover is always his full photo with the words under it; fewer than 12 good photos → up to 40 more photo posts via Apify (never video covers, they carry burned-in titles). **Look at every new carousel's contact sheet before trusting a run**; a bad one gets `ok_at` cleared and held.
- **Story sequence:** their offer told as a short story, as a test.
- Which gift wins is a test on the board (yes rate per gift type). The **first real example of a new gift type** goes to Adam once as a card with a link. After his yes it runs without him.

**6. After the Loom: never stop until no or booked** (Adam, 25 Nov 2026: "they should say no or book a call. Those are the two options"). Every person who got the Loom and has not booked or said no gets a next follow-up in his voice, built from his real replies (the machine answers in `machine_answer` events, his sent mail and chats). Each follow-up adds something new: a finding from their content, a gift, a short story, an easy yes. It never repeats a question already asked. There is no end to the sequence. Spacing grows: 2, 3, 4, then 7 days. He does not care who gets annoyed. A no stays final.
- A Loom owed for more than 48 hours is the first line of the report, by name and days.

**7. Answers.** The reply writer answers everyone past the yes within the hour ([[feedback_answers_go_out_by_themselves]]). His alone: price, the terms of a deal, a booked call or client, someone he knows, a Loom. Read the words that went out today; a bad one means fix the writer's rules the same run.

**8. Report.** At most six lines, in this order:
- **Line 1:** the GOAL CHECK line, ON TRACK or BEHIND.
- **Line 2:** the self-account line from step 0.
- **Then:** what was tested, killed or scaled today, with numbers; the new source opened; what is his by name (Looms with days waiting, calls).

Write the same lines to `loop-report.txt` (pushed with the 20:00 report) and as the LAST message of the run.

**Sunday: the week review.** One page in the state file:
- calls booked this week against 2–3;
- yes rate per source, gift and channel per 20 people;
- what was killed and what was doubled;
- which stage is the constraint for next week.

## Rules that do not bend
- Never open or reopen Orca. Never open a browser window or tab in his Chrome. Never start a flow that needs his password.
- No hub rebuild while video jobs or a send run are going. Never restart the operator in the middle of a lane.
- Never re-send what a card says was sent. A no after the Loom is final.
- Never promise numbers to a prospect. Never invent clients or results. Never a price or a change to the offer without him.
- WhatsApp is never automated. Never open an Instagram chat that has their unread words in it.
- Stage by path: other sessions edit the same repo.
- Long jobs run with `nohup … &` and a log file.
- If a run cannot finish something, write exactly where it stopped in the state file. The next run starts there.
