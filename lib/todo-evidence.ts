// Close to-dos from evidence, so the board stops asking for work that is already done.
//
// Adam, 2026-09-07: "the to-do list is not getting updated. It's not working automatically. I have
// already followed up with Erik. I have mailed him two times, and we have already scheduled
// Tuesday." Both facts were in this database already — accounts.email = person-e49af@example.com,
// and the calendar sync had written next_call_at = Tue 8 Sep 10:00, accepted. Nothing joined them
// to the two open to-dos that said to do exactly those things.
//
// ── THE RULE THAT KEEPS THIS TRUSTWORTHY ─────────────────────────────────────────────────────
//
// Auto-closing is a claim that work is finished. Get it wrong and the board hides real work, which
// is strictly worse than the staleness it fixes. So:
//
//   1. Only OBSERVABLE kinds resolve. `email` and `call` have an act that leaves a trace.
//      `other` — "build a tailored concept", "review the materials" — never resolves, because
//      nothing in any API proves a concept got built.
//   2. Evidence must post-date the to-do. An email sent last week does not close a commitment
//      made yesterday; that is the mistake that would quietly empty the board.
//   3. Every close records WHAT proved it, in a sentence Adam can argue with. A row that cannot
//      say why it closed is indistinguishable from a bug.
//   4. Closures are reported in the briefing the next morning. Silent automation is the kind you
//      stop trusting the first time it is wrong.

import { supabaseAdmin as db } from "./supabase";
import { sentTo } from "./gmail";
import type { Todo } from "./tracking-types";

export type TodoKind = "email" | "call" | "message" | "other";

/**
 * What act would satisfy this to-do?
 *
 * Heuristic, and deliberately CONSERVATIVE: anything it cannot confidently place becomes `other`,
 * which never auto-resolves. A missed classification costs a stale row Adam ticks himself — the
 * status quo. A wrong one closes live work. The two errors are not the same size.
 *
 * Swedish and English both, because half his commitments are written in Swedish.
 */
export function classifyKind(text: string): TodoKind {
  const t = text.toLowerCase();

  // Booking beats mailing when both appear: "email Erik two times to book the call" is satisfied
  // by the booking existing, not by the mail. The call is the point; the mail is the method.
  if (/\b(boka|bokning|book|schedule|re-?book|omboka|confirm the call|bekräfta.*(tid|samtal))\b/.test(t)) return "call";
  if (/\b(call|samtal|möte|meeting)\b/.test(t) && /\b(boka|book|schedule|confirm|bekräfta|chase)\b/.test(t)) return "call";

  if (/\b(mail|maila|email|e-?post|skicka.*(mail|länk|offert|förslag)|send.*(email|link|proposal|invite))\b/.test(t)) return "email";

  // "Follow up with X" / "Följ upp X" — the shape of the to-do Adam complained about, and the one
  // the extractor produces most often. It names no channel, so treating it as email is a judgement
  // call: the follow-up could have happened by DM or by phone, and only the email leaves a trace
  // this code can read. Accepted deliberately — a follow-up that DID go out by mail is exactly the
  // case that was rotting on the board, and the resolver still requires a real sent message to
  // that person, dated after the commitment, before it closes anything.
  if (/\b(följ upp|folj upp|follow ?up|chase|höra av dig|hör av dig|touch base)\b/.test(t)) return "email";
  if (/\b(dm|linkedin|whatsapp|voice ?message|röstmeddelande|rostmeddelande|meddelande)\b/.test(t)) return "message";

  return "other";
}

/**
 * Times are printed in STOCKHOLM, not in Adam's local timezone.
 *
 * The first version used the machine's zone and rendered Erik's 10:00 CEST discovery call as
 * "16:00" — the correct instant, in Bali, which is where Adam is sitting and not where the call
 * lives. Every prospect on this board is Swedish and every time they agreed to was CEST; a
 * briefing that restates their time in his is one he has to convert back in his head every
 * morning. The zone name is printed too, so the number is never ambiguous.
 */
function callTime(iso: string): string {
  // ⚠ dateStyle/timeStyle cannot be combined with timeZoneName — Intl throws "Invalid option".
  // Spell the components out instead.
  return new Date(iso).toLocaleString("sv-SE", {
    timeZone: "Europe/Stockholm",
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });
}

export interface Closure {
  todoId: string;
  accountName: string | null;
  text: string;
  kind: TodoKind;
  evidence: string;
  evidenceAt: string;
}

export interface EvidenceResult {
  considered: number;
  classified: number;
  closed: Closure[];
  /** Reported rather than thrown: the calendar half must still run when Gmail has no consent. */
  warnings: string[];
}

interface OpenTodo {
  id: string; account_id: string; text: string; created_at: string; kind: TodoKind | null;
}

interface Acct {
  id: string; name: string; email: string | null; next_call_at: string | null;
}

/**
 * Backfill `kind` on anything that has none, then close what the evidence closes.
 *
 * `dry` classifies and reports without writing — how you check what this WOULD do before letting
 * it near a live board.
 */
export async function resolveTodoEvidence(opts: { dry?: boolean } = {}): Promise<EvidenceResult> {
  const warnings: string[] = [];

  const { data: todoRows } = await db
    .from("todos")
    .select("id, account_id, text, created_at, kind")
    .eq("owner", "me")
    .eq("state", "open");
  const todos = (todoRows ?? []) as OpenTodo[];
  if (!todos.length) return { considered: 0, classified: 0, closed: [], warnings };

  const { data: acctRows } = await db.from("accounts").select("id, name, email, next_call_at");
  const accounts = new Map(((acctRows ?? []) as Acct[]).map((a) => [a.id, a]));

  // ── classify anything unclassified ─────────────────────────────────────────
  let classified = 0;
  for (const t of todos) {
    if (t.kind) continue;
    t.kind = classifyKind(t.text);
    classified++;
    if (!opts.dry) await db.from("todos").update({ kind: t.kind }).eq("id", t.id);
  }

  const closed: Closure[] = [];
  const close = async (t: OpenTodo, evidence: string, at: string) => {
    const a = accounts.get(t.account_id);
    closed.push({
      todoId: t.id, accountName: a?.name ?? null, text: t.text,
      kind: (t.kind ?? "other") as TodoKind, evidence, evidenceAt: at,
    });
    if (opts.dry) return;
    await db.from("todos").update({
      state: "done", done: true, completed_at: new Date().toISOString(),
      closed_by: "auto", evidence, evidence_at: at,
    }).eq("id", t.id);
  };

  // ── CALENDAR: a booked, accepted call closes a "book the call" to-do ───────
  //
  // next_call_at is written by lib/google-calendar.ts, which only records an event when a known
  // prospect is an ATTENDEE — so its presence already means "this specific person and Adam have a
  // meeting", not "something is in the diary".
  for (const t of todos.filter((x) => x.kind === "call")) {
    const a = accounts.get(t.account_id);
    if (!a?.next_call_at) continue;
    // The booking has to have been made after the commitment. A meeting already in the diary when
    // the to-do was written is the meeting the to-do was written AT, not the one it asked for.
    if (new Date(a.next_call_at).getTime() <= new Date(t.created_at).getTime()) continue;
    const when = callTime(a.next_call_at);
    await close(t, `${a.name} is in the calendar for ${when} — booked after this was written.`, a.next_call_at);
  }

  // ── GMAIL: an outbound mail closes an "email them" to-do ───────────────────
  const emailTodos = todos.filter((x) => x.kind === "email" && !closed.some((c) => c.todoId === x.id));
  const addressed = emailTodos
    .map((t) => ({ t, email: accounts.get(t.account_id)?.email }))
    .filter((x): x is { t: OpenTodo; email: string } => Boolean(x.email));

  if (addressed.length) {
    // One query covering every address, from the oldest commitment onwards.
    const since = addressed.reduce(
      (min, x) => (x.t.created_at < min ? x.t.created_at : min),
      addressed[0].t.created_at,
    );
    try {
      const sent = await sentTo(addressed.map((x) => x.email), since);
      for (const { t, email } of addressed) {
        const hit = sent
          .filter((m) => m.to.includes(email.toLowerCase()) && new Date(m.at).getTime() > new Date(t.created_at).getTime())
          .sort((a, b) => b.at.localeCompare(a.at))[0];
        if (!hit) continue;
        const when = callTime(hit.at);
        await close(t, `You emailed ${email} on ${when} — "${hit.subject || "(no subject)"}".`, hit.at);
      }
    } catch (e) {
      warnings.push(e instanceof Error ? e.message : String(e));
    }
  } else if (emailTodos.length) {
    // Worth saying out loud: the join key is the account's email address, and a to-do about
    // somebody with no address on file can never resolve. That is a data gap, not a bug.
    const names = [...new Set(emailTodos.map((t) => accounts.get(t.account_id)?.name ?? "?"))];
    warnings.push(`No email address on file for ${names.join(", ")} — their email to-dos cannot be checked.`);
  }

  return { considered: todos.length, classified, closed, warnings };
}

/** Closures made since `since`, for the morning briefing to report. */
export async function recentAutoClosures(since: string): Promise<{ text: string; evidence: string }[]> {
  const { data } = await db
    .from("todos")
    .select("text, evidence, completed_at")
    .eq("closed_by", "auto")
    .gte("completed_at", since)
    .order("completed_at", { ascending: false })
    .limit(20);
  return ((data ?? []) as { text: string; evidence: string | null }[])
    .map((r) => ({ text: r.text, evidence: r.evidence ?? "" }));
}
