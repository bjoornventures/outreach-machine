// The only test that matters: does this qualifier rank the people who BOOKED above the people who
// replied and went nowhere? If Erik's company scores below a solo consultant, it is still wrong.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { qualifyCompany, qualifyScore } = await import("../lib/qualify");

// The 5 booked calls, plus repliers who went nowhere. Websites resolved from contacts where we have
// them; a couple are looked up by company domain.
const BOOKED = ["Clientco","PreMarkets","Venture Cup","BMG TRADA"];
const DUD = ["Bearaco","Sales & Friends","AmbassadorFlow","Affluency"];

async function find(term: string) {
  const { data } = await db.from("contacts")
    .select("full_name,company,website,company_domain")
    .ilike("company", `%${term}%`).not("website","is",null).limit(1);
  if (data?.length) return data[0];
  const { data: d2 } = await db.from("contacts")
    .select("full_name,company,website,company_domain").ilike("company", `%${term}%`).limit(1);
  return d2?.[0] ?? null;
}

for (const [label, list] of [["BOOKED A CALL", BOOKED], ["REPLIED, WENT NOWHERE", DUD]] as const) {
  console.log(`\n=== ${label} ===`);
  for (const term of list) {
    const c = await find(term);
    if (!c) { console.log(`  ${term.padEnd(18)} not in contacts`); continue; }
    const q = await qualifyCompany(c as never);
    const s = qualifyScore(q);
    console.log(`  ${String(c.company ?? term).slice(0,26).padEnd(26)} ${String(q.verdict).padEnd(12)} sells=${String(q.sells).padEnd(8)} team=${String(q.team).padEnd(8)} money=${String(q.buying_signal).padEnd(7)} score=${s ?? "-"}`);
    console.log(`     ${q.reason.slice(0,120)}`);
  }
}

// ── The deterministic overrides ────────────────────────────────────────────────────────────────
// These are pure functions of measured facts, so they are checked as assertions rather than
// printed for a human to squint at. The one that matters most is the LAST group: an unknown
// company must hand the category BACK to the model, never score as a zero.
const { companySizeScore, buyingPowerScore } = await import("../lib/scoring");

let failed = 0;
function check(name: string, got: unknown, want: unknown) {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`  [${ok ? " ok " : "FAIL"}] ${name} — got ${got}, want ${want}`);
}

console.log("\n=== company_size, from real headcount ===");
check("solo scores 0, never disqualifies here", companySizeScore({ headcount: 1 }), 0);
check("12 people = the sweet spot", companySizeScore({ headcount: 12 }), 10);
check("40 people still strong", companySizeScore({ headcount: 40 }), 8);
check("600 people = gatekeepers", companySizeScore({ headcount: 600 }), 1);

console.log("\n=== buying_power, revenue first then headcount ===");
check("45 MSEK is the target band", buyingPowerScore({ revenueKsek: 45_000 }), 10);
check("1.2 MSEK can't fund it", buyingPowerScore({ revenueKsek: 1_200 }), 2);
check("revenue outranks headcount", buyingPowerScore({ revenueKsek: 45_000, headcount: 1 }), 10);
check("headcount when no registry row", buyingPowerScore({ headcount: 30 }), 8);

console.log("\n=== unknown hands the category back (null), never a zero ===");
check("no facts at all → company_size null", companySizeScore({}), null);
check("no facts at all → buying_power null", buyingPowerScore({}), null);
check("unclear team → null", companySizeScore({ qualification: { team: "unclear" } as never }), null);
check(
  "low-confidence qualification → null",
  buyingPowerScore({ qualification: { verdict: "qualified", confidence: 0.2 } as never }),
  null,
);

console.log(failed ? `\n${failed} check(s) FAILED` : "\nall override checks passed");
if (failed) process.exit(1);
