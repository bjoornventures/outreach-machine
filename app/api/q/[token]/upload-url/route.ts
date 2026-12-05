import { NextResponse } from "next/server";
import { bjoornDb } from "@/lib/db";
import { canSubmit, resolveQuestionnaire } from "@/lib/onboarding/questionnaire";

// PUBLIC, token-gated. Mints a short-lived signed upload URL so the browser puts the file straight
// into private Supabase Storage. The token is the authentication: no token, no URL; a submitted
// questionnaire mints nothing more. Hosted-safe: database + storage only, nothing from the Mac.
export const runtime = "nodejs";

export const BUCKET = "onboarding-uploads";
const MAX_BYTES = 100 * 1024 * 1024;

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const account = await resolveQuestionnaire(token);
  if (!account) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!canSubmit(account, "en") && !canSubmit(account, "sv")) return NextResponse.json({ error: "already submitted" }, { status: 409 });

  const body = (await req.json().catch(() => ({}))) as { fileName?: string; kind?: string; size?: number };
  const kind = body.kind === "material" ? "material" : "voice";
  const size = Number(body.size ?? 0);
  if (!Number.isFinite(size) || size <= 0) return NextResponse.json({ error: "empty file" }, { status: 400 });
  if (size > MAX_BYTES) return NextResponse.json({ error: "file too large (max 100 MB)" }, { status: 413 });

  const rawName = String(body.fileName ?? "");
  const ext = (rawName.split(".").pop() || (kind === "voice" ? "webm" : "bin")).toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const key = `${account.id}/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

  // One retry absorbs a passing storage hiccup (a timeout was seen on the old, separate storage
  // project on 25 Oct 2026; storage is in the hub's own project since 7 Nov 2026). A second
  // failure is a real outage and the browser shows the upload error.
  let signed: { signedUrl: string; path: string } | null = null;
  let lastError = "";
  for (let attempt = 0; attempt < 2 && !signed; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
    const { data, error } = await bjoornDb.storage.from(BUCKET).createSignedUploadUrl(key);
    if (data && !error) signed = data;
    else lastError = error?.message ?? "no data";
  }
  if (!signed) {
    console.error("questionnaire upload-url:", lastError);
    return NextResponse.json({ error: "could not create upload url" }, { status: 500 });
  }
  const data = signed;
  // Bucket-qualified path: exactly what the generate pipeline and the admin page expect.
  return NextResponse.json({ signedUrl: data.signedUrl, path: data.path, fileUrl: `${BUCKET}/${data.path}` });
}
