// Fold hand-research results (research.json in the run folder) into state.json.
//   npx tsx scripts/dream100/merge-research.mts --run <name>
// Each research row: { row, correct_domain, personal[], team[], generic[], sources[], note }.
// Personal addresses were seen published on a page → source "website" (counts as verified).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const run = process.argv[process.argv.indexOf("--run") + 1];
const DIR = join(import.meta.dirname, "../../_data/dream100", run);
const state = JSON.parse(readFileSync(join(DIR, "state.json"), "utf8"));
const research = JSON.parse(readFileSync(join(DIR, "research.json"), "utf8"));

for (const r of research) {
  const p = state.people.find((x: any) => x.row === r.row);
  if (!p) continue;
  const lc = (e: string) => e.trim().toLowerCase();
  if (r.correct_domain && r.correct_domain !== p.domain) {
    // The domain we had was wrong (CDN, parked, a namesake) — its pattern guesses are worthless.
    p.candidates = p.candidates.filter((c: any) => !(c.sources.length === 1 && c.sources[0] === "pattern" && c.email.endsWith(`@${p.domain}`)));
    if (p.domain && !p.altDomains.includes(p.domain)) p.altDomains.push(p.domain);
    p.domain = r.correct_domain;
  } else if (!r.correct_domain && r.note && /does not resolve|wrong|for sale|parked/i.test(r.note)) {
    p.candidates = p.candidates.filter((c: any) => !(c.sources.length === 1 && c.sources[0] === "pattern"));
  }
  for (const e of r.personal ?? []) {
    const em = lc(e);
    const c = p.candidates.find((x: any) => x.email === em);
    if (c) { if (!c.sources.includes("website")) c.sources.push("website"); }
    else p.candidates.push({ email: em, sources: ["website"], smtpLine: "hand research" });
  }
  for (const e of r.team ?? []) if (!p.otherContacts.includes(lc(e))) p.otherContacts.push(lc(e));
  for (const e of r.generic ?? []) if (!p.companyInbox.includes(lc(e))) p.companyInbox.push(lc(e));
  p.notes = [p.notes, r.note, ...(r.sources ?? []).slice(0, 2)].filter(Boolean).join(" · ");
  p.done.research = true;
}
writeFileSync(join(DIR, "state.json"), JSON.stringify(state, null, 2));
console.log(`merged ${research.length} research rows`);
