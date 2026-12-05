import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { db } from "@/lib/db";
import { getSubmission, updateSubmissionStatus } from "@/lib/onboarding-db";
import { uniqueSlug } from "@/lib/accounts";
import fs from "fs";
import path from "path";
import { vaultPath } from "@/lib/runtime";
import { ensureContactForAccount, markContactClient } from "@/lib/account-contact";
import { provisionClient } from "@/lib/provision-client";

export const runtime = "nodejs";

const VAULT = vaultPath();

function slugify(s: string) {
  return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * Converts a won onboarding submission into a real client (Mac only: it moves vault folders):
 *  1. Finds the client's account: the one the path strip sent (account_id), else the one linked to
 *     this submission (accounts.onboarding_submission_id), else a name match. Only when none
 *     exists is a new account made, so pressing Convert twice never makes a second client.
 *  2. Moves the staged Business/Onboarding/<name>/ folder into Business/Clients/<name>/
 *     (so the generated _context becomes the client's live context, editable in Obsidian)
 *  3. Marks the account a client and the submission converted.
 *
 * Safe to press again: a second run finds the same account and merges whatever is still staged.
 * (The old second Supabase project's `clients` table is gone since 7 Nov 2026; nothing reads it.)
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { submission_id, account_id } = (await req.json().catch(() => ({}))) as { submission_id?: string; account_id?: string };
  if (!submission_id) return NextResponse.json({ error: "submission_id is required" }, { status: 400 });

  const sub = await getSubmission(submission_id);
  if (!sub) return NextResponse.json({ error: "submission not found" }, { status: 404 });

  const name = (sub.client_name || sub.business_name || "Client").trim();
  const slug = slugify(name);
  const vaultFolder = `Business/Clients/${name}`;
  const websiteAnswer = (sub.answers?.["q_website"] as { text?: string } | undefined)?.text ?? null;

  // ── 1. The account ────────────────────────────────────────────────────────
  // limit(1), not maybeSingle(): if two rows match, maybeSingle() errors, data is null and the
  // insert below would add a duplicate. Taking the first match promotes an existing one instead.
  type Acc = { id: string; kind: string; website: string | null; email: string | null; onboarding_submission_id: string | null };
  const COLS = "id, kind, website, email, onboarding_submission_id";
  const first = async (q: PromiseLike<{ data: unknown }>): Promise<Acc | null> => (((await q).data ?? []) as Acc[])[0] ?? null;
  let existing: Acc | null = null;
  if (account_id) existing = await first(db.from("accounts").select(COLS).eq("id", account_id).limit(1));
  if (!existing) existing = await first(db.from("accounts").select(COLS).eq("onboarding_submission_id", submission_id).limit(1));
  if (!existing) {
    existing = await first(db.from("accounts").select(COLS)
      .or(`bjoorn_client_slug.eq.${slug},name.eq.${name.replace(/[,()]/g, "")}`).limit(1));
  }

  // ── 2. The folder ─────────────────────────────────────────────────────────
  // Before any account write: if the move fails, nothing has changed and Convert can be pressed again.
  const stagingDir = path.join(VAULT, "Business", "Onboarding", name);
  const clientDir = path.join(VAULT, vaultFolder);
  try {
    if (fs.existsSync(stagingDir)) {
      fs.mkdirSync(path.dirname(clientDir), { recursive: true });
      if (fs.existsSync(clientDir)) {
        // Client folder exists — merge the _context across
        const srcCtx = path.join(stagingDir, "_context");
        const dstCtx = path.join(clientDir, "_context");
        fs.mkdirSync(dstCtx, { recursive: true });
        if (fs.existsSync(srcCtx)) for (const f of fs.readdirSync(srcCtx)) fs.renameSync(path.join(srcCtx, f), path.join(dstCtx, f));
      } else {
        fs.renameSync(stagingDir, clientDir);
      }
    } else {
      // No staged assets (concept not generated yet) — create an empty context folder
      fs.mkdirSync(path.join(clientDir, "_context"), { recursive: true });
    }
    // Standard client subfolders
    for (const d of ["Scripts", "out", "Profile Optimization"]) fs.mkdirSync(path.join(clientDir, d), { recursive: true });
  } catch (e) {
    return NextResponse.json({ error: `Failed to move folder: ${String(e)}` }, { status: 500 });
  }

  // ── 3. Account + submission ───────────────────────────────────────────────
  type Row = Parameters<typeof ensureContactForAccount>[0];
  let account: Row | null = null;
  if (existing) {
    const { data, error } = await db
      .from("accounts")
      .update({
        kind: "client",
        status: "active",
        vault_folder: vaultFolder,
        // Fill gaps only: never overwrite a website or email Adam already corrected by hand.
        ...(existing.website ? {} : { website: websiteAnswer }),
        ...(existing.email ? {} : { email: sub.client_email || null }),
        ...(existing.onboarding_submission_id ? {} : { onboarding_submission_id: submission_id }),
        last_touch_at: new Date().toISOString(),
      })
      .eq("id", existing.id)
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    account = data as Row;
  } else {
    const { data, error } = await db
      .from("accounts")
      .insert({
        kind: "client",
        name,
        slug: await uniqueSlug(slug || "client"),
        vault_folder: vaultFolder,
        website: websiteAnswer,
        email: sub.client_email || null,
        onboarding_submission_id: submission_id,
        source: "manual",
        status: "active",
        last_touch_at: new Date().toISOString(),
      })
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    account = data as Row;
  }

  // Best-effort from here: the conversion itself is done.
  try { await updateSubmissionStatus(submission_id, "converted"); } catch {}
  // Became a client just now (not via the path strip, which flips the kind first): give them what
  // every new client gets, a person page and their workspace (portal link, Drive tree).
  if (!existing || existing.kind !== "client") {
    try {
      const { contactId } = await ensureContactForAccount(account);
      await markContactClient(contactId);
    } catch (e) { console.error("[convert] contact:", (e as Error).message); }
    try { await provisionClient(account.id); } catch (e) { console.error("[convert] provision:", (e as Error).message); }
  }

  return NextResponse.json({ account: { id: account.id, contact_id: account.contact_id ?? null }, vaultFolder, website: websiteAnswer });
}
