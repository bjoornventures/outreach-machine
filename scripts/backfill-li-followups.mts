// Put everyone already messaged on LinkedIn into the follow-up pipeline.
//
// 275 live contacts have a SENT LinkedIn message and no follow-up steps at all. Their touches
// were materialised under the old plan, which had a single linkedin_dm — the follow-ups only
// exist for people who arrive through the acceptance import. So the channel that actually
// produces replies went quiet after one touch for everyone carried over from the old board.
//
// PACING MATTERS HERE. Most were messaged weeks ago (the oldest in early July), so dating the
// follow-ups from `last_outbound_at + 2 days` would make all 275 overdue at once and bury the
// nine people who are genuinely owed a banner today. Freshest first — someone messaged three
// days ago is far likelier to answer than someone from six weeks ago — spread at a workable
// rate, and only follow-up 1: follow-up 2 dates itself when the first is worked.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const { planFor } = await import("../lib/sequence-plan");
const { CLOSED_CONTACT_STATUSES } = await import("../lib/types");

const CLOSED = CLOSED_CONTACT_STATUSES as string[];
const dry = process.argv.includes("--dry");
const at = (n: string, d: number) => { const i = process.argv.indexOf(n); return i >= 0 && process.argv[i+1] ? Number(process.argv[i+1]) : d; };
const PER_DAY = at("--per-day", 20);
/** Messaged longer ago than this and a "just following up" reads as odd rather than diligent. */
const MAX_AGE_DAYS = at("--max-age-days", 45);

type T = { id:string; contact_id:string; template_key:string|null; status:string; seq:number; sequence_key:string };
type C = { id:string; full_name:string|null; company:string|null; hold:string|null; status:string; tier:"standard"|"high_value"; last_outbound_at:string|null };

const li = await fetchAllPages<T>((f,t)=>db.from("touches")
  .select("id,contact_id,template_key,status,seq,sequence_key").eq("channel","linkedin_dm").range(f,t));
const ids = [...new Set(li.map(t=>t.contact_id))];
const contacts: C[] = [];
for (let i=0;i<ids.length;i+=100){
  const { data } = await db.from("contacts")
    .select("id,full_name,company,hold,status,tier,last_outbound_at").in("id", ids.slice(i,i+100));
  contacts.push(...((data ?? []) as C[]));
}
const byId = new Map(contacts.map(c=>[c.id,c]));

// Every seq already in use per contact — the collision was with rows outside the LinkedIn set.
type S = { contact_id:string; seq:number };
const allRows = await fetchAllPages<S>((f,t)=>db.from("touches").select("contact_id,seq").range(f,t));
const allSeq = new Map<string, number[]>();
for (const r of allRows) {
  const a = allSeq.get(r.contact_id) ?? [];
  a.push(r.seq);
  allSeq.set(r.contact_id, a);
}
const per = new Map<string,T[]>();
for (const t of li) { const a = per.get(t.contact_id) ?? []; a.push(t); per.set(t.contact_id, a); }

const targets: C[] = [];
let tooOld = 0;
for (const [cid, ts] of per) {
  const c = byId.get(cid);
  if (!c || c.hold || CLOSED.includes(c.status)) continue;
  if (!ts.some(t => t.status === "done")) continue;                 // never actually messaged
  if (ts.some(t => t.template_key === "li_fu_1")) continue;         // already has follow-ups
  const age = c.last_outbound_at
    ? Math.floor((Date.now() - new Date(c.last_outbound_at).getTime()) / 86_400_000) : 999;
  if (age > MAX_AGE_DAYS) { tooOld++; continue; }
  targets.push(c);
}
// Freshest first.
targets.sort((a,b) => (b.last_outbound_at ?? "").localeCompare(a.last_outbound_at ?? ""));

console.log(`${dry ? "DRY RUN" : "APPLYING"} — ${targets.length} to enrol · ${tooOld} skipped as older than ${MAX_AGE_DAYS} days`);
console.log(`  paced at ${PER_DAY}/day → ${Math.ceil(targets.length / PER_DAY)} days of follow-ups\n`);

const dayStart = new Date(); dayStart.setHours(9,0,0,0);
let made = 0;
for (let i = 0; i < targets.length; i++) {
  const c = targets[i];
  const step = planFor(c.tier).find(s => s.template_key === "li_fu_1");
  if (!step) continue;
  const day = Math.floor(i / PER_DAY);
  const withinDay = (i % PER_DAY) * Math.floor((8*60) / PER_DAY);
  const due = new Date(dayStart.getTime() + day*86_400_000 + withinDay*60_000).toISOString();

  if (i < 5) console.log(`  ${(c.full_name ?? "-").padEnd(22)} messaged ${c.last_outbound_at?.slice(0,10) ?? "?"} → follow-up ${due.slice(0,10)}`);
  if (dry) { made++; continue; }

  // ⚠ A FREE SEQ, AND A REAL INSERT.
  //
  // The first version of this used the plan's seq (4) with upsert + ignoreDuplicates, and
  // reported "created 255" while creating NOTHING: these contacts were materialised under the
  // old plan, where seq 4 is the linkedin_dm that has already been sent. Every row collided and
  // was silently dropped, and the script counted attempts instead of results.
  //
  // Their seq slots are taken, so take the next free one. Ordering still works: withPlanText()
  // resolves the label from template_key, and a follow-up genuinely IS the last thing due for
  // someone whose whole earlier plan is behind them.
  const seq = Math.max(...(per.get(c.id) ?? []).map(t => t.seq), ...(allSeq.get(c.id) ?? [0])) + 1;

  const { data: inserted, error } = await db.from("touches").insert({
    contact_id: c.id,
    sequence_key: c.tier === "high_value" ? "high_value" : "standard",
    seq, channel: "linkedin_dm", day_offset: step.day_offset,
    label: step.label, hint: step.hint ?? null, auto: false,
    template_key: "li_fu_1",
    // No dependency: the message it follows is already sent and provably done.
    depends_on_seq: null, depends_on_outcome: null,
    status: "pending", due_at: due,
  }).select("id");
  if (error) { console.error(`  ${c.full_name}: ${error.message}`); continue; }
  if (!inserted?.length) { console.error(`  ${c.full_name}: insert returned no row`); continue; }
  made++;
}
console.log(`\n${dry ? "would create" : "created"} ${made} follow-up touch(es)`);
if (!dry) {
  // Verify against the database rather than trusting the loop counter — the previous version of
  // this script reported 255 creations and made zero.
  const { count } = await db.from("touches")
    .select("*", { count: "exact", head: true }).eq("template_key", "li_fu_1");
  console.log(`verified in the database: ${count} li_fu_1 touch(es)`);
}
