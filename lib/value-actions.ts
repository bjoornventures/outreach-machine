// Value-plan moves shared by the API route and the machine (the Gmail check), so a tick by hand and
// a tick from evidence do exactly the same thing.

import { db } from "@/lib/db";
import { addNote, getPerson, updatePerson, updateValuePlan, type PersonDetail } from "@/lib/people";
import { getStep } from "@/lib/playbook";
import { AFTER_YES, FIRST_TEMPLATE, FIRST_NO_CLIP, FIRST_CAROUSEL, asCarousel, carouselFollowups, FU1_PURPOSE, FU2_TEMPLATE, OPT_OUT, SUBJECT, SUBJECT_NO_CLIP, langOf, noClipFollowups, templateStep, withCurrentOptOut, withoutSignOff, type Lang } from "@/lib/outreach-templates";
import { clipUrl } from "@/lib/value-page";
import { ensurePageSlug } from "@/lib/value-publish";
import { dayOf, withoutOptOut } from "@/lib/cadence";
import { answeredPatch, autoReplyPatch, carouselReady, sanitizePlan, wakePatch, type ValuePlan } from "@/lib/value-plan";

/**
 * One channel ticked or unticked. The first tick of an unsent opener IS the send: the card moves to
 * Sent, the draft message is marked sent, last contact is stamped.
 */
export async function markSentOn(id: string, channel: string, on: boolean, at = new Date().toISOString(), opts: { message?: boolean } = {}): Promise<ValuePlan | null> {
  const cur = await getPerson(id);
  if (!cur) return null;
  const sent_on = { ...(cur.value_plan.sent_on ?? {}) };
  // a LinkedIn MESSAGE from Send today (after they accepted) is a real send; sent_on.linkedin stays the connect
  const liMessage = channel === "linkedin" && !!opts.message;
  if (!liMessage) { if (!on) delete sent_on[channel]; else sent_on[channel] = at; }
  // a LinkedIn tick is the CONNECT (no note), not a message: it never moves the card to Sent (Adam, 30 Oct, on Carl:
  // "I just sent the connection … I didn't actually send any message, so he shouldn't be in the sent tab")
  if (channel === "linkedin" && !liMessage) return updateValuePlan(id, { sent_on, li_invited_at: on ? (cur.value_plan.li_invited_at ?? at) : undefined });
  const unmail = channel === "email" && !on ? { gmail_seen_at: undefined, email_unseen: undefined } : {};
  if (!on) {
    // Undo of the only opener that went out: the card goes back where it was (31 Oct 2026 review: it stayed in Sent,
    // the reply check ran from a send that never happened, and it showed again under Morning's new clips)
    const stillSent = Object.keys(sent_on).some((k) => k !== "linkedin")
      || Object.entries(cur.value_plan.cadence?.done ?? {}).some(([k, d]) => k.startsWith("0:") && !d.skipped);
    if (!stillSent && cur.value_plan.status === "sent") {
      if (cur.value_plan.message_id) await db.from("messages").update({ status: "draft" }).eq("id", cur.value_plan.message_id).eq("status", "sent");
      return updateValuePlan(id, { sent_on, status: cur.value_plan.approved_at ? "approved" : "ready", sent_at: undefined, ...unmail });
    }
  }
  const first = on && ["queued", "preparing", "ready", "approved", "failed"].includes(cur.value_plan.status);
  // The opener draft is a record of ONE platform's words (30 Nov 2026 audit: the Instagram draft was marked sent the moment the EMAIL went, then the
  // real Instagram send wrote its own row, so 77 people since 15 Nov showed the first message twice on Instagram, which the conversation check reads
  // as "already said"). Now the draft is only touched by a send on its own platform: kept as the record when nothing else wrote one (a tick by hand,
  // Gmail seen), dropped when the send wrote its own row.
  if (on && cur.value_plan.message_id) {
    const norm = (c: string | null | undefined) => String(c ?? "").replace(/_dm$/, "");
    const { data: d } = await db.from("messages").select("id,channel").eq("id", cur.value_plan.message_id).eq("status", "draft").maybeSingle();
    if (d && norm((d as { channel: string }).channel) === norm(channel)) {
      const since = new Date(Date.parse(at) - 10 * 60_000).toISOString();
      const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", id).eq("direction", "outbound").eq("status", "sent")
        .in("channel", [norm(channel), `${norm(channel)}_dm`]).gte("occurred_at", since).neq("id", (d as { id: string }).id);
      if (count) await db.from("messages").delete().eq("id", (d as { id: string }).id).eq("status", "draft");
      else await db.from("messages").update({ status: "sent", occurred_at: at }).eq("id", (d as { id: string }).id).eq("status", "draft");
    }
  }
  if (first) {
    if (cur.value_plan.asset_id) await db.from("value_assets").update({ status: "sent", updated_at: at }).eq("id", cur.value_plan.asset_id);
  }
  if (on) await db.from("contacts").update({ last_outbound_at: at, updated_at: at }).eq("id", id);
  return updateValuePlan(id, first ? { sent_on, status: "sent", sent_at: at } : { sent_on, ...unmail });
}

/**
 * "Make the value for this person": one Prepare value work order for the Mac, and queued_at so the
 * card sits in Create value. Shared by the board's drag (POST /api/people/:id/value) and the sourcer,
 * which queues everyone it finds (29 Oct 2026, Adam: "I don't need to touch anything … only have that
 * as a review step with the video").
 */
export async function queueValue(id: string, opts: { force?: boolean; video?: string } = {}): Promise<{ queued: string; already: boolean }> {
  const person = await getPerson(id);
  if (!person) throw new Error("not found");
  const { data: open } = await db.from("work_orders").select("id").eq("contact_id", id).ilike("title", "Prepare value for %").in("status", ["running"]).limit(1);
  if (open?.length) return { queued: open[0].id, already: true };
  const { data, error } = await db.from("work_orders").insert({
    contact_id: id, account_id: person.account?.id ?? null,
    title: `Prepare value for ${person.full_name ?? "this person"}`,
    steps: [
      { label: person.youtube_url ? "Cut the clip from their video" : "Read their presence", done: false },
      { label: "Write the Loom outline and the first message", done: false },
    ],
    status: "running", needs: "worker", blocked_reason: opts.video ? `video ${opts.video}` : opts.force ? "force" : null,
    // Swedes first (30 Nov 2026: two new Swedes waited behind 14 English orders from 4 Nov). The worker takes the oldest created_at, so a
    // Swedish order is dated 120 days back: ahead of every English one, still first-come among the Swedes.
    ...(person.market !== "en" ? { created_at: new Date(Date.now() - 120 * 86_400_000).toISOString() } : {}),
  }).select("id").single();
  if (error) throw new Error(error.message);
  // queued_at marks "value asked for": the Pipeline's Create value column (a bare "queued" is Not started)
  await updateValuePlan(id, { status: "queued", error: null, queued_at: new Date().toISOString() });
  return { queued: data.id, already: false };
}

/**
 * Off the board: the card parks as "no" with the reason on it (a run of the same reason means the sourcer needs fixing).
 * The row stays, so the sourcer's dedupe never brings them back.
 */
export async function takeOffBoard(id: string, feedback: string): Promise<ValuePlan> {
  const person = await getPerson(id);
  if (!person) throw new Error("not found");
  await updatePerson(id, { tags: [...person.tags.filter((t) => t !== "candidate"), "rejected"] });
  // no_at: when they said no, so Send today's "Said no today" is today's and not every old no the Mac touched since (updated_at moves with any write)
  return updateValuePlan(id, { status: "no", feedback, contact_needed: null, no_at: new Date().toISOString() });
}

/**
 * A yes: they join the CRM, and the Mac writes their leaks, bio, pinned reel and Loom lines again with today's rules, so the Loom card
 * is ready by the time he records (2 Nov 2026: "add all the people that say yes to the CRM").
 * The two extra reels are no longer cut here: the page carries their one video, and the extra two are made when they book, for the call
 * (9 Nov 2026, Adam: "update that so we only send one"; what he told Alessandro on 8 Nov: "save those for the actual call instead").
 */
export async function afterYes(id: string): Promise<void> {
  const person = await getPerson(id);
  if (!person) return;
  if (person.relationship === "lead") await updatePerson(id, { relationship: "prospect" });
  await queueRewrite(id, person.full_name, { relang: true });
}

/** A booking: the two extra reels for the call, if they have a clip and don't have them yet (9 Nov 2026). Never throws: the booking stands either way. */
export async function afterBooked(id: string): Promise<void> {
  try {
    const person = await getPerson(id);
    if (!person?.value_plan.asset_url || (person.value_plan.more_clips?.length ?? 0) >= 2) return;
    await queueMoreReels(id, person.full_name);
  } catch { /* the reels are a bonus for the call; the booking is what matters */ }
}

/** Two more reels on their page. In the normal queue: a clip takes minutes, and the page does not wait for them. */
export async function queueMoreReels(id: string, name: string | null): Promise<void> {
  const { data: open } = await db.from("work_orders").select("id").eq("contact_id", id).ilike("title", "Cut more reels for %").eq("status", "running").limit(1);
  if (open?.length) return;
  const { error } = await db.from("work_orders").insert({ contact_id: id, title: `Cut more reels for ${name ?? "this person"}`, steps: [{ label: "Two more reels from their video", done: false }], status: "running", needs: "worker" });
  if (error) throw new Error(error.message);
}

/** They answered: the card goes to Replied (Loom owed), the reply is kept on the plan. */
export async function markReplied(id: string, reply: { channel: string; at: string; snippet: string; from?: string | null }): Promise<ValuePlan> {
  await db.from("contacts").update({ last_inbound_at: reply.at, updated_at: new Date().toISOString() }).eq("id", id);
  const cur = await getPerson(id);
  // already past the yes (pressed the button, or the page is out): this is their answer, it shows on the Looms tab (4 Nov 2026)
  if (cur && ["yes", "loom_owed", "page_live", "booked"].includes(cur.value_plan.status)) return updateValuePlan(id, { reply });
  // Adam took him off himself as not a fit (tag "not-a-fit"): a reply is kept on the card, nothing starts, no Loom is owed
  // (1 Dec 2026, Folke Ward came back to the Looms tab after Adam had removed him: "I told you to remove him")
  if (cur?.tags.includes("not-a-fit")) return updateValuePlan(id, { reply });
  // taken off the board and they write back after all: they are back on it
  if (cur?.tags.includes("rejected")) await updatePerson(id, { tags: cur.tags.filter((t) => t !== "rejected") });
  const plan = await updateValuePlan(id, { status: "loom_owed", yes_at: reply.at, reply });
  if (!cur?.tags.includes("test")) await afterYes(id);
  return plan;
}

/**
 * He answered what they wrote (from Gmail, the Answered button, or I sent it), in any status. 6 Nov 2026, Adam: "I have answered Rhys Pryce … but still
 * there in the follow up tab, please just fix so it can work effortlessly": the card stops saying they wrote back, and an older message of theirs never counts
 * as a new reply again. 12 Nov 2026, Adam: the follow-ups are for when they don't reply, and after his answer they carry on if they go quiet: the count stays
 * and the next one, before or after the Loom, comes two days after his answer (lib/value-plan answeredPatch has every case).
 */
export async function markAnswered(id: string, at: string): Promise<void> {
  const p = await getPerson(id);
  const v = p?.value_plan;
  if (!p || !v) return;
  const patch = answeredPatch(v, at);
  if (!patch) return;
  await updateValuePlan(id, patch);
  await db.from("contacts").update({ last_outbound_at: at, updated_at: new Date().toISOString() }).eq("id", id);
}

/**
 * A machine's reply that was filed as theirs (lib/value-plan autoReplyPatch): off the card; on the record the row becomes a note, so nobody is
 * waiting for an answer to it; the answer drafted for it goes. The rounds are untouched and nothing is marked answered.
 */
export async function releaseAutoReply(id: string, inbound: { id?: string | null; text: string; why: string }): Promise<void> {
  const p = await getPerson(id);
  const v = p?.value_plan;
  if (!p) return;
  const patch = v ? autoReplyPatch(v, inbound.text) : null;
  if (patch) await updateValuePlan(id, patch);
  if (!inbound.id) return;
  const { data: row } = await db.from("messages").select("id,channel,body,direction").eq("id", inbound.id).eq("contact_id", id).maybeSingle();
  const m = row as { id: string; channel: string; body: string | null; direction: string } | null;
  if (!m || m.direction !== "inbound") return;
  const where = m.channel.replace(/_dm$/, "");
  await db.from("messages").update({ direction: "note", channel: "note", status: "sent", body: `Automatic reply on ${where}, not an answer (${inbound.why}): "${(m.body ?? "").replace(/\s+/g, " ").trim().slice(0, 400)}". Nothing to answer; the follow-ups go on.` }).eq("id", m.id);
  // the answer the Mac drafted for it (never sent) goes with it
  const { data: orders } = await db.from("work_orders").select("id,steps").eq("contact_id", id).eq("blocked_reason", `talk ${m.id}`).limit(5);
  const drafts = ((orders ?? []) as { steps: { answer?: { replies?: { id?: string | null }[] | null } | null }[] | null }[]).flatMap((o) => (o.steps?.[1]?.answer?.replies ?? []).map((r) => r.id)).filter((x): x is string => !!x);
  if (drafts.length) await db.from("messages").delete().in("id", drafts).eq("contact_id", id).eq("status", "draft");
}

/**
 * The day he said he'd get back in touch has come (Later, 11 Nov 2026), or an off-switch has reached its end date: the follow-ups are back on by
 * themselves, their reply no longer holds them, and the card says so (12 Nov 2026: nothing may silently die). The reminder for that day stays.
 * On the Mac's 5-minute tick (app/api/cron/value). Returns who came back.
 */
export async function wakeLater(now = new Date()): Promise<string[]> {
  const [later, off] = await Promise.all([
    db.from("contacts").select("id,full_name,later:value_plan->later,off:value_plan->followups_off").eq("dream100", true).lte("value_plan->later->>until", dayOf(now)),
    db.from("contacts").select("id,full_name,later:value_plan->later,off:value_plan->followups_off").eq("dream100", true).not("value_plan->followups_off->>at", "is", null),
  ]);
  const error = later.error ?? off.error;
  if (error) throw new Error(error.message);
  type Row = { id: string; full_name: string | null; later: unknown; off: unknown };
  const rows = new Map(([...(later.data ?? []), ...(off.data ?? [])] as Row[]).map((r) => [r.id, r]));
  const woke: string[] = [];
  for (const r of rows.values()) {
    // a look at the two small fields first; the whole card only for those whose day has come
    if (!wakePatch(sanitizePlan({ later: r.later, followups_off: r.off }), now)) continue;
    const p = await getPerson(r.id);
    const w = p ? wakePatch(p.value_plan, now) : null;
    if (!p || !w) continue;
    await updateValuePlan(r.id, w.patch);
    await addNote(r.id, w.later ? "Back from Later." : `Follow-ups back on${w.why ? ` (they were off: ${w.why})` : ""}.`);
    woke.push(p.full_name ?? r.id);
  }
  return woke;
}

/**
 * The words that come straight from the Process page's templates: the first message and every follow-up with exact words
 * (a null follow-up is the line Claude writes). The link is always /c/<slug> on his domain, never the storage URL
 * (2 Nov 2026, Adam: "I don't want the Supabase link").
 */
export async function templateWords(person: PersonDetail, plan: ValuePlan, lang: Lang) {
  const [msgRow, fuRow] = await Promise.all([getStep("message").catch(() => null), getStep("followups").catch(() => null)]);
  const all = fuRow?.sequence?.length ? fuRow.sequence : [{ day: 1, channel: "Any", what: FU1_PURPOSE }, { day: 2, channel: "Any", what: "The close", ...FU2_TEMPLATE }];
  // T35: a carousel-first card speaks of the carousel even though a clip exists
  // T38: a breakdown-first card goes in his own no-clip words even though a clip exists (English nos read the clip as an editor pitch)
  const breakdownOnly = plan.gift_first === "breakdown";
  const clip = !breakdownOnly && !!plan.asset_url && !(plan.gift_first === "carousel" && carouselReady(plan));
  // no video, but a carousel he cleared: the same words with the carousel in the video's place (27 Nov 2026)
  const carousel = !breakdownOnly && !clip && carouselReady(plan);
  // no video could be made: nothing after the first message may speak of one either (outreach-templates noClipFollowups)
  const fus = clip ? all : carousel ? carouselFollowups(all, lang) : noClipFollowups(all, lang);
  const slug = clip || carousel ? plan.page_slug ?? (await ensurePageSlug(person.id)) : null;
  const vars = {
    name: person.first_name || (person.full_name ?? "").trim().split(/\s+/)[0] || "",
    video: plan.brief?.title ?? plan.source_title ?? null,
    link: slug ? clipUrl(slug) : null,
  };
  // a subject may carry {name}; with no name known the words before it just go
  const videoSubject = (lang === "sv" ? msgRow?.templates?.subject_sv : msgRow?.templates?.subject_en) || SUBJECT[lang];
  const subjectTpl = clip ? videoSubject : carousel ? asCarousel(videoSubject, lang) : SUBJECT_NO_CLIP[lang];
  const subject = vars.name ? subjectTpl.replace(/\{name\}/g, vars.name) : subjectTpl.replace(/\{name\},?\s*/g, "");
  const firstTpl = clip ? msgRow?.templates?.[lang] || FIRST_TEMPLATE[lang] : carousel ? (msgRow?.templates?.[lang] ? asCarousel(msgRow.templates[lang] as string, lang) : FIRST_CAROUSEL[lang]) : FIRST_NO_CLIP[lang];
  const first = templateStep(firstTpl, lang, { ...vars, video: carousel ? null : vars.video }, "First message", subject);
  const followups = fus.map((f, i) => { const t = f[lang]; return t ? templateStep(t, lang, vars, `Follow-up ${i + 1}`, null) : null; });
  return { fus, vars, first, followups };
}

/**
 * The carousel round (30 Nov 2026, Adam: "send to a lot more people now … the same kind of results as we did with the videos"): someone who
 * got the video and never answered gets his carousel as a new gift, in the carousel first-message words he already cleared (Tage Boyd's,
 * 29 Nov). Every link opens the carousel, not the old video (?gift=carousel on /c/<slug>/<via>).
 */
export async function carouselRoundStep(person: PersonDetail, plan: ValuePlan, lang: Lang) {
  const msgRow = await getStep("message").catch(() => null);
  const tpl = msgRow?.templates?.[lang] ? asCarousel(msgRow.templates[lang] as string, lang) : FIRST_CAROUSEL[lang];
  const slug = plan.page_slug ?? (await ensurePageSlug(person.id));
  const base = clipUrl(slug);
  const name = person.first_name || (person.full_name ?? "").trim().split(/\s+/)[0] || "";
  const s = templateStep(tpl, lang, { name, video: null, link: base }, "Carousel gift", null);
  const esc = base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = (t: string) => t.replace(new RegExp(`${esc}/([a-z]{1,3})\\b`, "g"), "$&?gift=carousel");
  return {
    ...s, gift: "carousel" as const, dm: s.dm ? tag(s.dm) : null,
    by: Object.fromEntries(Object.entries(s.by ?? {}).map(([ch, t]) => [ch, tag(t as string)])),
    email: s.email ? { subject: null, body: tag(withoutOptOut(s.email.body)) } : null,
  };
}

/** Store the sequence; its first step IS the opener on the card (the DM) and the email, so every view agrees. */
export async function saveCadence(contactId: string, c: NonNullable<ValuePlan["cadence"]>): Promise<ValuePlan> {
  const first = c.steps[0];
  const cur = (await getPerson(contactId))?.value_plan;
  if (cur?.message_id && first?.dm) await db.from("messages").update({ body: first.dm }).eq("id", cur.message_id).eq("status", "draft");
  return updateValuePlan(contactId, {
    cadence: { ...c, done: cur?.cadence?.done ?? c.done },
    ...(first?.dm ? { message: { channel: cur?.message?.channel ?? "instagram_dm", subject: null, body: first.dm } } : {}),
    ...(first?.email ? { channel_copy: { email: { subject: first.email.subject ?? "", body: first.email.body } } } : {}),
  });
}

/**
 * The card's words follow the templates again, at once and without Claude (his follow-up line stays). A round that has gone out on
 * any channel is never touched; the rounds still to come follow along, so a card already started gets a new template too.
 * 2 Nov 2026: cards kept the words from the day they were written, so an edit on the Process page left some on the old ones.
 */
export async function refreshWords(id: string, lang?: Lang): Promise<boolean> {
  const person = await getPerson(id);
  const plan = person?.value_plan;
  if (!person || !plan?.cadence?.steps.length || !["ready", "approved", "sent"].includes(plan.status)) return false;
  const done = Object.keys(plan.cadence.done ?? {});
  const wentOut = (i: number) => done.some((k) => k.startsWith(`${i}:`)) || (i === 0 && Object.keys(plan.sent_on ?? {}).some((k) => k !== "linkedin"));
  // one language per person (langOf): the list, or the one he picked by hand
  const language = lang ?? langOf({ market: person.market, language: person.language, lang_locked: plan.lang_locked });
  const { first, followups } = await templateWords(person, plan, language);
  // the line Claude wrote stays, with the same way out as every other email
  const kept = (s: (typeof plan.cadence.steps)[number]) => {
    if (!s.email) return s;
    const body = withCurrentOptOut(withoutSignOff(s.email.body), language);
    return { ...s, email: { ...s.email, body: body.includes(OPT_OUT[language]) ? body : `${body}\n\n${OPT_OUT[language]}` } };
  };
  // a round that went out on one platform: what went out stays, the platforms still to come get today's words (their own link, the new subject)
  const wentOutOn = (i: number, ch: string) => !!plan.cadence!.done?.[`${i}:${ch}`] || (i === 0 && ch !== "linkedin" && !!plan.sent_on?.[ch]);
  const merged = (s: (typeof plan.cadence.steps)[number], fresh: (typeof plan.cadence.steps)[number] | null | undefined, i: number) => (fresh ? {
    ...s, by: { ...(s.by ?? {}), ...Object.fromEntries(Object.entries(fresh.by ?? {}).filter(([ch]) => !wentOutOn(i, ch))) }, email: wentOutOn(i, "email") ? s.email : fresh.email,
  } : s);
  const steps = plan.cadence.steps.map((s, i) => { if (s.gift) return s; const fresh = i === 0 ? first : followups[i - 1]; return wentOut(i) ? merged(s, fresh, i) : fresh ?? kept(s); });
  // a follow-up he added on the Follow-ups page joins the card; one he removed goes, unless it already went out
  // a gift round stays last, after any follow-up he added
  const gifts = steps.filter((s) => s.gift), plain = steps.filter((s) => !s.gift);
  for (let i = plain.length; i <= followups.length; i++) { const fresh = followups[i - 1]; if (fresh) plain.push(fresh); }
  const keptPlain = plain.filter((_, i) => i <= followups.length || wentOut(i));
  await saveCadence(id, { ...plan.cadence, steps: [...keptPlain, ...gifts] });
  await updateValuePlan(id, { after_yes: { channel: plan.message?.channel ?? "instagram_dm", subject: null, body: AFTER_YES[language] } });
  return true;
}

/** Every card still in its rounds, after a template changed on the Process page. */
export async function refreshUnsentWords(): Promise<number> {
  const { data, error } = await db.from("contacts").select("id,status:value_plan->>status").eq("dream100", true);
  if (error) throw new Error(error.message);
  const ids = ((data ?? []) as unknown as { id: string; status: string | null }[]).filter((r) => r.status === "ready" || r.status === "approved" || r.status === "sent").map((r) => r.id);
  let done = 0;
  for (let i = 0; i < ids.length; i += 5) done += (await Promise.all(ids.slice(i, i + 5).map((id) => refreshWords(id)))).filter(Boolean).length;
  return done;
}

/** "Rewrite words for X" at the front of the Mac's queue. relang: the breakdown, bio and pinned reel are redone in their language too. */
export async function queueRewrite(id: string, name: string | null, opts: { relang?: boolean } = {}): Promise<void> {
  const reason = opts.relang ? "relang" : null;
  const { data: open } = await db.from("work_orders").select("id").eq("contact_id", id).ilike("title", "Rewrite words for %").eq("status", "running").limit(1);
  if (open?.length) { if (reason) await db.from("work_orders").update({ blocked_reason: reason }).eq("id", open[0].id); return; }
  const { error } = await db.from("work_orders").insert({
    contact_id: id, title: `Rewrite words for ${name ?? "this person"}`, steps: [{ label: "Write the message and the email again", done: false }],
    status: "running", needs: "worker", blocked_reason: reason, created_at: new Date(Date.UTC(2026, 8, 1)).toISOString(),
  });
  if (error) throw new Error(error.message);
}

/**
 * Adam's choice of language for one person (2 Nov 2026, Niklas Sandberg: "should be in Swedish, so I need to be able to change").
 * The template words flip at once; the Mac redoes what Claude writes (the follow-up line, the breakdown, the bio) within minutes.
 */
export async function switchLanguage(id: string, lang: Lang): Promise<void> {
  const person = await getPerson(id);
  if (!person) throw new Error("not found");
  if ((person.language === "en" ? "en" : "sv") === lang && person.value_plan.lang_locked) return;
  const { error } = await db.from("contacts").update({ language: lang, updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new Error(error.message);
  await updateValuePlan(id, { lang_locked: true });
  await refreshWords(id, lang);
  await queueRewrite(id, person.full_name, { relang: true });
}
