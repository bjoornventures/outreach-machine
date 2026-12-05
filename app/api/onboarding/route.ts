import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { db } from "@/lib/db";
import { getSubmissions, getSubmission, getMaterialUploads, type Submission } from "@/lib/onboarding-db";

export const runtime = "nodejs";

const BUCKET = "onboarding-uploads";
/** Signed links last an hour: long enough to listen through the recordings before a call. */
const SIGNED_SECONDS = 60 * 60;

/** Storage keys look like "onboarding-uploads/<account>/<file>". Older rows may hold a full URL. */
function storageKey(fileUrl: string | null | undefined): string | null {
  if (!fileUrl || /^https?:\/\//i.test(fileUrl)) return null;
  return fileUrl.startsWith(`${BUCKET}/`) ? fileUrl.slice(BUCKET.length + 1) : fileUrl;
}

/** One signed link per stored file (one storage call for all of them). A full URL is passed through. */
async function signAll(fileUrls: (string | null | undefined)[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const keys: string[] = [];
  for (const u of fileUrls) {
    if (!u) continue;
    const key = storageKey(u);
    if (key) keys.push(key);
    else out.set(u, u);
  }
  if (!keys.length) return out;
  const { data, error } = await db.storage.from(BUCKET).createSignedUrls([...new Set(keys)], SIGNED_SECONDS);
  if (error) { console.error("onboarding signed urls:", error.message); return out; }
  for (const row of data ?? []) {
    if (row.path && row.signedUrl) out.set(`${BUCKET}/${row.path}`, row.signedUrl);
  }
  // A row stored without the bucket prefix is looked up by its bare key too.
  for (const u of fileUrls) if (u && !out.has(u)) { const s = out.get(`${BUCKET}/${storageKey(u)}`); if (s) out.set(u, s); }
  return out;
}

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");

  if (id) {
    const [submission, materials] = await Promise.all([getSubmission(id), getMaterialUploads(id)]);
    // ?urls=1 (the Questionnaire tab): signed links so recordings play and uploads open. The path
    // strip polls this without the flag and skips the storage call.
    if (submission && searchParams.get("urls") === "1") {
      const answers = submission.answers ?? {};
      const signed = await signAll([
        ...Object.values(answers).map((a) => (a?.type === "voice" ? a.file_url : null)),
        ...materials.map((m) => m.file_url),
      ]);
      const withUrls: Record<string, Submission["answers"][string] & { signed_url?: string | null }> = {};
      for (const [k, a] of Object.entries(answers)) {
        withUrls[k] = a?.type === "voice" ? { ...a, signed_url: (a.file_url && signed.get(a.file_url)) || null } : a;
      }
      return NextResponse.json({
        submission: { ...submission, answers: withUrls },
        materials: materials.map((m) => ({ ...m, signed_url: signed.get(m.file_url) ?? null })),
      });
    }
    return NextResponse.json({ submission, materials });
  }

  // The list (Questionnaires page): each submission with the account it belongs to, so the page
  // can link to that person's page, where everything for them happens.
  const submissions = await getSubmissions();
  const { data: accRows } = submissions.length
    ? await db.from("accounts").select("id, contact_id, onboarding_submission_id")
        .in("onboarding_submission_id", submissions.map((s) => s.id))
    : { data: [] };
  const bySub = new Map<string, { id: string; contact_id: string | null }>();
  for (const a of (accRows ?? []) as { id: string; contact_id: string | null; onboarding_submission_id: string }[]) {
    bySub.set(a.onboarding_submission_id, { id: a.id, contact_id: a.contact_id });
  }
  // A second-language submission from the same person belongs to the same account.
  const same = (a: Submission, b: Submission) => Boolean(a.client_email) && a.client_email === b.client_email && a.client_name === b.client_name;
  return NextResponse.json(submissions.map((s) => {
    const acc = bySub.get(s.id) ?? [...bySub.entries()].map(([sid, v]) => ({ sid, v }))
      .find(({ sid }) => { const o = submissions.find((x) => x.id === sid); return o ? same(o, s) : false; })?.v ?? null;
    return { ...s, account_id: acc?.id ?? null, person_id: acc?.contact_id ?? null };
  }));
}
