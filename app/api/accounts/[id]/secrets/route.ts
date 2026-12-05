import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getAccount } from "@/lib/accounts";
import { listSecrets, setSecret, deleteSecret, secretsConfigured } from "@/lib/client-secrets";

// ⚠ THERE IS NO GET-THE-VALUE ROUTE HERE, AND THAT IS THE DESIGN.
//
// The dashboard needs to show WHICH keys a client has given us and let Adam add or rotate one. It
// never needs to display one back. An endpoint that returned a decrypted client credential over
// HTTP would be a single misconfigured auth check away from being the leak this table exists to
// prevent. Server code that genuinely needs a value calls getSecret() directly; a human who needs
// one uses `npx tsx scripts/client-secrets.mts get`, which is a deliberate act at a terminal.

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  if (!(await getAccount(id))) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!secretsConfigured()) return NextResponse.json({ configured: false, secrets: [] });
  return NextResponse.json({ configured: true, secrets: await listSecrets(id) });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  if (!(await getAccount(id))) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { key_name, value, note } = (await req.json()) as { key_name?: string; value?: string; note?: string };
  if (!key_name || !value) return NextResponse.json({ error: "key_name and value are required" }, { status: 400 });
  try {
    await setSecret(id, key_name.trim(), value, note?.trim() || undefined);
    return NextResponse.json({ ok: true, secrets: await listSecrets(id) });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 400 });
  }
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const key = new URL(req.url).searchParams.get("key_name");
  if (!key) return NextResponse.json({ error: "key_name is required" }, { status: 400 });
  await deleteSecret(id, key);
  return NextResponse.json({ ok: true, secrets: await listSecrets(id) });
}
