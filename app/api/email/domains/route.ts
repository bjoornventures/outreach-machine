import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { withCapacity, type EmailDomain, type EmailMailbox } from "@/lib/email";

/** All domains with their mailboxes + computed warm-up sending capacity. */
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const [{ data: domainRows, error: dErr }, { data: mbRows }] = await Promise.all([
    db.from("email_domains").select("*").order("created_at", { ascending: true }),
    db.from("email_mailboxes").select("*").order("created_at", { ascending: true }),
  ]);
  if (dErr) return NextResponse.json({ error: dErr.message }, { status: 500 });

  const mailboxes = (mbRows ?? []) as EmailMailbox[];
  const domains = ((domainRows ?? []) as EmailDomain[]).map((d) =>
    withCapacity(d, mailboxes.filter((m) => m.domain_id === d.id))
  );

  const totals = domains.reduce(
    (acc, d) => {
      acc.current += d.current_daily_cap;
      acc.target += d.target_daily_cap;
      acc.mailboxes += d.mailboxes.length;
      return acc;
    },
    { current: 0, target: 0, mailboxes: 0 }
  );

  return NextResponse.json({ domains, totals });
}

export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const domain = String(body.domain ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!domain) return NextResponse.json({ error: "domain is required" }, { status: 400 });

  const { data, error } = await db
    .from("email_domains")
    .insert({
      domain,
      provider: body.provider || null,
      status: ["pending", "warming", "active", "paused"].includes(String(body.status)) ? body.status : "pending",
      warmup_started_on: body.warmup_started_on || null,
      target_daily_per_mailbox: Number(body.target_daily_per_mailbox) || 40,
      notes: body.notes || null,
    })
    .select("*")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}
