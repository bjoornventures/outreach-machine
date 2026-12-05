// Discovery-call prep for a booked prospect, plus the wide interview catalog.
//
// Two generators, deliberately separate:
//
//   generateCallPrep()        — the Call-1 plan: Adam's own phases, adapted to this prospect
//   generateInterviewCatalog()— many questions grouped by topic, each with the clip it produces
//
// ── THE FRAMEWORK IS ADAM'S AND IT LIVES IN THE VAULT ────────────────────────
//
// The phases, their order, their standing rules and the question bank are read live from
// `Business/Brand Marketing/Outreach & Sales/Sales Structure & Questions.md` (the 6-Phase Framework)
// and `Adam/Knowledge Base/Sales Call Playbook.md`. NONE of it is hardcoded here.
//
// An earlier version of this file baked in a five-phase structure copied from one prospect's plan
// (Vilgot Östlund's). That was wrong twice over: Vilgot was a special case, and freezing any
// structure in TypeScript means the generator drifts from the process the moment Adam edits it.
// This file supplies the PROSPECT and asks for his process instantiated for them. Edit the process
// in Obsidian and the next plan follows — same contract as the Sales Book tab.
//
// What IS generated is the prospect-specific layer: his questions rewritten in their numbers,
// because a generic "what's stopping you?" gets a generic answer.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import {
  loadSalesFramework, readInterviewCategories, SALES_FRAMEWORK_PATH, SALES_BOOK_PATH,
} from "./sales-book";
import { buildAccountBrief } from "./asset-gen";
import { fetchSite } from "./email-callprep";
import { researchLinksBrief } from "./research-links";
import { messageContext } from "./templates";
import { writeCallDoc } from "./prospect-vault";
import { findCallTranscriptFor } from "./concept";
import { db } from "./db";
import { sanitizePlan } from "./value-plan";
import type { Account, CallPrep, InterviewCatalog } from "./tracking-types";

/**
 * Swedish or English. Nothing else.
 *
 * Same rule as the outreach messages: a prospect in Sweden gets Swedish, everyone else gets English.
 * `accounts.language` is set from their location, and anything that isn't 'sv' resolves to English.
 */
export function languageName(tag: string | null | undefined): string {
  return tag === "sv" ? "Swedish (svenska)" : "English";
}

/** Everything the model gets about the prospect: CRM, scrape, live site, prior call. */
export async function buildBrief(account: Account): Promise<string> {
  const [crmBrief, site] = await Promise.all([
    buildAccountBrief(account),
    fetchSite(account.website),
  ]);

  const parts = [crmBrief];

  const snapshot = account.profile_snapshot as Record<string, unknown> | null;
  if (snapshot) {
    const keep = [
      "headline", "about", "currentCompany", "locationText", "companyDescription",
      "companyIndustries", "companyEmployeeCount", "companyWebsite",
      "followerCount", "postCount", "postsPerWeek", "avgEngagement", "recentPostSamples",
    ];
    const slim: Record<string, unknown> = {};
    for (const k of keep) if (snapshot[k] != null) slim[k] = snapshot[k];
    if (Object.keys(slim).length) {
      parts.push(`## Their LinkedIn / company profile (scraped)\n${JSON.stringify(slim, null, 1).slice(0, 14000)}`);
    }
  }

  if (site.text) parts.push(`## Their website text\n${site.text}`);

  // Everything else Adam pasted about them — a second site, a podcast episode, a press piece. Added
  // from the prospect's Profile tab and fetched there, so this is a cache read, not a crawl.
  const links = researchLinksBrief((account as unknown as { research_links?: unknown }).research_links);
  if (links) parts.push(links);

  // A Dream 100 booking: everything the outreach already learned and promised. Without it the plan
  // was written from a bare website and asked questions Adam had answered in his own Loom.
  if (account.contact_id) {
    const d100 = await dream100Brief(account.contact_id).catch(() => "");
    if (d100) parts.push(d100);
  }

  // What they wrote when they booked, and who booked. 19 Nov 2026, Mattias Moss: his wife Tobias
  // booked on Cal.com with "vi vill sälja vår kurs i april, på insta/FB" and the sheet never said so.
  const booking = await bookingBrief(account).catch(() => "");
  if (booking) parts.push(booking);

  // If there's already been a call, their own words beat anything scraped.
  const call = findCallTranscriptFor({ full_name: account.name, company: account.company });
  if (call?.transcript) {
    parts.push(`## An earlier call with them (${call.date}) — their own words\n${call.transcript.slice(0, 20000)}`);
  }

  return parts.join("\n\n").slice(0, 100000);
}

/**
 * The booking itself, from Cal.com: who booked, who else is invited, and the note they typed in the
 * "anything to share" box. That note is the one thing they told Adam in their own words about why
 * they want the call, so the sheet has to pick it up. Matched on any of the account's emails.
 */
export async function bookingBrief(account: Pick<Account, "name" | "email" | "emails" | "next_call_at">): Promise<string> {
  const mails = new Set([account.email, ...(account.emails ?? [])].filter(Boolean).map((m) => m!.trim().toLowerCase()));
  if (!mails.size) return "";
  const { calBookings } = await import("./email-calcom");
  type B = { start: string; status: string; title: string; description?: string; attendees?: { name?: string; email: string }[];
    bookingFieldsResponses?: { notes?: string; name?: string; guests?: string[] } };
  const all = (await calBookings()) as unknown as B[];
  const mine = all
    .filter((b) => b.status !== "cancelled" && b.status !== "rejected")
    .filter((b) => (b.attendees ?? []).some((a) => mails.has((a.email ?? "").trim().toLowerCase())));
  if (!mine.length) return "";
  // The booking for the call being prepped: the one at next_call_at, else the latest.
  const at = account.next_call_at ? new Date(account.next_call_at).getTime() : NaN;
  const b = mine.find((x) => new Date(x.start).getTime() === at)
    ?? mine.sort((x, y) => new Date(y.start).getTime() - new Date(x.start).getTime())[0];
  const note = (b.bookingFieldsResponses?.notes ?? b.description ?? "").trim();
  const who = (b.attendees ?? []).map((a) => `${a.name ?? "?"} <${a.email}>`).join(", ");
  const guests = (b.bookingFieldsResponses?.guests ?? []).join(", ");
  const lines = [`## The booking (Cal.com, ${b.start.slice(0, 10)})`, `Booked by: ${who}${guests ? `. Guests added: ${guests}` : ""}`];
  if (note) lines.push(`What they wrote when booking, in their own words: "${note}"`);
  const first = (account.name ?? "").trim().split(/\s+/)[0]?.toLowerCase();
  const booker = (b.attendees?.[0]?.name ?? "").trim().split(/\s+/)[0]?.toLowerCase();
  if (first && booker && booker !== first) {
    lines.push(`The person who booked is NOT ${account.name}: it may be their partner, colleague or assistant, and they may be the one on the call. Address them as a team ("ni" in Swedish, "you" in English), never by a third-person name.`);
  }
  return lines.join("\n");
}

/**
 * What the Dream 100 run found, gave and promised, for someone who booked off their value page.
 *
 * 11 Nov 2026, Tage Vik: he booked from his page and the prep had nothing but clienta.com to go on,
 * while the hub held his leak audit, the Loom Adam recorded for him, the open question that Loom
 * ended on and the line promising what Adam would bring to the call. The call has to pick up exactly
 * where the Loom stopped, so all of it goes in.
 */
export async function dream100Brief(contactId: string): Promise<string> {
  const [{ data: c }, { data: msgs }] = await Promise.all([
    db.from("contacts").select("dream100,value_plan").eq("id", contactId).maybeSingle(),
    db.from("messages").select("channel,direction,body,created_at,occurred_at")
      .eq("contact_id", contactId).order("created_at", { ascending: true }).limit(40),
  ]);
  const out: string[] = [];
  if (c?.dream100 && c.value_plan) {
    const v = sanitizePlan(c.value_plan);
    const a = v.audit;
    const lines: string[] = ["## What Adam already found, sent and promised them (Dream 100 outreach)"];
    if (v.channels?.sells) lines.push(`What they sell: ${v.channels.sells}`);
    if (a?.buyer) lines.push(`Who buys from them: ${a.buyer}`);
    if (a?.facts?.length) lines.push(`Measured facts:\n${a.facts.map((f) => `- ${f}`).join("\n")}`);
    if (a?.works) lines.push(`What already works: ${a.works}`);
    if (a?.leaks?.length) {
      lines.push(`The leaks Adam showed them on their page:\n${a.leaks.map((l) => `- ${l.title}: ${l.saw} Fix given: ${l.fix}`).join("\n")}`);
    }
    if (v.hook || v.brief?.title) lines.push(`The gift: a clip cut from their own video "${v.brief?.title ?? v.source_title ?? ""}", hook "${v.hook ?? ""}".`);
    if (v.pressed) lines.push(`They pressed "${v.pressed.button}" on their page ${v.pressed.at.slice(0, 10)}.`);
    if (v.loom_transcript) lines.push(`The Loom Adam recorded for them ("${v.loom_title ?? "Loom"}"), his own words:\n${v.loom_transcript.slice(0, 6000)}`);
    if (v.open_question?.text) lines.push(`The Loom ENDED on this open question, to be answered on the call: ${v.open_question.text}`);
    if (v.book_line?.text) lines.push(`What Adam PROMISED to bring to the call (the booking message): ${v.book_line.text}`);
    if (v.video_audit?.videos?.length) {
      lines.push(`Their latest videos, watched:\n${v.video_audit.videos.slice(0, 6).map((x) => `- ${x.date?.slice(0, 10) ?? ""} ${x.views ?? "?"} views, "${(x.title ?? "").slice(0, 80)}": hook ${x.hook}; ends ${x.next_step}`).join("\n")}`);
    }
    if (v.extra_context) lines.push(`Adam's own notes on them:\n${v.extra_context.slice(0, 3000)}`);
    if (v.booked_at) lines.push(`Booked the call ${v.booked_at.slice(0, 10)}.`);
    if (lines.length > 1) out.push(lines.join("\n\n"));
  }
  const thread = (msgs ?? []) as { channel: string; direction: string; body: string | null; created_at: string; occurred_at: string | null }[];
  if (thread.length) {
    out.push(`## The conversation so far (oldest first)\n${thread.map((m) => `- ${(m.occurred_at ?? m.created_at).slice(0, 10)} ${m.direction} ${m.channel}: ${(m.body ?? "").replace(/\s+/g, " ").slice(0, 500)}`).join("\n")}`);
  }
  return out.join("\n\n").slice(0, 20000);
}

/**
 * Is this prospect a personal brand or a company?
 *
 * The framework treats them differently — Phase 1.5 is three story questions for a personal brand
 * and two for a company, because with a company the diagnosis IS the call. Guessed from the data we
 * have, and stated in the prompt so the model applies the right rule rather than inventing one.
 */
function brandShape(account: Account): "personal brand" | "company" {
  const s = (account.profile_snapshot ?? {}) as { companyEmployeeCount?: number };
  const employees = typeof s.companyEmployeeCount === "number" ? s.companyEmployeeCount : null;
  if (employees != null && employees >= 10) return "company";
  // A named company that isn't just the person's own name reads as a company.
  const co = (account.company ?? "").trim().toLowerCase();
  const name = (account.name ?? "").trim().toLowerCase();
  if (co && co !== name && employees !== null && employees > 3) return "company";
  return co && co !== name ? "company" : "personal brand";
}

interface RawPrep {
  impressive?: string;
  competitor?: string;
  cant_buy?: string;
  known_facts?: string[];
  research_notes?: string;
  phases?: {
    key?: string; title?: string; purpose?: string;
    spoken?: string[];
    questions?: { question?: string; follow_up?: string; note?: string; clip_angle?: string }[];
    branches?: { answer?: string; response?: string }[];
    bridge?: string;
    notes?: string[];
  }[];
  objections?: { objection?: string; response?: string }[];
}

/**
 * Generate the Call-1 plan. $0 via `claude -p`.
 *
 * The framework is READ, not written: the phases, their order, their standing rules and the question
 * bank all come from Adam's own docs in the vault. This function only supplies the prospect and asks
 * for his process adapted to them. Edit the process in Obsidian and the next plan follows.
 */
export async function generateCallPrep(account: Account, catalog?: InterviewCatalog | null): Promise<CallPrep> {
  const lang = account.language === "sv" ? "sv" : "en";
  const langName = languageName(lang);
  const brief = await buildBrief(account);
  const fw = loadSalesFramework();
  const shape = brandShape(account);
  const who = account.company ?? account.name;

  if (!fw.structure && !fw.playbook) {
    throw new Error(
      "Sales framework not found in the vault — expected " +
      `${SALES_FRAMEWORK_PATH} or ${SALES_BOOK_PATH}. The plan is generated FROM your process, so there's nothing to generate from.`
    );
  }

  // The interview questions are SELECTED, never invented here. They come from the wide catalog so
  // the plan uses the best of many rather than the first three that came to mind — which is how
  // every plan ended up with the same three shapes regardless of who the prospect was.
  const picked = (catalog?.picks ?? []).length
    ? catalog!.picks.map((p, i) => `${i + 1}. ${p.question}${p.reason ? `\n   (chosen because: ${p.reason})` : ""}`).join("\n")
    : "";

  const prompt =
`Adam Bjöörn (Bjoorn Ventures — done-for-you organic social content) has a discovery call booked
with the prospect below. Write his call plan.

You are NOT designing a call structure. Adam has one. It is below, it is his, and your job is to
instantiate it for this specific prospect: same phases, same order, same standing rules — with every
question and every spoken line rewritten so it's about THEIR business, in THEIR numbers.

Write every question and every spoken line in ${langName}, in the register a native speaker actually
uses on a business call. Keep the JSON keys in English.

# ═══ ADAM'S CALL FRAMEWORK — the structure to follow ═══
${fw.structure ? fw.structure.content.slice(0, 30000) : "(not found)"}

# ═══ ADAM'S SALES PLAYBOOK — the wider process. Authoritative where the two disagree ═══
${fw.playbook ? fw.playbook.content.slice(0, 22000) : "(not found)"}

# Adam's offer, positioning and voice
${messageContext().slice(0, 3500)}

# ═══ THE PROSPECT ═══
This prospect reads as a **${shape}** — apply whichever of Adam's rules is for that case.
${brief}

# ═══ WHAT TO WRITE ═══

One entry in "phases" for EVERY phase in Adam's framework above, in his order, using HIS phase
numbers and names. Do not add phases he doesn't have. Do not merge or drop phases — if a phase is
short for this prospect, it still gets an entry.
${picked ? `
⚠ THE INTERVIEW PHASE IS ALREADY DECIDED. These questions were selected from a wide catalog written
for this prospect, and they are the questions Adam will ask. Use them VERBATIM as that phase's
questions — do not reword them, do not reorder them, do not add a third, do not invent alternatives.
Your job there is only the surrounding craft: the line that bridges into them, the short follow-up
for each, what to listen for, and the bridge out of the last one into the diagnosis.

${picked}
` : ""}

For each phase:
- "spoken" — the lines he actually says, already carrying this prospect's specifics. His framework
  gives the shape of these lines; you fill in their business, their numbers, their words.
- "questions" — his questions for that phase, rewritten for their operation. Same intent, their
  reality. A prop-trading firm doesn't get "what's the gap?", it gets "you take in X traders a
  month — what would you want that number to be?"
- "branches" — where the framework anticipates a reply, what they're likely to say and the move.
- "bridge" — the line into the next phase. This is what stops three questions in a row reading as a
  form: the bridge has to grow out of the answer they just gave.
- "notes" — the standing rules from HIS framework that apply in this phase, restated concretely for
  this prospect.

The call is booked for **20 minutes**, the next one can start right after it, and it has to end with Call 2 in the diary
— so the plan has to fit in one. Adam reads it live: a phase with fourteen questions in it is a phase he abandons halfway.
Give each phase only the questions that phase can actually spend its minutes on, in priority order,
and never more than six in any one phase. Where his framework marks a question as one you cannot
set a price without, it goes in even if something softer has to come out.

Hard rule on facts: never state a number, a claim or an event that isn't in the prospect material
above. If you don't know their revenue, ask for it — don't assert it. A confident wrong "fact" said
out loud in the first five minutes costs the deal.

Return ONLY this JSON:
{
 "impressive": "one genuinely impressive, specific thing about them — real, not flattery",
 "competitor": "one competitor Adam can name, plus one line on why naming them lands",
 "cant_buy": "what this person actually wants that money can't buy. Be specific about WHICH and why, from what you know. This sets the price.",
 "known_facts": ["5-8 things already known — the note in front of Adam so he never asks what he could look up"],
 "research_notes": "4-6 sentences: who they are, what they've built, what they've already said publicly, the angle worth exploring, anything Adam should not walk into.",
 "phases": [
   {"key":"his phase number","title":"his phase name","purpose":"what this phase is for, one line",
    "spoken":["lines he says, in order"],
    "questions":[{"question":"...","follow_up":"optional short follow-up","note":"what it's for / what to do after they answer","clip_angle":"only for story questions: what the answer becomes as content"}],
    "branches":[{"answer":"what they're likely to say","response":"the move"}],
    "bridge":"the line into the next phase",
    "notes":["standing rules from his framework that apply here"]}
 ],
 "objections": [{"objection":"what THIS person is likely to raise, in their words","response":"how Adam handles it"}]
}${JSON_CONTRACT}`;

  // Deliberately NOT swallowed. A failed generation used to fall back to an empty object, which
  // produced a plan with zero phases and — because the caller persisted it anyway — overwrote a
  // perfectly good previous plan with a blank one. A prep that failed must say so and change nothing.
  let g: RawPrep;
  try {
    g = extractJson<RawPrep>(await runClaude({ prompt, noMcp: true, timeoutMs: 300_000 }));
  } catch (e) {
    throw new Error(`call plan generation failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!g.phases?.length) {
    throw new Error("call plan generation returned no phases — nothing was saved.");
  }

  const framework = [fw.structure, fw.playbook]
    .filter((d): d is NonNullable<typeof d> => !!d)
    .map((d) => ({ source: d.path, updated_at: d.updated_at }));

  return {
    language: lang,
    framework,
    frame: {
      impressive: g.impressive ?? "",
      competitor: g.competitor ?? "",
      cant_buy: g.cant_buy ?? "",
      known_facts: (g.known_facts ?? []).filter(Boolean),
    },
    research_notes: g.research_notes ?? "",
    phases: (g.phases ?? []).map((p) => ({
      key: p.key ?? "",
      title: p.title ?? "",
      purpose: p.purpose ?? "",
      spoken: (p.spoken ?? []).filter(Boolean),
      questions: (p.questions ?? []).filter((q) => q.question).map((q) => ({
        question: q.question ?? "", follow_up: q.follow_up, note: q.note, clip_angle: q.clip_angle,
      })),
      branches: (p.branches ?? []).filter((b) => b.answer).map((b) => ({ answer: b.answer ?? "", response: b.response ?? "" })),
      bridge: p.bridge,
      notes: (p.notes ?? []).filter(Boolean),
    })).filter((p) => p.title || p.questions.length || p.spoken.length),
    objections: (g.objections ?? []).filter((o) => o.objection)
      .map((o) => ({ objection: o.objection ?? "", response: o.response ?? "" })).slice(0, 8),
    generated_at: new Date().toISOString(),
  };
}

// ── the wide catalog ─────────────────────────────────────────────────────────

/**
 * Alessandro's podcast-prompt brief, generalised.
 *
 * The original asks for "a wide catalog of questions, categorised into specific topics, in native
 * language, that fit the brand, so that answers can be cut into clips". That's what this produces —
 * many more than one call can hold, because the point is to pick the best two or three, not to ask
 * them all.
 */
// The DEFAULT only. If `Outreach & Sales/Interview Questions — framework.md` exists in the vault it
// wins (see readInterviewCategories) — these categories are Adam's to edit, and the moment he wants
// to change them they shouldn't require a code change.
const DEFAULT_CATALOG_CATEGORIES = `A. THE MOMENT — scene-anchored openers. "Where were you sitting when…", "What was the first thing
   you saw when you took over…". Warm, personal, and they cut themselves.
B. QUOTE IT BACK — take something they've said publicly and ask what's behind it, or what it cost
   them. Never ask them to repeat a claim they've already made in public.
C. THE BUYER'S REALITY — "What's the thing nobody tells you before you [do the thing they sell]?"
   The B2B magnet: their own customers recognise themselves in the answer.
D. MISTAKES — what they got wrong themselves. Builds trust faster than any credential.
E. THE DISAGREEMENT — where they think their own industry is talking nonsense. Conflict plus a clear
   speaker is what actually spreads.
F. THE MANDATE — why them, why this, what they want said about them in ten years. This is the
   category that positions the concept for Call 2.
G. THE CRAFT — how they actually do the work. Specific, unglamorous, and it proves competence
   without a single claim.
H. OFF LIMITS — what NOT to ask: anything an analyst, journalist or investor has already asked them.
   Strategy, growth, margins, expansion. They have a rehearsed answer and it makes dead content.`;

interface RawCatalog {
  known_quotes?: string[];
  avoid?: string[];
  categories?: { key?: string; title?: string; purpose?: string; questions?: { question?: string; why?: string; clip_angle?: string; follow_up?: string }[] }[];
  picks?: { question?: string; category?: string; reason?: string }[];
}

/**
 * Generate the wide interview catalog. Independent of the call plan so it can be re-picked without
 * rewriting the plan, and so it survives the call it was written for — the rest of the bank is what
 * you use for the real client interview once they've signed.
 */
export async function generateInterviewCatalog(account: Account, pickCount?: number): Promise<InterviewCatalog> {
  // Adam's rule, not a preference: personal brand → 3 story questions, company → 2, because with a
  // company the diagnosis IS the call and the interview is rapport, not the main event.
  const picks = pickCount ?? (brandShape(account) === "company" ? 2 : 3);
  const lang = account.language === "sv" ? "sv" : "en";
  const langName = languageName(lang);
  const brief = await buildBrief(account);
  const fw = loadSalesFramework();
  const who = account.company ?? account.name;

  const prompt =
`Build a wide catalog of interview questions for ${who}, for Adam Bjöörn (Bjoorn Ventures).

Adam records his calls. The best two or three of these get asked early in the discovery call — not
announced as interview questions, just asked because he's curious — and the answers get cut into
short-form clips that land in the prospect's inbox afterwards, unasked for. That's the whole play:
they get something they didn't know they'd get, built from a conversation they were having anyway.

So every question has to do two jobs at once: build real rapport, and produce an answer worth
publishing. A question that only does one of those doesn't belong here.

Write EVERY question in ${langName}, in the register a native speaker actually uses — not translated
from English. Keep the JSON keys in English.

# Categories
${readInterviewCategories() ?? DEFAULT_CATALOG_CATEGORIES}

# Adam's own framework — the Phase 1.5 interview rules below are HIS and they govern these questions
${fw.structure ? fw.structure.content.slice(0, 20000) : "(framework not found in the vault)"}

# Adam's positioning and voice — the questions have to fit this brand
${messageContext().slice(0, 3500)}

# Everything known about them
${brief}

Write 4-6 questions per category (skip a category only if the material genuinely gives you nothing
for it). For each, say what it's for and what the answer becomes as a clip.

Then pick the ${picks} best for the discovery call. Pick for RANGE, not for theme — one that
opens them up, one that gives the positioning the concept gets built on, and one that produces the
clip most likely to spread. Say why each.

Hard rule: never invent a quote, a number or an event. "known_quotes" must contain only things
actually present in the material above; return an empty list rather than a plausible one.

Return ONLY this JSON:
{
 "known_quotes": ["things they've actually said publicly, verbatim from the material — quote these back, never ask them to repeat them"],
 "avoid": ["topics that will produce rehearsed, unusable answers for this specific person"],
 "categories": [
   {"key":"A","title":"category title in ${langName}","purpose":"what this category is for",
    "questions":[{"question":"...","why":"...","clip_angle":"what the answer becomes","follow_up":"optional short follow-up"}]}
 ],
 "picks": [{"question":"the exact question","category":"A","reason":"why this one for the discovery call"}]
}${JSON_CONTRACT}`;

  let g: RawCatalog;
  try {
    g = extractJson<RawCatalog>(await runClaude({ prompt, noMcp: true, timeoutMs: 300_000 }));
  } catch (e) {
    throw new Error(`question bank generation failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!g.categories?.length) {
    throw new Error("question bank generation returned no questions — nothing was saved.");
  }

  return {
    language: lang,
    known_quotes: (g.known_quotes ?? []).filter(Boolean),
    avoid: (g.avoid ?? []).filter(Boolean),
    categories: (g.categories ?? []).map((c) => ({
      key: c.key ?? "",
      title: c.title ?? "",
      purpose: c.purpose ?? "",
      questions: (c.questions ?? []).filter((q) => q.question).map((q) => ({
        question: q.question ?? "", why: q.why ?? "", clip_angle: q.clip_angle ?? "", follow_up: q.follow_up,
      })),
    })).filter((c) => c.questions.length),
    picks: (g.picks ?? []).filter((p) => p.question)
      .map((p) => ({ question: p.question ?? "", category: p.category ?? "", reason: p.reason ?? "" }))
      .slice(0, picks),
    generated_at: new Date().toISOString(),
  };
}

// ── vault markdown ───────────────────────────────────────────────────────────
//
// Read on a phone in the ten minutes before the call: headings and short lines, no wide tables, no
// multi-column ASCII, nothing that needs horizontal scrolling.

export function writeCallPrepDoc(account: Account, prep: CallPrep, date = new Date()): string {
  const day = date.toISOString().slice(0, 10);
  const who = account.company ?? account.name;
  const L: string[] = [];

  L.push("---", "type: call-plan", `prospect: ${who}`, `date: ${day}`, "call: 1 of 2 — discovery",
    `language: ${prep.language}`,
    `built_on: ${prep.framework.map((f) => f.source.split("/").pop()).join(" + ") || "—"}`,
    "---", "");
  L.push(`# ${who} — Call 1 (discovery)`, "");
  L.push("**The goal:** open the wound, get what the concept needs, book Call 2 before hanging up.",
    "**No pitching. No price. No mechanics.** That's the currency for Call 2.", "");

  if (prep.frame.cant_buy) L.push(`**What they're buying:** ${prep.frame.cant_buy}`, "");

  if (prep.frame.known_facts.length) {
    L.push("## Already known — never ask about these", "");
    for (const f of prep.frame.known_facts) L.push(`- ${f}`);
    L.push("");
  }

  if (prep.phases.length) {
    // The running order, not a time budget — minutes were noise on a call that runs as long as it
    // needs to. Useful on a phone as the one-glance map of where you are.
    L.push("## The call, in order", "");
    for (const p of prep.phases) L.push(`- **${p.key ? `${p.key} · ` : ""}${p.title}**`);
    L.push("");
  }

  L.push("## Before the call", "");
  L.push("- State check: below 8/10 → reschedule.");
  if (prep.frame.impressive) L.push(`- One impressive thing: ${prep.frame.impressive}`);
  if (prep.frame.competitor) L.push(`- Competitor to name: ${prep.frame.competitor}`);
  L.push("- Two columns in the notebook: **numbers** | **their exact phrasing** (those go verbatim into the concept).");
  L.push("");
  L.push("> *\"I'm recording this for my own notes so I'm not typing while you talk.\"*", "");
  L.push("**Don't say the questions are for content.** Then they become a favour you're asking for.", "");

  if (prep.research_notes) L.push("## Research", "", prep.research_notes, "");

  // One section per phase, in the order Adam's framework defines them. Nothing about the shape of
  // the call is decided here — this just renders what came back.
  for (const p of prep.phases) {
    L.push(`## ${p.key ? `Phase ${p.key} — ` : ""}${p.title}`, "");
    if (p.purpose) L.push(`*${p.purpose}*`, "");
    for (const s of p.spoken) L.push(`> *${s}*`, "");
    for (const q of p.questions) {
      L.push(`**${q.question}**`, "");
      if (q.follow_up) L.push(`↳ *${q.follow_up}*`, "");
      if (q.note) L.push(q.note, "");
      if (q.clip_angle) L.push(`**Clip:** ${q.clip_angle}`, "");
    }
    if (p.branches.length) {
      L.push("**If they say:**", "");
      for (const b of p.branches) L.push(`- *"${b.answer}"* → ${b.response}`);
      L.push("");
    }
    for (const n of p.notes) L.push(`- ${n}`);
    if (p.notes.length) L.push("");
    if (p.bridge) L.push(`**Bridge on:** *${p.bridge}*`, "");
  }

  if (prep.objections.length) {
    L.push("## If they ask", "");
    for (const o of prep.objections) L.push(`**“${o.objection}”**`, "", `> *${o.response}*`, "");
  }

  L.push("---", "");
  if (prep.framework.length) {
    // Stamped so a plan generated from an older version of the process is obvious later.
    L.push(`*Built from ${prep.framework.map((f) => `${f.source} (edited ${f.updated_at.slice(0, 10)})`).join(", ")}.*`, "");
  }
  L.push("*Generated by the outreach dashboard. Rewritten when you regenerate, or when you save an edit in the Prep tab.*", "");
  return writeCallDoc(account, `${day} — Call 1 (Discovery) Plan`, L.join("\n"));
}

export function writeCatalogDoc(account: Account, cat: InterviewCatalog): string {
  const who = account.company ?? account.name;
  const L: string[] = [];

  L.push("---", "type: interview-questions", `prospect: ${who}`, `language: ${cat.language}`,
    "purpose: rapport in phase 2 + clippable material", "---", "");
  L.push(`# Interview questions — ${who}`, "");
  L.push(`**Use ${cat.picks.length || 3} on the discovery call.** The rest is the bank for the client interview later.`, "");

  if (cat.picks.length) {
    L.push("## The picks", "");
    cat.picks.forEach((p, i) => {
      L.push(`**${i + 1}. ${p.question}**`, "", `${p.reason}${p.category ? ` *(${p.category})*` : ""}`, "");
    });
  }

  if (cat.known_quotes.length) {
    L.push("## What they've already said publicly — quote it back, don't ask for it again", "");
    for (const q of cat.known_quotes) L.push(`> *${q}*`, "");
  }

  if (cat.avoid.length) {
    L.push("## Don't ask", "");
    for (const a of cat.avoid) L.push(`- ${a}`);
    L.push("");
  }

  for (const c of cat.categories) {
    L.push(`## ${c.key ? `${c.key}. ` : ""}${c.title}`, "");
    if (c.purpose) L.push(`*${c.purpose}*`, "");
    for (const q of c.questions) {
      L.push(`**${q.question}**`, "");
      if (q.follow_up) L.push(`Follow-up: *${q.follow_up}*`, "");
      const meta = [q.why, q.clip_angle && `**Clip:** ${q.clip_angle}`].filter(Boolean).join(" · ");
      if (meta) L.push(meta, "");
    }
  }

  L.push("---", "", "*Generated by the outreach dashboard.*", "");
  return writeCallDoc(account, "Interview questions — catalog", L.join("\n"));
}
