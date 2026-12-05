import fs from "fs";
import path from "path";
import { supabaseAdmin, type DashboardClient } from "@/lib/content/supabase";
import { vaultPath } from "@/lib/runtime";

// The single adapter between the content code's `DashboardClient` and the hub's `accounts` row.
//
// `clients` is gone (migration 0030) — an account IS the client. Two differences have to be
// absorbed here rather than pushed out into forty call sites:
//
//  1. The brand kit lives in `accounts.brand` jsonb (0028), not in four colour/font columns. Read
//     flattens it out, write folds it back in.
//  2. `accounts` holds prospects as well as clients. Only `kind='client'` rows are content clients:
//     a prospect has no vault folder, no Drive tree and no brand kit, and offering one in the
//     content picker means a generated script written against nothing.

const VAULT = vaultPath();
const CLIENTS_DIR = path.join(VAULT, "Business/Clients");

/** The columns of `accounts` that make up a DashboardClient. Never `select("*")` — an account row
 *  carries the whole outreach record (scores, breakdowns, marketing_overview jsonb) and this list
 *  is polled by the client picker. */
const COLS =
  "id,slug,name,vault_folder,instagram_handle,tiktok_handle,youtube_handle," +
  "drive_folder_id,zernio_social_set_id,trial_daily_limit,brand,created_at";

interface AccountRow {
  id: string; slug: string; name: string; vault_folder: string | null;
  instagram_handle: string | null; tiktok_handle: string | null; youtube_handle: string | null;
  drive_folder_id: string | null; zernio_social_set_id: string | null;
  trial_daily_limit: number | null; brand: Record<string, unknown> | null; created_at: string;
}

/** accounts row → the shape every content module already expects. */
export function toDashboardClient(a: AccountRow): DashboardClient {
  const b = (a.brand ?? {}) as Record<string, string | null>;
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    vault_folder: a.vault_folder ?? "",
    instagram_handle: a.instagram_handle,
    tiktok_handle: a.tiktok_handle,
    youtube_handle: a.youtube_handle,
    drive_folder_id: a.drive_folder_id,
    zernio_social_set_id: a.zernio_social_set_id,
    primary_color: b.primary_color ?? null,
    accent_color: b.accent_color ?? null,
    heading_font: b.heading_font ?? null,
    body_font: b.body_font ?? null,
    trial_daily_limit: a.trial_daily_limit,
    created_at: a.created_at,
  };
}

/** The inverse, for writes: the four brand fields go back into the jsonb, everything else is a
 *  plain column. Keys the caller did not set are left untouched rather than nulled — a partial
 *  update that silently wipes the accent colour is worse than one that fails. */
export function fromDashboardClient(
  patch: Partial<DashboardClient>,
  existingBrand: Record<string, unknown> = {},
): Record<string, unknown> {
  const brandKeys = ["primary_color", "accent_color", "heading_font", "body_font"] as const;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if ((brandKeys as readonly string[]).includes(k)) continue;
    if (k === "id" || k === "created_at") continue;
    out[k] = v;
  }
  const brand = { ...existingBrand };
  let touched = false;
  for (const k of brandKeys) {
    if (k in patch) { brand[k] = patch[k] ?? null; touched = true; }
  }
  if (touched) out.brand = brand;
  return out;
}

export function listVaultClients(): string[] {
  try {
    return fs
      .readdirSync(CLIENTS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .filter((n) => !n.startsWith("."));
  } catch {
    return [];
  }
}

export async function listClients(): Promise<DashboardClient[]> {
  const { data, error } = await supabaseAdmin
    .from("accounts")
    .select(COLS)
    .eq("kind", "client")
    .order("name");
  if (error) return [];
  return (data as unknown as AccountRow[]).map(toDashboardClient);
}

export async function getClient(id: string): Promise<DashboardClient | null> {
  const { data } = await supabaseAdmin
    .from("accounts")
    .select(COLS)
    .eq("id", id)
    .single();
  return data ? toDashboardClient(data as unknown as AccountRow) : null;
}

export function clientContextPath(client: DashboardClient): string {
  return path.join(VAULT, client.vault_folder, "_context");
}

export function clientScriptsPath(client: DashboardClient): string {
  return path.join(VAULT, client.vault_folder, "Scripts");
}
