import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { listScripts, saveScript, ingestNewVaultScripts } from "@/lib/content/scripts";
import { getClient } from "@/lib/content/clients";
import type { ScriptFormat } from "@/lib/content/supabase";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const scripts = await listScripts(accountId);
  return NextResponse.json(scripts);
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json() as {
    id?: string;
    account_id: string;
    title: string;
    format: ScriptFormat;
    content: string;
    vault_path?: string;
    source_url?: string;
  };

  const client = await getClient(body.account_id);
  if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });

  try {
    const script = await saveScript({
      id: body.id,
      accountId: body.account_id,
      vaultFolder: client.vault_folder,
      title: body.title,
      format: body.format,
      content: body.content,
      vaultPath: body.vault_path,
      sourceUrl: body.source_url,
    });
    return NextResponse.json(script);
  } catch (e) {
    // Surface the real failure (DB error, unwritable vault path) as { error } so the
    // client toast shows the cause instead of a generic 500.
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

// Called after agent run completes to ingest any new vault files
export async function PUT(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json() as { account_id: string; since: string };
  const client = await getClient(body.account_id);
  if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });

  const ingested = await ingestNewVaultScripts(
    body.account_id,
    client.vault_folder,
    new Date(body.since)
  );
  return NextResponse.json(ingested);
}
