import { db } from "@/lib/db";
import { runClaude, extractJson, JSON_CONTRACT } from "@/lib/claude";
import { readMeetingFile, extractTranscript } from "@/lib/meetings/scan";
import type { Account, KbCategory, Meeting, TodoOwner, TodoPriority } from "@/lib/tracking-types";
import type {
  AccountHealth, AccountSocials, MeetingRecordUpdates, RetainerInterval,
} from "@/lib/client-record-types";

interface ExtractedTodo {
  text: string;
  due_on?: string | null;
  owner?: TodoOwner;
  priority?: TodoPriority;
  /** Set when the item is a question rather than a task — becomes state='waiting'. */
  question?: string | null;
  /** Verbatim sentence from the transcript that produced this row. */
  quote?: string | null;
  /** Seconds into the recording, used to build the Fathom deep link. */
  at_seconds?: number | null;
}

interface Extraction {
  summary: string;
  happiness: number;
  todos: ExtractedTodo[];
  kb_facts: { category: KbCategory; content: string }[];
  /**
   * Changes to the CLIENT RECORD itself (migration 0028) — the retainer, their WhatsApp number,
   * what they're aiming at next. Optional and usually absent: most calls establish nothing new
   * about the record, and an empty object is the correct answer for them.
   */
  record_updates?: Record<string, unknown>;
}

const KB_CATEGORIES: KbCategory[] = ["fact", "goal", "offer", "audience", "pain_point", "testimonial", "decision"];
const TODO_OWNERS: TodoOwner[] = ["me", "client", "team"];
const TODO_PRIORITIES: TodoPriority[] = ["urgent", "normal", "later"];

/**
 * Is this extracted item the same commitment as one already recorded?
 *
 * WHY THIS IS NOT A STRING COMPARE: it used to be, and the completed work came back. The
 * preserve-done logic below matched done to-dos by exact text, but the text is written by a
 * model, so re-processing the same call re-words it — "Add Erik on WhatsApp" came back as
 * "Add Erik on WhatsApp to stay in touch", missed the equality check, and was re-inserted as
 * open. A to-do list that resurrects finished work is one you stop opening, which is the exact
 * failure mode this whole feature exists to fix.
 *
 * Two signals, either of which is enough:
 *   * the verbatim source quote — copied from the transcript, so it is stable across runs in a
 *     way the paraphrased text never is;
 *   * token overlap on the text, for rows extracted before quotes existed.
 */
function normalize(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

/** Words too common to carry meaning in a to-do; they inflate overlap between unrelated items. */
const STOPWORDS = new Set([
  "the", "a", "an", "to", "for", "and", "of", "on", "in", "with", "at", "by", "från", "till",
  "och", "att", "en", "ett", "på", "för", "med", "om", "som", "det", "den",
]);

function tokens(s: string): Set<string> {
  return new Set(normalize(s).split(" ").filter((w) => w.length > 2 && !STOPWORDS.has(w)));
}

function sameCommitment(
  a: { text: string; quote?: string | null },
  b: { text: string; quote?: string | null },
): boolean {
  if (a.quote && b.quote && normalize(a.quote) === normalize(b.quote)) return true;

  const ta = tokens(a.text);
  const tb = tokens(b.text);
  if (!ta.size || !tb.size) return normalize(a.text) === normalize(b.text);

  let shared = 0;
  for (const w of ta) if (tb.has(w)) shared++;
  // Containment, not Jaccard: a re-wording usually ADDS words ("...to stay in touch"), which
  // would sink a Jaccard score while leaving the shorter phrase fully contained in the longer.
  return shared / Math.min(ta.size, tb.size) >= 0.7;
}

/**
 * Build the Fathom deep link for a moment in the call, so a to-do can be verified in one click.
 * Returns null unless we have both a recording URL and a sane offset — a link to second 0 of the
 * wrong call is worse than no link, because it looks checked.
 */
function sourceLink(fathomUrl: string | null | undefined, atSeconds: number | null | undefined): string | null {
  if (!fathomUrl) return null;
  const s = Number(atSeconds);
  if (!Number.isFinite(s) || s < 0) return null;
  const sep = fathomUrl.includes("?") ? "&" : "?";
  return `${fathomUrl}${sep}timestamp=${Math.floor(s)}`;
}

// ── record_updates: what a call is allowed to change about the client ────────
//
// The record only stays alive if calls write to it — but a model that fills in fields it merely
// INFERRED is worse than a stale record, because a wrong retainer looks exactly like a right one.
// Two defences, and both are needed:
//
//   * the prompt says omit anything the call did not state explicitly (a model asked for a schema
//     tends to complete it), and
//   * this whitelist, which is what actually protects the table. Anything not named here is dropped
//     unread — including every infrastructural column (portal_token, drive_folder_id,
//     provisioned_at), which describe what the SYSTEM did and can never be established by a call.
const RETAINER_INTERVALS: RetainerInterval[] = ["monthly", "one_off", "quarterly"];
const HEALTH_VALUES: AccountHealth[] = ["green", "amber", "red"];

/**
 * Validate the model's proposed record changes into a patch that is safe to write.
 *
 * Returns only fields that are present, in the allowlist, and of the right shape. A field the model
 * sent as null is dropped rather than written: "not mentioned" and "explicitly cleared" are
 * indistinguishable in JSON, and clearing a retainer nobody talked about is the more expensive
 * mistake. Fields are only ever ADDED to the patch here — the caller decides whether an existing
 * non-null value may be overwritten.
 */
function sanitizeRecordUpdates(raw: unknown): MeetingRecordUpdates {
  const out: MeetingRecordUpdates = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;

  const amount = Number(r.retainer_amount);
  if (r.retainer_amount != null && Number.isFinite(amount) && amount >= 0) out.retainer_amount = amount;

  if (typeof r.retainer_currency === "string" && /^[A-Za-z]{3}$/.test(r.retainer_currency.trim())) {
    out.retainer_currency = r.retainer_currency.trim().toUpperCase();
  }
  if (RETAINER_INTERVALS.includes(r.retainer_interval as RetainerInterval)) {
    out.retainer_interval = r.retainer_interval as RetainerInterval;
  }

  for (const k of ["whatsapp", "phone"] as const) {
    const v = r[k];
    // Loose on format (international numbers arrive written every possible way), strict on length —
    // a "phone number" of 200 characters is a sentence the model put in the wrong field.
    if (typeof v === "string" && v.trim().length >= 5 && v.trim().length <= 40) out[k] = v.trim();
  }

  if (r.socials && typeof r.socials === "object" && !Array.isArray(r.socials)) {
    const socials: AccountSocials = {};
    for (const [k, v] of Object.entries(r.socials as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) socials[k.toLowerCase().slice(0, 30)] = v.trim().slice(0, 300);
    }
    if (Object.keys(socials).length) out.socials = socials;
  }

  if (typeof r.next_milestone === "string" && r.next_milestone.trim()) {
    out.next_milestone = r.next_milestone.trim().slice(0, 300);
  }
  if (HEALTH_VALUES.includes(r.health as AccountHealth)) out.health = r.health as AccountHealth;

  return out;
}

/**
 * Which of those changes may actually be written, given what the record already holds.
 *
 * The rule that makes the automatic write-back trustworthy: NEVER overwrite a value that is already
 * there. A call can FILL IN a blank field freely — that is pure gain — but changing a retainer Adam
 * set by hand, on the strength of one sentence a model read out of a transcript, is a number he
 * would have to check every time, and a number you check every time is one you stop believing.
 *
 * The two exceptions are the fields whose entire job is to be current: `health` and
 * `next_milestone` are reads of where the relationship stands right now, so the newest call wins.
 */
const OVERWRITABLE = new Set<keyof MeetingRecordUpdates>(["health", "next_milestone"]);

function applicableUpdates(
  updates: MeetingRecordUpdates,
  current: Record<string, unknown>,
): MeetingRecordUpdates {
  const patch: MeetingRecordUpdates = {};
  for (const [k, v] of Object.entries(updates) as [keyof MeetingRecordUpdates, unknown][]) {
    const existing = current[k];
    const isBlank =
      existing == null ||
      (typeof existing === "object" && !Array.isArray(existing) && !Object.keys(existing).length);
    if (isBlank || OVERWRITABLE.has(k)) {
      (patch as Record<string, unknown>)[k] = v;
    }
  }
  return patch;
}

function buildPrompt(meeting: Meeting, account: Account, transcript: string): string {
  const kindContext =
    account.kind === "client"
      ? `${account.name} is an EXISTING CLIENT. "happiness" = how satisfied the client sounds with the work/relationship (1 = about to churn, 10 = thrilled).`
      : `${account.name} is a POTENTIAL CLIENT (prospect). "happiness" = deal heat (1 = cold/no interest, 10 = ready to sign).`;

  // A client reads the summary and their to-dos in the portal, so those are written in their
  // language. Prospects stay in English: nobody but Adam reads those.
  const clientReadsSwedish =
    account.kind === "client" && (account as Account & { language?: string | null }).language === "sv";

  return `You are analyzing a business call transcript for a CRM. Extract structured intelligence about the counterparty.

COUNTERPARTY: ${account.name}${account.company ? ` (${account.company})` : ""}
${kindContext}
MEETING TITLE: ${meeting.title ?? "unknown"}
MEETING DATE: ${meeting.meeting_date ?? "unknown"}
${clientReadsSwedish ? `LANGUAGE: ${account.name} reads the summary and their own to-dos in their client portal, in Swedish. Write "summary", and the "text" and "question" of every todo, in plain everyday Swedish, addressed so that ${account.name} can read it ("Adam" by name, never "I"). Leave "quote" verbatim in the language it was spoken, and keep every JSON key and enum value in English.\n` : ""}
Return a JSON object with exactly these fields:
- "summary": 3-5 sentence summary of the call — what was discussed, what was decided, where the relationship stands.
- "happiness": integer 1-10 as defined above.
- "todos": array of COMMITMENTS made on this call — by anyone, not only by Adam. The test for a commitment is: someone committed to an action, in a written or verbal way. "I'll send you the numbers", "we'll get back to you Friday", "let me check with our CFO" are all commitments. Speculation ("we could maybe look at...") and things already done are NOT.
  Each item: {"text": "...", "owner": "me" | "client" | "team", "due_on": "YYYY-MM-DD" or null, "priority": "urgent" | "normal" | "later", "question": "..." or null, "quote": "...", "at_seconds": number or null}
  - "owner": "me" if ADAM (the vault owner, the service provider) committed to it. "client" if ${account.name} or anyone on their side committed to it, or if it is something Adam is now waiting on them for. "team" if it belongs to someone working for Adam.
  - "question": set this ONLY when the item is an unanswered question rather than a task — something one side asked and nobody resolved on the call. Put the question itself here and a short label in "text". Otherwise null.
  - "priority": "urgent" only when the call itself made it urgent (a named deadline inside a week, a blocked launch, an unhappy client). Default "normal".
  - "quote": the verbatim sentence from the transcript that this commitment comes from. Copy it exactly; do not paraphrase. This is how Adam verifies the item is real.
  - "at_seconds": if the transcript line carries a timestamp, the number of SECONDS into the call. A line like "[12:05]" is 725. Null if the transcript has no timestamps.
  Empty array if the call contained no commitments.
- "record_updates": an object of CRM FIELDS this call established. This patches ${account.name}'s live record, so it must contain only what was said out loud.
  ONLY these keys are allowed, and you must OMIT A KEY ENTIRELY unless the call states it explicitly. Do not infer, do not carry over what you assume from context, do not fill a field just because it is in this list. An empty object {} is the correct and most common answer.
  - "retainer_amount": number — the agreed recurring fee, only if a figure was actually agreed or changed on this call.
  - "retainer_currency": 3-letter code, e.g. "SEK", "EUR".
  - "retainer_interval": "monthly" | "one_off" | "quarterly".
  - "whatsapp", "phone": a number they gave on the call.
  - "socials": object of handles or URLs they named, e.g. {"instagram": "@clientco", "youtube": "..."}.
  - "next_milestone": one short line naming the next thing this relationship is working towards, if the call set one.
  - "health": "green" | "amber" | "red" — only if the call made the state of the relationship unmistakable (an explicit complaint, a slipped deadline, a stated intention to stop).
- "kb_facts": array of durable facts about ${account.name} worth remembering long-term. Each: {"category": one of ${JSON.stringify(KB_CATEGORIES)}, "content": "one self-contained sentence"}. Include their goals, what they sell, audience, pain points, testimonials, decisions made. Skip small talk. 3-10 items.

TRANSCRIPT:
${transcript}${JSON_CONTRACT}`;
}

// Meetings currently being processed IN THIS SERVER PROCESS. The hourly cron, the Full-sweep button,
// process-pending, and per-meeting Process buttons all run in the same Next process, so a shared Set
// is enough to stop two of them from processing the same meeting concurrently (which, with the
// delete-then-insert below, would duplicate todos/KB and burn a duplicate claude run).
const inFlight = new Set<string>();

/**
 * Process one matched meeting via claude -p: summary + happiness + todos + KB facts.
 * Idempotent-ish: re-processing replaces the summary and re-inserts extraction rows,
 * so we delete this meeting's previous extractions first (but preserve DONE todos).
 */
export async function processMeeting(meetingId: string): Promise<{ ok: boolean; error?: string }> {
  if (inFlight.has(meetingId)) return { ok: false, error: "already being processed" };
  inFlight.add(meetingId);
  try {
    return await processMeetingInner(meetingId);
  } finally {
    inFlight.delete(meetingId);
  }
}

async function processMeetingInner(meetingId: string): Promise<{ ok: boolean; error?: string }> {
  const { data: mRow } = await db.from("meetings").select("*").eq("id", meetingId).single();
  const meeting = mRow as Meeting | null;
  if (!meeting) return { ok: false, error: "meeting not found" };
  if (!meeting.account_id) return { ok: false, error: "meeting has no account" };

  const { data: aRow } = await db.from("accounts").select("*").eq("id", meeting.account_id).single();
  const account = aRow as Account | null;
  if (!account) return { ok: false, error: "account not found" };

  const raw = readMeetingFile(meeting.vault_path);
  if (!raw) return { ok: false, error: `could not read ${meeting.vault_path}` };
  const transcript = extractTranscript(raw);
  if (transcript.length < 200) return { ok: false, error: "transcript too short/empty" };

  let extraction: Extraction;
  try {
    const out = await runClaude({ prompt: buildPrompt(meeting, account, transcript), noMcp: true });
    extraction = extractJson<Extraction>(out);
  } catch (e) {
    return { ok: false, error: String(e) };
  }

  const happiness = Math.min(10, Math.max(1, Math.round(Number(extraction.happiness) || 5)));

  // Replace this meeting's previous extraction on re-process — but PRESERVE todos already marked done.
  // Deleting them wiped completed work and it reappeared as fresh/overdue. We keep done todos, delete
  // only the still-open ones, and skip re-inserting any extracted todo whose text matches a done one.
  const { data: keptRows } = await db
    .from("todos").select("text, source_quote").eq("meeting_id", meetingId).eq("state", "done");
  const kept = ((keptRows ?? []) as { text: string; source_quote: string | null }[]).map((r) => ({
    text: r.text,
    quote: r.source_quote,
  }));
  await db.from("todos").delete().eq("meeting_id", meetingId).neq("state", "done");
  await db.from("kb_entries").delete().eq("source_meeting_id", meetingId);

  for (const t of extraction.todos ?? []) {
    if (!t?.text) continue;
    const text = String(t.text).slice(0, 500);
    const quote = t.quote ? String(t.quote).slice(0, 1000) : null;
    // Already completed — don't resurrect it as open, even if the model re-worded it.
    if (kept.some((k) => sameCommitment(k, { text, quote }))) continue;

    const owner: TodoOwner = TODO_OWNERS.includes(t.owner as TodoOwner) ? (t.owner as TodoOwner) : "me";
    const question = t.question ? String(t.question).slice(0, 500) : null;

    // A question is by definition not mine to action; it sits in 'waiting' until answered.
    // Anything the counterparty committed to is also 'waiting' — it is open work, but it must
    // never surface in "you today", or the list stops meaning "what I do now".
    const state = question || owner === "client" ? "waiting" : "open";

    await db.from("todos").insert({
      account_id: account.id,
      meeting_id: meetingId,
      text,
      due_on: t.due_on && /^\d{4}-\d{2}-\d{2}$/.test(t.due_on) ? t.due_on : null,
      source: "meeting",
      owner,
      state,
      priority: TODO_PRIORITIES.includes(t.priority as TodoPriority) ? t.priority : "normal",
      question,
      source_url: sourceLink(meeting.fathom_url, t.at_seconds),
      source_quote: quote,
    });
  }

  for (const f of extraction.kb_facts ?? []) {
    if (!f?.content) continue;
    await db.from("kb_entries").insert({
      account_id: account.id,
      category: KB_CATEGORIES.includes(f.category) ? f.category : "fact",
      content: String(f.content).slice(0, 2000),
      source_meeting_id: meetingId,
    });
  }

  await db
    .from("meetings")
    .update({
      summary: String(extraction.summary ?? "").slice(0, 4000),
      happiness,
      status: "processed",
      processed_at: new Date().toISOString(),
    })
    .eq("id", meetingId);

  // A processed call is a touch on the relationship.
  const touch = meeting.meeting_date ?? new Date().toISOString();
  await db
    .from("accounts")
    .update({ last_touch_at: touch })
    .eq("id", account.id)
    .or(`last_touch_at.is.null,last_touch_at.lt.${touch}`);

  // ── The record is alive (migration 0028) ───────────────────────────────────
  // last_meeting_at is NOT last_touch_at: the latter counts any contact, including an outreach
  // email nobody replied to. This one answers "when did we last actually sit down", which is the
  // number that makes "no call in six weeks" a question worth asking. Same .or() guard as above, so
  // re-processing an OLD call can never drag the date backwards past a newer one.
  await db
    .from("accounts")
    .update({ last_meeting_at: touch })
    .eq("id", account.id)
    .or(`last_meeting_at.is.null,last_meeting_at.lt.${touch}`);

  // Then the fields the call itself established. Whitelisted (sanitizeRecordUpdates) and then
  // filtered against what the record already holds (applicableUpdates) — blanks get filled, a value
  // Adam already set stands. Best-effort by design: this is a bonus on top of the extraction, and a
  // rejected patch must not turn a successfully processed meeting into a failed one.
  const proposed = sanitizeRecordUpdates(extraction.record_updates);
  if (Object.keys(proposed).length) {
    try {
      const { data: cur } = await db
        .from("accounts")
        .select("retainer_amount, retainer_currency, retainer_interval, whatsapp, phone, socials, next_milestone, health")
        .eq("id", account.id)
        .single();
      const patch = applicableUpdates(proposed, (cur ?? {}) as Record<string, unknown>);
      if (Object.keys(patch).length) {
        await db.from("accounts").update(patch).eq("id", account.id);
      }
    } catch {}
  }

  return { ok: true };
}

/** Process up to `cap` matched-but-unprocessed meetings, newest first. */
export async function processPending(cap = 4): Promise<{ processed: number; errors: string[] }> {
  // ⚠ `.not("account_id", "is", null)` IS THE POINT OF THIS QUERY, NOT A TIDINESS FILTER.
  //
  // `status = 'matched'` is supposed to mean "this call belongs to an account", and matchUnmatched
  // only ever sets the two together. But sixteen rows carried 'matched' with a null account — the
  // Alessandro group-coaching transcripts, matched back when they still lived under Notes/Meetings
  // and left behind when they were moved to Alessandro/Transcripts/. They can never succeed:
  // processMeetingInner returns "meeting has no account" and the status is never advanced, so the
  // row is picked again on the next tick. Forever.
  //
  // The cost was not the wasted query. `cap` is 4 and the order is newest-first, so FOUR OF THE
  // FOUR SLOTS in every hourly tick went to rows that could not be processed — the batch that
  // extracts to-dos from calls, which is the single mechanic this whole system is built around,
  // ran at zero throughput while logging four identical errors an hour. Whenever the poisoned
  // rows were the four newest matched meetings, a real client call could sit behind them
  // indefinitely, and the error log was too noisy for anyone to notice.
  //
  // So the batch now selects only rows that can actually be processed, and retireOrphanedMeetings()
  // in lib/meetings/scan.ts clears the stuck rows out. Two guards, because either alone would have
  // left the other failure live.
  const { data } = await db
    .from("meetings")
    .select("id")
    .eq("status", "matched")
    .not("account_id", "is", null)
    .order("meeting_date", { ascending: false })
    .limit(cap);
  const ids = ((data ?? []) as { id: string }[]).map((r) => r.id);

  let processed = 0;
  const errors: string[] = [];
  for (const id of ids) {
    const res = await processMeeting(id);
    if (res.ok) processed++;
    else errors.push(`${id}: ${res.error}`);
  }
  return { processed, errors };
}
