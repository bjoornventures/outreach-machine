// Reconstruct truncated full names.
//
// 630 contacts carry a single-word `full_name` ("Troy") while `last_name` holds the rest. It
// matters twice over: the acceptance import matches LinkedIn's connections list BY NAME, and the
// banner message opens with it. "Hej Troy" is fine; failing to match Troy Lang at all is
// not.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { fetchAllPages } = await import("../lib/supabase");
const dry = process.argv.includes("--dry");

type C = { id:string; full_name:string|null; first_name:string|null; last_name:string|null };
const rows = await fetchAllPages<C>((f,t)=>db.from("contacts")
  .select("id,full_name,first_name,last_name").not("last_name","is",null).range(f,t));

let fixed = 0;
const samples: string[] = [];
for (const c of rows) {
  const cur = (c.full_name ?? "").trim();
  const last = (c.last_name ?? "").trim();
  if (!last) continue;
  // Only touch names that are a single word AND do not already contain the surname.
  if (cur.split(/\s+/).length !== 1 || !cur) continue;
  if (cur.toLowerCase() === last.toLowerCase()) continue;
  const first = (c.first_name ?? cur).trim();
  const full = `${first} ${last}`.replace(/\s+/g, " ").trim();
  if (full.toLowerCase() === cur.toLowerCase()) continue;
  if (samples.length < 6) samples.push(`${cur} -> ${full}`);
  if (!dry) {
    await db.from("contacts").update({ full_name: full, first_name: first }).eq("id", c.id);
  }
  fixed++;
}
console.log(`${dry ? "DRY RUN" : "APPLIED"} — ${fixed} name(s) reconstructed`);
for (const s of samples) console.log(`  ${s}`);
