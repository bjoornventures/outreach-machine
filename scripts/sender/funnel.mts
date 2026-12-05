// The whole Dream 100 funnel counted from the cards, by market and platform: what the daily loop steers by (Adam, 18 Nov 2026: "a loop where
// we just continue to send messages all the time ... see what is working and what's not working"). Reads the cards only. Prints one short
// table and what moved since the last count, and keeps one count a day in ~/Library/Application Support/outreach/funnel/<day>.json.
//   npx tsx scripts/sender/funnel.mts            the table
//   npx tsx scripts/sender/funnel.mts --json     everything, as JSON
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");
const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
const { loadLedger } = await import("/Users/you/outreach-machine/lib/ledger.ts");
const { rows, summary } = await loadLedger();
const stageOf = new Map(rows.map((r: any) => [r.id, r]));

const all: any[] = [];
for (let from = 0; ; from += 500) {
  const { data, error } = await db.from("contacts").select("id,full_name,market,language,tags,created_at,email,emails,instagram_handle,facebook_url,linkedin_url,value_plan,accounts(id,kind,status,next_call_at)").eq("dream100", true).order("id").range(from, from + 499);
  if (error) throw error;
  all.push(...(data ?? []));
  if (!data || data.length < 500) break;
}
const people = all.filter((p) => !(p.tags ?? []).includes("test") && !/\btest\b/i.test(p.full_name ?? ""));
const mk = (p: any) => (p.market === "en" || (p.market !== "sv" && p.language === "en") ? "en" : "sv");
const ok = (s: any) => typeof s === "string" && Number.isFinite(Date.parse(s));
const CH = ["email", "instagram", "facebook", "linkedin", "whatsapp", "x"];
const out: any = { at: new Date().toISOString(), total: people.length, stages: summary.stages.map((s: any) => ({ key: s.key, label: s.label, sv: s.sv, en: s.en })), market: {} };

for (const m of ["sv", "en"]) {
  const ps = people.filter((p) => mk(p) === m);
  const o: any = { on_list: ps.length, status: {}, messaged: 0, by_hand: 0, by_machine: 0, platform: {}, opened_video: 0, replied_any: 0, yes: 0, yes_names: [], yes_after: { first: 0, fu1: 0, fu2plus: 0, unknown: 0 }, yes_channel: {}, loom_recorded: 0, breakdown_sent: 0, breakdown_opened: 0, loom_played: 0, loom_watched_90: 0, cal_seen: 0, booked: 0, booked_names: [], no: 0, no_after_loom: 0, after_loom_names: [], hours_to_yes: [], weeks: {}, ig_test: { link: { sent: 0, yes: 0, yes_ig: 0, replied: 0 }, no_link: { sent: 0, yes: 0, yes_ig: 0, replied: 0, shown: 0, names: [] as string[] } } };
  for (const ch of CH) o.platform[ch] = { has: 0, first_sent: 0, fu1: 0, fu2: 0, opened_from: 0, yes_from: 0, closed: 0 };
  for (const p of ps) {
    const v = p.value_plan ?? {}; const st = String(v.status ?? "none");
    o.status[st] = (o.status[st] ?? 0) + 1;
    const done = v.cadence?.done ?? {}; const sentOn = v.sent_on ?? {};
    if (p.email || (p.emails ?? []).length) o.platform.email.has++;
    if (p.instagram_handle) o.platform.instagram.has++;
    if (p.facebook_url) o.platform.facebook.has++;
    if (p.linkedin_url) o.platform.linkedin.has++;
    for (const c of v.closed_channels ?? []) if (o.platform[c]) o.platform[c].closed++;
    let firstAt: string | null = null, hand = false, mach = false;
    const firstOn: Record<string, string> = {};
    for (const [k, d] of Object.entries<any>(done)) {
      if (!d || d.skipped || !ok(d.at)) continue;
      const [step, ch] = k.split(":");
      if (!o.platform[ch]) continue;
      if (step === "0") { o.platform[ch].first_sent++; firstOn[ch] = d.at; if (!firstAt || d.at < firstAt) firstAt = d.at; if (d.by === "machine" || d.by === "operator" || d.by === "sender") mach = true; else hand = true; }
      if (step === "1") o.platform[ch].fu1++;
      if (step === "2") o.platform[ch].fu2++;
    }
    for (const [ch, at] of Object.entries<any>(sentOn)) if (o.platform[ch] && !firstOn[ch] && ok(at)) { o.platform[ch].first_sent++; firstOn[ch] = at; if (!firstAt || at < firstAt) firstAt = at; hand = true; }
    if (!firstAt && ok(v.sent_at)) firstAt = v.sent_at;
    const messaged = !!firstAt;
    if (messaged) { o.messaged++; if (mach && !hand) o.by_machine++; else o.by_hand++; const wk = firstAt!.slice(0, 10); o.weeks[wk] = o.weeks[wk] ?? { sent: 0, yes: 0 }; o.weeks[wk].sent++; }
    const VIA: Record<string, string> = { em: "email", ig: "instagram", fb: "facebook", li: "linkedin", wa: "whatsapp", x: "x" };
    const opens = Object.keys(v.page_opens ?? {});
    if (opens.length) o.opened_video++;
    for (const k of opens) { const ch = VIA[k]; if (ch && o.platform[ch]) o.platform[ch].opened_from++; }
    if (v.reply?.at || v.last_inbound_at) o.replied_any++;
    const yesAt = [v.yes_at, v.pressed?.button === "breakdown" ? v.pressed?.at : null].find(ok) ?? null;
    // a press by a platform's link robot is not a yes (tag robot-yes, 25 Nov 2026). Cole Lowe and Ross Ahl were pressed by LinkedIn's
    // robot one minute after the message; counted as yeses they made "English LinkedIn 2/17 (12 %)" and the loop sent English volume
    // LinkedIn-first for six days on it. They are out of the yes and of every stage after it; the line under the table names them.
    const robot = ((p.tags ?? []) as string[]).includes("robot-yes");
    if (robot) (o.robot_yes ??= []).push(p.full_name);
    const isYes = !robot && (!!yesAt || ["yes", "loom_owed", "page_live", "booked"].includes(st) || !!v.loom_id);
    if (isYes) {
      o.yes++;
      const ch = v.reply?.channel ? String(v.reply.channel).replace(/_dm$/, "") : v.pressed?.via ? (VIA[v.pressed.via] ?? "page button") : "unknown";
      o.yes_channel[ch] = (o.yes_channel[ch] ?? 0) + 1;
      if (o.platform[ch]) o.platform[ch].yes_from++;
      // which message did the yes follow
      const before = Object.entries<any>(done).filter(([k, d]) => d && !d.skipped && ok(d.at) && yesAt && d.at <= yesAt && /^\d+:/.test(k)).map(([k]) => Number(k.split(":")[0]));
      const maxStep = before.length ? Math.max(...before) : -1;
      if (!yesAt || maxStep < 0) o.yes_after.unknown++; else if (maxStep === 0) o.yes_after.first++; else if (maxStep === 1) o.yes_after.fu1++; else o.yes_after.fu2plus++;
      if (yesAt && firstAt) o.hours_to_yes.push(Math.round((Date.parse(yesAt) - Date.parse(firstAt)) / 3.6e6));
      if (firstAt && o.weeks[firstAt.slice(0, 10)]) o.weeks[firstAt.slice(0, 10)].yes++;
      o.yes_names.push(`${p.full_name} [${st}${v.loom_id ? ", loom" : ""}${ok(v.page_sent_at) ? ", sent " + v.page_sent_at.slice(0, 10) : ""}${v.loom_played_at ? ", played" + (v.loom_watched ? " " + v.loom_watched + "%" : "") : ""}${v.cal_seen_at ? ", cal seen" : ""}${ok(v.booked_at) ? ", BOOKED" : ""}] via ${ch} · stage ${stageOf.get(p.id)?.stage}: ${stageOf.get(p.id)?.next}`);
    }
    // the Instagram test (decision ig-no-link-words, 20 Nov 2026): first messages on Instagram with the link vs without it (video as a file)
    if (firstOn.instagram) {
      const g = v.ig_variant?.kind === "no_link_file" ? o.ig_test.no_link : o.ig_test.link;
      g.sent++;
      if (v.reply?.at || v.last_inbound_at) g.replied++;
      if (isYes) { g.yes++; if (String(v.reply?.channel ?? "").startsWith("instagram") || v.pressed?.via === "ig") g.yes_ig++; }
      if (g === o.ig_test.no_link) { if (v.ig_variant?.shown === true) g.shown++; g.names.push(`${p.full_name}${v.ig_variant?.shown === false ? " (video not shown)" : ""}${isYes ? " YES" : ""}`); }
    }
    if (v.loom_id && !robot) o.loom_recorded++;
    if (ok(v.page_sent_at) && !robot) { o.breakdown_sent++; if (Object.keys(v.value_opens ?? {}).length || v.loom_played_at || v.cal_seen_at) o.breakdown_opened++; if (v.loom_played_at) o.loom_played++; if ((v.loom_watched ?? 0) >= 90) o.loom_watched_90++; if (v.cal_seen_at) o.cal_seen++; }
    if (st === "booked" || ok(v.booked_at)) { o.booked++; o.booked_names.push(`${p.full_name} (${p.accounts?.[0]?.status ?? p.accounts?.status ?? "?"}, next call ${p.accounts?.[0]?.next_call_at ?? p.accounts?.next_call_at ?? "-"})`); }
    if (st === "no") { o.no++; if (v.loom_id || ok(v.page_sent_at)) o.no_after_loom++; }
    // the goal check (25 Nov 2026): what happened in the last 7 days, the numbers the loop is held to
    const wk7 = Date.now() - 7 * 86_400_000;
    if (isYes && yesAt && Date.parse(yesAt) > wk7) o.yes7 = (o.yes7 ?? 0) + 1;
    if (ok(v.booked_at) && Date.parse(v.booked_at) > wk7) o.booked7 = (o.booked7 ?? 0) + 1;
    if (ok(v.page_sent_at) && Date.parse(v.page_sent_at) > wk7 && !robot) o.loom7 = (o.loom7 ?? 0) + 1;
  }
  o.hours_to_yes.sort((a: number, b: number) => a - b);
  out.market[m] = o;
}
const DIR = path.join(os.homedir(), "Library", "Application Support", "outreach", "funnel");
fs.mkdirSync(DIR, { recursive: true });
const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const before = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f < `${day}.json`).sort().pop();
let prev: any = null; try { if (before) prev = JSON.parse(fs.readFileSync(path.join(DIR, before), "utf8")); } catch { prev = null; }
fs.writeFileSync(path.join(DIR, `${day}.json`), JSON.stringify(out));
if (process.argv.includes("--json")) { console.log(JSON.stringify(out, null, 1)); process.exit(0); }

const ROWS: [string, string][] = [["on_list", "On the list"], ["messaged", "First message sent"], ["opened_video", "Opened the video"], ["yes", "Said yes"], ["breakdown_sent", "Got the Loom"], ["loom_played", "Played the Loom"], ["cal_seen", "Opened the calendar"], ["booked", "Booked a call"], ["no", "Said no"]];
const pct = (a: number, b: number) => (b ? ` (${Math.round((100 * a) / b)} %)` : "");
const moved = (m: string, k: string) => { const d = prev ? (out.market[m][k] ?? 0) - (prev.market?.[m]?.[k] ?? 0) : 0; return d ? ` ${d > 0 ? "+" : ""}${d}` : ""; };
console.log(`Outreach count, ${day}${before ? ` (change since ${before.slice(0, 10)})` : ""}`);
console.log(`${"".padEnd(22)}${"Swedish".padEnd(20)}English`);
for (const [k, label] of ROWS) {
  const cell = (m: string) => { const o = out.market[m]; const of = k === "opened_video" || k === "yes" || k === "no" ? o.messaged : k === "loom_played" || k === "cal_seen" || k === "booked" ? o.breakdown_sent : 0; return `${o[k] ?? 0}${pct(o[k] ?? 0, of)}${moved(m, k)}`; };
  console.log(`${label.padEnd(22)}${cell("sv").padEnd(20)}${cell("en")}`);
}
const st = (key: string, m: "sv" | "en") => out.stages.find((s: any) => s.key === key)?.[m] ?? 0;
console.log(`\nWaiting now: Swedish ${st("first", "sv")} ready for a first message, ${st("held", "sv")} held, ${st("making", "sv")} video being made · English ${st("first", "en")} ready, ${st("held", "en")} held, ${st("making", "en")} being made`);
console.log(`Yours: ${st("answer", "sv") + st("answer", "en")} answers, ${st("loom", "sv") + st("loom", "en")} Looms to record`);
// THE number (Adam, 19 Nov 2026): new PEOPLE reached a day, one person = 1 however many platforms; follow-ups and touches don't count here
{ const days = [...new Set(["sv", "en"].flatMap((m) => Object.keys(out.market[m].weeks)))].sort().slice(-7);
  const n = (m: string, d: string) => out.market[m].weeks[d]?.sent ?? 0;
  console.log(`\nNEW PEOPLE A DAY (sv + en): ${days.map((d) => `${d.slice(5)} ${n("sv", d) + n("en", d)} (${n("sv", d)} + ${n("en", d)})`).join(" · ") || "none"}`); }
{ const r = [...(out.market.sv.robot_yes ?? []), ...(out.market.en.robot_yes ?? [])]; if (r.length) console.log(`Not counted as a yes: ${r.join(", ")} (the button was pressed by a platform's link robot; a Loom went to each anyway)`); }
// what works (19 Nov 2026: both yeses that day came from a LinkedIn first message pressed within 2 minutes; 25 Nov: those two were the robot): per platform, the people who got a
// first message there and how many said yes from it (the page button pressed from that platform's link, or the yes written there). More volume
// goes where this is highest.
{ const cell = (m: string) => ["linkedin", "email", "instagram", "facebook"].map((ch) => { const x = out.market[m].platform[ch]; return `${ch === "linkedin" ? "LI" : ch === "instagram" ? "IG" : ch === "facebook" ? "FB" : "email"} ${x.yes_from}/${x.first_sent}${x.first_sent ? ` (${Math.round((100 * x.yes_from) / x.first_sent)} %)` : ""}`; }).join(", ");
  console.log(`YES RATE BY FIRST-MESSAGE CHANNEL (yes from it / first messages on it): Swedish ${cell("sv")} · English ${cell("en")}`); }
// the Instagram test (20 Nov 2026): people whose Instagram first message had the link vs went without it, the video as a file in the chat.
// "yes" = they said yes anywhere; "on IG" = the yes came from Instagram (written there, or the button pressed from the /ig link)
{ const g = (m: string, k: "link" | "no_link") => { const x = out.market[m].ig_test[k]; return `${x.yes}/${x.sent}${x.sent ? ` (${Math.round((100 * x.yes) / x.sent)} %)` : ""}, on IG ${x.yes_ig}, replied ${x.replied}`; };
  console.log(`INSTAGRAM FIRST MESSAGE, LINK vs NO LINK (yes / sent): Swedish with link ${g("sv", "link")} · without ${g("sv", "no_link")} | English with link ${g("en", "link")} · without ${g("en", "no_link")}`);
  const nl = [...out.market.sv.ig_test.no_link.names, ...out.market.en.ig_test.no_link.names];
  if (nl.length) console.log(`  without the link so far: ${nl.join(", ")}`); }
// THE GOAL CHECK (Adam, 25 Nov 2026: "remember the goal of getting to 100k per month, because you're clearly forgetting that all the time").
// $100k a month ≈ 15 clients ≈ 45 calls ≈ 2-3 booked calls a week from 10+ new good people a day. The loop reads this line FIRST every run; BEHIND
// means the run must start or change a test that day (a new source, gift, channel or words), not only fix and report. Written to goal.json too.
{ const days = Array.from({ length: 7 }, (_, i) => new Date(Date.now() - (i + 1) * 86_400_000).toISOString().slice(0, 10)); // the 7 calendar days before today, empty days count
  const people7 = days.reduce((s, d) => s + (out.market.sv.weeks[d]?.sent ?? 0) + (out.market.en.weeks[d]?.sent ?? 0), 0);
  const sv7 = days.reduce((s, d) => s + (out.market.sv.weeks[d]?.sent ?? 0), 0);
  // 26 Nov 2026: a 7-day mean hid the tail (24 + 26 on 19-20 Nov, then 3-4 a day) and read "10.1/day", so supply never showed BEHIND. The last 3 days are judged too.
  const people3 = days.slice(0, 3).reduce((s, d) => s + (out.market.sv.weeks[d]?.sent ?? 0) + (out.market.en.weeks[d]?.sent ?? 0), 0);
  const g = { at: out.at, new_people_per_day: +(people7 / 7).toFixed(1), new_people_per_day_3d: +(people3 / 3).toFixed(1), new_swedes_per_day: +(sv7 / 7).toFixed(1), yes_7d: (out.market.sv.yes7 ?? 0) + (out.market.en.yes7 ?? 0),
    looms_out_7d: (out.market.sv.loom7 ?? 0) + (out.market.en.loom7 ?? 0), calls_booked_7d: (out.market.sv.booked7 ?? 0) + (out.market.en.booked7 ?? 0), looms_waiting: st("loom", "sv") + st("loom", "en"),
    targets: { new_people_per_day: 10, calls_booked_7d: 2 } } as any;
  g.behind = [g.new_people_per_day < 10 || g.new_people_per_day_3d < 10 ? `new people ${g.new_people_per_day}/day, last 3 days ${g.new_people_per_day_3d}/day (target 10)` : "", g.calls_booked_7d < 2 ? `calls booked ${g.calls_booked_7d} in 7 days (target 2-3)` : ""].filter(Boolean);
  fs.writeFileSync(path.join(DIR, "..", "goal.json"), JSON.stringify(g, null, 1));
  console.log(`\nGOAL CHECK (last 7 days): new people ${g.new_people_per_day}/day (last 3 days ${g.new_people_per_day_3d}; Swedes ${g.new_swedes_per_day}) · yes ${g.yes_7d} · Looms out ${g.looms_out_7d} · calls booked ${g.calls_booked_7d} · Looms waiting ${g.looms_waiting} → ${g.behind.length ? "BEHIND: " + g.behind.join("; ") : "ON TRACK"}`); }
process.exit(0);
