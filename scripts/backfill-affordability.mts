// Fill in filed Allabolag accounts for the Swedish contacts already in the pool.
//
// WHY THIS IS A SCRIPT AND NOT A MIGRATION. Every new company costs one Apify search, so this
// walks the pool in a controlled order and can be stopped and resumed: `registry_cache`
// (migration 0021) means a company already looked up — by this run, by the brand lane, or by a
// score — is free forever after, so a second run only pays for what the first one did not reach.
//
// ORDER MATTERS. The connect lane is where affordability is a HARD gate and where the budget is
// 25 profile loads a day, so the people sitting in that queue are done first. The email lane
// never blocks on this (it wants volume), so its contacts are backfilled only to sharpen the
// score, and they come last.
//
//   npx tsx scripts/backfill-affordability.mts [--n 200] [--lane connect|all] [--dry]
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const { ensureAffordability, storedAffordability, affordabilityLabel } = await import("../lib/affordability");
const { CLOSED_CONTACT_STATUSES } = await import("../lib/types");
const { qualifiesForConnect } = await import("../lib/connect-qualify");
const CLOSED = CLOSED_CONTACT_STATUSES as string[];

const argN = process.argv.indexOf("--n");
const N = argN >= 0 && process.argv[argN + 1] ? Number(process.argv[argN + 1]) : 200;
const argLane = process.argv.indexOf("--lane");
const LANE = argLane >= 0 && process.argv[argLane + 1] ? process.argv[argLane + 1] : "connect";
const DRY = process.argv.includes("--dry");

type C = Record<string, unknown> & {
  id: string; company: string | null; title: string | null; language: string | null; status: string;
  hold: string | null; raw: Record<string, unknown> | null; segment: string | null;
  source: string | null; linkedin_url: string | null; disqualified: boolean | null;
};

const all = await fetchAllPages<C>((f, t) =>
  db.from("contacts")
    .select("id,company,title,language,status,hold,raw,segment,registry,source,linkedin_url,disqualified")
    .range(f, t));

// Swedish, live, has a company name, and has never been looked up.
const candidates = all.filter((c) =>
  c.language === "sv" && !c.hold && !CLOSED.includes(c.status) &&
  !!c.company?.trim() && !storedAffordability(c as never));

// The connect queue first — that is the lane where this is a gate rather than a hint.
const pending = LANE === "connect"
  ? await fetchAllPages<{ contact_id: string }>((f, t) => db.from("touches")
      .select("contact_id").eq("channel", "linkedin_dm").eq("status", "pending")
      .in("template_key", ["li_dm_first", "li_dm_high_value"]).range(f, t))
  : [];
const inConnect = new Set(pending.map((p) => p.contact_id));

/**
 * ⚠ NEVER PAY FOR A LOOKUP THE GATE HAS ALREADY REFUSED FOR FREE.
 *
 * Affordability is the LAST rule in qualifiesForConnect() and the only one that costs an Apify
 * search. Every rule above it — dead source, brand segment, language, credibility business — is a
 * string test on data already in the row. Measured 2026-09-08: of the 324 people sitting in the
 * connect queue, 321 are refused by those free rules (188 apollo_import alone), so a backfill that
 * walks the queue in touch order spends ~99% of its Apify budget on people who can never receive a
 * connect request whatever their accounts say. Ask the gate first, and only pay for the survivors.
 *
 * A missing profile URL is not a refusal here: that is research work, and those people re-enter
 * this lane the moment the URL is found.
 */
const wouldQualify = (c: C) => {
  const q = qualifiesForConnect({ ...(c as never), affordability: null });
  return q.ok || q.reason === "no LinkedIn profile — find it first";
};

const ordered = LANE === "connect"
  ? candidates.filter((c) => inConnect.has(c.id) && wouldQualify(c))
  : [...candidates].sort((a, b) =>
      Number(inConnect.has(b.id) && wouldQualify(b)) - Number(inConnect.has(a.id) && wouldQualify(a)));

const batch = ordered.slice(0, N);
console.log(`${all.length} contacts · ${candidates.length} Swedish and unchecked · lane=${LANE} · doing ${batch.length}${DRY ? " (dry)" : ""}`);
if (DRY) {
  for (const c of batch.slice(0, 20)) console.log("  ", c.company);
  process.exit(0);
}

const tally: Record<string, number> = { confirmed: 0, rejected: 0, unknown: 0, error: 0 };
let i = 0;
for (const c of batch) {
  i++;
  try {
    const out = await ensureAffordability(c as never);
    const a = storedAffordability(out);
    if (!a) { tally.error++; continue; }
    tally[a.state]++;
    const mark = a.state === "confirmed" ? "✓" : a.state === "rejected" ? "✗" : "·";
    console.log(`${String(i).padStart(4)}/${batch.length} ${mark} ${(c.company ?? "").slice(0, 42).padEnd(42)} ${affordabilityLabel(a)}`);
  } catch (e) {
    tally.error++;
    console.log(`${String(i).padStart(4)}/${batch.length} ! ${c.company}: ${e instanceof Error ? e.message : e}`);
  }
}
console.log("\n", tally);
console.log(`${candidates.length - batch.length} still unchecked — re-run to continue.`);
