import { NextResponse } from "next/server";
import { kindFor } from "@/lib/content/agent/runs";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { getClient } from "@/lib/content/clients";
import { startRun, finishRun } from "@/lib/content/agent/runs";
import {
  fetchYouTubeStats,
  fetchInstagramStats,
  fetchTikTokStats,
  type PlatformStats,
} from "@/lib/content/research";

export const runtime = "nodejs";

// GET — return cached research data for a client
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });

  const { data } = await supabaseAdmin
    .from("research_cache")
    .select("*")
    .eq("account_id", accountId)
    .order("fetched_at", { ascending: false });

  // Return most recent per platform
  const byPlatform: Record<string, PlatformStats> = {};
  for (const row of data ?? []) {
    if (!byPlatform[row.platform]) {
      byPlatform[row.platform] = row.raw as PlatformStats;
    }
  }

  return NextResponse.json(byPlatform);
}

// POST — trigger a fresh fetch and cache the results
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { account_id } = await req.json() as { account_id: string };
  const client = await getClient(account_id);
  if (!client) return NextResponse.json({ error: "client not found" }, { status: 404 });

  // One research fetch per client at a time — a concurrent run would double Apify spend.
  // 30-min cutoff so a stale zombie row can never block refreshes forever.
  const cutoff = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const { data: running } = await supabaseAdmin.from("agent_runs")
    .select("id").eq("kind", kindFor("research")).eq("args->>account_id", account_id)
    .eq("status", "running").gte("started_at", cutoff).limit(1);
  if (running && running.length > 0) {
    return NextResponse.json({ error: "a research fetch is already running for this client" }, { status: 409 });
  }

  const runId = await startRun("research", account_id, { handles: { ig: client.instagram_handle, tt: client.tiktok_handle, yt: client.youtube_handle } });
  const results: Record<string, PlatformStats | null> = {};

  // Fetch sequentially to respect Apify 2-concurrent cap
  if (client.instagram_handle) {
    results.instagram = await fetchInstagramStats(client.instagram_handle);
  }
  if (client.tiktok_handle) {
    results.tiktok = await fetchTikTokStats(client.tiktok_handle);
  }
  if (client.youtube_handle) {
    results.youtube = await fetchYouTubeStats(client.youtube_handle);
  }

  // Cache to Supabase
  for (const [platform, stats] of Object.entries(results)) {
    if (!stats) continue;
    await supabaseAdmin.from("research_cache").insert({
      account_id,
      platform,
      raw: stats,
    });
  }

  await finishRun(runId, "done", `Fetched: ${Object.keys(results).join(", ")}`);
  return NextResponse.json(results);
}
