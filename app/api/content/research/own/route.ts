import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getClient } from "@/lib/content/clients";
import { getOwnContentSnapshot, refreshOwnContent } from "@/lib/content/own-content";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

// GET — cached "Your content" snapshot (all-time top reels + stats). No scraping.
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const client = await getClient(accountId);
  const handle = client?.instagram_handle ?? null;
  if (!handle) return NextResponse.json({ followers: null, topPosts: [], totalPosts: 0, hasHandle: false });

  const snapshot = await getOwnContentSnapshot(accountId, handle);
  return NextResponse.json({ ...snapshot, hasHandle: true });
}

// In-flight refreshes by account_id (module-level, single process). refreshOwnContent
// creates no agent_runs row, so this Set is the double-run guard — a second click while
// a refresh runs would double Apify spend and race the upserts.
const inFlight = new Set<string>();

// POST — pull fresh own reels (deep on first run / when deep=true, else incremental).
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { account_id, deep } = await req.json() as { account_id: string; deep?: boolean };
  const client = await getClient(account_id);
  const handle = client?.instagram_handle ?? null;
  if (!handle) return NextResponse.json({ error: "no Instagram handle set for this client" }, { status: 400 });

  if (inFlight.has(account_id)) {
    return NextResponse.json({ error: "a content refresh is already running for this client" }, { status: 409 });
  }
  inFlight.add(account_id);
  try {
    const result = await refreshOwnContent(account_id, handle, { deep: !!deep });
    return NextResponse.json({ ...result, hasHandle: true });
  } finally {
    inFlight.delete(account_id);
  }
}
