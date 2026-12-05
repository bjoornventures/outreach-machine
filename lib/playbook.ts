// The client-getting process, step by step, in one place (30 Oct 2026). Adam: "outline the entire process of getting
// clients and have everything in one place visually, so I can go into the different sections and give you feedback,
// give you examples of how it should be done … change the message for all the ones … follow-up sequence … add things,
// remove things, change all in one place … so that you can do it much better."
//
// STEPS is the map (what happens today, who does it). The playbook table holds Adam's part per step: his rules, his
// good / bad examples, the follow-up sequence, the qualify numbers. `playbookPrompt(key)` hands that to the prompt of
// the step, so a rule written on the Process page changes the next thing the Mac writes.

import { db } from "@/lib/db";
import { ALL_CHANNELS, DEFAULT_ORDER, DEFAULT_PROFILES, type Ch } from "@/lib/cadence";

export type StepKey = "find" | "qualify" | "contact" | "clip" | "leaks" | "message" | "email" | "send" | "followups" | "reply" | "steps" | "call";

export interface Step {
  key: StepKey;
  title: string;
  who: "Mac" | "You" | "Mac + you";
  /** what happens today, in plain words (kept true to the code) */
  now: string[];
  /** does the Mac read Adam's rules for this step into a prompt? */
  feeds: string | null;
  /** the Pipeline column this step lives in, for the count */
  column?: "making" | "ready" | "sent" | "replied";
}

export const STEPS: Step[] = [
  { key: "find", title: "Find", who: "Mac", feeds: "the sourcer's research prompt (nightly, 01:00)",
    now: [
      "Every night the sourcer searches one lane per round: podcasts, YouTube, trading and property, Skool and Instagram, fitness and men, e-com.",
      "Swedish men who already show their face on camera, sell a product or service through the brand, and can decide alone.",
      "Everyone found goes straight into Create value. No yes/no list in between.",
    ] },
  { key: "qualify", title: "Qualify", who: "Mac", feeds: "the sourcer's checks",
    now: [
      "Revenue at least the floor below (price × clients counts when revenue is not public).",
      "Revenue unknown: two of team, ads running, a high-ticket offer that sells, 20k+ followers.",
      "Biggest channel at least the audience floor below, unless the company turns over 10 MSEK+. Checked again with the real numbers before any clip.",
      "Still posting: a video or a post on their own channel in the last 12 months. Checked again with the real dates before any clip.",
      "Never: women, agencies, recruiters, accountants, 300k+ followers.",
    ] },
  { key: "contact", title: "Contact info", who: "Mac + you", feeds: "the channel finder",
    now: ["Every channel before the clip: their site, link hub and bio links, a web search, a name search on the platforms, the email checked with their mail server. Missing personal email or an unsure account: the clip waits for you on Send today.",
      "Nothing to message them on after that search (no email, Instagram, LinkedIn, Facebook or community): off the board, you never see them."] },
  { key: "clip", title: "Make the clip", who: "Mac", feeds: "the moment picker", column: "making",
    now: [
      "Their own YouTube, videos of 3–30 min first (up to 90). No channel: podcasts and interviews they were a guest on, checked against their Instagram photo.",
      "One 25–50 s moment their audience would stop for. The first sentence carries the hook.",
      "9:16 in your D style, their brand colour (from their Instagram posts), captions in the language they speak, only words they said.",
      "Your music bed at your level when their video has none.",
      "No clip possible: they wait on Send today's No video tab with the reason. Nothing goes out until you decide.",
    ] },
  { key: "leaks", title: "Leak review + page", who: "Mac", feeds: "the leak review",
    now: [
      "Reads their Instagram, link hub, site and YouTube once (one Apify profile per person).",
      "Three leaks they can check on their phone in five seconds, and a bio.",
      "A value page at hub.yourbrand.example/v/<name>. The Loom and the steps for their accounts go on it after their yes.",
    ] },
  { key: "message", title: "First message", who: "Mac", feeds: "the first-message writer", column: "ready",
    now: [
      "Written in their brand's language, in your voice: short, specific, human.",
      "One leak they can verify, the clip as the gift, a question that is easy to say yes to.",
      "Used on every platform. Each platform has its own link, so a press shows where they came from.",
    ] },
  { key: "email", title: "Email", who: "Mac", feeds: "the email writer", column: "ready",
    now: [
      "Subject of 3–6 words, the body with the clip link (hub.yourbrand.example/c/<name>).",
      "Goes to every address on the card from your Gmail. One click copies the words with a clickable link and opens the email: ⌘V, Send.",
    ] },
  { key: "send", title: "Send today", who: "You", feeds: null, column: "ready",
    now: [
      "One page, Send today: every message due today, one row each. Copy + open, paste, send. Nothing to think about.",
      "One touch per person per day, in your channel order below: the first message on every channel first (day 1 channel 1, day 2 channel 2…), then follow-up 1 on every channel, then follow-up 2…",
      "A skipped day shifts the plan, it never piles up. LinkedIn's first touch is the connect with no note. A reply or Not a fit stops it.",
      "First touches show the clip so you can still say Not a fit before anything goes out.",
    ] },
  { key: "followups", title: "Follow-ups", who: "Mac", feeds: "the sequence writer (first message + every follow-up, per person)", column: "sent",
    now: [
      "Written with the first message, per person, for every channel they have. Each follow-up below does its own job.",
      "Follow-up 1 is his own reminder (\"Har du hunnit se videon?\"); after that every step adds something new or makes the yes easier.",
    ] },
  { key: "reply", title: "Pressed → Loom", who: "Mac + you", feeds: "the Loom pointers", column: "replied",
    now: [
      "They press the button on their video page, or write back. They come up on the Looms tab with the platform they used. Email replies and presses arrive by themselves; a \"no\" by email takes them off the board. Instagram, LinkedIn and Facebook replies come from your screenshots.",
      "Copy the notes into Loom's speaker notes, open their tabs, record under 5 minutes. Your template is the same every time, only their target group and the sales lines are theirs. Paste the link, the page is made. One button sends it on that platform. No WhatsApp ask.",
      "Then the follow-ups below on that platform only, and WhatsApp if we have the number: day 1, 3, 6, 10, then your check-in every week until they book or say no.",
    ] },
  { key: "steps", title: "Steps on the page", who: "Mac", feeds: "the steps writer",
    now: [
      "On a press or a yes the Mac makes everything but the Loom: three videos, their accounts read, the steps from your Loom notes.",
      "When you paste the Loom link it starts at once, gets the transcript from Loom with nothing for you to do, and fits the steps to what you said, usually within 5 minutes. The page says how long the Loom takes at 1.2x.",
      "It reads every account of theirs today, personal and company: Instagram, YouTube, X, LinkedIn, Facebook. Followers, bio and the links on each.",
      "At most 4 accounts, biggest first, each with 500+ followers, and YouTube always gets a slot. Per account: where to go, which links to remove by name, the one link that stays, the exact words to paste. Only what can be done on what they already have.",
      "No next video, no pinned posts. The bio from your 08 prompt, the name field and their link have their own box near the top of the page, each with a Copy button, so the Instagram box only removes links (9 Nov 2026). Send opens on the Looms tab when the steps are done.",
    ] },
  { key: "call", title: "Book the call", who: "You", feeds: null,
    now: [
      "The value page has your cal.com 20-min intro booker.",
      "The Mac sees the booking on Cal.com by itself and the follow-ups stop.",
    ] },
];

export interface Example { kind: "good" | "bad"; text: string; note?: string }
/** a follow-up: `what` is its job for Claude; sv/en, when set, are its exact words (a template) */
export interface SeqStep { day: number; channel: string; what: string; sv?: string; en?: string }
export interface Templates { sv?: string; en?: string; subject_sv?: string; subject_en?: string }
export interface Numbers { min_revenue_sek?: number; min_audience?: number; min_revenue_usd?: number; min_audience_en?: number; max_audience_en?: number; auto_email?: boolean; mailboxes?: string[]; channel_order?: Ch[]; profiles?: Partial<Record<Ch | "instagram_old", string>> }
export interface PlaybookRow { key: StepKey; instructions: string; examples: Example[]; sequence: SeqStep[]; numbers: Numbers; templates: Templates; updated_at: string | null }

// English market (2 Nov 2026): a money floor and an audience ceiling, no money ceiling. Adam: "someone like Luke Belmar … there's even
// no point", and "they can be very small on social media but make stupid amounts of money. That would be perfect." The audience
// floor only counts when their revenue is unknown.
export const DEFAULT_NUMBERS = { min_revenue_sek: 2_000_000, min_audience: 5_000, min_revenue_usd: 200_000, min_audience_en: 5_000, max_audience_en: 100_000 };

const blank = (key: StepKey): PlaybookRow => ({ key, instructions: "", examples: [], sequence: [], numbers: {}, templates: {}, updated_at: null });

// 0060: the rows live in process_steps (the client-acquisition process); `key` is the step the machine reads.
const STEP_COLS = "key,instructions,examples,sequence,numbers,templates,updated_at";

export async function getPlaybook(): Promise<Record<StepKey, PlaybookRow>> {
  const { data, error } = await db.from("process_steps").select(STEP_COLS).not("key", "is", null);
  if (error) throw new Error(error.message);
  const out = Object.fromEntries(STEPS.map((s) => [s.key, blank(s.key)])) as Record<StepKey, PlaybookRow>;
  for (const r of (data ?? []) as PlaybookRow[]) if (r.key in out) out[r.key] = { ...blank(r.key), ...r };
  return out;
}

export async function getStep(key: StepKey): Promise<PlaybookRow> {
  const { data } = await db.from("process_steps").select(STEP_COLS).eq("key", key).maybeSingle();
  return data ? { ...blank(key), ...(data as PlaybookRow) } : blank(key);
}

/** A step patch from the page, cleaned: lengths capped, examples / sequence / templates / numbers in shape. */
export function cleanPatch(patch: Partial<Omit<PlaybookRow, "key" | "updated_at">>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  if (typeof patch.instructions === "string") clean.instructions = patch.instructions.slice(0, 8000);
  if (Array.isArray(patch.examples)) clean.examples = patch.examples.filter((e) => e && typeof e.text === "string" && e.text.trim()).slice(0, 40)
    .map((e) => ({ kind: e.kind === "bad" ? "bad" : "good", text: e.text.slice(0, 4000), note: (e.note ?? "").slice(0, 1000) }));
  if (Array.isArray(patch.sequence)) clean.sequence = patch.sequence.slice(0, 20)
    .map((x) => ({ day: Math.max(0, Math.round(Number(x.day) || 0)), channel: String(x.channel ?? "").slice(0, 40), what: String(x.what ?? "").slice(0, 2000),
      ...(typeof x.sv === "string" && x.sv.trim() ? { sv: x.sv.slice(0, 4000) } : {}), ...(typeof x.en === "string" && x.en.trim() ? { en: x.en.slice(0, 4000) } : {}) }));
  if (patch.templates && typeof patch.templates === "object") clean.templates = {
    ...(typeof patch.templates.sv === "string" && patch.templates.sv.trim() ? { sv: patch.templates.sv.slice(0, 4000) } : {}),
    ...(typeof patch.templates.en === "string" && patch.templates.en.trim() ? { en: patch.templates.en.slice(0, 4000) } : {}),
    ...(typeof patch.templates.subject_sv === "string" && patch.templates.subject_sv.trim() ? { subject_sv: patch.templates.subject_sv.slice(0, 200) } : {}),
    ...(typeof patch.templates.subject_en === "string" && patch.templates.subject_en.trim() ? { subject_en: patch.templates.subject_en.slice(0, 200) } : {}),
  };
  if (patch.numbers && typeof patch.numbers === "object") clean.numbers = {
    ...(Number(patch.numbers.min_revenue_sek) > 0 ? { min_revenue_sek: Math.round(Number(patch.numbers.min_revenue_sek)) } : {}),
    ...(Number(patch.numbers.min_audience) > 0 ? { min_audience: Math.round(Number(patch.numbers.min_audience)) } : {}),
    ...Object.fromEntries((["min_revenue_usd", "min_audience_en", "max_audience_en"] as const).filter((k) => Number(patch.numbers?.[k]) > 0).map((k) => [k, Math.round(Number(patch.numbers?.[k]))])),
    ...(patch.numbers.profiles && typeof patch.numbers.profiles === "object" ? { profiles: Object.fromEntries(Object.entries(patch.numbers.profiles).filter(([k, v]) => (ALL_CHANNELS.includes(k as Ch) || k === "instagram_old") && typeof v === "string" && /^(Default|Profile \d+)$/.test(v))) } : {}),
    ...(typeof patch.numbers.auto_email === "boolean" ? { auto_email: patch.numbers.auto_email } : {}),
    ...(Array.isArray(patch.numbers.mailboxes) ? { mailboxes: patch.numbers.mailboxes.filter((m) => typeof m === "string") } : {}),
    ...(Array.isArray(patch.numbers.channel_order) ? { channel_order: [...new Set(patch.numbers.channel_order.filter((c): c is Ch => ALL_CHANNELS.includes(c as Ch)))] } : {}),
  };
  return clean;
}

export async function saveStep(key: StepKey, patch: Partial<Omit<PlaybookRow, "key" | "updated_at">>): Promise<PlaybookRow> {
  if (!STEPS.some((s) => s.key === key)) throw new Error("unknown step");
  const { data, error } = await db.from("process_steps").update({ ...cleanPatch(patch), updated_at: new Date().toISOString() }).eq("key", key).select(STEP_COLS).single();
  if (error) throw new Error(error.message);
  return { ...blank(key), ...(data as PlaybookRow) };
}

/** Adam's channel ranking (Send today), the default when he has not set one. */
export async function channelOrder(): Promise<Ch[]> {
  try { const o = (await getStep("send")).numbers.channel_order; return o?.length ? o : DEFAULT_ORDER; } catch { return DEFAULT_ORDER; }
}

/** The Chrome profile per channel ("" = open where the hub is). */
export async function channelProfiles(): Promise<Partial<Record<Ch | "instagram_old", string>>> {
  try { const p = (await getStep("send")).numbers.profiles; return p ? p : DEFAULT_PROFILES; } catch { return DEFAULT_PROFILES; }
}

/** The qualify numbers, Adam's when set. */
export async function qualifyNumbers(): Promise<typeof DEFAULT_NUMBERS> {
  try { return { ...DEFAULT_NUMBERS, ...(await getStep("qualify")).numbers }; } catch { return DEFAULT_NUMBERS; }
}

/**
 * Adam's rules and examples for one step, as a block to append to that step's prompt. Empty when he wrote nothing.
 * His words win over everything above them in the prompt.
 */
export async function playbookPrompt(key: StepKey): Promise<string> {
  let r: PlaybookRow;
  try { r = await getStep(key); } catch { return ""; }
  const good = r.examples.filter((e) => e.kind === "good"), bad = r.examples.filter((e) => e.kind === "bad");
  if (!r.instructions.trim() && !r.examples.length && !r.sequence.length) return "";
  return [
    "\n\nADAM'S OWN RULES FOR THIS STEP (from his Process page; they override anything above):",
    r.instructions.trim() || null,
    good.length ? `EXAMPLES HE WANTS (match their length, tone and structure, never copy the specifics):\n${good.map((e, i) => `${i + 1}. ${e.text}${e.note ? `\n   (why: ${e.note})` : ""}`).join("\n")}` : null,
    bad.length ? `EXAMPLES HE DOES NOT WANT (never write like this):\n${bad.map((e, i) => `${i + 1}. ${e.text}${e.note ? `\n   (why not: ${e.note})` : ""}`).join("\n")}` : null,
    r.sequence.length ? `THE FOLLOW-UP SEQUENCE:\n${r.sequence.map((x) => `day ${x.day} · ${x.channel}: ${x.what}`).join("\n")}` : null,
  ].filter(Boolean).join("\n");
}
