// Top the day's batch up to a target, applying the same gates as the main batch.
//
// The gates exist because each one caught something real the first time round: copy that was
// being rendered as a fragment, 107 contacts carrying a neutral score from a failed run, and
// two addresses belonging to a different organisation than the company on the row.
//
//   npx tsx scripts/topup.mts --n 5
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { firstEmailKeys } = await import("../lib/sequence-plan");
const FIRST_EMAIL_KEYS = firstEmailKeys();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const { scoreContact } = await import("../lib/outreach-scoring");
const { mailboxCapacities } = await import("../lib/email-send");
const { CLOSED_CONTACT_STATUSES } = await import("../lib/types");
const CLOSED = CLOSED_CONTACT_STATUSES as string[];

const N = Number(process.argv[process.argv.indexOf("--n") + 1]) || 5;
const MIN = 45;
const FREE = ["gmail.com", "hotmail.com", "outlook.com", "yahoo.com", "icloud.com", "live.se"];
const host = (u: string | null) => {
  if (!u) return null;
  try { return new URL(u.startsWith("http") ? u : `https://${u}`).hostname.replace(/^www\./, "").toLowerCase(); }
  catch { return null; }
};
/** Same brand on a different TLD (pelote.se vs pelote.com) is alignment, not a mismatch. */
const stem = (d: string) => d.split(".")[0];

type C = Record<string, unknown> & {
  id: string; full_name: string | null; company: string | null; email: string | null;
  website: string | null; company_domain: string | null; hold: string | null; status: string;
  generated: { steps?: { body?: string }[] } | null; thread_message_id: string | null; email_status: string;
};

const all = await fetchAllPages<C>((f, t) => db.from("contacts").select("*").range(f, t));
const pool = all.filter((c) =>
  !c.hold && !CLOSED.includes(c.status) && c.email && !c.thread_message_id &&
  ["unknown", "found", "valid"].includes(c.email_status) &&
  Array.isArray(c.generated?.steps) && !!c.generated?.steps?.[0]?.body?.trim());

const caps = await mailboxCapacities();
const capacity = caps.reduce((s, x) => s + x.remaining, 0);
console.log(`${pool.length} candidates with written copy · capacity ${capacity}\n`);

const picked: C[] = [];
for (const c of pool) {
  if (picked.length >= Math.min(N, capacity)) break;

  const dom = c.email!.split("@")[1]!.toLowerCase();
  const site = host(c.website) ?? (c.company_domain ?? "").toLowerCase();
  if (FREE.includes(dom)) { continue; }
  if (site && stem(dom) !== stem(site) && !dom.endsWith("." + site) && !site.endsWith("." + dom)) {
    console.log(`  skip  ${(c.full_name ?? "-").padEnd(16)} ${c.email} — domain is not ${site}`);
    continue;
  }

  process.stdout.write(`  score ${(c.full_name ?? "?").slice(0, 18).padEnd(18)} `);
  try {
    const s = await scoreContact(c as never);
    await db.from("contacts").update({
      score: s.score, score_tier: s.tier, score_reason: s.reason,
      score_breakdown: s.breakdown, disqualified: s.disqualified,
    }).eq("id", c.id);
    if (s.disqualified || s.score < MIN) { console.log(`${s.score}/${s.tier} — dropped`); continue; }
    console.log(`${s.score}/${s.tier} ✓  ${c.email}`);
    picked.push(c);
  } catch (e) {
    console.log(`failed — skipped`);
  }
}

const ids = picked.map((p) => p.id);
let pulled = 0;
for (let i = 0; i < ids.length; i += 100) {
  const { data } = await db.from("touches").select("id")
    // BY TEMPLATE_KEY, NEVER BY SEQ. Under the LinkedIn-first plans the first email is seq 4;
    // seq 1 is the banner. `seq = 1` therefore matched only contacts whose touches were
    // materialised under the OLD email-first numbering — 18 legacy rows, none of which had copy
    // — while the 194 contacts that were ready to send were unreachable. Hence "0 sent today".
    .in("contact_id", ids.slice(i, i + 100)).eq("channel", "email")
    .in("template_key", FIRST_EMAIL_KEYS).eq("status", "pending");
  for (const t of data ?? []) {
    await db.from("touches").update({ due_at: new Date().toISOString() })
      .eq("id", (t as { id: string }).id).eq("status", "pending");
    pulled++;
  }
}
console.log(`\n${picked.length} passed every gate · ${pulled} queued to send now.`);
