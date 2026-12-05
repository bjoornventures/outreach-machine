// The Looms tab's list (4 Nov 2026). Everyone who pressed the button or said yes, both lists: the Loom to record, the page to send, the follow-ups due.
// Hosted-safe: database only.
import { db } from "@/lib/db";
import { channelOrder, channelProfiles, getStep } from "@/lib/playbook";
import { channelsOf, CH_LABEL, type Ch } from "@/lib/cadence";
import { chatLinks } from "@/lib/send-links";
import { PAGE_READY, SUBJECT, afterLoomPlan, langOf } from "@/lib/outreach-templates";
import { BUTTON_LABEL, CH_OF, chOfReply, homeChannels, isVia, linkFor, loomStep, replyOnly, replyWords } from "@/lib/press-flow";
import { sanitizePlan, type ValuePlan } from "@/lib/value-plan";
import { isCurrentNotes, notesText, scenarioOf } from "@/lib/loom-notes";
import { PLATFORM_NAME, type Platform } from "@/lib/page-steps";
import { LOOM_TEMPLATE_VERSION, LOOM_VERSIONS, loomVersionLabel } from "@/lib/loom-version";

const CH_LABEL_OF = (p: Platform) => PLATFORM_NAME[p]?.en ?? p;
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://hub.yourbrand.example").replace(/\/+$/, "");

/**
 * Everyone he can add by hand when they wrote back without pressing the button (4 Nov 2026, Simon Hart on LinkedIn: "he doesn't get into the Looms tab. So I need
 * to be able to add him there manually"). A name, which list, where he has messaged them. People he has messaged come first. Booked people are past this list.
 */
export async function loomsPeople() {
  const { data, error } = await db.from("contacts")
    .select("id,full_name,company,market,tags,status:value_plan->>status,sent_on:value_plan->sent_on,done:value_plan->cadence->done")
    .eq("dream100", true);
  if (error) throw new Error(error.message);
  type Row = { id: string; full_name: string | null; company: string | null; market: string | null; tags: string[] | null; status: string | null; sent_on: Record<string, string> | null; done: Record<string, { skipped?: boolean }> | null };
  const people = ((data ?? []) as unknown as Row[]).filter((r) => r.status !== "booked").map((r) => ({
    id: r.id, name: r.full_name ?? "Someone", company: r.company, lang: r.market === "en" ? "en" : "sv", test: (r.tags ?? []).includes("test"), status: r.status ?? "",
    // sent_on.linkedin is the connect, a LinkedIn message is in the rounds
    sentOn: [...new Set([...Object.keys(r.sent_on ?? {}).filter((k) => k !== "linkedin"), ...Object.entries(r.done ?? {}).filter(([, d]) => !d.skipped).map(([k]) => k.split(":")[1])])],
  }));
  return people.sort((a, b) => Number(!a.sentOn.length) - Number(!b.sentOn.length) || a.name.localeCompare(b.name));
}

/** Every platform he can message them on: the "Or send it on" row on the Looms card (6 Nov 2026), and where the follow-ups go when no one platform is theirs. */
export function reachOf(r: Record<string, unknown>, v: ValuePlan, order: Ch[]): Ch[] {
  return channelsOf({ ...(r as object), linkedin_accepted: !!v.li_accepted_at, community_accepted: !!v.co_accepted_at && !v.co_paid, community_trial: !!v.co_trial && !v.co_left_at, closed: v.closed_channels } as never, order);
}

/**
 * Where the Loom, the page and the follow-ups go: the one platform they used, plus WhatsApp if there's a number. Never a platform he marked Couldn't send.
 * The page went out somewhere else because they asked for it there (P:email in the done list; Arvid Nash asked on Instagram for it by email, 6 Nov 2026):
 * the follow-ups go there from then on.
 */
export function loomChannels(r: Record<string, unknown>, v: ValuePlan, order: Ch[]): Ch[] {
  const wa = String(r.whatsapp ?? "").replace(/[^\d]/g, "");
  const closed = v.closed_channels ?? [];
  const pageOn = Object.entries(v.cadence?.done ?? {}).filter(([k, d]) => k.startsWith("P:") && !d.skipped).map(([k]) => k.slice(2) as Ch);
  const there = [...new Set([...pageOn, ...(pageOn.length && wa ? ["whatsapp" as Ch] : [])])].filter((c) => !closed.includes(c));
  if (there.length) return there;
  const chans = (homeChannels({ pressedVia: v.pressed?.via ?? null, replyOn: v.reply?.channel, sentOn: Object.keys(v.sent_on ?? {}), hasWhatsapp: !!wa }) as Ch[]).filter((c) => !closed.includes(c));
  return chans.length ? chans : reachOf(r, v, order);
}

export async function loomsData() {
  const [profiles, order, reply] = await Promise.all([channelProfiles(), channelOrder(), getStep("reply")]);
  // the numbers need a few fields of everyone, the cards all of the few past the yes: value_plan is large, and loading it for all 170 took 7 seconds a page.
  // Booked and Not interested only matter once a Loom was recorded (the "Looms you've recorded" list): the rest stay in the database (7 Nov 2026).
  const CARD = "id,full_name,first_name,company,market,language,tags,email,emails,instagram_handle,linkedin_url,facebook_url,whatsapp,x_handle,links,value_plan";
  const [counted, cards, closed] = await Promise.all([
    db.from("contacts").select("market,tags,status:value_plan->>status,sent_at:value_plan->>sent_at,sent_on:value_plan->sent_on,page_opens:value_plan->page_opens,pressed:value_plan->pressed,reply:value_plan->reply,page_sent_at:value_plan->>page_sent_at,loom_id:value_plan->>loom_id,loom_version:value_plan->>loom_version,value_opens:value_plan->value_opens,loom_played_at:value_plan->>loom_played_at,loom_watched:value_plan->loom_watched,cal_seen_at:value_plan->>cal_seen_at").eq("dream100", true),
    db.from("contacts").select(CARD).eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed", "page_live"]),
    db.from("contacts").select(CARD).eq("dream100", true).in("value_plan->>status", ["booked", "no"]).not("value_plan->>loom_id", "is", null),
  ]);
  if (counted.error) throw new Error(counted.error.message);
  if (cards.error) throw new Error(cards.error.message);
  if (closed.error) throw new Error(closed.error.message);
  const rows = [...(cards.data ?? []), ...(closed.data ?? [])] as Record<string, unknown>[];
  const { data: open } = await db.from("work_orders").select("contact_id").ilike("title", "Rewrite words for %").eq("status", "running");
  const writing = new Set(((open ?? []) as { contact_id: string }[]).map((o) => o.contact_id));
  // the latest extra-reels order and the latest steps order per person: still going (since when), or why it could not
  type Order = { contact_id: string; status: string; blocked_reason: string | null; created_at: string };
  const latest = (list: Order[] | null) => { const m = new Map<string, Order>(); for (const o of list ?? []) if (!m.has(o.contact_id)) m.set(o.contact_id, o); return m; };
  const ids = rows.map((r) => String(r.id));
  const [{ data: reelRows }, { data: stepRows }] = ids.length ? await Promise.all([
    db.from("work_orders").select("contact_id,status,blocked_reason,created_at").ilike("title", "Cut more reels for %").in("contact_id", ids).order("created_at", { ascending: false }),
    db.from("work_orders").select("contact_id,status,blocked_reason,created_at").ilike("title", "Write steps for %").in("contact_id", ids).order("created_at", { ascending: false }),
  ]) : [{ data: [] }, { data: [] }];
  const reelOrder = latest(reelRows as Order[] | null), stepOrder = latest(stepRows as Order[] | null);

  const record: unknown[] = [], send: unknown[] = [], recorded: { at: string }[] = [];
  const blank = () => ({ sent: 0, opened: 0, pressed: 0, replied: 0, paged: 0, booked: 0 });
  const numbers = { sv: blank(), en: blank() };
  const pressedOn: Record<string, number> = {};
  const now = new Date();

  type Counted = {
    market: string | null; tags: string[] | null; status: string | null; sent_at: string | null; sent_on: Record<string, string> | null; page_opens: Record<string, string> | null; pressed: { via?: keyof typeof CH_OF | null } | null; reply: unknown; page_sent_at: string | null;
    loom_id: string | null; loom_version: string | null; value_opens: Record<string, string> | null; loom_played_at: string | null; loom_watched: number | null; cal_seen_at: string | null;
  };
  // THE SPLIT TEST (9 Nov 2026): one funnel per Loom script version, everyone whose page with the Loom went out. Each step is a person who got at least that far.
  const blankStep = () => ({ sent: 0, opened: 0, played: 0, ended: 0, cal: 0, booked: 0 });
  const byVersion = new Map<string, ReturnType<typeof blankStep>>([[LOOM_TEMPLATE_VERSION, blankStep()]]);
  for (const c of (counted.data ?? []) as unknown as Counted[]) {
    if ((c.tags ?? []).includes("test")) continue;
    if (c.loom_id && c.page_sent_at) {
      const key = c.loom_version ?? "";
      const f = byVersion.get(key) ?? blankStep();
      byVersion.set(key, f);
      f.sent++;
      if (Object.keys(c.value_opens ?? {}).length || c.loom_played_at || c.cal_seen_at) f.opened++;
      if (c.loom_played_at) f.played++;
      if ((c.loom_watched ?? 0) >= 100) f.ended++;
      if (c.cal_seen_at) f.cal++;
      if (c.status === "booked") f.booked++;
    }
    const n = numbers[c.market === "en" ? "en" : "sv"];
    if (c.sent_at || Object.keys(c.sent_on ?? {}).some((k) => k !== "linkedin")) n.sent++;
    if (Object.keys(c.page_opens ?? {}).length) n.opened++;
    if (c.pressed) { n.pressed++; const on = c.pressed.via ? CH_LABEL[CH_OF[c.pressed.via]] : "Old link"; pressedOn[on] = (pressedOn[on] ?? 0) + 1; }
    if (c.reply) n.replied++;
    if (c.page_sent_at) n.paged++;
    if (c.status === "booked") n.booked++;
  }

  for (const r of rows) {
    const v = sanitizePlan(r.value_plan);
    // one language per person: the list, or the one he picked by hand
    const lang = langOf({ market: r.market as string | null, language: r.language as string | null, lang_locked: v.lang_locked });
    const isTest = ((r.tags as string[] | null) ?? []).includes("test");

    const first = String(r.first_name ?? String(r.full_name ?? "").split(/\s+/)[0] ?? "");
    const url = v.page_slug ? `${SITE}/v/${v.page_slug}` : "";
    const chans = loomChannels(r, v, order);
    const hrefOf = chatLinks(r);
    const subject = `Re: ${v.cadence?.steps?.[0]?.email?.subject ?? SUBJECT[lang]}`;
    // the page is what they asked for: no way-out line under it in an email (6 Nov 2026)
    // the link says which platform it went out on (/v/<slug>/li), so the page knows where they opened it (9 Nov 2026)
    const sendsFor = (words: (ch: Ch) => string, list: Ch[]) => list.map((ch) => { const text = words(ch); return { ch, label: CH_LABEL[ch], href: hrefOf(ch, { subject, body: text }), body: text, profile: ch === "instagram" && v.ig_old ? "instagram_old" : ch }; });
    const base = {
      id: r.id, name: r.full_name, company: r.company, lang, test: isTest,
      opened: Object.entries(v.page_opens ?? {}).map(([k, at]) => ({ on: isVia(k) ? CH_LABEL[CH_OF[k]] : "an old link", at })),
      pressed: v.pressed ? { at: v.pressed.at, on: v.pressed.via ? CH_LABEL[CH_OF[v.pressed.via]] : null, button: BUTTON_LABEL[lang][v.pressed.button] } : null,
      // from: who wrote it when it was not the person on the card. handoff: they sent him on to someone, and the Loom is for that person
      // (23 Nov 2026: Viktor Hedlund's yes on Daniel Nash's card read as Daniel's own, and Adam took the card for a wrong yes)
      reply: v.reply ? { on: CH_LABEL[chOfReply(v.reply.channel) as Ch] ?? v.reply.channel, at: v.reply.at, text: replyWords(replyOnly(v.reply.snippet)), from: v.reply.from ?? null } : null,
      handoff: v.followups_to ? { name: v.followups_to.name, who: v.followups_to.who } : null,
      pageUrl: url || null,
      // since: when the Mac was asked, so a job stuck for over 30 minutes doesn't hold Send forever (LoomsView: Send anyway). Null = no job running for it
      steps: {
        status: v.steps_status ?? null, error: v.steps_error ?? null, accounts: (v.page_steps?.accounts ?? []).map((a) => `${CH_LABEL_OF(a.platform)} ${a.label}`),
        since: stepOrder.get(String(r.id))?.status === "running" ? stepOrder.get(String(r.id))!.created_at : null,
      },
      videos: (v.asset_url ? 1 : 0) + (v.more_clips?.length ?? 0),
      reels: {
        running: reelOrder.get(String(r.id))?.status === "running", failed: reelOrder.get(String(r.id))?.status === "failed" ? reelOrder.get(String(r.id))?.blocked_reason ?? null : null,
        since: reelOrder.get(String(r.id))?.status === "running" ? reelOrder.get(String(r.id))!.created_at : null,
      },
    };
    const days = afterLoomPlan(reply.sequence, lang).days;
    // how far they got on the page, for the row (9 Nov 2026): opened (and from where), the Loom played and how much of it, the calendar on their screen, booked after how many follow-ups
    const flow = {
      version: v.loom_id ? { id: v.loom_version ?? null, label: loomVersionLabel(v.loom_version) } : null,
      opened: Object.entries(v.value_opens ?? {}).sort((a, b) => a[1].localeCompare(b[1])).map(([k, at]) => ({ on: isVia(k) ? CH_LABEL[CH_OF[k]] : null, at })),
      played: v.loom_played_at ?? null, watched: v.loom_watched ?? null, cal: v.cal_seen_at ?? null,
      booked: v.status === "booked" ? v.booked_at ?? null : null, bookedAfter: v.status === "booked" ? v.booked_fu_n ?? v.page_fu_n ?? 0 : null,
    };
    const words = (ch: Ch) => PAGE_READY[lang].replace("{name}", first).replace("{url}", url ? linkFor(url, ch) : url);
    // a page marked sent can still be sent: a press opens the chat, it doesn't send it (Grant Yates and Cole Lowe, 12 Nov 2026: pressed, never sent, and
    // nothing on the Looms tab could send it again). The platform it was marked on first, then every other one he has.
    const pageOn = Object.keys(v.cadence?.done ?? {}).filter((k) => k.startsWith("P:")).map((k) => k.slice(2) as Ch);
    const again = v.page_sent_at && v.status !== "booked" && v.status !== "no" && url ? [...new Set([...pageOn, ...chans, ...reachOf(r, v, order)])] : [];
    const tracked = { ...base, flow, status: v.status, pageSentAt: v.page_sent_at ?? null, sent: v.page_fu_n ?? 0, on: chans.map((c) => CH_LABEL[c]), at: v.page_sent_at ?? v.yes_at ?? "",
      next: v.status === "booked" ? "Booked a call" : v.status === "no" ? "Not interested" : loomStep(v, now, days), again: sendsFor(words, again) };
    if (v.status === "booked" || v.status === "no") { if (v.loom_id) recorded.push(tracked); continue; }
    if (!v.loom_id) {
      record.push({ ...base, clipFile: v.asset_url ? `${v.asset_url}?download=${encodeURIComponent(String(r.full_name ?? "video").replace(/\s+/g, "_"))}.mp4` : null, ready: isCurrentNotes(v.loom_outline) && !writing.has(String(r.id)), notes: isCurrentNotes(v.loom_outline) && !writing.has(String(r.id)) ? notesText(v.loom_outline ?? []) : null, scenario: scenarioOf(v.loom_outline ?? []), since: v.pressed?.at ?? v.reply?.at ?? v.yes_at ?? null });
      continue;
    }
    // every Loom he has recorded stays on the list. The follow-ups themselves are on Send today (5 Nov 2026)
    recorded.push(tracked);
    // others: every other platform he has for them, for when they ask for it somewhere else
    if (!v.page_sent_at) {
      send.push({ ...base, sends: sendsFor(words, chans), others: sendsFor(words, reachOf(r, v, order).filter((c) => !chans.includes(c))) });
    }
  }
  const oldest = (a: unknown, b: unknown) => String((a as { since?: string }).since ?? "").localeCompare(String((b as { since?: string }).since ?? ""));
  record.sort(oldest);
  recorded.sort((a, b) => b.at.localeCompare(a.at));
  // in the order they were made (lib/loom-version.ts), the one he records with now marked; a Loom with no version last
  const known = Object.keys(LOOM_VERSIONS);
  const rank = (k: string) => (k ? (known.includes(k) ? known.indexOf(k) : known.length) : known.length + 1);
  const versions = [...byVersion.entries()].sort((a, b) => rank(a[0]) - rank(b[0]))
    .map(([id, steps]) => ({ id: id || null, label: loomVersionLabel(id || null), now: id === LOOM_TEMPLATE_VERSION, ...steps }));
  return { record, send, recorded, numbers, pressedOn, profiles, versions };
}
