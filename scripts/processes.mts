// Every process as markdown: how the business runs, step by step, with Adam's rules (30 Oct 2026). Claude reads this
// before working on a part of the business, so the rules on the Processes page are the rules Claude follows.
//
//   npx tsx scripts/processes.mts                     # all processes
//   npx tsx scripts/processes.mts content-creation    # one
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { listProcesses, getProcess } = await import("../lib/processes");

const want = process.argv[2];
const list = (await listProcesses()).filter((p) => !want || p.slug === want);
for (const card of list) {
  const got = await getProcess(card.slug);
  if (!got) continue;
  const { process: p, steps } = got;
  console.log(`# ${p.title}\n${p.summary ? `${p.summary}\n` : ""}`);
  steps.forEach((s, i) => {
    console.log(`## ${i + 1}. ${s.title}  (${s.who}${s.review ? ", Adam reviews" : ""}${s.key ? `, runs the machine: ${s.key}` : ""})`);
    if (s.how.trim()) console.log(`How:\n${s.how.trim()}`);
    if (s.instructions.trim()) console.log(`Rules:\n${s.instructions.trim()}`);
    for (const e of s.examples) console.log(`${e.kind === "good" ? "Do this" : "Never this"}: ${e.text.trim()}${e.note ? ` (why: ${e.note})` : ""}`);
    for (const [j, f] of s.sequence.entries()) console.log(`Follow-up ${j + 1}: ${f.what}${f.sv ? `\n  sv: ${f.sv.replace(/\n/g, " / ")}` : ""}`);
    if (s.templates?.sv) console.log(`Template (sv): ${s.templates.sv.replace(/\n/g, " / ")}`);
    console.log("");
  });
  if (p.knowledge.length) console.log(`Knowledge pages (vault Brain/): ${p.knowledge.join(" · ")}\n`);
}
process.exit(0);
