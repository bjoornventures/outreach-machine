import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase";

// ONE project for everything (7 Nov 2026, Adam: "it's better to have everything in one place"). The tracking CRM, outreach,
// content (0030) and now the onboarding (0064: submissions, material_uploads, brand_assets, clients, the onboarding-uploads
// bucket) all live in the hub's project. `outreachDb` and `bjoornDb` are the same admin client under their old names, so the
// code that read the old BV Dashboard project (pezxfrkpjpqmiqqqyvqh) reads the hub now without a rewrite.
export const db: SupabaseClient = supabaseAdmin;
export const outreachDb: SupabaseClient = supabaseAdmin;
export const bjoornDb: SupabaseClient = supabaseAdmin;

export function outreachConfigured(): boolean { return true; }
export function bjoornConfigured(): boolean { return true; }
