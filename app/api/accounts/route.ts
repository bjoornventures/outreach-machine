import { NextResponse } from "next/server";
import { normalizeContactPatch } from "@/lib/contact-fields";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { listAccounts, slugify, uniqueSlug } from "@/lib/accounts";
import { computeMrr, dominantCurrency } from "@/lib/money";
import { dayKey } from "@/lib/followup";
import { ensureContactForAccount } from "@/lib/account-contact";
import { todosOnConvert } from "@/lib/path-todos";
import { provisionClient } from "@/lib/provision-client";
import type { Deal } from "@/lib/tracking-types";

// Provisioning makes the Drive tree with a handful of API calls; the default limit is too tight for it.
export const maxDuration = 60;

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const url = new URL(req.url);
  const kind = url.searchParams.get("kind") ?? undefined;

  const accounts = await listAccounts(kind);

  // One query for all deals → per-account MRR without N+1.
  const { data: dealRows } = await db.from("deals").select("*");
  const dealsByAccount = new Map<string, Deal[]>();
  for (const d of (dealRows ?? []) as Deal[]) {
    const arr = dealsByAccount.get(d.account_id) ?? [];
    arr.push(d);
    dealsByAccount.set(d.account_id, arr);
  }

  // One query for all open to-dos → per-account alert counts (Alessandro's red bells).
  // Local day (see lib/followup dayKey) so overdue counts don't drift a day at UTC+8.
  const today = dayKey(new Date());
  const { data: todoRows } = await db
    .from("todos")
    .select("account_id, due_on")
    .eq("done", false);
  const openByAccount = new Map<string, number>();
  const overdueByAccount = new Map<string, number>();
  for (const t of (todoRows ?? []) as { account_id: string; due_on: string | null }[]) {
    openByAccount.set(t.account_id, (openByAccount.get(t.account_id) ?? 0) + 1);
    if (t.due_on && t.due_on < today) {
      overdueByAccount.set(t.account_id, (overdueByAccount.get(t.account_id) ?? 0) + 1);
    }
  }

  const withMoney = accounts.map((a) => ({
    ...a,
    mrr: computeMrr(dealsByAccount.get(a.id) ?? []),
    currency: dominantCurrency(dealsByAccount.get(a.id) ?? []),
    deal_count: (dealsByAccount.get(a.id) ?? []).length,
    open_todos: openByAccount.get(a.id) ?? 0,
    overdue_todos: overdueByAccount.get(a.id) ?? 0,
  }));

  return NextResponse.json(withMoney);
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = normalizeContactPatch((await req.json().catch(() => ({}))) as Record<string, unknown>);

  const name = String(body.name ?? "").trim();
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
  const kind = body.kind === "client" ? "client" : "prospect";

  const slug = await uniqueSlug(slugify(name));
  const { data, error } = await db
    .from("accounts")
    .insert({
      kind,
      name,
      slug,
      company: body.company || null,
      email: body.email || null,
      linkedin_url: body.linkedin_url || null,
      website: body.website || null,
      instagram_handle: body.instagram_handle || null,
      telegram_channel: body.telegram_channel || null,
      whatsapp: body.whatsapp || null,
      phone: body.phone || null,
      facebook_url: body.facebook_url || null,
      youtube_handle: body.youtube_handle || null,
      tiktok_handle: body.tiktok_handle || null,
      notes: body.notes || null,
      source: "manual",
      status: kind === "client" ? "active" : "new",
      last_touch_at: new Date().toISOString(),
    })
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (kind !== "client") return NextResponse.json(data);

  // "Add client" on the Clients page makes a whole client in one press, the same as the
  // prospect-to-client flip in PATCH /api/accounts/[id]: their person page, the morning-after
  // to-dos and provisioning (portal link, Drive tree, vault folder name). All of it is safe on the
  // hosted hub: the portal token is a database write, Drive is an API call (skipped when the Drive
  // keys are not set), and the vault step only records the folder name there; the Mac makes the
  // folder itself. Each step is best-effort: the client row is already saved, and the Roadmap tab
  // has a "Create the portal" button that re-runs provisioning.
  const row = data as { id: string; name: string } & Parameters<typeof ensureContactForAccount>[0];
  let contactId: string | null = null;
  try { contactId = (await ensureContactForAccount(row)).contactId; }
  catch (e) { console.error("[accounts] contact:", (e as Error).message); }
  try { await todosOnConvert(row.id, row.name); }
  catch (e) { console.error("[accounts] todos:", (e as Error).message); }
  let provision: unknown;
  try { provision = await provisionClient(row.id); }
  catch (e) { provision = { ok: false, steps: {}, error: String(e instanceof Error ? e.message : e) }; }

  return NextResponse.json({ ...row, contact_id: contactId ?? row.contact_id ?? null, provision });
}
