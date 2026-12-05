import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { supabaseAdmin } from "@/lib/content/supabase";
import { sweepOrphanedRuns, kindFor, toAgentRun, KIND_PREFIX } from "@/lib/content/agent/runs";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // Resolve zombie "running" rows left behind by a server restart (one-shot per boot).
  await sweepOrphanedRuns();

  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const accountId = searchParams.get("account_id");
  const skill = searchParams.get("skill");
  const status = searchParams.get("status");
  const limit = id ? 1 : Math.min(parseInt(searchParams.get("limit") ?? "50"), 100);

  // Egress guard. `output` holds the agent's FULL text result — the single fattest column here — and
  // these rows are polled every 4s. Lists only ever render a 60-char subtitle from it, so they ask
  // for `fields=light` and get everything except output; the durable-job poller wants the real
  // output but only ever for ONE run, so it passes `id` and reads one row instead of scanning 100.
  const light = searchParams.get("fields") === "light";
  const columns = light
    ? "id,kind,args,status,error,progress,started_at,completed_at"
    : "*";

  const query = supabaseAdmin
    .from("agent_runs")
    .select(columns)
    .order("started_at", { ascending: false })
    .limit(limit);

  if (id) query.eq("id", id);
  // account_id and skill are not columns on the hub's agent_runs — see lib/content/agent/runs.ts.
  // Unfiltered, this endpoint would hand the content Activity feed every outreach run too, so the
  // prefix filter is applied even when no skill was asked for.
  if (accountId) query.eq("args->>account_id", accountId);
  query.like("kind", skill ? kindFor(skill) : `${KIND_PREFIX}%`);
  if (status) query.eq("status", status);

  const { data } = await query;
  return NextResponse.json((data ?? []).map((r) => toAgentRun(r as unknown as Record<string, unknown>)));
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json() as {
    account_id?: string; skill: string; args?: Record<string, unknown>;
  };

  const { data } = await supabaseAdmin
    .from("agent_runs")
    .insert({
      kind: kindFor(body.skill),
      args: { ...(body.args ?? {}), account_id: body.account_id ?? null },
      status: "running",
    })
    .select()
    .single();

  return NextResponse.json(data ? toAgentRun(data as Record<string, unknown>) : null);
}

export async function PATCH(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const { id, status, output, error } = await req.json() as {
    id: string; status: string; output?: string; error?: string;
  };

  const { data } = await supabaseAdmin
    .from("agent_runs")
    .update({ status, output: output ?? null, error: error ?? null, completed_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();

  return NextResponse.json(data ? toAgentRun(data as Record<string, unknown>) : null);
}
