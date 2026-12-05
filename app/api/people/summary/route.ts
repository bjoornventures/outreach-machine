import { route, ok } from "@/lib/api";
import { db } from "@/lib/db";
import { peopleSummary } from "@/lib/people";
import { sanitizePlan } from "@/lib/value-plan";
export const runtime = "nodejs";

const PREFIX = "Generate brand assets for ";

/**
 * The sidebar's numbers, plus every questionnaire that came in and still waits on "Generate brand assets" (the
 * to-do the submit route opens and the generator closes). Adam, 31 Oct 2026: "I want some notification or just
 * anything when I have got their answer." The rail shows each one on every page until the assets are made.
 */
export const GET = route(async () => {
  const [summary, { data }, { data: warm }] = await Promise.all([
    peopleSummary(),
    db.from("todos").select("account_id,text,accounts(kind)").ilike("text", `${PREFIX}%`).neq("state", "done").limit(10),
    db.from("contacts").select("value_plan").eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed", "page_live"]),
  ]);
  // the rail's number on Looms: a Loom to record or a page to send. The follow-ups are on Send today
  const looms = ((warm ?? []) as { value_plan: unknown }[]).map((r) => sanitizePlan(r.value_plan))
    .filter((v) => !v.loom_id || !v.page_sent_at).length;
  const answered = ((data ?? []) as unknown as { account_id: string; text: string; accounts: { kind: string } | null }[])
    .filter((t) => t.account_id)
    .map((t) => ({ id: t.account_id, name: t.text.slice(PREFIX.length), kind: t.accounts?.kind ?? "prospect" }));
  return ok({ ...summary, answered, looms });
});
