import { route, ok } from "@/lib/api";
import { db } from "@/lib/db";
import { loadLedger } from "@/lib/ledger";
import { loadScore } from "@/lib/moves";
import { getStep } from "@/lib/playbook";
import { ANSWERS, CALL_REMINDERS } from "@/lib/answer-templates";
import { FIRST_TEMPLATE, PAGE_READY } from "@/lib/outreach-templates";

export const runtime = "nodejs";

/**
 * GET /api/ledger            → the map's numbers: every stage with its head count, the machine steps that are late (by name), what is his, what the machine
 *                              does next, what went out today, the week's numbers a market, and when the machine last said it was alive
 * GET /api/ledger?rows=1     → plus every person's row (the map page lists who is in a stage)
 * GET /api/ledger?id=<uuid>  → one person's row (their card: where it stands and what happens next)
 * See lib/ledger.ts: the stage and the next step are worked out from the card alone, as a second opinion on the sender.
 */
export interface StageWords { label: string; when: string; sv: string; en: string; who: "machine" | "you" }
const CATALOG_DOC = "https://docs.google.com/document/d/YOUR_GOOGLE_DOC_ID/edit";
/** The words that go out at each stage, as they are right now, and where he changes them (the map shows them; Adam, 14 Nov 2026: "if I'm going to give you
 *  feedback on messages then I need to know where it is, maybe give me examples"). Read from where the machine reads them, never a copy. */
async function stageWords(): Promise<Record<string, { edit: string; edit_label: string; items: StageWords[] }>> {
  const [message, followups, reply] = await Promise.all([getStep("message"), getStep("followups"), getStep("reply")]);
  type Seq = { day?: number; what?: string; sv?: string; en?: string };
  const seq = (rows: unknown, after: boolean): StageWords[] => ((rows ?? []) as Seq[]).filter((r) => r.sv || r.en).map((r, i) => ({
    label: r.what === "weekly" ? "Every week after that" : `Follow-up ${i + 1}`,
    when: r.what === "weekly" ? "weekly, taking turns" : `day ${r.day ?? "?"} after the ${after ? "Loom" : "first message"}`,
    sv: r.sv ?? "", en: r.en ?? "", who: "machine",
  }));
  const t = (message.templates ?? {}) as { sv?: string; en?: string };
  return {
    first: { edit: "/processes/client-acquisition", edit_label: "Change the first message", items: [{ label: "First message", when: "day 0, on every platform they have", sv: t.sv || FIRST_TEMPLATE.sv, en: t.en || FIRST_TEMPLATE.en, who: "machine" }] },
    chasing: { edit: "/people/followups", edit_label: "Change the follow-ups", items: seq(followups.sequence, false) },
    answer: { edit: CATALOG_DOC, edit_label: "Change the answers (your catalog doc)", items: Object.entries(ANSWERS).map(([kind, a]) => ({ label: kind.replace(/_/g, " "), when: a.when, sv: a.sv, en: a.en, who: a.lane === "machine" ? "machine" as const : "you" as const })) },
    breakdown: { edit: "/processes/client-acquisition", edit_label: "Change it", items: [{ label: "The breakdown", when: "within a couple of minutes of your Loom link going in (between 06:00 and 22:00 their time)", sv: PAGE_READY.sv, en: PAGE_READY.en, who: "machine" }] },
    after: { edit: "/people/followups", edit_label: "Change the follow-ups after the Loom", items: seq(reply.sequence, true) },
    booked: { edit: CATALOG_DOC, edit_label: "Change the reminders (your catalog doc)", items: (["day", "hour"] as const).map((k) => ({ label: k === "day" ? "Reminder, the day before" : "Reminder, one hour before", when: CALL_REMINDERS[k].when, sv: CALL_REMINDERS[k].sv, en: CALL_REMINDERS[k].en, who: "machine" as const })) },
  };
}

export const GET = route(async (req) => {
  const q = new URL(req.url).searchParams;
  const { rows, summary, today } = await loadLedger();
  const id = q.get("id");
  if (id) return ok({ row: rows.find((r) => r.id === id) ?? null });
  const [score, beat] = await Promise.all([
    loadScore().catch(() => []),
    db.from("outreach_events").select("at,meta").eq("event", "operator_beat").order("at", { ascending: false }).limit(1),
  ]);
  const last = (beat.data ?? [])[0] as { at?: string; meta?: { browser?: boolean } | null } | undefined;
  const beat_at = last?.at ?? null;
  // The machine sends and reads through a browser it does not open itself (Adam, 16 Nov 2026: nothing may reopen Orca). The operator writes
  // into its beat whether that browser is there; false = it is alive, and nothing is being sent or read. null = a beat from before this.
  const browser = typeof last?.meta?.browser === "boolean" ? last.meta.browser : null;
  return ok({ summary: { ...summary, machine_next: summary.machine_next.slice(0, 40) }, today, score, beat_at, browser, ...(q.get("rows") ? { rows } : {}), ...(q.get("words") ? { words: await stageWords().catch(() => ({})) } : {}) });
});
