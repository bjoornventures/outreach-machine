import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { getAccount } from "@/lib/accounts";
import { loadVaultContext, resolveVaultFolder } from "@/lib/vault-context";
import { isHosted } from "@/lib/runtime";

/** KB tab payload: DB entries (from calls) + vault _context docs (read-only). */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const account = await getAccount(id);
  if (!account) return NextResponse.json({ error: "not found" }, { status: 404 });

  const { data: entries } = await db
    .from("kb_entries")
    .select("*")
    .eq("account_id", id)
    .order("created_at", { ascending: false });

  return NextResponse.json({
    entries: entries ?? [],
    vault_folder: resolveVaultFolder(account),
    vault_docs: loadVaultContext(account, 6000),
    // The hosted hub has no vault; the tab says where the brand documents are instead.
    hosted: isHosted(),
  });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { category?: string; content?: string };
  if (!body.content?.trim()) return NextResponse.json({ error: "content is required" }, { status: 400 });

  const { data, error } = await db
    .from("kb_entries")
    .insert({ account_id: id, category: body.category ?? "fact", content: body.content.trim() })
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
