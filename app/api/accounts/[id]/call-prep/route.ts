import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { getAccount } from "@/lib/accounts";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { writeCallPrepDoc } from "@/lib/call-prep";
import { runCallPrep } from "@/lib/call-prep-run";
import type { CallPrep } from "@/lib/tracking-types";

export const runtime = "nodejs";
// Up to three long claude -p runs over the full playbook + their scrape + their site.
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * POST /api/accounts/[id]/call-prep  { what?: "plan" | "catalog" | "sheet" | "both" }
 *
 * "plan"    — the Call-1 plan: five phases adapted to their business.
 * "catalog" — the wide interview catalog, grouped by topic, with the best 2-3 picked.
 * "sheet"   — the discovery sheet Adam actually reads on the call.
 * "both"    — default: all three, in order.
 *
 * Each lands in two places: on the account for the Prep tab, and as markdown in the prospect's vault
 * `Calls/` folder — the prep is read on a phone ten minutes before the call, not in a browser tab.
 *
 * WHY THIS IS A DURABLE SSE JOB AND NOT A PLAIN POST
 * A fresh prospect needs the whole chain: question bank, then plan, then sheet — three sequential
 * `claude -p` runs, four to six minutes end to end. As a plain JSON POST that was a button with a
 * small spinner and nothing else: no way to tell a slow run from a dead one, no way to know which
 * of the three was in flight, and a reload or a click on another tab threw away the only indication
 * anything was happening at all. Streaming it names the current step, and persisting each step to
 * `tracking_runs` means the work survives the client leaving — come back and the progress is still
 * there, and the finished prep lands on the account either way.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { what?: string };
  const what = body.what === "plan" || body.what === "catalog" || body.what === "sheet" ? body.what : "both";

  const account = await getAccount(id);
  if (!account) return new Response("account not found", { status: 404 });

  return durableSSE({
    skill: "call-prep",
    accountId: id,
    args: { what },
    label: `Call prep · ${account.name}`,
    work: async (emit) => {
      const wrote = await runCallPrep(id, what, { phase: emit.phase, pct: emit.pct, steps: emit.steps });
      return JSON.stringify({ wrote });
    },
  });
}

/**
 * PATCH /api/accounts/[id]/call-prep  { prep }
 *
 * Save an EDITED plan. This is the point of the Prep tab's edit mode: most of a discovery plan is
 * right the first time and only a few lines want changing, so the alternative to editing in place
 * was regenerating the whole thing (a long claude -p run that also throws away every tweak) or
 * copying it into a notebook by hand. The plan is a document Adam owns, not a generated artefact he
 * has to accept whole.
 *
 * `vault_path` and `generated_at` are carried over from the stored plan rather than trusted from the
 * client — an edit is not a regeneration, and the markdown is rewritten from the edited plan so the
 * vault copy never drifts from the dashboard one.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { prep?: CallPrep };
  const incoming = body.prep;
  if (!incoming || !Array.isArray(incoming.phases)) {
    return NextResponse.json({ error: "prep with phases is required" }, { status: 400 });
  }

  const account = await getAccount(id);
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });
  const stored = account.call_prep as CallPrep | null;

  const prep: CallPrep = {
    ...incoming,
    language: stored?.language ?? incoming.language,
    framework: stored?.framework ?? incoming.framework ?? [],
    generated_at: stored?.generated_at,
    vault_path: stored?.vault_path ?? null,
  };

  // Rewrite the SAME file, not today's. The plan's filename carries the day it was generated, so
  // saving an edit the morning of the call would otherwise leave two plans in the Calls folder and
  // no way to tell which one is current.
  const originalDay = stored?.vault_path?.split("/").pop()?.slice(0, 10);
  const day = originalDay && /^\d{4}-\d{2}-\d{2}$/.test(originalDay) ? new Date(`${originalDay}T12:00:00Z`) : new Date();
  try { prep.vault_path = writeCallPrepDoc(account, prep, day); }
  catch (e) { console.error(`[call-prep] vault rewrite for ${account.name} failed:`, e); }

  const { error } = await db.from("accounts").update({ call_prep: prep }).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(prep);
}
