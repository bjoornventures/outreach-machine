// The day's connect list, ready to work by hand.
//
// A LinkedIn connect is sent WITHOUT a note — that is Adam's locked play (see the
// linkedin-outreach skill: "send connection without note"), and it is also why there is no
// message to copy for this step. The message comes later, with the banner, once they accept.
//
//   npx tsx scripts/todays-connects.mts [--n 25]
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const { CLOSED_CONTACT_STATUSES } = await import("../lib/types");

const i = process.argv.indexOf("--n");
const N = i >= 0 && process.argv[i+1] ? Number(process.argv[i+1]) : 25;

type T = { id:string; contact_id:string; status:string; channel:string };
type C = {
  id:string; full_name:string|null; company:string|null; title:string|null;
  linkedin_url:string|null; score:number|null; score_tier:string|null;
  hold:string|null; status:string; last_outbound_at:string|null; language:string|null;
};

const CLOSED = CLOSED_CONTACT_STATUSES as string[];

// Pending connect touches = people who have never had a connect request sent.
const pend = await fetchAllPages<T>((f,t)=>db.from("touches")
  .select("id,contact_id,status,channel").eq("channel","linkedin_connect").eq("status","pending").range(f,t));
const ids = [...new Set(pend.map(p=>p.contact_id))];

const contacts: C[] = [];
for (let k=0;k<ids.length;k+=100){
  const { data } = await db.from("contacts")
    .select("id,full_name,company,title,linkedin_url,score,score_tier,hold,status,last_outbound_at,language")
    .in("id", ids.slice(k,k+100));
  contacts.push(...((data ?? []) as C[]));
}

const touchByContact = new Map(pend.map(p=>[p.contact_id,p.id]));

const pool = contacts.filter(c =>
  !c.hold &&
  !CLOSED.includes(c.status) &&
  c.linkedin_url &&
  /^https?:\/\//i.test(c.linkedin_url) &&
  !c.last_outbound_at            // genuinely NEW — nothing has gone out to them yet
);

// Best fit first; unscored after scored, since a scored A is a better use of a connect than
// an unknown. Ties broken by having a company name (a banner needs one later).
pool.sort((a,b) =>
  (b.score ?? -1) - (a.score ?? -1) ||
  (b.company ? 1 : 0) - (a.company ? 1 : 0));

// Cap per company. The raw fit ranking put SIX people from one firm in a single day's 25 —
// which is both a worse day (one company can only say yes once) and a shape that reads as
// scraping to the detector that has restricted this account before. Two per company, then
// round-robin the rest.
const PER_COMPANY = 2;
const seen = new Map<string, number>();
const pick: C[] = [];
const deferred: C[] = [];
for (const c of pool) {
  const key = (c.company ?? "(none)").toLowerCase();
  const n = seen.get(key) ?? 0;
  if (n >= PER_COMPANY) { deferred.push(c); continue; }
  seen.set(key, n + 1);
  pick.push(c);
  if (pick.length >= N) break;
}
// If capping left the day short, top up from what was deferred rather than under-filling.
for (const c of deferred) { if (pick.length >= N) break; pick.push(c); }
console.log(`pool: ${pool.length} never-contacted people with a profile URL and a pending connect\n`);
const firms = new Set(pick.map(c => (c.company ?? "?").toLowerCase())).size;
console.log(`TODAY'S ${pick.length}  —  ${firms} different companies, max ${PER_COMPANY} each\n`);
pick.forEach((c,n)=>{
  const fit = c.score != null ? `${c.score}${c.score_tier ? "/"+c.score_tier : ""}` : "unscored";
  console.log(`${String(n+1).padStart(2)}. ${(c.full_name ?? "(unnamed)")}`);
  console.log(`    ${[c.title, c.company].filter(Boolean).join(" · ") || "—"}   [${fit}]`);
  console.log(`    ${c.linkedin_url}`);
});
console.log("\nTOUCH IDS (to mark sent):");
console.log(pick.map(c=>touchByContact.get(c.id)).join(","));
