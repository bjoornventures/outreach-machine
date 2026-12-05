import { createHash } from "node:crypto";
import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { addNote, getPerson, updatePerson, updateValuePlan } from "@/lib/people";
import { markAnswered, markReplied, markSentOn, queueRewrite, queueValue, switchLanguage, takeOffBoard } from "@/lib/value-actions";
import { contactGaps, isPersonal, unsureLink } from "@/lib/contact-gaps";
import { linkLabel, parseContact, pasteHasAnything, savedFromPaste } from "@/lib/contact-fields";
import { channelOrder, channelProfiles, getStep } from "@/lib/playbook";
import { channelsOf, dueTouches, dayOf, roundGaps, wordsFor, stepLabel, CH_LABEL, ALL_CHANNELS, communityName, communityOf, paidCommunity, type Ch } from "@/lib/cadence";
import { FIRST_CAROUSEL, NEW_PLATFORM, SUBJECT, VIDEO_FILE, afterLoomPlan, langOf } from "@/lib/outreach-templates";
import { clipUrl } from "@/lib/value-page";
import { chatLinks, gmailThreadLink, mailsOf } from "@/lib/send-links";
import { hasGift, sanitizePlan } from "@/lib/value-plan";
import { twoFreeTimes, zoneOf } from "@/lib/cal-times";
import { LOOM_STEP, afterLoomWords, bookingFu, timesFu, chOfReply, checkinStopped, followupDue, linkFor, nextFollowupAt, pageChannels, pageWentOn, replyOnly } from "@/lib/press-flow";
import { loomChannels } from "@/lib/looms";
import { dropSequence, lastSentOn, saveSequence, startTalk } from "@/lib/talk";
import { quickIntent } from "@/lib/email-reply";
import { talkChannelOf } from "@/lib/talk-shared";
import { LOOM_TEMPLATE_VERSION } from "@/lib/loom-version";

export const runtime = "nodejs";

function haveOf(r: Record<string, unknown>, mails: string[]) {
  const community = communityOf(r.links as never);
  return {
    email: mails, instagram: r.instagram_handle, linkedin: r.linkedin_url, whatsapp: r.whatsapp ?? r.phone, facebook: r.facebook_url,
    website: r.website ?? null, youtube: r.youtube_url ?? null, tiktok: r.tiktok_handle ?? null, x: r.x_handle ?? null,
    community: community ? { label: linkLabel(community.url), url: community.url } : null,
  };
}

const LIVE = ["ready", "approved", "sent"];
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://hub.yourbrand.example").replace(/\/+$/, "");

/**
 * GET /api/send → today's touches, one per person: who, which channel, which step, the words and the link that opens
 * the right chat. Plus what is coming (tomorrow on) and who still waits for their sequence.
 */
export const GET = route(async (req) => {
  const market = new URL(req.url).searchParams.get("market") === "en" ? "en" : "sv";
  const [order, profiles, sendStep, followups, replyStep] = await Promise.all([channelOrder(), channelProfiles(), getStep("send"), getStep("followups"), getStep("reply")]);
  const autoEmail = !!sendStep.numbers?.auto_email;
  const gaps = roundGaps(followups.sequence);
  // value_plan is large: only the people still on the board (7 Nov 2026). The no's come from a small select of their own, for the Said no list.
  const COLS = "id,created_at,updated_at,tags,full_name,first_name,company,language,thread_message_id,email,emails,instagram_handle,linkedin_url,facebook_url,whatsapp,phone,x_handle,website,youtube_url,tiktok_handle,links,country,disqualified,value_plan";
  const [onBoard, noStatus, noRows] = await Promise.all([
    db.from("contacts").select(COLS).eq("dream100", true).eq("market", market).not("value_plan->>status", "in", "(no,skipped)"),
    // a card with no status yet reads as queued (sanitizePlan): "not in" leaves those out, so they come on their own
    db.from("contacts").select(COLS).eq("dream100", true).eq("market", market).is("value_plan->>status", null),
    db.from("contacts").select("id,full_name,tags,updated_at,feedback:value_plan->>feedback,no_at:value_plan->>no_at").eq("dream100", true).eq("market", market).eq("value_plan->>status", "no"),
  ]);
  const error = onBoard.error ?? noStatus.error ?? noRows.error;
  if (error) return fail(error.message);
  const data = [...(onBoard.data ?? []), ...(noStatus.data ?? [])];
  // whose name to stop at when he screenshots his connections: any market, one LinkedIn
  const { data: lastLi } = await db.from("contacts").select("full_name,value_plan").eq("dream100", true).not("value_plan->>li_accepted_at", "is", null).order("value_plan->>li_accepted_at", { ascending: false }).limit(1);
  const lastRow = (lastLi ?? [])[0] as { full_name: string | null; value_plan: { li_accepted_at?: string } } | undefined;
  const lastAccepted = lastRow?.value_plan?.li_accepted_at ? { name: lastRow.full_name ?? "", at: lastRow.value_plan.li_accepted_at } : null;
  // when each clip was made: the newest come first, so he can see what is new (3 Nov 2026: "is it only one video that's new today?")
  const { data: clips } = await db.from("value_assets").select("id,created_at").eq("kind", "clip").in("id", ((data ?? []) as { value_plan?: { asset_id?: string } }[]).map((r) => r.value_plan?.asset_id).filter((x): x is string => !!x));
  const clipAt = new Map(((clips ?? []) as { id: string; created_at: string }[]).map((c) => [c.id, c.created_at]));
  const today: unknown[] = [], sentList: ({ at: string } & Record<string, unknown>)[] = [];
  const connect: unknown[] = [], invited: unknown[] = [], contact: unknown[] = [], needs: unknown[] = [], noVideo: unknown[] = [], yes: unknown[] = [], checkins: unknown[] = [], communities: unknown[] = [];
  let later = 0, waiting = 0, finished = 0, connectsToday = 0, looms = 0;
  const sentToday: Record<string, number> = {};   // the daily limits on /go (Instagram 50, LinkedIn connects 15)
  const today_ = dayOf(new Date());
  // They said no, by email (the Mac reads those) or marked by hand: off every list, and he gets to see who and what they wrote (5 Nov 2026: "I just saw this by chance").
  // The day is when they said it (no_at, written by takeOffBoard); an older no without it falls back to the last change on the card, and never counts as today's
  const saidNo = ((noRows.data ?? []) as { id: string; full_name: string | null; tags: string[] | null; updated_at: string; feedback: string | null; no_at: string | null }[])
    .filter((r) => /^Said no/i.test(r.feedback ?? "") && !(r.tags ?? []).includes("test"))
    .map((r) => {
      const m = /^Said no(?: (?:by|on) ([^:]+))?:\s*([\s\S]*)$/i.exec(r.feedback ?? "");
      return { id: r.id, name: r.full_name, at: r.no_at ?? r.updated_at, known: !!r.no_at, on: m?.[1] ?? null, words: replyOnly(m?.[2] ?? "").replace(/\s+/g, " ").trim() };
    });
  for (const r of data as Record<string, unknown>[]) {
    const v = sanitizePlan(r.value_plan);
    // one language per person: the list, or the one he picked by hand
    const lang = langOf({ market, language: r.language as string | null, lang_locked: v.lang_locked });
    const roundsToday = new Map<number, { ch: string; at: string; closed: boolean }[]>();
    for (const [k, x] of Object.entries(v.cadence?.done ?? {})) {
      // a "Couldn't send" stays on the day's list too, greyed, so he sees it and can try again
      const closed = !!x.closed;
      // P:email = where the page went out, on the Looms tab: not a round
      if ((!x.skipped || closed) && x.at && !k.startsWith("P:") && dayOf(new Date(x.at)) === today_) {
        const [stepS, ch] = k.split(":"); if (!closed) sentToday[ch] = (sentToday[ch] ?? 0) + 1;
        // L2:linkedin = follow-up 2 after the Loom
        const step = stepS.startsWith("L") ? LOOM_STEP + Number(stepS.slice(1)) : Number(stepS);
        roundsToday.set(step, [...(roundsToday.get(step) ?? []), { ch, at: x.at, closed }]);
      }
    }
    // Sent today: every button pressed today, so he can see it and take it back (4 Nov 2026: Göran vanished after a press that sent nothing)
    for (const [step, chans] of roundsToday) sentList.push({
      id: r.id, name: r.full_name, company: r.company, step, label: step >= LOOM_STEP ? `After the Loom · follow-up ${step - LOOM_STEP}` : stepLabel(step, v.cadence?.steps.length ?? 1), at: chans.map((c) => c.at).sort().reverse()[0],
      channels: chans.map((c) => ({ ch: c.ch, label: CH_LABEL[c.ch as Ch] ?? c.ch, at: c.at, closed: c.closed, gmail: step < LOOM_STEP && c.ch === "email" && !c.closed ? (v.gmail_seen_at ? "seen" : v.email_unseen ? "unseen" : "checking") : null })),
    });
    if (v.li_invited_at && dayOf(new Date(v.li_invited_at)) === today_) connectsToday++;
    // LinkedIn: the connect goes out as soon as they are on the board (Adam, 30 Oct), no note; the channel opens once they accept
    if (r.linkedin_url && !["no", "skipped"].includes(v.status)) {
      const inv = v.li_invited_at ?? v.sent_on?.linkedin ?? null;
      if (!inv) connect.push({ id: r.id, name: r.full_name, company: r.company, href: r.linkedin_url });
      else if (!v.li_accepted_at) invited.push({ id: r.id, name: r.full_name, href: r.linkedin_url, at: inv });
      // accepted: their contact info is open to Adam now (LinkedIn shows it to 1st-degree connections only)
      else if (!v.li_contact_at) contact.push({
        id: r.id, name: r.full_name, href: `${String(r.linkedin_url).replace(/\/+$/, "")}/overlay/contact-info/`,
        have: [r.email, ...((r.emails as string[] | null) ?? []), r.whatsapp ?? r.phone, String(r.website ?? "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "")].filter(Boolean),
        // everything on the card, so he never hunts for what is already there (3 Nov 2026, Hugh: "I don't know if we already have them and I'm wasting my time")
        card: haveOf(r, [...new Set([r.email as string | null, ...((r.emails as string[] | null) ?? [])].filter(Boolean) as string[])]),
      });
    }
    // They pressed the button or said yes: from here on they live on the Looms tab (4 Nov 2026). No WhatsApp ask: "it's gonna ruin basically everything".
    if (["yes", "loom_owed"].includes(v.status) || (v.status === "page_live" && !v.page_sent_at)) { looms++; continue; }
    // The follow-ups after the Loom come up here with the others (5 Nov 2026, Adam: "send my ten videos, send all the follow-ups, and then extra after that, like the process should be").
    // One press is the follow-up sent; the other platform stays there if he wants both. They wrote back: his answer comes first, no canned words.
    if (v.status === "page_live") {
      // follow-ups taken off by hand (9 Nov 2026, Simon Hart handed Adam to his agency): nothing to send, the card stays as it is
      if (v.followups_off) continue;
      const plan = afterLoomPlan(replyStep.sequence, lang);
      const sentN = v.page_fu_n ?? 0;
      const pressedStep = [...roundsToday.keys()].filter((s) => s >= LOOM_STEP).sort((a, b) => b - a)[0];
      const wroteBack = !!v.reply?.at && v.reply.at > v.page_sent_at!;
      const nextAt = nextFollowupAt(v.page_sent_at!, sentN, v.checkin_at, plan.days, v.answered_at);
      if (!pressedStep && !wroteBack && !followupDue(v.page_sent_at!, sentN, v.checkin_at, new Date(), plan.days, v.answered_at)) continue;
      // no automatic weekly check-in for someone who has written to him since the breakdown (17 Nov 2026, his decision; lib/press-flow checkinStopped)
      if (!pressedStep && !wroteBack && checkinStopped(v, plan.days)) continue;
      const fu = pressedStep ? pressedStep - LOOM_STEP : sentN + 1;
      const pageUrl = v.page_slug ? `${SITE}/v/${v.page_slug}` : "";
      // every follow-up goes to someone else, by email only (9 Nov 2026: Axel Moss → Folke at Fundco), in the thread Adam started with them
      const to = v.followups_to ?? null;
      const name = to?.name || String(r.first_name ?? String(r.full_name ?? "").split(/\s+/)[0] ?? "");
      // the link says which platform it went out on (/v/<slug>/li), so the page knows where they opened it (9 Nov 2026)
      const urlOn = (ch: Ch) => (pageUrl ? linkFor(pageUrl, ch) : "");
      // a platform he has never written to them on gets the intro with the link, not "seen it yet?" (6 Nov 2026, Axel Moss on WhatsApp); one where the page never
      // went gets the link and where the page is (9 Nov 2026, Arvid Nash on WhatsApp); the booking follow-up carries their sentence (lib/press-flow afterLoomWords)
      // T5 (2 Dec 2026): the carousel made for them after the Loom goes once, in follow-up carousel_loom_fu (lib/press-flow afterLoomWords); never to a stand-in (followups_to)
      const carouselOn = (ch: Ch) => (!to && v.carousel?.ok_at && v.page_slug && v.carousel_loom_fu === fu ? { link: `${linkFor(clipUrl(v.page_slug), ch)}?gift=carousel`, tpl: FIRST_CAROUSEL[lang] } : null);
      // T44 (2 Dec 2026): on its one follow-up, two real free times from his calendar in their zone, not the link again (never to a stand-in)
      // 2 Dec 2026 19:55 Bali: a disqualified card past the Loom gets it too (Adam recorded the Loom for him, so he is worth a call). Arvid
      // Nash's FU4 was held 161 h because every rewrite of the link "adds nothing new"; two times is the new thing
      const times = !to && fu === timesFu(v) && fu !== bookingFu(v) ? await twoFreeTimes(zoneOf(lang === "sv", r.country), lang === "sv").catch(() => null) : null;
      const words = (ch: Ch) => afterLoomWords({ ch, fu, v, lang, plan, name, url: urlOn(ch), intro: replyStep.templates?.[lang] || NEW_PLATFORM[lang], carousel: carouselOn(ch), times });
      const booking = fu === bookingFu(v);
      const pressed = pressedStep ? roundsToday.get(pressedStep) ?? [] : [];
      const chans = [...new Set([...(to ? ["email" as Ch] : loomChannels(r, v, order)), ...pressed.map((c) => c.ch as Ch)])];
      const mails = to ? [to.email] : mailsOf(r), subject = `Re: ${to?.subject ?? v.cadence?.steps?.[0]?.email?.subject ?? SUBJECT[lang]}`;
      const theirs = chatLinks(r);
      const hrefOf: typeof theirs = (ch, w) => (to && ch === "email"
        ? (to.thread ? gmailThreadLink(to.thread) : `https://mail.google.com/mail/?authuser=adam%40yourbrand.example&view=cm&fs=1&to=${encodeURIComponent(to.email)}&su=${encodeURIComponent(w.subject ?? "")}`)
        : theirs(ch, w));
      today.push({
        startedAt: null, id: r.id, name: r.full_name, company: r.company, lang, step: LOOM_STEP + fu, label: fu > plan.list.length ? `After the Loom · weekly follow-up ${fu - plan.list.length}` : `After the Loom · follow-up ${fu}`,
        have: haveOf(r, mails), source: null, community: null, clip: null, clipAt: null, newPerson: false, review: false, approved: false, ig_old: !!v.ig_old, clip_note: null,
        hook: v.hook, sells: v.channels?.sells ?? null, leak: v.audit?.leaks[0]?.title ?? null, overdue: dayOf(nextAt) < today_,
        loom: { wroteBack, said: wroteBack ? replyOnly(v.reply!.snippet) : null, on: v.reply?.channel ?? null, pageUrl: pageUrl || null, pageSentAt: v.page_sent_at, to: to?.who ?? (booking ? v.book_line?.to ?? null : null) },
        touches: chans.map((ch) => {
          const w = words(ch);
          // in the thread of the first email: no opt-out (only the first email has it, Adam 12 Nov 2026)
          const body = w, c = pressed.find((x) => x.ch === ch), answer = wroteBack && !c;
          return {
            done: !!c, closed: !!c?.closed, at: c?.at ?? null, gmail: null, ch, channel: CH_LABEL[ch], where: null, subject: ch === "email" ? subject : null, body: answer ? null : body, openOnly: answer,
            // they wrote back: the chat opens empty for his answer, never with the follow-up's words in it (WhatsApp would pre-fill them)
            href: hrefOf(ch, answer ? { subject } : { subject, body }), to: ch === "email" ? mails : null, file: false, auto: false, profile: ch === "instagram" && v.ig_old ? "instagram_old" : ch,
          };
        }),
      });
      continue;
    }
    // No video and nothing sent: off the morning and evening lists until Adam decides, with the reason (2 Nov 2026: "flagged or
    // put in another tab … so that I know why and I can handle them later")
    if (["ready", "approved", "failed"].includes(v.status) && !hasGift(v) && !v.no_video_ok_at && !Object.keys(v.sent_on ?? {}).some((k) => k !== "linkedin")) {
      noVideo.push({ id: r.id, name: r.full_name, company: r.company, why: v.carousel?.slides?.length ? "A carousel is made and waits for your yes on Today." : v.no_clip_why ?? (v.status === "failed" ? v.error : null) ?? "No video could be made from what we found." });
      continue;
    }
    // contact info first: anyone not reached yet with a gap (Adam, 30 Oct: "flag that to me at the top of Send today").
    // A "queued" card nobody started (Not started on the Pipeline: never dragged, or failed the pointers) is not in the
    // machine yet, so it asks for nothing (31 Oct: Henrik Holmgren and Mattias were asking for emails nobody will use).
    const inMachine = v.status !== "queued" || !!v.queued_at || !!v.contact_needed;
    if (inMachine && ["queued", "preparing", "ready", "approved", "failed"].includes(v.status) && !Object.keys(v.sent_on ?? {}).filter((k) => k !== "linkedin").length) {
      const gaps = v.contact_ok_at ? { hold: [], flag: contactGaps(r as never, v.channels?.unsure ?? []).flag } : contactGaps(r as never, v.channels?.unsure ?? []);
      // "Nothing more to find" takes them off the list for good (31 Oct 2026: the row stayed, so the button looked dead)
      if (!v.contact_done_at && (gaps.hold.length || (gaps.flag.length && v.status !== "queued"))) {
        const name = String(r.full_name ?? ""), q = encodeURIComponent(`"${name.replace(/\(.*?\)/g, "").trim()}"`);
        const mails = [r.email, ...((r.emails as string[] | null) ?? [])].filter((e): e is string => !!e);
        const needMail = !mails.some(isPersonal);
        const community = communityOf(r.links as never);
        needs.push({
          id: r.id, name, company: r.company, held: !!v.contact_needed && !v.contact_ok_at, hold: gaps.hold, flag: gaps.flag,
          tried: v.channels?.tried ?? [], guessed: (v.channels?.guessed ?? []).filter((g) => !mails.includes(g)), smtp: v.channels?.smtp ?? null, unsure: v.channels?.unsure ?? [],
          // what is already on the card, each one a link (31 Oct 2026, Adam: start on their Instagram, the link in the bio, the
          // site… "I don't know what links we already have or what emails we already have, so what I should even look for").
          // Their channels only (2 Nov 2026: "I don't need four extra different links"): newsletters and the rest stay on their page.
          have: haveOf(r, mails),
          // only what is still missing, each with the place to look ("if we already have the email, then I don't need to go to
          // the YouTube about for the email")
          look: [
            ...(needMail ? [{ label: "Email · Google", href: `https://www.google.com/search?q=${q}+${encodeURIComponent(String(r.company ?? ""))}+email` }] : []),
            ...(needMail && r.linkedin_url && v.li_accepted_at ? [{ label: "Email · LinkedIn contact info", href: `${String(r.linkedin_url).replace(/\/+$/, "")}/overlay/contact-info/`, ch: "linkedin" }] : []),
            ...(needMail && r.youtube_url ? [{ label: "Email · YouTube About", href: `${String(r.youtube_url).replace(/\/(videos|featured)?\/?$/, "")}/about` }] : []),
            ...(r.linkedin_url ? [] : [{ label: "LinkedIn · search", href: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(name.replace(/\(.*?\)/g, "").trim())}`, ch: "linkedin" }]),
            ...(r.instagram_handle ? [] : [{ label: "Instagram · search", href: `https://www.google.com/search?q=site:instagram.com+${q}` }]),
          ],
        });
      }
    }
    if (!LIVE.includes(v.status) || v.reply) continue;
    // their community: ask to join first, like a LinkedIn connect; a paid one has no way in (4 Nov 2026)
    const co = communityOf(r.links as never);
    // a free trial: it comes up on Send today, he joins when he sends and leaves before it charges (5 Nov 2026)
    const coTrial = !!v.co_trial && !v.co_left_at;
    const coPaid = (!!v.co_paid || paidCommunity(co)) && !coTrial;
    if (co && !v.co_accepted_at && !v.co_trial_at) communities.push({
      id: r.id, name: r.full_name, label: communityName(co.url), full: co.label ?? linkLabel(co.url), href: co.url, joined: v.co_joined_at ?? null,
      state: v.co_trial ? "trial" : coPaid ? "paid" : v.co_joined_at ? "waiting" : "ask", paidByHand: !!v.co_paid,
    });
    const chans = channelsOf({ ...(r as object), linkedin_accepted: !!v.li_accepted_at, community_accepted: !!v.co_accepted_at && !coPaid, community_trial: coTrial, closed: v.closed_channels } as never, order);
    if (!chans.length) continue;
    if (!v.cadence?.steps.length) { waiting++; continue; }
    // every platform on the same day (2 Nov 2026): one card per person per round
    const { due, later: more, finished: over } = dueTouches(v.cadence, chans, v.sent_on ?? {}, new Date(), gaps);
    // nothing due and nothing pressed today: not on the day's list
    if (!due.length && !roundsToday.size) { if (more) later++; else if (over) finished++; continue; }
    const mails = mailsOf(r);
    const hrefOf = chatLinks(r);
    const started = Object.values(v.cadence.done ?? {}).some((x) => !x.skipped) || Object.keys(v.sent_on ?? {}).some((k) => k !== "linkedin");
    const todayIs = dayOf(new Date());
    // when the first message first went out anywhere: a first message still due after that day is a platform that opened later (they accepted on LinkedIn
    // after the round). Not a new video: it waits with the follow-ups and never takes one of the ten (lib/send-flow)
    const firstOut = [v.sent_at, ...Object.entries(v.sent_on ?? {}).filter(([k]) => k !== "linkedin").map(([, at]) => at),
      ...Object.entries(v.cadence.done ?? {}).filter(([k, d]) => k.startsWith("0:") && !d.skipped).map(([, d]) => d.at)].filter((x): x is string => !!x).sort()[0];
    const lateFirst = !!firstOut && dayOf(new Date(firstOut)) < todayIs;
    // the sender (lib/value-send.ts) sends the email rounds by itself only with the switch on, to someone with a clip, once the card is approved or sent.
    // A new card counts: the first button he presses on it sends it (markSentOn), and the email follows
    const mailSends = autoEmail && hasGift(v) && ["ready", "approved", "sent"].includes(v.status);
    for (const step of [...new Set([...due.map((t) => t.step), ...roundsToday.keys()])].filter((s) => s < LOOM_STEP).sort((a, b) => a - b)) {
      const here = due.filter((t) => t.step === step);
      // the buttons pressed today come first, in the order he pressed them, then what is still to press (4 Nov 2026: "nobody disappears")
      const doneHere = (roundsToday.get(step) ?? []).filter((c) => ALL_CHANNELS.includes(c.ch as Ch)).sort((a, b) => a.at.localeCompare(b.at));
      const round = [...doneHere.map((c) => ({ ch: c.ch as Ch, step, done: true, closed: c.closed, at: c.at as string | null, dueDay: null as string | null })), ...here.map((t) => ({ ch: t.ch, step, done: false, closed: false, at: null as string | null, dueDay: t.dueDay as string | null }))];
      const catchUp = step === 0 && lateFirst;
      today.push({
        startedAt: doneHere[0]?.at ?? null, catchUp,
        id: r.id, name: r.full_name, company: r.company, lang, step,
        label: step === 0 ? `${stepLabel(step, v.cadence.steps.length)}${catchUp ? " · new platform" : ""}` : `${stepLabel(step, v.cadence.steps.length)} · no reply yet`,
        // their channels on the card: he decides if they are good by looking at them (2 Nov 2026)
        have: haveOf(r, mails), source: v.brief?.source_url ?? null,
        community: co ? { label: communityName(co.url), waiting: !v.co_accepted_at && !coPaid && !v.co_trial, paid: coPaid, joined: !!v.co_joined_at, trial: coTrial } : null,
        touches: round.map((t) => {
          const w = wordsFor(v.cadence!, t as never);
          return {
            done: t.done, closed: t.closed, at: t.at, gmail: t.done && !t.closed && t.ch === "email" ? (v.gmail_seen_at ? "seen" : v.email_unseen ? "unseen" : "checking") : null,
            ch: t.ch, channel: CH_LABEL[t.ch], where: t.ch === "other" ? (co ? `${communityName(co.url)}${coTrial ? ", free trial" : ""}` : null) : t.ch === "x" ? `@${r.x_handle}` : null,
            // an email follow-up is a reply in the thread of the first email, or it does not go: a compose window with "Re:" is a new email (Adam, 5 Nov 2026)
            subject: w.subject, body: w.body, href: t.ch === "email" && step > 0 && !v.gmail_thread ? null : hrefOf(t.ch, w), to: t.ch === "email" ? mails : null, file: VIDEO_FILE[t.ch] && step === 0,
            // the day this step came due on this platform: the sender takes the follow-ups oldest first (scripts/sender/queue-order.mts)
            dueDay: t.dueDay,
            // the sender does these on its own (lib/value-send.ts): never a card without a clip, the sender skips those
            // the first email is his, from his own Gmail like the rest of that first round; the sender only does the later rounds (9 Nov 2026: "why doesn't
            // the email button exist here when I am going to send them")
            // 23 Nov 2026: only when that sender's own mailbox holds the thread. The first email leaves from his Gmail since 9 Nov, so for two weeks
            // every "automatic" follow-up (228 of them) left from you@yourbrand.example as a loose new email: outside the thread, no context,
            // and the answers went to a mailbox nobody read. Now the browser sender replies in his Gmail thread (orca-send.mts, email lane).
            auto: t.ch === "email" && mailSends && step > 0 && !!(r as { thread_message_id?: string | null }).thread_message_id,
            profile: t.ch === "instagram" && v.ig_old ? "instagram_old" : t.ch,
          };
        }),
        // the first round is the last chance to look before anything goes out: the clip rides along
        clip: step === 0 && v.gift_first !== "breakdown" ? { url: v.asset_url, poster: v.poster_url, download: v.asset_url ? `${v.asset_url}?download=${encodeURIComponent(String(r.full_name ?? "clip").replace(/\s+/g, "_"))}.mp4` : null } : null,
        clipAt: (v.asset_id && clipAt.get(v.asset_id)) || null, newPerson: Date.now() - new Date(String(r.created_at)).getTime() < 48 * 3_600_000,
        review: step === 0 && !started, approved: v.status === "approved", ig_old: !!v.ig_old, clip_note: v.clip_note ?? null, hook: v.hook, sells: v.channels?.sells ?? null, leak: v.audit?.leaks[0]?.title ?? null,
        overdue: here.some((t) => t.dueDay < todayIs),
      });
    }
  }
  // first touches (new people) after follow-ups, each group in a stable order
  today.sort((a, b) => ((a as { step: number }).step === 0 ? 1 : 0) - ((b as { step: number }).step === 0 ? 1 : 0)
    || String((b as { clipAt: string | null }).clipAt ?? "").localeCompare(String((a as { clipAt: string | null }).clipAt ?? ""))
    || String((a as { name: string }).name).localeCompare(String((b as { name: string }).name)));
  invited.sort((a, b) => String((a as { at: string }).at).localeCompare(String((b as { at: string }).at)));
  needs.sort((a, b) => Number((b as { held: boolean }).held) - Number((a as { held: boolean }).held) || (b as { hold: string[] }).hold.length - (a as { hold: string[] }).hold.length);
  // one LinkedIn account, so the limit counts connects from both lists
  const { data: inv } = await db.from("contacts").select("id,value_plan->>li_invited_at").eq("dream100", true).gte("value_plan->>li_invited_at", new Date(Date.now() - 36 * 3_600_000).toISOString());
  connectsToday = ((inv ?? []) as unknown as { li_invited_at: string }[]).filter((r) => dayOf(new Date(r.li_invited_at)) === today_).length;
  // his ten a day count across Swedish and English (4 Nov 2026)
  const { data: first } = await db.from("contacts").select("id,tags,value_plan->>sent_at").eq("dream100", true).gte("value_plan->>sent_at", new Date(Date.now() - 36 * 3_600_000).toISOString());
  const videosToday = ((first ?? []) as unknown as { id: string; tags: string[] | null; sent_at: string }[]).filter((r) => dayOf(new Date(r.sent_at)) === today_ && !(r.tags ?? []).includes("test")).map((r) => r.id);
  sentList.sort((a, b) => b.at.localeCompare(a.at));
  saidNo.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  // free trials he joined to send there, both lists, whatever happened with the person: he has to leave them before they charge
  const { data: joinedTrials } = await db.from("contacts").select("id,full_name,links,at:value_plan->>co_trial_at,left_at:value_plan->>co_left_at").eq("dream100", true).not("value_plan->>co_trial_at", "is", null);
  const trials = ((joinedTrials ?? []) as unknown as { id: string; full_name: string | null; links: { label?: string; url: string }[] | null; at: string; left_at: string | null }[])
    .filter((t) => !t.left_at && !!communityOf(t.links))
    .map((t) => ({ id: t.id, name: t.full_name, label: communityName(communityOf(t.links)!.url), href: communityOf(t.links)!.url, at: t.at }))
    .sort((a, b) => a.at.localeCompare(b.at));
  return ok({ today, connect, invited, contact, needs, noVideo, yes, checkins, communities, trials, looms, saidNo, sentList, later, waiting, finished, order, profiles, autoEmail, sentToday, connectsToday, lastAccepted, videosToday });
});

/**
 * POST /api/send { id, step, ch, action: "sent" | "skip" | "undo" } → the touch is recorded. The first message on a
 * channel also ticks that channel on the card (the card moves to Sent with its first one).
 */
export const POST = route(async (req) => {
  const b = (await req.json().catch(() => null)) as { id?: string; step?: number; ch?: Ch; action?: string; body?: string; by?: string; chat_name?: string } | null;
  // { action: "auto_email", on }: the switch for the email sender (lib/value-send.ts)
  if (b?.action === "auto_email") {
    const cur = await getStep("send");
    const { error } = await db.from("process_steps").update({ numbers: { ...cur.numbers, auto_email: !!(b as { on?: boolean }).on }, updated_at: new Date().toISOString() }).eq("key", "send");
    if (error) return fail(error.message);
    return ok({ autoEmail: !!(b as { on?: boolean }).on });
  }
  // LinkedIn connects: { id, action: "invited" | "accepted" | "uninvite" }
  // Contact info needed: { id, action: "fill", text } (anything pasted, sorted into fields) · { id, action: "confirm",
  // channel, value, yes } (an unsure account) · { id, action: "go" } (nothing more to find) · { id, action: "remove" } (not
  // worth chasing). When nothing blocks any more, a held card goes on to its clip.
  // A person's language: { id, action: "language", lang } · No video: { id, action: "use_video", video } (cut from this one) ·
  // { id, action: "no_video_ok" } (send the words without one)
  if (b?.id && b.action === "language") {
    await switchLanguage(b.id, (b as { lang?: string }).lang === "en" ? "en" : "sv");
    return ok({ switched: true });
  }
  if (b?.id && b.action === "use_video") {
    const video = String((b as { video?: string }).video ?? "").trim();
    if (!/^https?:\/\/(www\.|m\.)?(youtube\.com\/(watch|shorts)|youtu\.be\/)/i.test(video)) return fail("Paste a link to one YouTube video.", 400);
    return ok(await queueValue(b.id, { video }));
  }
  if (b?.id && b.action === "no_video_ok") {
    await updateValuePlan(b.id, { no_video_ok_at: new Date().toISOString() });
    return ok({ ok: true });
  }
  // On the Looms tab: { id, action: "page_sent" | "page_unsent", ch? } the page went out (on ch), or it didn't after all · { id, action: "followup_sent" | "followup_unsent" } the follow-up
  // that was due · { id, action: "paste_context", text } anything he copied about them, and the Mac writes the leaks and the Loom again with it
  if (b?.id && (b.action === "page_sent" || b.action === "page_unsent" || b.action === "followup_sent" || b.action === "followup_unsent")) {
    const at = new Date().toISOString();
    const p = await getPerson(b.id);
    if (!p) return fail("not found", 404);
    const n = p.value_plan.page_fu_n ?? 0;
    // { ch } the platform it went out on (P:email), so the follow-ups go where the page did (6 Nov 2026, Arvid Nash asked for it by email)
    const cad = p.value_plan.cadence ?? { written_at: at, steps: [], done: {} };
    const rest = Object.fromEntries(Object.entries(cad.done ?? {}).filter(([k]) => !k.startsWith("P:")));
    // the Loom's script version is stamped when its link is pasted; a page that lost it (written over by an older copy of the hub) gets today's here (lib/loom-version.ts)
    const stamp = p.value_plan.loom_id && !p.value_plan.loom_version ? { loom_version: LOOM_TEMPLATE_VERSION } : {};
    // T49 (3 Dec 2026): the breakdown goes on every platform in one run. A second page_sent within 6 h is the same breakdown on another
    // platform: the first time and the earlier platforms stay, so the follow-ups go everywhere it went and their clock starts at the first.
    const sameRound = !!p.value_plan.page_sent_at && Date.parse(at) - Date.parse(p.value_plan.page_sent_at) < 6 * 3600_000;
    const keepP = sameRound ? Object.fromEntries(Object.entries(cad.done ?? {}).filter(([k]) => k.startsWith("P:"))) : {};
    if (b.action === "page_sent") await updateValuePlan(b.id, { page_sent_at: sameRound ? p.value_plan.page_sent_at : at, page_fu_n: sameRound ? n : 0, ...stamp, ...(b.ch && ALL_CHANNELS.includes(b.ch) ? { cadence: { ...cad, done: { ...rest, ...keepP, [`P:${b.ch}`]: { at } } } } : {}) });
    if (b.action === "page_unsent") await updateValuePlan(b.id, { page_sent_at: undefined, ...(p.value_plan.cadence ? { cadence: { ...cad, done: rest } } : {}) });
    if (b.action === "followup_sent") await updateValuePlan(b.id, { page_fu_n: n + 1, checkin_at: at });
    if (b.action === "followup_unsent") await updateValuePlan(b.id, { page_fu_n: Math.max(0, n - 1), checkin_at: undefined });
    if (b.action === "page_sent" || b.action === "followup_sent") await db.from("contacts").update({ last_outbound_at: at, updated_at: at }).eq("id", b.id);
    // the words that carried the page, on the record (the sender passes them; a press on Looms does too)
    if (b.action === "page_sent" && b.ch && ALL_CHANNELS.includes(b.ch) && typeof b.body === "string") await saveSequence(b.id, { ch: b.ch, text: b.body, at });
    if (b.action === "page_unsent") for (const [k, d] of Object.entries(cad.done ?? {})) if (k.startsWith("P:")) await dropSequence(b.id, k.slice(2), d.at);
    return ok({ ok: true });
  }
  // Their community: { id, action: "co_join" } he asked to join · "co_accepted" they let him in (the channel opens) · "co_paid" it costs money, no way in · "co_undo" ·
  // "co_trial" it has a free trial (the channel opens on Send today) · "co_trial_off" not a free trial, or not this one · "co_left" he left it before it charged
  if (b?.id && (b.action === "co_join" || b.action === "co_accepted" || b.action === "co_paid" || b.action === "co_undo" || b.action === "co_trial" || b.action === "co_trial_off" || b.action === "co_left")) {
    const now = new Date().toISOString();
    const p = await getPerson(b.id);
    if (!p) return fail("not found", 404);
    if (b.action === "co_join") await updateValuePlan(b.id, { co_joined_at: now });
    if (b.action === "co_accepted") await updateValuePlan(b.id, { co_accepted_at: now, co_joined_at: p.value_plan.co_joined_at ?? now, co_paid: undefined });
    if (b.action === "co_paid") await updateValuePlan(b.id, { co_paid: true, co_trial: undefined });
    if (b.action === "co_undo") await updateValuePlan(b.id, { co_joined_at: undefined, co_accepted_at: undefined, co_paid: undefined, co_trial: undefined, co_trial_at: undefined, co_left_at: undefined });
    if (b.action === "co_trial") await updateValuePlan(b.id, { co_trial: true, co_paid: undefined });
    if (b.action === "co_trial_off") await updateValuePlan(b.id, { co_trial: undefined, co_trial_at: undefined, co_left_at: undefined });
    if (b.action === "co_left") await updateValuePlan(b.id, { co_left_at: now });
    return ok({ [b.action]: b.id });
  }
  // The name their chat shows on a platform ({ id, action: "chat_name", ch, name }): read by the machine off their profile or their open chat, kept on
  // the card so the inbox readers can place a reply (the inbox list shows that name and nothing else)
  if (b?.id && b.action === "chat_name") {
    const bb = b as { id: string; ch?: string; name?: string };
    const name = String(bb.name ?? "").trim().slice(0, 80);
    if (!bb.ch || !name) return fail("which platform, and what name?", 400);
    const p = await getPerson(bb.id);
    if (!p) return fail("not found", 404);
    await updateValuePlan(bb.id, { chat_names: { ...(p.value_plan.chat_names ?? {}), [bb.ch]: name } });
    return ok({ ok: true });
  }
  // Answered: the conversation goes on, the weekly check-in after it (markAnswered)
  if (b?.id && b.action === "reply_clear") {
    await markAnswered(b.id, new Date().toISOString());
    return ok({ ok: true });
  }
  // He wrote to them in the chat himself (a follow card on Today, no reply open): something went to them after what they did, so the card goes
  // (21 Nov 2026, Sam Wallin: "I have already answered manually")
  if (b?.id && b.action === "answered_myself") {
    const now = new Date().toISOString();
    const { error } = await db.from("contacts").update({ last_outbound_at: now, updated_at: now }).eq("id", b.id);
    if (error) return fail(error.message, 500);
    await addNote(b.id, "Adam answered them in the chat himself (from Today).");
    return ok({ ok: true });
  }
  if (b?.id && b.action === "paste_context") {
    const text = String((b as { text?: string }).text ?? "").trim();
    const p = await getPerson(b.id);
    if (!p) return fail("not found", 404);
    if (!text) return fail("Nothing to read.", 400);
    await addNote(b.id, `Pasted for the Loom:\n${text}`);
    await updateValuePlan(b.id, { extra_context: [p.value_plan.extra_context, text].filter(Boolean).join("\n\n").slice(-12_000) });
    await queueRewrite(b.id, p.full_name, { relang: true });
    return ok({ queued: true });
  }
  // Who replied? (/go, from his inbox screenshots): { id, action: "replied", channel, said } they answered, follow-ups stop and they come up as
  // Said yes · { id, action: "said_no", said } off the board, the same as a no by email
  // By hand too (Looms: Add someone who replied; Send today: They replied), with what the card looked like, so Undo can put it back. Nothing goes out.
  if (b?.id && b.action === "replied") {
    const bb = b as { id: string; channel?: string | null; said?: string; at?: string; by?: string };
    const p = await getPerson(bb.id);
    if (!p) return fail("not found", 404);
    const v = p.value_plan;
    // The door to Record a Loom. When the machine brings a yes here, their words are read once more against the last thing we sent them there:
    // a yes to another question (have you watched it, do you want the file, is someone else handling it) is not a yes to the breakdown, and
    // goes to the answers instead, whichever reader called (17 Nov 2026, Adam: "actually see the conversation and not just put them in the
    // loom tab because they said yes, since it can be yes on another question"). By his own hand (the buttons), his reading stands.
    if (bb.by === "machine" && String(bb.said ?? "").trim()) {
      const when = bb.at && !Number.isNaN(Date.parse(bb.at)) ? new Date(bb.at).toISOString() : new Date().toISOString();
      const ours = await lastSentOn(bb.id, bb.channel || "dm", when).catch(() => null);
      const quick = quickIntent(String(bb.said).trim(), ours);
      if (quick && quick.intent !== "interested") {
        await startTalk(bb.id, { text: String(bb.said).trim().slice(0, 600), channel: talkChannelOf(bb.channel), at: when });
        return ok({ replied: false, filed: "wrote", why: quick.reason });
      }
    }
    const was = { status: v.status, reply: v.reply ?? null, yes_at: v.yes_at ?? null, relationship: p.relationship, tags: p.tags, last_inbound_at: p.last_inbound_at ?? null };
    // the time they wrote when the machine read it off the chat, else now
    const said = String(bb.said ?? "").trim().slice(0, 600), channel = bb.channel || "dm";
    const now = bb.at && !Number.isNaN(Date.parse(bb.at)) && Date.parse(bb.at) <= Date.now() + 60_000 ? new Date(bb.at).toISOString() : new Date().toISOString();
    await markReplied(bb.id, { channel, at: now, snippet: said });
    const on = CH_LABEL[chOfReply(channel) as Ch] ?? channel;
    const note = await addNote(bb.id, `Wrote back on ${on}${said ? `: ${said}` : ""}`, now);
    return ok({ replied: true, was: { ...was, note: note.id } });
  }
  if (b?.id && b.action === "reply_undo") {
    const w = (b as { was?: { status?: string; reply?: { channel: string; at: string; snippet: string } | null; yes_at?: string | null; relationship?: string; tags?: string[]; last_inbound_at?: string | null; note?: string } }).was;
    const p = await getPerson(b.id);
    if (!p) return fail("not found", 404);
    if (!w?.status) return fail("Nothing to undo.", 400);
    await updateValuePlan(b.id, { status: w.status as typeof p.value_plan.status, reply: w.reply ?? null, yes_at: w.yes_at ?? undefined });
    const { error } = await db.from("contacts").update({ relationship: w.relationship ?? p.relationship, tags: w.tags ?? p.tags, last_inbound_at: w.last_inbound_at ?? null, updated_at: new Date().toISOString() }).eq("id", b.id);
    if (error) return fail(error.message);
    if (w.note) await db.from("messages").update({ body: "Taken back: that reply was marked by mistake." }).eq("id", w.note).eq("contact_id", b.id).eq("channel", "note");
    return ok({ undone: true });
  }
  // A no is a no on every platform: the rounds and follow-ups stop, their email is blocked, the row stays so the sourcer never finds them again. { channel } says where they said it.
  // An assistant or gatekeeper said no (10 Nov 2026, Joe McCall's assistant on Instagram): not the person's no, they haven't seen the clip. Only the
  // channel the assistant answered on closes; email and the rest keep their clock; nothing is suppressed; the card stays on the board.
  if (b?.id && b.action === "gatekeeper_no") {
    const bb = b as { id: string; said?: string; channel?: string | null };
    const p = await getPerson(bb.id);
    if (!p) return fail("not found", 404);
    const ch = bb.channel ? (chOfReply(bb.channel) as Ch | null) : null;
    const said = String(bb.said ?? "").trim().slice(0, 200);
    if (ch && ALL_CHANNELS.includes(ch)) {
      const closed = (p.value_plan.closed_channels ?? []).filter((c) => c !== ch);
      await updateValuePlan(bb.id, { closed_channels: [...closed, ch] });
    }
    await addNote(bb.id, `An assistant said no${ch ? ` on ${CH_LABEL[ch]}` : ""}${said ? `: ${said}` : ""}. Not ${p.full_name?.split(" ")[0] ?? "their"}'s own no: the other channels stay on their clock.`);
    return ok({ gatekeeper: true, closed: ch });
  }
  if (b?.id && b.action === "said_no") {
    const bb = b as { id: string; said?: string; channel?: string | null };
    const p = await getPerson(bb.id);
    if (!p) return fail("not found", 404);
    const said = String(bb.said ?? "").trim().slice(0, 200);
    const on = bb.channel ? ` on ${CH_LABEL[chOfReply(bb.channel) as Ch] ?? bb.channel}` : "";
    await takeOffBoard(bb.id, `Said no${on}: ${said}`);
    const mails = [p.email, ...(p.emails ?? [])].filter((e): e is string => !!e).map((e) => e.toLowerCase());
    if (mails.length) await db.from("email_suppression").upsert(mails.map((email) => ({ email, reason: "said no" })), { onConflict: "email" });
    await addNote(bb.id, `Said no${on}${said ? `: ${said}` : ""}`);
    return ok({ removed: true });
  }
  // They didn't say no after all, or the Mac misread it: back where they were, the block on their email comes off
  if (b?.id && b.action === "no_undo") {
    const p = await getPerson(b.id);
    if (!p) return fail("not found", 404);
    const v = p.value_plan;
    const wentOut = !!v.sent_at || Object.keys(v.sent_on ?? {}).some((k) => k !== "linkedin") || Object.entries(v.cadence?.done ?? {}).some(([, d]) => !d.skipped);
    const status = v.loom_id ? "page_live" : v.yes_at ? "loom_owed" : wentOut ? "sent" : v.approved_at ? "approved" : "ready";
    await updateValuePlan(b.id, { status, feedback: null });
    await updatePerson(b.id, { tags: p.tags.filter((t) => t !== "rejected") });
    const mails = [p.email, ...(p.emails ?? [])].filter((e): e is string => !!e).map((e) => e.toLowerCase());
    if (mails.length) await db.from("email_suppression").delete().in("email", mails).in("reason", ["replied no", "said no"]);
    await addNote(b.id, "Taken back: they didn't say no after all.");
    return ok({ undone: true, status });
  }
  // { id, action: "ig_old", on } they talked before on his old Instagram account
  if (b?.id && b.action === "ig_old") {
    await updateValuePlan(b.id, { ig_old: !!(b as { on?: boolean }).on });
    return ok({ ok: true });
  }
  // Nothing to answer in what they wrote (a thanks, an emoji, "ok"): it counts as handled and the follow-ups go on as if they had not written,
  // the next one two days on (markAnswered); an off-switch that is not Later comes off; the answer drafted for it goes (1 Dec 2026, Adam:
  // "more options here … like just continue with follow ups")
  if (b?.id && b.action === "keep_following") {
    const bb = b as { id: string; message_id?: string | null };
    const p = await getPerson(bb.id);
    if (!p) return fail("not found", 404);
    const now = new Date().toISOString();
    await markAnswered(bb.id, now);
    const v = (await getPerson(bb.id))!.value_plan;
    if (v.followups_off && !v.later) await updateValuePlan(bb.id, { followups_off: null });
    if (bb.message_id) await db.from("messages").delete().eq("id", bb.message_id).eq("contact_id", bb.id).eq("status", "draft");
    await addNote(bb.id, "Adam: nothing to answer in what they wrote, the follow-ups go on.");
    return ok({ ok: true });
  }
  // He takes them off himself (not their no): off the board, tag not-a-fit so no reply or press brings them back, nothing queued goes out
  // (feedback_removed_means_off_at_once: Folke Ward 1 Dec, Daniel Nash 1 Dec)
  if (b?.id && b.action === "not_a_fit") {
    const bb = b as { id: string; why?: string };
    const p = await getPerson(bb.id);
    if (!p) return fail("not found", 404);
    const why = String(bb.why ?? "").trim().slice(0, 200);
    await takeOffBoard(bb.id, `Not a fit (Adam, from Today)${why ? `: ${why}` : ""}`);
    const tags = (await getPerson(bb.id))!.tags;
    await updatePerson(bb.id, { tags: [...new Set([...tags, "not-a-fit"])] });
    await db.from("messages").update({ status: "cancelled" }).eq("contact_id", bb.id).eq("direction", "outbound").eq("status", "draft");
    await addNote(bb.id, `Adam removed them from the outreach: not a fit${why ? ` (${why})` : ""}. Nothing more goes out.`);
    return ok({ removed: true });
  }
  if (b?.id && b.action === "remove") {
    await takeOffBoard(b.id, "Not a fit: not worth chasing");
    return ok({ removed: true });
  }
  if (b?.id && (b.action === "fill" || b.action === "confirm" || b.action === "go")) {
    const bb = b as { id: string; action: string; text?: string; channel?: string; value?: string; yes?: boolean };
    const p = await getPerson(bb.id);
    if (!p) return fail("not found", 404);
    const patch: Record<string, unknown> = {};
    if (bb.action === "fill") Object.assign(patch, parseContact(String(bb.text ?? ""), p));
    if (bb.action === "confirm") {
      const unsure = (p.value_plan.channels?.unsure ?? []).filter((u) => !(u.channel === bb.channel && u.value === bb.value));
      if (bb.yes) Object.assign(patch, parseContact(unsureLink(String(bb.channel), String(bb.value ?? "")) ?? String(bb.value ?? ""), p));   // a bare handle read as nothing, so an X handle was dropped on "Yes"
      if (p.value_plan.channels) await updateValuePlan(bb.id, { channels: { ...p.value_plan.channels, unsure } });
    }
    if (Object.keys(patch).length) await updatePerson(bb.id, patch);
    const now = await getPerson(bb.id);
    const gaps = contactGaps(now as never, now?.value_plan.channels?.unsure ?? []);
    let queued = false;
    if (bb.action === "go" || !gaps.hold.length) {
      const at = new Date().toISOString();
      await updateValuePlan(bb.id, { contact_ok_at: at, contact_needed: null, ...(bb.action === "go" ? { contact_done_at: at } : {}) });
      if (now?.value_plan.contact_needed && now.value_plan.status === "queued") { await queueValue(bb.id); queued = true; }
    }
    return ok({ saved: Object.keys(patch), hold: bb.action === "go" ? [] : gaps.hold, flag: bb.action === "go" ? [] : gaps.flag, queued });
  }
  // their LinkedIn contact info, pasted by Adam: everything in it onto the card (never read by a machine: the account).
  // 2 Nov 2026: this box only knew emails and links, so the numbers he pasted were dropped while it said "saved". It now
  // reads a paste like the contact list does, and the paste itself stays on their timeline, so nothing can go missing.
  if (b?.id && b.action === "contact") {
    const text = String((b as { text?: string }).text ?? "").trim();
    const p = await getPerson(b.id);
    if (!p) return fail("not found", 404);
    if (text && !pasteHasAnything(text, p.market)) return ok({ unread: true });
    const patch = parseContact(text, p);
    if (Object.keys(patch).length) await updatePerson(b.id, patch);
    if (text) await addNote(b.id, `From their LinkedIn contact info:\n${text}`);
    await updateValuePlan(b.id, { li_contact_at: new Date().toISOString() });
    return ok({ saved: savedFromPaste(patch, p) });
  }
  if (b?.id && (b.action === "invited" || b.action === "accepted" || b.action === "uninvite")) {
    const now = new Date().toISOString();
    if (b.action === "invited") await updateValuePlan(b.id, { li_invited_at: now });
    // from a screenshot of his connections: someone he connected with outside the hub counts as invited too, or they would come up to connect again
    if (b.action === "accepted") await updateValuePlan(b.id, { li_accepted_at: now, ...((await getPerson(b.id))?.value_plan.li_invited_at ? {} : { li_invited_at: now }) });
    if (b.action === "uninvite") await updateValuePlan(b.id, { li_invited_at: undefined });
    return ok({ [b.action]: b.id });
  }
  if (!b?.id || typeof b.step !== "number" || !b.ch || !ALL_CHANNELS.includes(b.ch)) return fail("bad touch", 400);
  const p = await getPerson(b.id);
  if (!p) return fail("not found", 404);
  if (!p.value_plan.cadence && b.step >= LOOM_STEP) p.value_plan.cadence = { written_at: new Date().toISOString(), steps: [], done: {} };
  if (!p.value_plan.cadence) return fail("no sequence for this person", 404);
  const now = new Date().toISOString();
  // a follow-up after the Loom: L2:linkedin in the same record, so it stays on the day's list and Not sent can take it back
  const after = b.step >= LOOM_STEP ? b.step - LOOM_STEP : 0;
  const key = after ? `L${after}:${b.ch}` : `${b.step}:${b.ch}`;
  const done = { ...p.value_plan.cadence.done };
  // Couldn't send (DMs closed, no way to message them there): the round moves on, the platform is off their channels for good; Try again reopens it
  if (b.action === "cant" || b.action === "reopen") {
    const closed = (p.value_plan.closed_channels ?? []).filter((c) => c !== b.ch);
    if (b.action === "cant") {
      done[key] = { at: now, skipped: true, closed: true };
      await updateValuePlan(b.id, { cadence: { ...p.value_plan.cadence, done }, closed_channels: [...closed, b.ch] });
      if (b.step === 0) await markSentOn(b.id, b.ch, false, undefined, { message: true });
      await addNote(b.id, `Couldn't send on ${CH_LABEL[b.ch]}: closed for messages. Off their channels from now on.`);
      return ok({ closed: key });
    }
    delete done[key];
    await updateValuePlan(b.id, { cadence: { ...p.value_plan.cadence, done }, closed_channels: closed });
    return ok({ reopened: key });
  }
  if (b.action === "undo" && after) {
    const was = done[key]?.at;
    delete done[key];
    await dropSequence(b.id, b.ch, was);
    // the link this follow-up took to a new platform didn't go either
    if (was && done[`P:${b.ch}`]?.at === was) delete done[`P:${b.ch}`];
    const left = Object.entries(done).filter(([k, d]) => k.startsWith(`L${after}:`) && !d.skipped);
    // the last platform of this follow-up: it was never sent, it comes back up. The one before it says when the last one went out
    const before = Object.entries(done).filter(([k, d]) => k.startsWith(`L${after - 1}:`) && !d.skipped).map(([, d]) => d.at).sort().pop();
    const book = p.value_plan.book_line;
    const unbook = !left.length && book && !book.fu && book.sent_fu === after ? { book_line: { ...book, sent_fu: undefined } } : {};
    await updateValuePlan(b.id, { cadence: { ...p.value_plan.cadence!, done }, ...(left.length ? {} : { page_fu_n: after - 1, checkin_at: before }), ...unbook });
    return ok({ undone: key });
  }
  if (b.action === "undo") {
    await dropSequence(b.id, b.ch, done[key]?.at);
    delete done[key];
    // the only message in a free trial wasn't sent after all: nothing to leave
    const noTrial = b.ch === "other" && !!p.value_plan.co_trial_at && !Object.entries(done).some(([k, d]) => k.endsWith(":other") && !d.skipped);
    await updateValuePlan(b.id, { cadence: { ...p.value_plan.cadence, done }, ...(noTrial ? { co_trial_at: undefined } : {}) });
    if (b.step === 0) await markSentOn(b.id, b.ch, false, undefined, { message: true });
    return ok({ undone: key });
  }
  // the words that went out, as a short hash, and who sent them: the version every later number is read by (10 Nov 2026)
  const v = typeof b.body === "string" && b.body.trim() ? createHash("sha1").update(b.body.trim()).digest("hex").slice(0, 10) : undefined;
  const by = b.by === "sender" ? "sender" : "adam";
  done[key] = { at: now, ...(b.action === "skip" ? { skipped: true } : {}), ...(v ? { v, by } : {}) };
  // the name their chat showed when the sender wrote there: the inbox readers match replies by it (value_plan.chat_names)
  const named = typeof b.chat_name === "string" && b.chat_name.trim() && b.action !== "skip" ? { chat_names: { ...(p.value_plan.chat_names ?? {}), [b.ch]: b.chat_name.trim().slice(0, 80) } } : {};
  // the words on the record, whoever sent them: the card shows the whole conversation, the machine's follow-ups included
  if (b.action !== "skip" && typeof b.body === "string") await saveSequence(b.id, { ch: b.ch, text: b.body, at: now, subject: typeof (b as { subject?: unknown }).subject === "string" ? (b as { subject?: string }).subject : null });
  if (after) {
    const v = p.value_plan;
    const extra: Partial<typeof v> = {};
    if (b.action !== "skip") {
      // the page link went on a platform it had never been on (9 Nov 2026): recorded, so the next follow-up there is a normal one. The page's own platform is
      // written down first when nothing says it yet (pages sent before 6 Nov), or it would drop out of where the follow-ups go (lib/looms loomChannels)
      const on = pageChannels(v);
      if (on.length && !on.includes(b.ch)) {
        const went = pageWentOn(v);
        if (went && !Object.keys(done).some((k) => k.startsWith("P:"))) done[`P:${went}`] = { at: v.page_sent_at ?? now };
        done[`P:${b.ch}`] = { at: now };
      }
      // Adam's own sentence rides on the next follow-up, once: this is the one it went out in
      if (v.book_line && !v.book_line.fu && !v.book_line.sent_fu && after === (v.page_fu_n ?? 0) + 1) extra.book_line = { ...v.book_line, sent_fu: after };
    }
    await updateValuePlan(b.id, { cadence: { ...v.cadence!, done }, ...((v.page_fu_n ?? 0) < after ? { page_fu_n: after, checkin_at: now } : {}), ...extra, ...named });
    await db.from("contacts").update({ last_outbound_at: now, updated_at: now }).eq("id", b.id);
    return ok({ done: key });
  }
  // sent in a free trial: he joined it, so it goes on the list to leave
  const joinedTrial = b.ch === "other" && b.action !== "skip" && !!p.value_plan.co_trial && !p.value_plan.co_trial_at;
  await updateValuePlan(b.id, { cadence: { ...p.value_plan.cadence, done }, ...(joinedTrial ? { co_trial_at: now } : {}), ...named });
  if (b.action !== "skip") {
    // a Send today first message is a message on every channel, LinkedIn included (not the connect)
    if (b.step === 0) await markSentOn(b.id, b.ch, true, now, { message: true });
    else await db.from("contacts").update({ last_outbound_at: now, updated_at: now }).eq("id", b.id);
  }
  return ok({ done: key });
});
