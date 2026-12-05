// The Looms recorded before the Loom versions existed (9 Nov 2026) all ended on the old ask, "gärna 20 min … boka direkt under videon": they get "v1-garna"
// (lib/loom-version.ts), so the Looms tab can hold them against the new ending. Only these ten, by id, so it is safe to run again: a Mac worker still on an
// older build writes the plan without fields it doesn't know, and this puts the stamp back without touching anyone recorded since.
//   npx tsx scripts/backfill-loom-version.mts [--dry]
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { updateValuePlan } = await import("../lib/people");

const OLD_ENDING: Record<string, string> = {
  "eeba7163-9d9d-44bb-bcb9-3118a7f6e52b": "Simon Hart",
  "aa804b66-6f0a-494c-8626-399d726db038": "Axel Moss",
  "2519a13b-ec02-4c76-90b4-162f65415abb": "Mattias Moss",
  "b46fc893-e936-4b78-9e6c-c12c303345a1": "Hugo Nash",
  "066adf54-a49d-454c-bf8b-732fbc7bf76d": "Anders Sandberg",
  "17b31c57-15c4-4f1a-a120-83f41b37d62b": "Rhys Norberg",
  "f0180794-c61e-4da3-8362-0860c8522542": "Rhys Pryce",
  "afe93802-e53b-43c9-84dd-938fb320f8f1": "Arvid Nash",
  "7169da0f-44ff-4859-86c1-bb5b18226a1e": "Robin Pryce",
  "18aa2f8f-b239-44e9-9618-6684494ba6ef": "Tage Ekström",
};
const dry = process.argv.includes("--dry");

const { data, error } = await db.from("contacts").select("id,full_name,tags,loom_id:value_plan->>loom_id,loom_version:value_plan->>loom_version").in("id", Object.keys(OLD_ENDING));
if (error) throw new Error(error.message);
let n = 0;
for (const r of (data ?? []) as { id: string; full_name: string | null; tags: string[] | null; loom_id: string | null; loom_version: string | null }[]) {
  if ((r.tags ?? []).includes("test") || !r.loom_id) { console.log(`skip ${r.full_name}: ${r.loom_id ? "test" : "no Loom"}`); continue; }
  if (r.loom_version) { console.log(`${r.full_name}: already ${r.loom_version}`); continue; }
  if (!dry) {
    const v = await updateValuePlan(r.id, { loom_version: "v1-garna" });
    if (v.loom_version !== "v1-garna") throw new Error(`${r.full_name}: the stamp did not stick`);
  }
  n++;
  console.log(`${dry ? "would stamp" : "stamped"} ${r.full_name}`);
}
console.log(`${n} stamped v1-garna`);
