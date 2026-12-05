import { bjoornDb as supabaseAdmin } from "@/lib/db";

// Onboarding now lives in the same BV Dashboard Supabase project (was Neon).
// Service-role client → bypasses RLS, so submissions/uploads stay private (no anon policies).

export interface Submission {
  id: string;
  client_name: string;
  client_email: string;
  business_name: string;
  status: string;
  created_at: string;
  updated_at: string;
  drive_folder_url: string | null;
  drive_folder_id: string | null;
  answers: Record<string, { type: string; text?: string; file_url?: string; transcript?: string }>;
  language: string;
}

export interface BrandAsset {
  id: string;
  submission_id: string;
  asset_type: string;
  content_md: string;
  generated_at: string;
  drive_file_url: string | null;
}

export interface MaterialUpload {
  id: string;
  submission_id: string;
  label: string | null;
  file_url: string;       // Supabase storage path "onboarding-uploads/<sub>/<file>" (private)
  file_name: string | null;
  file_type: string | null;
  file_size: number | null;
}

export async function getSubmissions(): Promise<Submission[]> {
  const { data } = await supabaseAdmin
    .from("submissions")
    .select("id, client_name, client_email, business_name, status, created_at, updated_at, drive_folder_url, drive_folder_id, language")
    .order("created_at", { ascending: false })
    .limit(50);
  return (data ?? []) as Submission[];
}

export async function getSubmission(id: string): Promise<Submission | null> {
  const { data } = await supabaseAdmin.from("submissions").select("*").eq("id", id).maybeSingle();
  return (data as Submission) ?? null;
}

export async function getAssets(submissionId: string): Promise<BrandAsset[]> {
  const { data } = await supabaseAdmin
    .from("brand_assets").select("*").eq("submission_id", submissionId)
    .order("generated_at", { ascending: false });
  return (data ?? []) as BrandAsset[];
}

export async function getMaterialUploads(submissionId: string): Promise<MaterialUpload[]> {
  const { data } = await supabaseAdmin
    .from("material_uploads").select("*").eq("submission_id", submissionId)
    .order("created_at", { ascending: true });
  return (data ?? []) as MaterialUpload[];
}

export async function updateSubmissionStatus(id: string, status: string): Promise<void> {
  // Stamp updated_at so a "generating" status carries WHEN it started — the assets route uses this to
  // detect a generation orphaned by a server crash (which would otherwise pin the card at "Generating…"
  // and disable the button forever, since the reset only runs in the generate route's catch block).
  await supabaseAdmin.from("submissions").update({ status, updated_at: new Date().toISOString() }).eq("id", id);
}
