import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { invalidateTransporter } from "@/lib/email-send";

const PATCHABLE = new Set([
  "email", "sender_name", "status", "warmup_started_on", "target_daily", "notes",
  "smtp_host", "smtp_port", "imap_host", "imap_port", "secret_env", "reply_to",
]);
const NUMERIC = new Set(["smtp_port", "imap_port", "target_daily"]);

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (!PATCHABLE.has(k)) continue;
    if (v === "" || v === null) { patch[k] = null; continue; }
    patch[k] = NUMERIC.has(k) ? Number(v) || null : v;
  }
  if (!Object.keys(patch).length) return NextResponse.json({ error: "nothing to update" }, { status: 400 });

  const { data, error } = await db.from("email_mailboxes").update(patch).eq("id", id).select("*").single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  invalidateTransporter(id); // config changed → drop the cached SMTP transporter
  return NextResponse.json(data);
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { error } = await db.from("email_mailboxes").delete().eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
