// Backfill contacts.linkedin_status from the evidence already in `touches`.
//
// WHY THIS EXISTS. The board decides whether somebody can be sent a LinkedIn banner from
// linkedin_status, because that is the only fact that answers "are we connected". It used to
// decide from a DATE — the banner touch's due_at — and a date proves nothing: 144 people whose
// banner was dated by anchorPlan() when their first cold EMAIL went out were sitting in the
// board's "Waiting" column, described as "sent · follow-up not due yet", having never been sent
// a connection request at all. Nine more had already crossed their date and were being offered
// as "Send banner".
//
// Nothing has ever written 'connected' — the acceptance import (lib/accept-import.ts) is the only
// writer and it has not been run. So every genuinely-connected person in the database also reads
// 'resolved', and switching the board to the honest rule would empty the banner queue of people
// who really are connections. This repair supplies that history once, from touches:
//
//   connected  a linkedin_dm touch is done            — you cannot DM a stranger, so it happened
//              or a linkedin_connect touch is done with outcome 'accepted'  (legacy acceptance)
//   requested  a linkedin_connect touch is done with any other outcome — the request went out,
//              the acceptance was never recorded. That is a lottery ticket, not a task: they
//              leave the board until the acceptance import brings them back.
//
// Everyone else keeps 'resolved' and appears in the board's "Send connection" column, which is
// the truth — a profile we have found and never asked to connect with.
//
// Idempotent. Run with --apply; without it, it only reports.

import { supabaseAdmin as db, fetchAllPages } from "@/lib/supabase";

const apply = process.argv.includes("--apply");

type Touch = { contact_id: string; channel: string; status: string; outcome: string | null };

const touches = await fetchAllPages<Touch>((f, t) => db.from("touches")
  .select("contact_id, channel, status, outcome")
  .eq("status", "done").in("channel", ["linkedin_connect", "linkedin_dm"]).range(f, t));

const connected = new Set<string>();
const requested = new Set<string>();
for (const t of touches) {
  if (t.channel === "linkedin_dm") connected.add(t.contact_id);
  else if (t.outcome === "accepted") connected.add(t.contact_id);
  else requested.add(t.contact_id);
}
// A DM beats a request: proof of connection wins over proof of asking.
for (const id of connected) requested.delete(id);

console.log(`evidence: ${connected.size} connected, ${requested.size} requested-only`);

async function set(ids: string[], status: "connected" | "requested") {
  let changed = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const slice = ids.slice(i, i + 200);
    const { data } = await db.from("contacts")
      .select("id").in("id", slice).neq("linkedin_status", status);
    const todo = (data ?? []).map((c) => (c as { id: string }).id);
    changed += todo.length;
    if (apply && todo.length) {
      const { error } = await db.from("contacts").update({ linkedin_status: status }).in("id", todo);
      if (error) throw new Error(error.message);
    }
  }
  console.log(`${apply ? "set" : "would set"} linkedin_status='${status}' on ${changed} contacts`);
}

await set([...connected], "connected");
await set([...requested], "requested");
if (!apply) console.log("\ndry run — re-run with --apply");
