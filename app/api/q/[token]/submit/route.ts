import { NextResponse } from "next/server";
import { bjoornDb } from "@/lib/db";
import { canSubmit, markSubmitted, resolveQuestionnaire } from "@/lib/onboarding/questionnaire";
import { isRecordingKey, sectionsFor } from "@/lib/onboarding/questions";
import { todosOnQuestionnaireIn } from "@/lib/path-todos";
import { startBrandKitFromSubmission } from "@/lib/brand-kit";

// PUBLIC, token-gated. Writes the submission where the pipeline reads it (`submissions` +
// `material_uploads`, in the hub's one Supabase project since 7 Nov 2026), then stamps the account.
export const runtime = "nodejs";
export const maxDuration = 60;

const BUCKET = "onboarding-uploads";
const MAX_TEXT = 20_000;

type Answer = { type: "text" | "voice"; text?: string; file_url?: string; file_name?: string };
type Material = { label?: string; file_url: string; file_name?: string; file_type?: string; file_size?: number };

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const account = await resolveQuestionnaire(token);
  if (!account) return NextResponse.json({ error: "not found" }, { status: 404 });
  const body = (await req.json().catch(() => null)) as {
    answers?: Record<string, Answer>;
    materials?: Material[];
    name?: string;
    email?: string;
    website?: string;
    language?: string;
  } | null;
  if (!body) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const language = body.language === "sv" ? "sv" : body.language === "en" ? "en" : account.language;
  if (!canSubmit(account, language)) return NextResponse.json({ error: "already submitted" }, { status: 409 });
  // A brand link's second language is the same person again: the brand kit is already running.
  const firstSubmission = account.submittedLangs.length === 0;

  // Only this account's own uploads may be referenced. A path for another folder is a forged body.
  const ownFile = (p: unknown) => typeof p === "string" && p.startsWith(`${BUCKET}/${account.id}/`);
  const questionIds = new Set(sectionsFor(account.set, Object.keys(account.prefill)).flatMap((s) => s.questions.map((q) => q.id)));

  const answers: Record<string, Answer> = {};
  for (const [key, a] of Object.entries(body.answers ?? {})) {
    if (!a || typeof a !== "object") continue;
    if (!questionIds.has(key) && !isRecordingKey(key)) continue;
    if (a.type === "voice") {
      if (!ownFile(a.file_url)) continue;
      answers[key] = { type: "voice", file_url: a.file_url, file_name: String(a.file_name ?? "").slice(0, 200) };
    } else if (typeof a.text === "string" && a.text.trim()) {
      answers[key] = { type: "text", text: a.text.trim().slice(0, MAX_TEXT) };
    }
  }

  const materials = (Array.isArray(body.materials) ? body.materials : [])
    .filter((m) => m && ownFile(m.file_url))
    .slice(0, 50);

  const name = String(body.name ?? "").trim().slice(0, 200) || account.name;
  const email = String(body.email ?? "").trim().slice(0, 200) || account.email || null;
  const website = String(body.website ?? "").trim().slice(0, 300) || account.website || null;
  // The generate and convert routes read the website from answers.q_website; keep feeding it.
  if (website) answers.q_website = { type: "text", text: website };

  // What they already answered before the sale goes in beside what they answered now, so the brand
  // documents are written from all of it. Counted after hasContent: a prefill alone is no submission.
  const prefilled: Record<string, Answer> = {};
  for (const [qid, text] of Object.entries(account.prefill)) prefilled[qid] = { type: "text", text: text.slice(0, MAX_TEXT) };

  const hasContent =
    materials.length > 0 ||
    Object.entries(answers).some(([k, a]) => k !== "q_website" && (a.type === "voice" || (a.text ?? "").trim()));
  if (!hasContent) return NextResponse.json({ error: "nothing to submit" }, { status: 400 });

  const { data: sub, error } = await bjoornDb
    .from("submissions")
    .insert({
      client_name: name,
      client_email: email,
      business_name: account.company,
      answers: { ...prefilled, ...answers },
      status: "submitted",
      language,
    })
    .select("id")
    .single();
  if (error || !sub) {
    console.error("questionnaire submit:", error?.message);
    return NextResponse.json({ error: "could not save" }, { status: 500 });
  }
  const submissionId = (sub as { id: string }).id;

  if (materials.length > 0) {
    const rows = materials.map((m) => ({
      submission_id: submissionId,
      label: m.label ? String(m.label).slice(0, 200) : null,
      file_url: m.file_url,
      file_name: m.file_name ? String(m.file_name).slice(0, 300) : null,
      file_type: m.file_type ? String(m.file_type).slice(0, 100) : null,
      file_size: Number.isFinite(Number(m.file_size)) ? Number(m.file_size) : null,
    }));
    const { error: mErr } = await bjoornDb.from("material_uploads").insert(rows);
    if (mErr) console.error("questionnaire materials:", mErr.message);
  }

  try {
    await markSubmitted(account, submissionId, language, {
      email: email && !account.email ? email : null,
      website: website && !account.website ? website : null,
    });
  } catch (e) {
    // The submission is saved; a failed stamp must not tell the client it was lost.
    console.error("questionnaire markSubmitted:", (e as Error).message);
  }
  try {
    await todosOnQuestionnaireIn(account.id, account.name);
  } catch (e) {
    console.error("questionnaire todos:", (e as Error).message);
  }

  // The brand kit starts itself: inputs prefilled from the brand answers, intake queued for the Mac
  // worker (pull uploads → propose tokens → build the draft kit). Best-effort, same rule as above.
  if (firstSubmission) {
    try {
      await startBrandKitFromSubmission(account.id, name, submissionId, { ...prefilled, ...answers });
    } catch (e) {
      console.error("questionnaire brand kit start:", (e as Error).message);
    }
  }

  return NextResponse.json({ ok: true, submissionId });
}
