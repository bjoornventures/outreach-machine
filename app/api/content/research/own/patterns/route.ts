import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { getClient } from "@/lib/content/clients";
import { durableSSE } from "@/lib/content/jobs/durable-sse";
import { analyzeOwnTopPosts, synthesizeWinningPatterns, getWinningPatterns } from "@/lib/content/own-analysis";

export const runtime = "nodejs";
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

// GET — the stored winning-patterns doc (no compute).
export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(req.url);
  const accountId = searchParams.get("account_id");
  if (!accountId) return NextResponse.json({ error: "account_id required" }, { status: 400 });
  const stored = await getWinningPatterns(accountId);
  return NextResponse.json(stored ?? null);
}

// POST — durable job: deconstruct the client's top reels, then synthesize patterns.
// Runs server-side to completion even if the client navigates away (durableSSE).
export async function POST(req: Request) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { account_id } = await req.json() as { account_id: string };
  const client = await getClient(account_id);
  const clientName = client?.name ?? "this creator";

  return durableSSE({
    skill: "winning-patterns",
    accountId: account_id,
    label: `Winning patterns · ${clientName}`,
    work: async (emit) => {
      emit.phase("Analyzing your top reels…");
      const analyzed = await analyzeOwnTopPosts(account_id, emit);
      emit.phase("Finding your winning patterns…");
      const patterns = await synthesizeWinningPatterns(account_id, clientName, emit);
      if (patterns) emit.raw("patterns", { patterns });
      return patterns
        ? `Analyzed ${analyzed} new reel${analyzed === 1 ? "" : "s"} · winning patterns updated`
        : `Analyzed ${analyzed} reel${analyzed === 1 ? "" : "s"} — need at least 3 analyzed reels to find patterns`;
    },
  });
}
