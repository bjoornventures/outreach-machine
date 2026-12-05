// Prepare the value for Dream 100 people, from the terminal (the overnight runner).
//
//   npx tsx scripts/dream100/value.mts --all            every dream100 person whose plan is queued/failed
//   npx tsx scripts/dream100/value.mts --name Vilgot     one person, by name match
//   npx tsx scripts/dream100/value.mts --id <uuid>      one person
//   flags: --attach <mp4> (use a finished clip, e.g. a hand-tuned one)  --video <watch url> (pin the source video; use with --force)  --force (new moment, fresh scrape + audit)  --words-only (skip the brief, write outline + message)  --outline-only (just the Loom pointers)
//          --channels (find every channel: email, LinkedIn, Facebook, WhatsApp, communities; fills gaps only)  --channel-copy (write the email + LinkedIn note from the message)
//          --recut (same moment, fresh plan + brand colour from their posts, swapped on the card)
//          --steps (the steps on their page, from the Loom's transcript and their accounts read today)
//          --audit-only (scrape → three leaks → bio via the 08 prompt → pinned reel via 12, then refresh the page)  --dry
//          --video-audit (Gemini watches their latest reels or YouTube shorts: a score + six lines each, the one fix for today; --force redoes a fresh one)
const { loadEnv } = await import("../_env.mjs");
loadEnv();
process.env.HUB_MODE ??= "worker";
const { db } = await import("../../lib/db");
const { prepareMany, rewriteLoomOutline, rewriteProfileCopy, auditValue, rewriteChannelCopy, recutClip } = await import("../../lib/worker/value-jobs");
const { enrichChannels } = await import("../../lib/worker/enrich-jobs");
const { publishValuePageFor } = await import("../../lib/value-publish");

const argv = process.argv.slice(2);
const flag = (n: string) => argv.includes(`--${n}`);
const opt = (n: string) => { const i = argv.indexOf(`--${n}`); return i !== -1 ? argv[i + 1] : undefined; };

let q = db.from("contacts").select("id,full_name,value_plan,pointers,youtube_url").eq("dream100", true);
if (opt("id")) q = q.eq("id", opt("id")!);
if (opt("name")) q = q.ilike("full_name", `%${opt("name")}%`);
const { data, error } = await q;
if (error) { console.error(error.message); process.exit(1); }
type Row = { id: string; full_name: string; value_plan: { status?: string; kind?: string }; pointers: { face?: string; buyer?: string; money?: string }; youtube_url: string | null };
let rows = (data ?? []) as Row[];
if (flag("all")) rows = rows.filter((r) => ["queued", "failed", undefined].includes(r.value_plan?.status));
rows = rows.filter((r) => !(r.pointers?.face === "no" || r.pointers?.buyer === "no" || r.pointers?.money === "no"));
// clips first: they are the specific asks
rows.sort((a, b) => (a.value_plan?.kind === "clip" ? 0 : 1) - (b.value_plan?.kind === "clip" ? 0 : 1));
console.log(`${rows.length} to prepare: ${rows.map((r) => `${r.full_name} (${r.value_plan?.kind ?? "loom"}/${r.value_plan?.status ?? "queued"})`).join(", ")}`);
if (flag("dry") || !rows.length) process.exit(0);

if (flag("steps")) {
  const { writePageSteps } = await import("../../lib/worker/steps-jobs");
  for (const r of rows) {
    console.log(`\n== ${r.full_name}`);
    const done = await writePageSteps(r.id, { log: (l) => console.log("  " + l) });
    if (!done) console.log("  Loom is still writing the transcript, try again in a minute");
  }
  process.exit(0);
}

// --ready: everyone in Ready to send (ready/approved), for the two passes below
const readyRows = ((data ?? []) as Row[]).filter((r) => ["ready", "approved"].includes(r.value_plan?.status ?? ""));
if (flag("channels")) {
  for (const r of (flag("ready") ? readyRows : rows)) {
    try { console.log(`\n== ${r.full_name}`); await enrichChannels(r.id, { force: flag("force"), log: (l) => console.log("  " + l) }); }
    catch (e) { console.log(`FAILED ${r.full_name}: ${e instanceof Error ? e.message : e}`); }
  }
  process.exit(0);
}
// --recut: the same moment cut again (fresh plan, colour from their posts), swapped on the card
if (flag("recut")) {
  for (const r of rows) {
    try { console.log(`\n== ${r.full_name}`); await recutClip(r.id, (l) => console.log("  " + l)); }
    catch (e) { console.log(`FAILED ${r.full_name}: ${e instanceof Error ? e.message : e}`); }
  }
  process.exit(0);
}
if (flag("channel-copy")) {
  for (const r of (flag("ready") ? readyRows : rows)) {
    try { const c = await rewriteChannelCopy(r.id); console.log(`\n== ${r.full_name}\n  SUBJECT: ${c.email?.subject}\n${(c.email?.body ?? "").replace(/^/gm, "  ")}`); }
    catch (e) { console.log(`FAILED ${r.full_name}: ${e instanceof Error ? e.message : e}`); }
  }
  process.exit(0);
}

if (flag("profile-only")) {
  const ready = ((data ?? []) as Row[]).filter((r) => !["queued", "failed", undefined].includes(r.value_plan?.status));
  for (const r of (flag("all") ? ready : rows)) {
    try { const p = await rewriteProfileCopy(r.id); console.log(`\n== ${r.full_name}\n  NAME: ${p.name}\n  BIO:  ${(p.bio ?? "").replace(/\n/g, " / ")}\n  LINK: ${p.link}`); }
    catch (e) { console.log(`FAILED ${r.full_name}: ${e instanceof Error ? e.message : e}`); }
  }
  process.exit(0);
}

if (flag("audit-only")) {
  for (const r of rows) {
    try {
      const plan = await auditValue(r.id, { force: flag("force"), log: (l) => console.log(l) });
      const { url } = await publishValuePageFor(r.id);
      console.log(`\n== ${r.full_name}\n${(plan.audit?.leaks ?? []).map((l, i) => `  ${i + 1}. ${l.title}\n     saw: ${l.saw}\n     fix: ${l.fix}`).join("\n")}\n  BIO: ${(plan.profile_copy?.bio ?? "").replace(/\n/g, " / ")}\n  PAGE: ${url}?preview=1`);
    } catch (e) { console.log(`FAILED ${r.full_name}: ${e instanceof Error ? e.message : e}`); }
  }
  process.exit(0);
}

if (flag("video-audit")) {
  const { auditVideosFor } = await import("../../lib/worker/video-audit");
  const { getPerson } = await import("../../lib/people");
  const path = await import("node:path");
  const fs = await import("node:fs");
  for (const r of rows) {
    console.log(`\n== ${r.full_name}`);
    const person = await getPerson(r.id);
    if (!person) continue;
    const dir = path.join(process.cwd(), "_data", "dream100", "value", r.id);
    const pf = path.join(dir, "presence.json");
    const pres = fs.existsSync(pf) ? JSON.parse(fs.readFileSync(pf, "utf8")) : null;
    const a = await auditVideosFor(person, pres, dir, (l) => console.log("  " + l), { force: flag("force") });
    if (!a) { console.log("  no video audit"); continue; }
    console.log(`  ${a.model} · ${a.at}\n  VERDICT\n${a.verdict.map((l) => "    " + l).join("\n")}`);
    for (const v of a.videos) console.log(`  ${v.score}/10 ${v.date?.slice(0, 10) ?? ""} ${v.url}\n    picture: ${v.picture}\n    sound: ${v.sound}\n    hook: ${v.hook}\n    captions: ${v.captions}\n    pace: ${v.pace}\n    next step: ${v.next_step}`);
  }
  process.exit(0);
}

if (flag("outline-only")) {
  const ready = ((data ?? []) as Row[]).filter((r) => !["queued", "failed", undefined].includes(r.value_plan?.status));
  for (const r of (flag("all") ? ready : rows)) {
    try { const o = await rewriteLoomOutline(r.id); console.log(`\n== ${r.full_name} (${o.length})\n${o.map((l) => "  • " + l).join("\n")}`); }
    catch (e) { console.log(`FAILED ${r.full_name}: ${e instanceof Error ? e.message : e}`); }
  }
  process.exit(0);
}

const t0 = Date.now();
const res = await prepareMany(rows.map((r) => r.id), { force: flag("force"), skipClip: flag("words-only"), video: opt("video"), attach: opt("attach"), log: (l) => console.log(l) });
for (const r of rows) console.log(`${res[r.id] === "ready" ? "READY " : "FAILED"} ${r.full_name}`);
console.log(`done in ${Math.round((Date.now() - t0) / 60000)} min`);
process.exit(0);
