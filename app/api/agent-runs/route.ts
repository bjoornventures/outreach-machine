import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { sweepOrphanedRuns } from "@/lib/jobs/runs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  await sweepOrphanedRuns();

  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  const skill = url.searchParams.get("skill");
  const accountId = url.searchParams.get("account_id");
  const status = url.searchParams.get("status");
  const limit = id ? 1 : Math.min(Number(url.searchParams.get("limit") ?? 50), 200);

  // Egress guard — the durable-job poller wants ONE run every 4s, not the last 100 rows (each
  // carrying a full `output` blob) to then find it client-side. Filtering by id here is the fix.
  let q = db.from("tracking_runs").select("*").order("started_at", { ascending: false }).limit(limit);
  if (id) q = q.eq("id", id);
  if (skill) q = q.eq("skill", skill);
  if (accountId) q = q.eq("account_id", accountId);
  if (status) q = q.eq("status", status);

  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? []);
}
