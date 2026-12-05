// The machine's health check (13 Nov 2026, Adam: "make sure everything is running, follow ups get sent … looking at everything getting
// feedback and improving so that I never find any bugs or stuff that doesn't work"). Every bug found by hand that night is a check here,
// so the next one is found by the machine first:
//   repeat   the same person failing the same way three runs in a day (Marcus Nash' Facebook, four LinkedIn connects all day)
//   lanes    a lane that started and never finished, or failed three times today
//   page     a breakdown marked sent with no send on record and no open since (Grant Yates: pressed, never sent)
//   owed     a breakdown on its page for two hours in their day and not sent
//   cap      a breakdown, an answer or a reminder held back by the cold cap
//   blind    an inbox read six times in a row with nothing on it (logged out, or the page changed)
//   reports  the 08:00 or 20:00 report not sent
//   backlog  first messages and follow-ups more than a day late on the machine's platforms
// Hourly from the operator (lane "health"), or by hand: npx tsx scripts/sender/health.mts [--dry]
// Writes ~/Library/Application Support/outreach/health.json (the evening report reads it). What only Adam can fix goes on his moves
// (moves-machine.json, pushed once by the yours lane); the rest is the machine's to fix and stays in health.json and the log.
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { browserFault } from "./thread-gate.mts";

const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");
const { db } = await import("/Users/you/outreach-machine/lib/db.ts");

const DRY = process.argv.includes("--dry");
const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const LOGS = path.join(os.homedir(), "Library", "Logs", "outreach");
const HUB = process.env.SENDER_HUB ?? "http://127.0.0.1:3007";
const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
const cookie = `outreach_session=ok.${createHmac("sha256", secret ?? "").update("ok").digest("hex")}`;
const hub = async <T,>(p: string): Promise<T> => { const r = await fetch(`${HUB}${p}`, { headers: { cookie } }); if (!r.ok) throw new Error(`${p} → ${r.status}`); return (await r.json()) as T; };
const baliDay = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const baliHour = (d = new Date()) => Number(d.toLocaleTimeString("sv-SE", { timeZone: "Asia/Makassar", hour: "2-digit", hour12: false }).slice(0, 2));
const hourIn = (tz: string) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: tz }).format(new Date()));
const theirDay = (lang: string) => (lang === "en" ? (hourIn("Europe/London") >= 8 && hourIn("Europe/London") < 22) || (hourIn("America/New_York") >= 8 && hourIn("America/New_York") < 22) : hourIn("Europe/Stockholm") >= 7 && hourIn("Europe/Stockholm") < 22);
const H = 3600_000, now = Date.now();

type Issue = { key: string; who: "adam" | "machine"; title: string; detail: string; person_id?: string | null };
const issues: Issue[] = [];
const add = (i: Issue) => { if (!issues.some((x) => x.key === i.key)) issues.push(i); };

/** The end of a big log file, as lines (the operator log grows by the day). */
function tailLines(file: string, bytes = 4_000_000): string[] {
  try {
    const fd = fs.openSync(file, "r"); const size = fs.fstatSync(fd).size; const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start); fs.readSync(fd, buf, 0, buf.length, start); fs.closeSync(fd);
    return buf.toString("utf8").split("\n").slice(start ? 1 : 0);
  } catch { return []; }
}
const at = (line: string) => Date.parse(line.slice(0, 24));

// ── the operator's own log: lanes and repeats ───────────────────────────────────────────────────────────────────────
const op = tailLines(path.join(LOGS, "operator.log")).filter((l) => now - at(l) < 24 * H);
// the last start of each lane must have an end within two hours
const started = new Map<string, number>(), ended = new Map<string, number>(), failed = new Map<string, number>();
// open lanes as a stack: a lane run by hand (--once) can start while the operator's own lane runs, so "▶ approve" then "▶ yours … ✓ yours"
// then "✓ approved 5" must end approve, not leave it hung (reported hung for 2.5 h on 22 Nov 2026). An end line that names an open lane ends
// that lane; any other end line ends the newest open lane
const opened: string[] = [];
for (const l of op) {
  const s = l.match(/^\S+ ▶ (\w+)/); if (s) { started.set(s[1], at(l)); const i = opened.indexOf(s[1]); if (i >= 0) opened.splice(i, 1); opened.push(s[1]); }
  const open: string | null = opened.length ? opened[opened.length - 1] : null;
  const e = l.match(/^\S+ (✓|✗) (\w+)/);
  if (e) {
    // a lane's last line does not always begin with its name: "✓ approved 0 clean first messages" is the approve lane, which was reported as
    // hung for hours on 14 Nov 2026. Lanes run one at a time, so an end line ends the lane that is open, whatever it begins with: the instagram
    // lane's last line begins with its inbox read ("✓ ig_inbox: … · instagram sv: 0 sent"), which was credited to the ig_inbox lane, and the
    // instagram lane was reported as hung two hours later (17 Nov 2026). Only with no lane open does the name on the line decide
    const name: string | null = opened.includes(e[2]) ? e[2] : open ?? (started.has(e[2]) ? e[2] : null);
    if (name) { ended.set(name, at(l)); if (e[1] === "✗") failed.set(name, (failed.get(name) ?? 0) + 1); const i = opened.indexOf(name); if (i >= 0) opened.splice(i, 1); }
  }
}
const lastUp = Math.max(0, ...op.filter((l) => / operator up /.test(l)).map(at));
// lanes that send can take an hour (videos, pauses); a reader lane that runs 45 min is hung: reminders held every lane 95 min on 21 Nov 2026
const SEND_LANES = new Set(["instagram", "facebook", "linkedin", "email", "li_connect", "warm_sweep", "answers"]);
for (const [lane, t] of started) {
  if (t > lastUp && (ended.get(lane) ?? 0) < t && now - t > (SEND_LANES.has(lane) ? 2 * H : 45 * 60_000)) add({ key: `lane-stuck-${lane}`, who: "machine", title: `The ${lane} lane started ${Math.round((now - t) / 60_000)} min ago and never finished`, detail: "A hung lane holds every lane after it: the operator needs a look and a restart." });
}
for (const [lane, n] of failed) if (n >= 3) add({ key: `lane-failing-${lane}`, who: "machine", title: `The ${lane} lane failed ${n} times today`, detail: op.filter((l) => l.includes(`✗ ${lane}:`)).slice(-1)[0]?.slice(25, 220) ?? "" });

// the same person failing the same way, three times: from the sender's own log (one line per try) and the lanes' result lines
const tries = new Map<string, { n: number; name: string; id: string | null; why: string }>();
for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 3_000_000)) {
  let j: { at?: string; id?: string; name?: string; ch?: string; result?: string } = {};
  try { j = JSON.parse(l); } catch { continue; }
  if (!j.at || now - Date.parse(j.at) > 24 * H || !j.id || !j.result) continue;
  // "closed after three runs" = the sender already gave that channel up for the person: handled, not a failure to report (22 Nov 2026)
  if (/^(sent|dry|closed after|closed at once)/.test(j.result)) { tries.delete(`${j.id}:${j.ch}`); continue; }
  if (!/no box|failed|not connected|could not|not confirmed|wrong/i.test(j.result)) continue;
  const k = `${j.id}:${j.ch}`; const cur = tries.get(k);
  tries.set(k, { n: (cur?.n ?? 0) + 1, name: j.name ?? "", id: j.id, why: j.result.slice(0, 120) });
}
for (const [k, t] of tries) if (t.n >= 3) add({ key: `repeat-${k}`, who: "machine", person_id: t.id, title: `${t.name}: ${k.split(":")[1]} failed ${t.n} times today`, detail: t.why });
const connectMiss = new Map<string, number>();
for (const l of op) for (const m of l.matchAll(/(?:; |li_connect: )([^;:]+): no Connect option/g)) connectMiss.set(m[1].trim(), (connectMiss.get(m[1].trim()) ?? 0) + 1);
for (const [name, n] of connectMiss) if (n >= 4) add({ key: `repeat-connect-${name}`, who: "machine", title: `LinkedIn: ${name} tried ${n} times today with no Connect`, detail: "The lane should leave them out after three tries; if this repeats, the three-tries rule is broken." });

// a breakdown, an answer or a reminder held back by a cap: people who asked for something waited
// call reminders go from their own job every minute (13 Nov 2026: inside the operator's loop Tage Vik's 1 h reminder waited behind a Facebook run)
{
  const { spawnSync } = await import("node:child_process");
  if (spawnSync("launchctl", ["print", `gui/${process.getuid?.() ?? 501}/com.outreach.reminders`]).status !== 0)
    add({ key: "reminders-job", who: "machine", title: "The call reminders job isn't running", detail: "Reminders then wait for the operator's loop and can go out late. launchctl bootstrap gui/501 ~/Library/LaunchAgents/com.outreach.reminders.plist" });
}
// Nothing opens Orca any more (Adam, 16 Nov 2026: "Fix it so that orca doesn't get opened all the time, as soon as I quit it it gets reopened.
// I wanna uninstall it"). The job that reopened it every minute (com.outreach.orcakeepalive, 14-16 Nov) must stay gone: if it is ever loaded
// again that is the fault, and it is removed here. A closed browser itself is not a fault of the machine: the operator says it on his moves once.
{
  const { spawnSync } = await import("node:child_process");
  const uid = process.getuid?.() ?? 501;
  const plist = path.join(os.homedir(), "Library", "LaunchAgents", "com.outreach.orcakeepalive.plist");
  if (spawnSync("launchctl", ["print", `gui/${uid}/com.outreach.orcakeepalive`]).status === 0 || fs.existsSync(plist)) {
    if (!DRY) { spawnSync("launchctl", ["bootout", `gui/${uid}/com.outreach.orcakeepalive`]); fs.rmSync(plist, { force: true }); fs.rmSync(path.join(APP, "orca-keepalive.sh"), { force: true }); }
    add({ key: "orca-keepalive-back", who: "machine", title: "The job that reopens Orca was back, and was removed again", detail: "Adam does not want Orca opened for him. Find what installed com.outreach.orcakeepalive again." });
  }
}
for (const l of op) if (/✓ (breakdown|answers|reminders): .*at cap/.test(l)) { add({ key: `cap-${baliDay()}`, who: "machine", title: "Something someone asked for waited behind the daily cap", detail: l.slice(25, 220) }); break; }

// an inbox read six times in a row with no rows at all: logged out, or the page changed under the reader
for (const inbox of ["ig_inbox", "fb_inbox"]) {
  const last = op.filter((l) => l.includes(`✓ ${inbox}:`)).slice(-6);
  // "0 read" only means nobody wrote last (every row ends with Adam's words); blind = the list itself had no rows (13 Nov 2026: the alarm
  // fired all day on a healthy Instagram inbox). Older lines without a row count never count as blind.
  const empty = last.filter((l) => /, 0 rows\)/.test(l));
  if (last.length >= 6 && empty.length === last.length) add({ key: `blind-${inbox}`, who: "machine", title: `${inbox === "ig_inbox" ? "Instagram" : "Messenger"}'s inbox read empty six times in a row`, detail: "Either nobody is in the inbox list or the reader no longer sees the rows. Replies may be missed: check it now." });
  // rows where they wrote last but the age is in a form the reader doesn't know: their reply is never read (13 Nov 2026: Messenger
  // switched to "7 hours ago" and no Messenger reply was read for a day)
  // the reader sees only the top of the list (13 Nov 2026: Instagram's list scrolls in its own panel; the reader saw ~12 of 160 chats and
  // missed Troy Rudd's no and Patrik Pike Lundgren's "Grym video")
  // 14 Nov 2026: measured on the live page, a tab that runs out of sight (Orca in the background) gets about 15 chats and no more, whatever is scrolled.
  // So depth is not the guarantee any more: the inbox is read right before every send run (operator readFirst), while a reply is still near the top.
  // Fewer than 8 rows three times running means the list itself is not loading.
  const shallow = last.slice(-3).filter((l) => { const m = l.match(/, (\d+) rows/); return !!m && Number(m[1]) < 8; });
  if (inbox === "ig_inbox" && shallow.length === 3) add({ key: "shallow-ig_inbox", who: "machine", title: "Instagram's inbox list is not loading for the reader", detail: "Fewer than 8 chats three reads in a row. See ig_inbox in operator.log." });
  // a row the reader could not read at all (operator igInbox logs it): a new shape of row, and whoever is in it is not being read. Every bug of this
  // kind so far was found by Adam first (rows ending in "Unread", 14 Nov 2026: every new message was thrown away until he had opened it himself)
  const odd = op.filter((x) => x.includes(`${inbox} unreadable rows:`));
  if (odd.length) add({ key: `unreadable-${inbox}`, who: "machine", title: `${inbox === "ig_inbox" ? "Instagram" : "Messenger"}: ${odd.length} reads met a chat row the reader can't read`, detail: `${odd.at(-1)!.split("unreadable rows:")[1]?.trim().slice(0, 200)}. Whoever is in that row is not being read: fix the row parser in operator.mts.` });
  // someone wrote and the reader could not tell who (the list shows a display name only): the same name on three reads is reported, by name, for the
  // loop to place (a prospect whose Instagram name is not their card's name) or to leave (his own friends' chats)
  const unplaced = new Map<string, number>();
  for (const l of op.filter((x) => x.includes(`${inbox} skipped:`))) for (const part of l.split("skipped:")[1]?.split(";") ?? []) { const m = part.match(/^\s*(.+?): no card for this (name|chat)/); if (m) unplaced.set(m[1].trim(), (unplaced.get(m[1].trim()) ?? 0) + 1); }
  const stuck = [...unplaced].filter(([, n]) => n >= 3).map(([name]) => name);
  if (stuck.length) add({ key: `unplaced-${inbox}`, who: "machine", title: `${stuck.length} ${inbox === "ig_inbox" ? "Instagram" : "Messenger"} ${stuck.length === 1 ? "chat" : "chats"} where someone wrote can't be placed on a card`, detail: `${stuck.slice(0, 8).join(", ")}. A prospect whose name there differs from their card is skipped until the machine has written to them once (it remembers the chat's name), or until Instagram read receipts are off and the chat can be opened.` });
  const undated = last.slice(-3).filter((l) => /, [1-9]\d* undated\)/.test(l));
  if (undated.length === 3) add({ key: `undated-${inbox}`, who: "machine", title: `${inbox === "ig_inbox" ? "Instagram" : "Messenger"} rows the reader can't date`, detail: "The inbox shows times in a form the reader doesn't know, so replies in those rows are skipped. See 'undated rows' in operator.log." });
}
// LinkedIn invites: three li_connect runs in a day that each invited nobody while trying (20 Nov 2026: Noel Vance, Hugh Rask, Henrik Lindqvist
// failed "the note dialog did not offer a send" every hour, were never counted as misses, and kept the lane at 1 invite a day)
{
  const runs = op.filter((x) => x.includes("✓ li_connect:") && !/cap reached|nobody to connect/.test(x));
  // "already connected" is not a miss: the card is marked accepted and li_accept sends the first message within minutes
  // (30 Nov 2026: Cole, Hugo, Kvist, all messaged 8 min later, still raised this as stuck)
  const dry = runs.filter((x) => !/: invited/.test(x) && (x.split("✓ li_connect:")[1] ?? "").split(";").some((p) => p.trim() && !/already connected\s*$/.test(p.trim())));
  if (dry.length >= 3) add({ key: "li-connect-stuck", who: "machine", title: `LinkedIn invites: ${dry.length} runs today sent no request`, detail: `${dry.at(-1)!.split("✓ li_connect:")[1]?.trim().slice(0, 240)}. LinkedIn is the channel the newest yeses came from: find what the profile or dialog showed and fix liConnect in operator.mts.` });
}

// ── the cards ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Row = { id: string; full_name: string | null; language: string | null; market?: string | null; value_plan: Record<string, any> | null };
const { data: live } = await db.from("contacts").select("id,full_name,language,market,value_plan").eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed", "page_live"]).limit(500);
const sendsOf = new Map<string, number[]>();
for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 6_000_000)) {
  try { const j = JSON.parse(l) as { at?: string; id?: string; result?: string }; if (j.id && j.at && /^sent/.test(j.result ?? "")) sendsOf.set(j.id, [...(sendsOf.get(j.id) ?? []), Date.parse(j.at)]); } catch { /* a torn line */ }
}
for (const r of (live ?? []) as Row[]) {
  const v = r.value_plan ?? {}; const name = r.full_name ?? "Someone";
  // marked sent, nothing on record, no sign of them since: it probably never left (Grant Yates, 12 Nov 2026). Only since the machine
  // sends breakdowns itself (12 Nov 2026): before that every page was sent by hand, so a hand press was the normal way
  if (v.page_sent_at && Date.parse(v.page_sent_at) > Date.parse("2026-11-12T12:00:00Z") && now - Date.parse(v.page_sent_at) > 12 * H && now - Date.parse(v.page_sent_at) < 14 * 24 * H) {
    const sentAt = Date.parse(v.page_sent_at);
    const machineSent = (sendsOf.get(r.id) ?? []).some((t) => Math.abs(t - sentAt) < 30 * 60_000);
    const after = (t: unknown) => typeof t === "string" && Date.parse(t) > sentAt;
    const seen = Object.values((v.value_opens ?? {}) as Record<string, string>).some(after) || after(v.loom_played_at) || after(v.reply?.at) || after(v.answered_at) || after(v.cal_seen_at);
    if (!machineSent && !seen) add({ key: `page-unsure-${r.id}`, who: "adam", person_id: r.id, title: `${name}: did the breakdown go out?`, detail: `Marked sent by hand ${new Date(sentAt).toLocaleString("sv-SE", { timeZone: "Asia/Makassar" }).slice(0, 16)} Bali, nothing on record and not opened since. If you didn't send it, press "Didn't go out?" on Looms and the machine sends it.` });
  }
  // the Loom is on the page and their day is running, but the breakdown hasn't gone for two hours
  const loomAt = Date.parse(v.loom_at ?? v.loom_pasted_at ?? "");
  if (v.status === "page_live" && !v.page_sent_at && v.loom_id && theirDay(r.language === "en" ? "en" : "sv") && (Number.isNaN(loomAt) || now - loomAt > 2 * H))
    add({ key: `owed-${r.id}`, who: "machine", person_id: r.id, title: `${name}: the breakdown is on the page but not sent`, detail: "The breakdown lane should have sent it in their day. Check the lane's last lines." });
}

// the same words on record twice on one platform within a day (30 Nov 2026 audit: 213 opener drafts were marked sent when ANOTHER platform's first
// message went, then the real send wrote its own row; the conversation check read it as "already said"). One row is a phantom or a real double.
{
  const { data: recent } = await db.from("messages").select("id,contact_id,channel,body,occurred_at").eq("direction", "outbound").eq("status", "sent").gte("occurred_at", new Date(now - 2 * 24 * H).toISOString()).limit(5000);
  const seenAt = new Map<string, number>(); const twice = new Set<string>();
  for (const m of ((recent ?? []) as { contact_id: string; channel: string; body: string | null; occurred_at: string }[]).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))) {
    const body = String(m.body ?? "").trim(); if (body.length < 25) continue;
    const k = `${m.contact_id}|${String(m.channel).replace(/_dm$/, "")}|${body.slice(0, 120)}`; const t = Date.parse(m.occurred_at);
    if (seenAt.has(k) && t - seenAt.get(k)! > 60_000 && t - seenAt.get(k)! < 24 * H) twice.add(m.contact_id);
    seenAt.set(k, t);
  }
  if (twice.size) add({ key: `same-words-twice-${twice.size}`, who: "machine", title: `${twice.size} people have the same message on record twice on one platform in the last two days`, detail: "Either a real double send (check the sender log) or a record written twice (lib/value-actions markSentOn, lib/talk saveSequence). Fix the path; scripts/scratch/phantom-openers-30nov.mts cleans opener phantoms." });
}

// a finished, cleared carousel that never left (30 Nov 2026: four sat "ready" 1-3 days because the approve lane only took clips)
{
  const { data: car } = await db.from("contacts").select("id,full_name,ok:value_plan->carousel->>ok_at").eq("dream100", true).in("value_plan->>status", ["ready", "approved"]).is("value_plan->>sent_at", null).not("value_plan->carousel->>ok_at", "is", null).not("disqualified", "is", true).not("tags", "cs", "{test}").limit(100);
  const stale = ((car ?? []) as { full_name: string | null; ok: string }[]).filter((r) => now - Date.parse(r.ok) > 12 * H);
  if (stale.length) add({ key: "carousel-not-sent", who: "machine", title: `${stale.length} finished carousel${stale.length === 1 ? "" : "s"} not sent after 12 h`, detail: `${stale.map((r) => r.full_name ?? "?").slice(0, 8).join(", ")}. The approve lane in operator.mts should approve a card whose carousel is cleared; check that lane's last line.` });
}

// (the nightly Swedish job, com.outreach.sourcer, retired 30 Nov 2026: macOS blocked it from reading ~/Documents (exit 127) and the non-stop
// finder below runs its harvest and the Sunday calibration; supply-quiet watches that one.)

// the finder still takes the men who said yes (30 Nov 2026: it rejected Tage Vik on 26 Nov and Grant Yates on 28 Nov; supply fell for days
// before anyone saw the rule was wrong). scripts/dream100/calibrate.sh runs them dry every Sunday.
{
  try {
    const c = JSON.parse(fs.readFileSync(path.join(os.homedir(), "Library", "Application Support", "outreach", "calibration.json"), "utf8")) as { at: string; sv: { asked: string[]; passed: string[] }; en: { asked: string[]; passed: string[] } };
    // a pass matches on the surname: the researcher writes "Grant Holmgren" for "Sefer Grant Holmgren (Brandco)" (30 Nov 2026 false alarm)
    const last = (s: string) => (s.replace(/\(.*?\)/g, "").trim().split(/\s+/).at(-1) ?? s).toLowerCase();
    const missed = [...c.sv.asked, ...c.en.asked].filter((a) => ![...c.sv.passed, ...c.en.passed].some((p) => p.toLowerCase().includes(last(a))));
    if (missed.length) add({ key: "finder-rejects-yeses", who: "machine", title: `The finder rejects ${missed.length} man/men who said yes`, detail: `${missed.join(", ")} (calibration ${c.at.slice(0, 10)}). A rule in source.mts is wrong: read its reason in the run, fix the rule (never the 1 MSEK floor), run calibrate.sh again.` });
    if (now - Date.parse(c.at) > 9 * 24 * H) add({ key: "calibration-old", who: "machine", title: "The finder's Sunday test has not run for over 9 days", detail: "scripts/dream100/calibrate.sh" });
  } catch { /* first run pending */ }
}

// EVERY HOLD HAS A CLOCK (30 Nov 2026, leak history: 11 holds with no time limit, the longest 26 days; most found by Adam). Class-wide, not
// per bug: (1) a message the conversation check has held for 5+ days, (2) a person job "running" for 24+ hours, (3) a running test on the
// board whose log stopped without DONE, or ended having checked nobody ("0 inserted, 0 new rejects": T21 and T1 did this unseen).
{
  try {
    const held = JSON.parse(fs.readFileSync(path.join(os.homedir(), "Library", "Application Support", "outreach", "conversation-held.json"), "utf8")) as Record<string, { name?: string; label?: string; at?: string; verdict?: string }>;
    const old = Object.values(held).filter((h) => h.at && now - Date.parse(h.at) > 5 * 24 * H && h.verdict !== "send");
    if (old.length) add({ key: "held-too-long", who: "machine", title: `${old.length} message${old.length === 1 ? "" : "s"} held by the conversation check for over 5 days`, detail: `${old.slice(0, 6).map((h) => `${h.name} (${h.label ?? ""})`).join(", ")}. Each one: a no closes the card, anything else gets one new message (FRESH_RULES) or goes to Adam's Answer list today.` });
  } catch { /* none held */ }
  const { data: run } = await db.from("work_orders").select("title,updated_at").eq("status", "running").not("contact_id", "is", null).limit(300);
  const stuck = ((run ?? []) as { title: string; updated_at: string }[]).filter((o) => now - Date.parse(o.updated_at) > 24 * H);
  if (stuck.length) add({ key: "jobs-stuck", who: "machine", title: `${stuck.length} person job${stuck.length === 1 ? "" : "s"} running for over 24 hours`, detail: `${stuck.slice(0, 6).map((o) => o.title).join("; ")}. The worker is not taking them: check the hub worker (port 3007) and its last lines.` });
  try {
    const board = JSON.parse(fs.readFileSync(path.join(os.homedir(), "Library", "Application Support", "outreach", "test-board.json"), "utf8")) as { running?: { id: string; status?: string }[] };
    for (const t of board.running ?? []) {
      const m = String(t.status ?? "").match(/~\/Library\/Logs\/outreach\/([\w.-]+\.log)/);
      if (!m) continue;
      const f = path.join(os.homedir(), "Library", "Logs", "outreach", m[1]);
      let text = "", at = 0;
      try { text = fs.readFileSync(f, "utf8"); at = fs.statSync(f).mtimeMs; } catch { continue; }
      const lastDone = text.trim().split("\n").filter((l) => /DONE/.test(l)).pop() ?? "";
      if (!lastDone && now - at > 12 * H) add({ key: `test-stalled-${t.id}`, who: "machine", title: `Test ${t.id} stopped without finishing`, detail: `${m[1]} has not moved for ${Math.round((now - at) / H)} h and has no DONE line. Run it again or say on the board why it stopped.` });
      else if (/DONE[^\n]*: 0 inserted, 0 new rejects/.test(lastDone)) add({ key: `test-empty-${t.id}`, who: "machine", title: `Test ${t.id} checked nobody`, detail: `${m[1]}: "${lastDone.slice(0, 120)}". The run produced no verdicts (limit, network, empty list): run it again before reading the test.` });
    }
  } catch { /* no board */ }
}

// every Claude model marked capped stops every lane (finder, reply writer, conversation check). 1 Dec 2026: a 5-hour cap that reset at
// 22:10 Bali was held for a flat 6 h. The cap now holds to the reset the message names; this names a lock that runs over 2 h.
{
  try {
    const caps = JSON.parse(fs.readFileSync(path.join(os.homedir(), "Library", "Application Support", "outreach", "model-capped.json"), "utf8")) as Record<string, number>;
    const live = Object.entries(caps).filter(([, t]) => t > now);
    if (live.length >= 2) {
      const until = Math.min(...live.map(([, t]) => t));
      add({ key: "claude-capped", who: "machine", title: `${live.map(([m]) => m).join(", ")} marked capped until ${new Date(until).toLocaleTimeString("sv-SE", { timeZone: "Asia/Makassar", hour: "2-digit", minute: "2-digit" })} Bali`, detail: `Every Claude lane waits. If 'echo ok | claude -p --model haiku' answers, the lock is stale: write {} to model-capped.json.${until - now > 2 * H ? " Over 2 h left: check the reset time in claude-usage.jsonl (label model-capped)." : ""}` });
    }
  } catch { /* none */ }
}

// the non-stop Swedish finder is finding (30 Nov 2026: scripts/dream100/supply-sv-loop.mts, launchd com.outreach.supplysv). Its log moves at
// least every few hours (a run, a wait line); quiet for 3 h = stopped or hung. A day with runs and 0 passes is named too, with the board.
{
  const f = path.join(os.homedir(), "Library", "Logs", "outreach", "supply-sv.log");
  try {
    const at = fs.statSync(f).mtimeMs;
    if (now - at > 3 * H) add({ key: "supply-quiet", who: "machine", title: "The non-stop Swedish finder has been quiet for over 3 hours", detail: "launchd com.outreach.supplysv; read ~/Library/Logs/outreach/supply-sv.log and supply-sv.err, then kickstart it." });
    const b = JSON.parse(fs.readFileSync(path.join(os.homedir(), "Library", "Application Support", "outreach", "supply-sv.json"), "utf8")) as { lanes: Record<string, { last: { at: string; passed: number }[] }> };
    const day = Object.values(b.lanes).flatMap((l) => l.last).filter((x) => now - Date.parse(x.at) < 24 * H);
    if (day.length >= 6 && !day.some((x) => x.passed > 0)) add({ key: "supply-dry", who: "machine", title: `The non-stop Swedish finder ran ${day.length} lanes in 24 h and passed nobody`, detail: "npx tsx scripts/dream100/supply-sv-loop.mts --board. The lanes are dry or a rule rejects good men: run calibrate.sh, then write new lanes in source.mts." });
  } catch { /* not started yet */ }
}

// a machine job parked for days (30 Nov 2026: 14 "Prepare value" orders sat "blocked" since 4 Nov, "Adam stopped sourcing", long after sourcing
// came back on 11 Nov, so 14 found people never got a gift or a message). A blocked person job older than three days is named here.
{
  const { data: wo } = await db.from("work_orders").select("title,blocked_reason,updated_at").eq("status", "blocked").not("contact_id", "is", null).limit(200);
  const old = ((wo ?? []) as { title: string; blocked_reason: string | null; updated_at: string }[]).filter((o) => now - Date.parse(o.updated_at) > 72 * H && /^(Prepare value|Make carousel|Recut clip|Rewrite words) for /.test(o.title));
  if (old.length) add({ key: "jobs-parked", who: "machine", title: `${old.length} person job${old.length === 1 ? "" : "s"} parked over 3 days`, detail: `${old.slice(0, 6).map((o) => `${o.title} (${(o.blocked_reason ?? "").slice(0, 60)})`).join("; ")}. Release them (status running, blocked_reason null) unless the reason still holds.` });
}

// they wrote back and were answered: only the close may still come (13 Nov 2026, Reid Pike's file offer was due the day after his
// "Tack Adam"). The skip is made when the answer is saved; anything it missed is skipped here and logged
{
  const { skipSeenAsk } = await import("/Users/you/outreach-machine/lib/value-plan.ts");
  const { updateValuePlan } = await import("/Users/you/outreach-machine/lib/people.ts");
  const { data: answered } = await db.from("contacts").select("id,full_name,value_plan").eq("dream100", true).not("value_plan->>answered_at", "is", null).limit(1000);
  for (const r of (answered ?? []) as Row[]) {
    const v = r.value_plan ?? {}; const cad = v.cadence;
    if (!cad?.steps?.length || !v.answered_at || ["yes", "loom_owed", "page_live", "booked", "no"].includes(v.status)) continue;
    const done = skipSeenAsk(cad, v.answered_at);
    const added = Object.keys(done).filter((k) => !(cad.done ?? {})[k]);
    if (!added.length) continue;
    if (!DRY) await updateValuePlan(r.id, { cadence: { ...cad, done } });
    add({ key: `asks-after-reply-${r.id}`, who: "machine", person_id: r.id, title: `${r.full_name}: follow-ups that don't fit after their reply were still due (${added.length}); skipped now`, detail: "The answer path should have skipped them (lib/value-plan.ts answeredPatch). Find which path saved the answer without it." });
  }
}

// jobs that died and were never tried again (13 Nov 2026): eight English videos failed on Claude's session limit on 12 Nov and sat there,
// and Hugh Marsh's answer failed on a database rule, so his "no" got no answer. A video that failed on the limit is queued again, three
// an hour so the limit isn't hit again at once; an answer that failed is asked again once.
// 17 Nov 2026: thirteen English people had no video and nothing was trying. Four had failed on "You've hit your weekly limit" (not one of the
// limit's known words, so they were only reported); seven on faults the clip engine has been fixed for since (the sound seconds off the
// picture, a missing channel page, a clip 4 MB over the bucket's size); and after four days a failed video left this check's sight for good.
// Now: the card's own status ("failed") decides, 30 days back; a limit is always tried again; any other failure is tried again twice, six
// hours apart (job-retries.json), and only reported after that. Nothing is queued while the Mac's Claude is logged out.
{
  const RETRIES = path.join(APP, "job-retries.json");
  let retries: Record<string, { n: number; last: string }> = {};
  try { retries = JSON.parse(fs.readFileSync(RETRIES, "utf8")); } catch { retries = {}; }
  let claudeUp = true;
  try { const { execFileSync } = await import("node:child_process"); claudeUp = (JSON.parse(execFileSync("/Users/you/.local/bin/claude", ["auth", "status"], { encoding: "utf8", timeout: 30_000 })) as { loggedIn?: boolean }).loggedIn !== false; } catch { /* unknown: go on */ }
  // 4 Dec 2026: by when it last ran, not when it was made: a person's job is re-run in place, so Axel Kerr Pryce, Isak Ljung, Grant Finch
  // and Neil Hale (jobs made in August, failed again 30 Nov - 2 Dec) were never tried again and sat 2-4 days with no first message
  const { data: dead } = await db.from("work_orders").select("id,title,contact_id,blocked_reason,steps,created_at,updated_at").eq("status", "failed").gte("updated_at", new Date(now - 30 * 24 * H).toISOString()).order("updated_at", { ascending: false }).limit(400);
  type Dead = { id: string; title: string; contact_id: string | null; blocked_reason: string | null; steps: { error?: string }[] | null; created_at?: string; updated_at: string | null };
  // one video job a person: the newest failure is the one that counts; oldest person first
  const newestVideo = new Set<string>(); const seenPerson = new Set<string>();
  for (const o of (dead ?? []) as Dead[]) if (/^Prepare value for /.test(o.title) && o.contact_id && !seenPerson.has(o.contact_id)) { seenPerson.add(o.contact_id); newestVideo.add(o.id); }
  let requeued = 0;
  for (const o of ((dead ?? []) as Dead[]).slice().reverse()) {
    const err = [o.blocked_reason ?? "", ...(o.steps ?? []).map((x) => x?.error ?? "")].join(" ");
    // not the video's fault: Claude's limits, and Claude logged out on the Mac (a try that dies on either does not count against the two)
    const limit = /session limit|usage limit|weekly limit|rate limit|hit your [a-z ]{0,20}limit|limit · resets|overloaded|Attention Required|Cloudflare|run \/login|not logged in|authentication_error|token has expired|invalid api key/i.test(err);
    const since = now - Date.parse(o.updated_at ?? "");
    if (/^Prepare value for /.test(o.title) && o.contact_id) {
      if (!newestVideo.has(o.id)) continue;
      const { data: c } = await db.from("contacts").select("full_name,dream100,disqualified,tags,value_plan").eq("id", o.contact_id).single();
      const card = c as { dream100?: boolean | null; disqualified?: boolean | null; tags?: string[] | null; value_plan?: { status?: string } } | null;
      const st = card?.value_plan?.status ?? "";
      if (!["failed", "queued", "preparing"].includes(st)) continue; // made since, or off the board
      // only for someone still on the board: nobody disqualified or rejected since gets a video made (Neil Rask, disqualified, failed 4 Nov)
      if (!card?.dream100 || card.disqualified || (card.tags ?? []).some((t) => t === "rejected" || t === "test")) continue;
      const tried = retries[o.contact_id]?.n ?? 0;
      // 30 Nov 2026: eleven new people's videos were cut off by a hub restart, failed as "stuck" after 5 h, then waited 6 h more for a
      // retry. A restart is never the video's fault: queued again at once, and it does not count against the two tries.
      const orphan = /stuck: said running|Orphaned/i.test(err);
      const again = orphan ? true : limit ? since > H : tried < 2 && since > 6 * H;
      if (again && claudeUp && (orphan || requeued < 3)) {
        if (!DRY) {
          await db.from("work_orders").update({ status: "running", updated_at: new Date().toISOString() }).eq("id", o.id);
          if (!limit && !orphan) { retries[o.contact_id] = { n: tried + 1, last: new Date().toISOString() }; fs.writeFileSync(RETRIES, JSON.stringify(retries, null, 1)); }
        }
        requeued++;
        add({ key: `requeued-${o.id}-${limit ? "limit" : tried + 1}`, who: "machine", person_id: o.contact_id, title: `${o.title}: failed ${orphan ? "on a restart" : limit ? "on Claude's limit" : `(try ${tried + 1} of 2 more)`}, queued again`, detail: err.replace(/\s+/g, " ").slice(0, 160) });
      } else if (!limit && tried >= 2) add({ key: `video-failed-${o.id}`, who: "machine", person_id: o.contact_id, title: `${o.title} failed three times`, detail: err.replace(/\s+/g, " ").slice(0, 200) });
      else if (!claudeUp) add({ key: "video-retry-waits-login", who: "machine", title: "Failed videos are waiting for the Mac's Claude to be logged in", detail: "Nothing is queued again while it is logged out: every try would fail." });
    } else if (/^What to answer /.test(o.title) && o.contact_id && !/Stopped/i.test(err) && since < 2 * 24 * H) {
      // only while their words still wait for an answer, and no newer answer job exists for them (a retry must never write a second draft)
      const { data: c } = await db.from("contacts").select("value_plan").eq("id", o.contact_id).single();
      const v = ((c as { value_plan?: Record<string, any> } | null)?.value_plan) ?? {};
      const waiting = !!v.reply?.at && (!v.answered_at || Date.parse(v.reply.at) > Date.parse(v.answered_at)) && v.status !== "no";
      const { data: newer } = await db.from("work_orders").select("id").eq("contact_id", o.contact_id).ilike("title", "What to answer %").gt("created_at", (o as { created_at?: string }).created_at ?? "").limit(1);
      if (!waiting || newer?.length) continue;
      // asked again once (the note on the order says so); a second failure is reported
      const again = (o.blocked_reason ?? "").includes("[asked again]");
      if (!again && (!limit || since > H)) {
        if (!DRY) {
          await db.from("work_orders").update({ blocked_reason: `${o.blocked_reason ?? ""} [asked again]` }).eq("id", o.id);
          await fetch(`${HUB}/api/people/${o.contact_id}/talk`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "ask" }) }).catch(() => null);
        }
        add({ key: `answer-retried-${o.id}`, who: "machine", person_id: o.contact_id, title: `${o.title}: failed, asked again`, detail: err.slice(0, 160) });
      } else if (again) add({ key: `answer-failed-${o.id}`, who: "machine", person_id: o.contact_id, title: `${o.title} failed twice`, detail: err.slice(0, 200) });
    }
  }
}

// a "no" that left them on the board: tagged rejected and past, but the board's status still sends follow-ups (13 Nov 2026, Grant Sharp:
// "They said no" in Conversations set the tag, not value_plan.status). Taken off here and reported, so the path that missed it gets fixed
{
  const { updateValuePlan } = await import("/Users/you/outreach-machine/lib/people.ts");
  const { data: stale } = await db.from("contacts").select("id,full_name,relationship,value_plan").eq("dream100", true).contains("tags", ["rejected"]).eq("relationship", "past").not("value_plan->>status", "in", "(no,skipped)").limit(200);
  for (const r of (stale ?? []) as (Row & { relationship: string | null })[]) {
    if (!DRY) await updateValuePlan(r.id, { status: "no", no_at: new Date().toISOString(), feedback: r.value_plan?.feedback ?? "Said no (marked in Conversations)" } as Record<string, unknown>);
    add({ key: `stale-no-${r.id}`, who: "machine", person_id: r.id, title: `${r.full_name}: said no but was still on the board; taken off`, detail: "Find which path marked the no without value_plan.status (lib/talk.ts talkOutcome was one, fixed 13 Nov)." });
  }
}

// his close went out and they are still on the board (13 Nov 2026, Hugh Marsh): taken off, reported
{
  const { isCloseLine } = await import("/Users/you/outreach-machine/lib/answer-templates.ts");
  const { data: sentMsgs } = await db.from("messages").select("contact_id,body,channel,occurred_at").eq("direction", "outbound").eq("status", "sent").gte("created_at", new Date(now - 7 * 24 * H).toISOString()).limit(2000);
  const closed = new Map<string, string>();
  for (const m of (sentMsgs ?? []) as { contact_id: string; body: string | null; channel: string | null }[]) if (m.contact_id && isCloseLine(m.body ?? "")) closed.set(m.contact_id, m.channel ?? "");
  if (closed.size) {
    const { data: still } = await db.from("contacts").select("id,full_name,value_plan").in("id", [...closed.keys()]).eq("dream100", true).not("value_plan->>status", "in", "(no,skipped,booked)");
    for (const r of (still ?? []) as Row[]) {
      if (!DRY) await fetch(`${HUB}/api/people/${r.id}/talk`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "outcome", kind: "no", channel: closed.get(r.id) || null, said: r.value_plan?.reply?.snippet ?? null }) }).catch(() => null);
      add({ key: `closed-but-on-${r.id}`, who: "machine", person_id: r.id, title: `${r.full_name}: got the close line but was still on the board; taken off`, detail: "answerSent in lib/talk.ts takes them off when the close is sent; find the path that sent it without." });
    }
  }
}

// a job that says running but hasn't moved in 90 minutes: a worker restart orphaned it, or it hangs (13 Nov 2026: Gustav Marsh's answer
// was cut off by a restart; the answer worker takes such orders again after 6 minutes, the others may not)
{
  const { data: stuck } = await db.from("work_orders").select("id,title,contact_id,updated_at").eq("status", "running").eq("needs", "worker").lt("updated_at", new Date(now - 90 * 60_000).toISOString()).limit(50);
  // 17 Nov 2026: seven video jobs "running for 2 h without moving" were neither orphaned nor hung. YouTube had asked the Mac to prove it
  // is not a bot, and the video maker then waits an hour before it touches a video job again (youtubeBlocked in lib/worker/value-jobs.ts).
  // The pause was written twice in a row, so no video was made for two hours and nothing said why. One line names it now.
  const YT_BLOCK = "/Users/you/outreach-machine/_data/dream100/youtube_blocked_until";
  let ytUntil = NaN, ytWritten = NaN;
  try { ytUntil = Date.parse(fs.readFileSync(YT_BLOCK, "utf8").trim()); ytWritten = fs.statSync(YT_BLOCK).mtimeMs; } catch { /* never paused */ }
  const ytLately = Number.isFinite(ytWritten) && now - ytWritten < 3 * H;
  let waitingOnYoutube = 0;
  // 30 Nov 2026: a hub restart at 19:12 Bali cut off eleven new people's videos; they waited 5 h to be called stuck. A job last touched
  // before the worker process started cannot be running: it is failed at once, and the retry rule queues it again in the same pass.
  let workerStart = NaN;
  try {
    const { execFileSync } = await import("node:child_process");
    const line = execFileSync("/bin/ps", ["-axo", "lstart=,command="], { encoding: "utf8" }).split("\n").find((l) => /next start -p 3007/.test(l) && !/with-secrets/.test(l)) ?? execFileSync("/bin/ps", ["-axo", "lstart=,command="], { encoding: "utf8" }).split("\n").find((l) => /next start -p 3007/.test(l));
    if (line) workerStart = Date.parse(line.trim().split(/\s+/).slice(0, 5).join(" "));
  } catch { /* unknown: the 5 h rule stands */ }
  for (const o of (stuck ?? []) as { id: string; title: string; contact_id: string | null; updated_at: string }[]) {
    if (ytLately && /^(Prepare value for|Recut clip for|Cut more reels for) /.test(o.title)) { waitingOnYoutube++; continue; }
    // 29 Nov 2026: Rhys Tully's and Albin Rask's videos said running for 6 h after the hub stalled (12-16 Bali) and nothing moved them.
    // A video job still "running" after 5 h is failed here, so the retry rule above queues it again (two tries) instead of it waiting for a look.
    const hrs = (now - Date.parse(o.updated_at)) / H;
    const orphaned = Number.isFinite(workerStart) && Date.parse(o.updated_at) < workerStart - 60_000;
    if (!DRY && (hrs > 5 || orphaned) && /^(Prepare value for|Recut clip for) /.test(o.title)) {
      const { error } = await db.from("work_orders").update({ status: "failed", blocked_reason: `stuck: said running ${Math.round(hrs)} h without moving (failed by health so it is tried again)` }).eq("id", o.id).eq("status", "running");
      if (!error) { add({ key: `stuck-failed-${o.id}`, who: "machine", person_id: o.contact_id, title: `"${o.title}" sat ${Math.round(hrs)} h without moving: failed, so it is tried again`, detail: "Orphaned by a worker restart or a stalled hub." }); continue; }
    }
    add({ key: `stuck-${o.id}`, who: "machine", person_id: o.contact_id, title: `"${o.title}" has said running for ${Math.round(hrs)} h without moving`, detail: "Orphaned by a worker restart or hung. Look at its log, then set it back to running or fail it." });
  }
  if (waitingOnYoutube) {
    const until = Number.isFinite(ytUntil) && ytUntil > now ? ` until ${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ytUntil)} Bali` : "";
    add({ key: "youtube-blocked", who: "machine", title: `YouTube is refusing the Mac's downloads: ${waitingOnYoutube} video job${waitingOnYoutube === 1 ? "" : "s"} wait${waitingOnYoutube === 1 ? "s" : ""}${until}`, detail: "It asked the Mac to prove it is not a bot. The video maker tries again by itself an hour after each refusal, and no video is made in between. If this line is still here after three checks in a row, fewer videos a night is the cure: look at how many the English finder queues (30 a night)." });
  }
}

// a platform that shows its login page in the machine's browser, and sends that fail in a row (18 Nov 2026: the machine was moved into T3
// Code's browser at 12:20; Facebook was never logged in there and Instagram opened logged out in new tabs, so in 3.5 hours 2 messages went
// out and 20 attempts found no chat box, and nothing said so. Then T3 restarted without the browser switch and no lane had a browser).
{
  const hm = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(t);
  const NAME: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", email: "Gmail" };
  const loggedOut: Record<string, { n: number; first: number; last: number }> = {};
  const blank: Record<string, { n: number; first: number; last: number }> = {};
  const deadTab: Record<string, { n: number; first: number; last: number }> = {};
  const lastSent: Record<string, number> = {};
  let sent = 0, missed = 0, firstMiss = 0, pinAsked = 0;
  // what was tried before the machine changed browser belongs to the other browser, and says nothing about this one
  let switched = 0; try { switched = fs.statSync(path.join(APP, "browser")).mtimeMs; } catch { /* never switched: Orca */ }
  for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 1_500_000)) {
    let r: { at?: string; ch?: string; result?: string; where?: string; seen?: string };
    try { r = JSON.parse(l); } catch { continue; }
    const at = Date.parse(r.at ?? "");
    // 3 Dec 2026: Gmail's login page stopped every email from 14:44 UTC 2 Dec, the sender stopped trying, and after 3 quiet hours the
    // logged-out alert fell off his list while email stayed dead. A login page is now remembered for 48 h, until a send on that channel.
    if (at >= Math.max(now - 48 * H, switched) && r.ch && !(at >= now - 3 * H)) {
      if (r.result === "sent" && (r as { variant?: string }).variant !== "gmail_api") lastSent[r.ch] = Math.max(lastSent[r.ch] ?? 0, at);   // an API send is no login
      else if (r.result === "stopped: logged out in the machine's browser") { const o = (loggedOut[r.ch] ??= { n: 0, first: at, last: at }); o.n++; o.first = Math.min(o.first, at); o.last = Math.max(o.last, at); }
      continue;
    }
    if (!(at >= Math.max(now - 3 * H, switched)) || !r.ch) continue;
    if (r.result === "sent") { sent++; if ((r as { variant?: string }).variant !== "gmail_api") lastSent[r.ch] = at; }
    // an empty page on the FIRST try of a touch = the run's tab was dead before it started (Gmail's compose closes its window after Send and
    // Discard; 19 Nov 2026 every second email in a run missed). orca-send.mts ensureTab() replaces such a tab, so this should stay at zero
    if (at > Date.parse("2026-11-19T08:00:00Z") && r.result === "no box, trying a fresh tab" && !(r.where ?? "").trim() && !(r.seen ?? "").trim()) { const o = (deadTab[r.ch] ??= { n: 0, first: at, last: at }); o.n++; o.last = at; }
    if (r.result !== "no box") continue;
    missed++; if (!firstMiss) firstMiss = at;
    // the login page itself, or a public profile seen from outside ("Log in Sign up" where the chat should be)
    if (r.where === "messenger PIN dialog") pinAsked = at;
    if (browserFault(r.where, r.seen) === "login page" || r.where === "messenger PIN dialog") {
      const o = (loggedOut[r.ch] ??= { n: 0, first: at, last: at }); o.n++; o.last = at;
    } else if ((r as { fault?: string }).fault === "page did not load") {
      const o = (blank[r.ch] ??= { n: 0, first: at, last: at }); o.n++; o.last = at;
    }
  }
  for (const [ch, o] of Object.entries(deadTab)) if (o.n >= 2) add({ key: `dead-tab-${ch}`, who: "machine", title: `${NAME[ch] ?? ch}: ${o.n} touches started in a tab that was already closed (since ${hm(o.first)} Bali)`, detail: "The page before closed the run's tab (Gmail's compose does after Send and Discard). orca-send.mts ensureTab() should replace a dead tab before every touch; check it still runs first in sendOne." });
  // pages that never loaded in the machine's browser, even in a fresh tab: the browser's own fault, never the person's (19 Nov 2026: after a
  // tab was closed the run's engine session could not pin the next window; 3 Swedish emails in a row "page did not load", the lane stopped)
  for (const [ch, o] of Object.entries(blank)) if (o.n >= 2 && (lastSent[ch] ?? 0) < o.last) add({ key: `pages-not-loading-${ch}`, who: "machine", title: `${NAME[ch] ?? ch}: ${o.n} pages did not load in the machine's browser since ${hm(o.first)} Bali, nothing sent there since`, detail: "The tab stayed empty, even a fresh one. Run a test like the sender's (tab create, goto, eval location.href) through scripts/sender/browser.mts; look at the tab pinning in its 'tab create' and at machine-browser-app.log." });
  // a send that went through on the same platform after the last login page means it is logged in again
  for (const [ch, o] of Object.entries(loggedOut)) if ((lastSent[ch] ?? 0) < o.last) add({ key: `logged-out-${ch}`, who: "adam", title: `${NAME[ch] ?? ch} is logged out in the machine's browser: ${o.n} message${o.n === 1 ? "" : "s"} could not be sent since ${hm(o.first)} Bali`, detail: ch === "facebook" && pinAsked ? "Facebook asks the machine's browser for your Messenger PIN (the 6 digits for end-to-end chats). Give it to Claude once when it asks; it is kept in this Mac's Keychain and Facebook carries on." : ch === "email" ? "The machine's browser shows the Gmail login page. Emails still go out through the Gmail API meanwhile (3 Dec 2026), but the browser is needed to read Gmail threads by hand: log in there once." : `The machine's browser shows the ${NAME[ch] ?? ch} login page. Until someone logs in there, nothing is sent or read on ${NAME[ch] ?? ch}.` });
  // a miss counted against a person although the browser was in the way every time (18 Nov 2026: Facebook was logged out in T3's browser and
  // Reid Anders'tröm and Patrik Pike Lundgren each got two misses, one run from Facebook coming off their cards). The sender no longer
  // counts those (browserFault in thread-gate.mts); a count that is there anyway is said here
  {
    const CHN: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", email: "email" };
    let counted: Record<string, { n: number; last: string }> = {};
    try { counted = JSON.parse(fs.readFileSync(path.join(APP, "sender-nobox.json"), "utf8")); } catch { /* no misses on record */ }
    const seenAs = new Map<string, { name: string; all: number; browser: number }>();
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 1_500_000)) {
      let r: { at?: string; id?: string; name?: string; ch?: string; result?: string; where?: string; seen?: string };
      try { r = JSON.parse(l); } catch { continue; }
      if (r.result !== "no box" || !r.id || !r.ch || !(Date.parse(r.at ?? "") >= now - 48 * H)) continue;
      const o = seenAs.get(`${r.id}:${r.ch}`) ?? { name: r.name ?? "", all: 0, browser: 0 };
      o.all++; if (browserFault(r.where, r.seen)) o.browser++;
      seenAs.set(`${r.id}:${r.ch}`, o);
    }
    for (const [k, m] of Object.entries(counted)) {
      const o = seenAs.get(k);
      if (k.startsWith("__") || !m?.n || !(Date.parse(m.last) >= now - 48 * H) || !o || o.browser < o.all) continue;
      const [id, ch] = k.split(":");
      add({ key: `nobox-not-theirs-${k}`, who: "machine", person_id: id, title: `${o.name}: ${m.n} miss${m.n === 1 ? "" : "es"} on ${CHN[ch] ?? ch} counted against them, but the browser was in the way each time`, detail: `Each try ended on a login page or a page that did not load. Three misses take ${CHN[ch] ?? ch} off their card: remove "${k}" from sender-nobox.json and find why the sender counted it.` });
    }
  }
  // T3 is the machine's browser, T3 runs, and its port does not answer (18 Nov 2026: T3 restarted itself at 15:56 without it; the switch job
  // only touched a T3 under 90 s old, Orca was closed, and nothing was sent or read for hours). The switch job now restarts it when nobody uses
  // it; still without the port after 40 minutes = that restart is not happening
  try {
    const { execFileSync } = await import("node:child_process");
    const sw = fs.readFileSync(path.join(APP, "browser"), "utf8").trim();
    const proc = execFileSync("ps", ["-axo", "etime=,command="], { encoding: "utf8" }).split("\n").find((l) => /T3 Code \(Beta\)\.app\/Contents\/MacOS\/T3 Code \(Beta\)\s*$/.test(l));
    let port = false; try { port = /Electron/.test(execFileSync("/usr/bin/curl", ["-s", "-m", "3", "http://127.0.0.1:9352/json/version"], { encoding: "utf8" })); } catch { /* no answer */ }
    const et = (proc ?? "").trim().split(/\s+/)[0] ?? ""; const parts = et.split(/[-:]/).map(Number);
    const secs = parts.length === 2 ? parts[0] * 60 + parts[1] : parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts.length === 4 ? parts[0] * 86400 + parts[1] * 3600 + parts[2] * 60 + parts[3] : 0;
    if (sw === "t3" && proc && !port && secs > 40 * 60) add({ key: "t3-no-port", who: "machine", title: `T3 has run ${Math.round(secs / 60)} min without the machine's browser port: nothing is sent or read`, detail: "com.outreach.t3switch restarts it when no chat is working and the keyboard is still for 5 minutes (~/Library/Logs/outreach/t3-switch.log). Look at why that has not happened." });
  } catch { /* no switch file: Orca */ }
  // the machine's OWN browser (18 Nov 2026, com.outreach.machinebrowser, port 9353) does not answer while it is the machine's browser
  try {
    const { execFileSync } = await import("node:child_process");
    const sw = fs.readFileSync(path.join(APP, "browser"), "utf8").trim();
    let up = false; try { up = /Chrome/.test(execFileSync("/usr/bin/curl", ["-s", "-m", "3", "http://127.0.0.1:9353/json/version"], { encoding: "utf8" })); } catch { /* no answer */ }
    if (sw === "machine" && !up) add({ key: "machine-browser-down", who: "machine", title: "The machine's own browser does not answer: nothing is sent or read", detail: "launchd keeps com.outreach.machinebrowser alive; look at ~/Library/Logs/outreach/machine-browser-app.log and `launchctl print gui/$UID/com.outreach.machinebrowser`." });
    // 4 Dec 2026: 45 blank windows (about:blank#mk-<pid>-<ms>) were left by runs whose new tab was never pinned; with that many the browser's
    // /new answered after the 5 s the next run waits, so that run made one more and got "Chrome did not open a window" (the T54 reader failed
    // twice, the long-running operator held 12). A blank window over 30 min old is never in use: close it here, and say so when 5+ piled up.
    if (sw === "machine" && up) {
      const list = JSON.parse(execFileSync("/usr/bin/curl", ["-s", "-m", "5", "http://127.0.0.1:9353/json/list"], { encoding: "utf8" })) as { id: string; url: string }[];
      const old = list.filter((t) => { const m = /^about:blank#mk-\d+-(\d+)$/.exec(t.url ?? ""); return !!m && Date.now() - Number(m[1]) > 30 * 60_000; });
      for (const t of old) { try { execFileSync("/usr/bin/curl", ["-s", "-m", "5", `http://127.0.0.1:9353/json/close/${t.id}`], { encoding: "utf8" }); } catch { /* gone */ } }
      if (old.length >= 5) add({ key: "machine-browser-blank-windows", who: "machine", title: `${old.length} blank windows were left in the machine's browser (closed now)`, detail: "A run's new tab was not pinned and its window stayed. Look at newWindow/bind in scripts/sender/browser.mts: the window should be closed when the pin fails or /new times out." });
    }
  } catch { /* no switch file */ }
  // the leak sweep (scripts/sender/sweep.mts): something left undone for a person, found from the whole record, and still open after 12 hours
  try {
    const sweep = JSON.parse(fs.readFileSync(path.join(APP, "sweep.json"), "utf8")) as Record<string, { name: string; at: string; findings: { kind: string; owner: string; what: string; action: string }[] }>;
    for (const [id, e] of Object.entries(sweep)) {
      const f = e.findings?.[0];
      // "Record X's Loom" is already its own card on Today (the Loom move): a second line for the same thing is noise he has to read past
      if (f && f.owner === "adam" && /\brecord\b[^.]{0,40}\bloom\b/i.test(f.action ?? "")) continue;
      if (f && now - Date.parse(e.at) > 12 * H) add({ key: `leak-${id}`, who: f.owner === "adam" ? "adam" : "machine", title: `${e.name}: ${f.what}`.slice(0, 220), detail: `Next: ${f.action}`, person_id: id });
    }
  } catch { /* no sweep yet */ }
  // a chat message marked sent that the sender could not confirm, and that the audit has not seen in the chat since (18 Nov 2026: Robin
  // Pryce's booking nudge and Niklas Alihodzic's follow-up, typed in T3's browser; the after-Send read counts words still sitting in the
  // box, so the card said sent with nothing to show the message left). By name until the audit sees it, for a week
  {
    const CHN: Record<string, string> = { facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn" };
    let audited: Record<string, string> = {};
    try { audited = (JSON.parse(fs.readFileSync(path.join(APP, "audit-state.json"), "utf8")) as { audited?: Record<string, string> }).audited ?? {}; } catch { /* no audit yet */ }
    const open = new Map<string, number>();
    const unconfirmed: { r: { at?: string; id?: string; name?: string; ch?: string; result?: string }; at: number; verdict: string }[] = [];
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 3_000_000)) {
      let r: { at?: string; id?: string; name?: string; ch?: string; result?: string };
      try { r = JSON.parse(l); } catch { continue; }
      const at = Date.parse(r.at ?? "");
      if (!r.id || !r.ch || !CHN[r.ch] || !(at >= now - 7 * 24 * H)) continue;
      if (r.result === "send not confirmed, marked sent anyway") { open.set(`${r.id}:${r.ch}`, at); continue; }
      const since = open.get(`${r.id}:${r.ch}`);
      if (r.result !== "sent" || since === undefined || at - since > 60_000) continue;
      open.delete(`${r.id}:${r.ch}`);
      const verdict = audited[`${r.at}|${r.id}|${r.ch}`] ?? "";
      if (verdict === "ok" || verdict === "handled") continue;
      unconfirmed.push({ r, at, verdict });
    }
    // they opened the page or pressed from that platform's link after the send: the message arrived, whatever the chat read said (3 Dec 2026:
    // Kent Rowe, Jonas Ljung and Isak Rudd pressed yes from the LinkedIn link while the audit still said "not confirmed")
    const VIA: Record<string, string> = { facebook: "fb", instagram: "ig", linkedin: "li" };
    const ids = [...new Set(unconfirmed.map((u) => u.r.id!))];
    const arrived = new Set<string>();
    if (ids.length) {
      const { data: seen } = await db.from("contacts").select("id,opens:value_plan->page_opens,pressed:value_plan->pressed").in("id", ids);
      for (const c of (seen ?? []) as { id: string; opens: Record<string, string> | null; pressed: { at?: string; via?: string } | null }[])
        for (const u of unconfirmed.filter((x) => x.r.id === c.id)) {
          const v = VIA[u.r.ch!];
          const t = [c.opens?.[v], c.pressed?.via === v ? c.pressed.at : null].map((x) => Date.parse(x ?? "")).filter((x) => x >= u.at - 60_000);
          if (t.length) arrived.add(`${u.r.at}|${u.r.id}|${u.r.ch}`);
        }
    }
    for (const { r, at, verdict } of unconfirmed) {
      if (arrived.has(`${r.at}|${r.id}|${r.ch}`)) continue;
      add({ key: `unconfirmed-${r.id}-${r.ch}-${(r.at ?? "").slice(0, 10)}`, who: "machine", person_id: r.id, title: `${r.name}: the ${CHN[r.ch]} message marked sent ${hm(at)} Bali on ${baliDay(new Date(at)).slice(5)} is not confirmed`, detail: `The sender pressed Send and could not see the message leave; the audit has ${verdict === "unseen" ? "looked and not seen it in the chat" : "not been able to look yet"}. Open the chat: if the words are not there, the card is wrong and the touch has to be made due again. When it is settled, set "${r.at}|${r.id}|${r.ch}" to "handled" in audit-state.json.` });
    }
  }
  // one platform dead for a day while the others carry the totals (21–22 Nov 2026: Facebook's new end-to-end notice hid the chat box, 11
  // first messages in a row missed and two lanes stopped, and "sends-failing" stayed quiet because email and Instagram were sending)
  {
    const per: Record<string, { sent: number; stopped: number; blocked: number }> = {};
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 1_500_000)) {
      let r: { at?: string; ch?: string; result?: string };
      try { r = JSON.parse(l); } catch { continue; }
      if (!r.ch || !(Date.parse(r.at ?? "") >= Math.max(now - 12 * H, switched))) continue;
      const o = (per[r.ch] ??= { sent: 0, stopped: 0, blocked: 0 });
      if (r.result === "sent") o.sent++;
      else if (r.result === "stopped: no box three times in a row") o.stopped++;
      else if (/^blocked: no chat box/.test(r.result ?? "")) o.blocked++;
    }
    // the page itself is wrong, not the person (23 Nov 2026: Messenger's new-message page after the end-to-end Continue stopped Tony
    // Ahl and Reid Björk while the lane sent to others, so channel-failing stayed quiet)
    const offPage = new Map<string, string>();
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 1_500_000)) {
      let r: { at?: string; name?: string; result?: string };
      try { r = JSON.parse(l); } catch { continue; }
      if (Date.parse(r.at ?? "") >= now - 12 * H && /^blocked: Facebook outside a conversation page/.test(r.result ?? "")) offPage.set(r.name ?? "?", r.result!.slice(45, 130));
    }
    // the conversation check could not run (24 Nov 2026: Claude's 5-hour limit 22:03–22:58 Bali, six follow-ups went unread); orca-send now
    // holds what goes to people who wrote, but the cold steps still go unread and held answers wait: say so while it lasts
    const noCheck = new Set<string>();
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 1_500_000)) {
      let r: { at?: string; name?: string; result?: string };
      try { r = JSON.parse(l); } catch { continue; }
      if (Date.parse(r.at ?? "") >= now - 6 * H && /conversation check (failed|gave no answer|unavailable)/.test(r.result ?? "")) noCheck.add(r.name ?? "?");
    }
    // the same other-named chat opens for a person twice in 48 h (24 Nov 2026: Neil Moss's Facebook link is his own Page "Keys to
    // the Shop Podcast"; the gate blocked it 3 times because the card had no value_plan.chat_names.facebook)
    const otherChat = new Map<string, { name: string; ch: string; chat: string; n: number }>();
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 3_000_000)) {
      let r: { at?: string; id?: string; name?: string; ch?: string; result?: string };
      try { r = JSON.parse(l); } catch { continue; }
      if (r.result === "sent" && r.id && r.ch) { for (const k of [...otherChat.keys()]) if (k.startsWith(`${r.id}:${r.ch}:`)) otherChat.delete(k); continue; }
      const m = /^blocked: the open conversation is "(.+?)", not /.exec(r.result ?? "");
      if (!m || !r.id || !r.ch || /^Facebook user$/.test(m[1]) || !(Date.parse(r.at ?? "") >= now - 48 * H)) continue;
      const k = `${r.id}:${r.ch}:${m[1]}`;
      const o = otherChat.get(k) ?? { name: r.name ?? "?", ch: r.ch, chat: m[1].trim(), n: 0 };
      o.n++; otherChat.set(k, o);
    }
    for (const [k, o] of otherChat) if (o.n >= 2) add({ key: `other-chat-${k.split(":").slice(0, 2).join(":")}`, who: "machine", person_id: k.split(":")[0], title: `${o.name}: ${o.ch} opens "${o.chat}" (${o.n} times in 48 h)`, detail: `If "${o.chat}" is their own page or brand (read the card's pointers), set value_plan.chat_names.${o.ch} to that name and clear their sender-nobox entry; if it is someone else, take the link off the card.` });
    // a lane stopped on "no box three times in a row" by people who had already missed in an earlier run: the stop is meant for the
    // platform, not for known boxless people at the head of the queue (24 Nov 2026: Facebook stopped at 09:08 and 10:18 Bali that way)
    const missedBefore = new Set<string>(); const lastMiss = new Map<string, string[]>(); const knownStops: string[] = [];
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 3_000_000)) {
      let r: { at?: string; id?: string; name?: string; ch?: string; result?: string };
      try { r = JSON.parse(l); } catch { continue; }
      if (!r.ch) continue;
      const run = lastMiss.get(r.ch) ?? [];
      if (r.id && /^blocked: no chat box/.test(r.result ?? "")) { run.push(`${r.id}|${r.name}|${missedBefore.has(`${r.id}:${r.ch}`) ? 1 : 0}`); missedBefore.add(`${r.id}:${r.ch}`); lastMiss.set(r.ch, run.slice(-3)); continue; }
      if (r.result === "stopped: no box three times in a row") {
        if (Date.parse(r.at ?? "") >= now - 24 * H && run.length === 3 && run.every((x) => x.endsWith("|1"))) knownStops.push(`${r.ch} ${hm(Date.parse(r.at ?? ""))}`);
        lastMiss.set(r.ch, []); continue;
      }
      if (r.id && /^sent/.test(r.result ?? "")) lastMiss.set(r.ch, []);
    }
    // every lane idles while sender.STOP exists; one older than an hour is said (24 Nov 2026: the audit wrote it at 19:42 Bali on a chat
    // the sender had already been taught to accept, Neil Moss's own Page, and nothing went for 2 h)
    try {
      const st = fs.statSync(path.join(APP, "sender.STOP"));
      if (now - st.mtimeMs > H) add({ key: "sender-stopped", who: "machine", title: `Every lane has been stopped since ${hm(st.mtimeMs)} Bali (sender.STOP)`, detail: `${fs.readFileSync(path.join(APP, "sender.STOP"), "utf8").trim().slice(0, 300)} — open that chat (thread in sender.jsonl) and read who it belongs to. Their own page/brand: set value_plan.chat_names, mark the audit-state key "ok" and remove the file. Someone else's: the link off the card first, then remove it.` });
    } catch { /* no stop file */ }
    // The alert gate (scripts/sender/alert.mts, 25 Nov 2026) stops a push that was already said, or a routine one past the day's budget, and
    // writes it down. A stopped push never reached Adam, which is the point; but it means a caller tried to say the same thing twice, and
    // that caller is the bug (24-25 Nov: seven "Record X's Loom" every morning, because the operator forgot its list at midnight).
    try {
      const rows = fs.readFileSync(path.join(APP, "alerts.jsonl"), "utf8").trim().split("\n").slice(-400).map((l) => { try { return JSON.parse(l) as { at: string; result: string; title: string; from: string }; } catch { return null; } })
        .filter((r): r is { at: string; result: string; title: string; from: string } => !!r && now - Date.parse(r.at) < 24 * H);
      const stopped = rows.filter((r) => r.result !== "sent");
      const reached = rows.filter((r) => r.result === "sent");
      if (stopped.length) add({ key: "alerts-stopped", who: "machine", title: `${stopped.length} phone alert${stopped.length === 1 ? "" : "s"} stopped at the gate in 24 h (${[...new Set(stopped.map((r) => `${r.result}: ${r.title.slice(0, 40)}`))].slice(0, 4).join("; ")})`, detail: `He did not get them. Find the caller (${[...new Set(stopped.map((r) => r.from))].join(", ")}) that tried to say the same thing twice or went past the budget, and fix it there. alerts.jsonl has every push.`, person_id: null });
      if (reached.length > 12) add({ key: "alerts-loud", who: "machine", title: `His phone got ${reached.length} alerts in 24 h`, detail: `More than 12 a day and he stops reading them (24 Nov 2026). Read alerts.jsonl: which of them were a person's own action that only he can answer? The rest belong on Today and in the 20:00 report.`, person_id: null });
    } catch { /* no alerts yet */ }
    if (knownStops.length) add({ key: "stopped-by-known-misses", who: "machine", title: `A lane stopped on people already known to have no chat box (${knownStops.join(", ")} Bali)`, detail: `orca-send.mts should not count a miss toward "three in a row" when sender-nobox.json already has that person:platform (knownMiss). Check that the rule is still there.` });
    if (noCheck.size >= 2) add({ key: "check-down", who: "machine", title: `The conversation check did not run for ${noCheck.size} messages in 6 h (${[...noCheck].slice(0, 5).join(", ")})`, detail: `Read the reason in sender.jsonl ("conversation check failed" / "held: conversation check unavailable"): a usage limit or sign-in. Messages to people who wrote wait for it; the cold follow-ups went without it.` });
    if (offPage.size >= 2) add({ key: "fb-off-page", who: "machine", title: `Facebook: ${offPage.size} first messages stopped on a page that is not a chat (${[...offPage.keys()].join(", ")})`, detail: `The sender landed on ${[...offPage.values()][0]} and the gate (thread-gate.mts checkBefore) does not know that page. Read the "head" of those lines in sender.jsonl and teach the gate the new page only when the recipient on it is the person.` });
    for (const [ch, o] of Object.entries(per)) if (o.sent === 0 && o.stopped >= 2) add({ key: `channel-failing-${ch}`, who: "machine", title: `${ch}: nothing sent in 12 h, the lane stopped ${o.stopped} times on "no chat box" (${o.blocked} people)`, detail: `Open one of the blocked links in the machine browser (scripts/scratch fbprobe-style: goto + innerText) and read what covers the chat box. People closed "after three runs" in this window lost the platform to the browser, not to themselves: reopen it on their cards.` });
  }
  // 3 Dec 2026: 8 email follow-ups in one run failed "no reply button" (Gmail logged out, thread links never reached the login check) and
  // neither sends-failing nor logged-out-email named it. Three or more in 3 h with no email sent after them is said.
  {
    let noReply = 0, after = 0;
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 600_000)) {
      let r: { at?: string; ch?: string; result?: string; id?: string }; try { r = JSON.parse(l); } catch { continue; }
      if (r.ch !== "email" || now - Date.parse(r.at ?? "") > 3 * H) continue;
      if (r.result === "no reply button") { noReply++; after = 0; } else if (r.id && /^sent/.test(r.result ?? "")) after++;
    }
    if (noReply >= 3 && after === 0) add({ key: "email-no-reply-button", who: "machine", title: `Email: ${noReply} follow-ups found no Reply button in 3 h and none went after them`, detail: "orca-send.mts sends a reply with no Reply button through the Gmail API (3 Dec 2026). If this shows, that fallback did not run: read the last email lines of sender.jsonl." });
  }
  if (missed >= 6 && sent * 3 <= missed) add({ key: "sends-failing", who: "machine", title: `Messages are failing: ${missed} found no chat box and ${sent} went out since ${hm(firstMiss)} Bali`, detail: "More than three of four attempts in the last three hours ended without a message sent. Read the last lines of sender.jsonl: where the browser was and what it saw." });
}

// 3 Dec 2026: the 20:00 Bali English finder (T48, the scaled lane) lost two calls in a row to "claude -p timed out" and found nobody,
// with nothing said. Two or more finder timeouts in 12 h across the finder logs are said.
{
  let timeouts = 0; const where = new Set<string>();
  for (const f of ["sourcer.en.launchd.log", "sourcer.launchd.log", "supply-sv-runs.log"]) {
    for (const l of tailLines(path.join(LOGS, f), 200_000)) {
      const m = l.match(/^\[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\] call failed: claude -p timed out/);
      if (m && now - Date.parse(m[1] + "Z") < 12 * H) { timeouts++; where.add(f); }
    }
  }
  if (timeouts >= 2) add({ key: "finder-timeouts", who: "machine", title: `The finder lost ${timeouts} research calls to timeouts in 12 h (${[...where].join(", ")})`, detail: "Each hung call costs 35 min (source.mts CALL_TIMEOUT_MS) and finds nobody. First see mac-slept (3 Dec: both were the Mac asleep with the lid closed); else a stuck WebFetch or the Claude usage limit (claude-usage.jsonl)." });
}
// 3 Dec 2026: the lid was closed on battery 20:16-22:52 Bali; the Mac slept, so the finder, sender and loop all stopped and two finder
// calls "timed out". Sleep with the lid closed in the last 12 h, one hour or more in all, is said to Adam: only he can plug it in.
try {
  const { spawnSync } = await import("node:child_process");
  const out = spawnSync("sh", ["-c", "pmset -g log | grep -E 'Clamshell Sleep|FullWake|Wake from Normal' | tail -400"], { encoding: "utf8" }).stdout ?? ""   // the whole log is 85 MB;
  let asleep = 0, since: number | null = null, first = "";
  for (const l of out.split("\n")) {
    const m = l.match(/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) ([+-]\d{4})/); if (!m) continue;
    const t = Date.parse(m[1].replace(" ", "T") + m[2].slice(0, 3) + ":" + m[2].slice(3));
    if (now - t > 12 * H) continue;
    if (/Clamshell Sleep/.test(l) && since === null) { since = t; first ||= m[1].slice(11, 16); }
    else if (/DarkWake to FullWake|Wake from Normal Sleep/.test(l) && since !== null) { asleep += t - since; since = null; }
  }
  if (since !== null) asleep += now - since;
  if (asleep >= H) add({ key: "mac-slept", who: "adam", title: `The Mac slept ${(asleep / H).toFixed(1)} h with the lid closed (from ${first}): nothing was found or sent meanwhile`, detail: "Lid closed on battery puts the Mac to sleep whatever caffeinate says. Keep it on the charger when the lid is closed (clamshell with power + a display), or leave the lid open." });
} catch { /* no pmset */ }

// 3 Dec 2026: the Mac had 3.6 GB free, and under 6 GB the worker starts no clip (person-jobs.ts MIN_FREE_GB), so every new person's
// "Prepare value" sat "running" for hours with nothing saying why (T48's 5, Linus Thorn). The clip offload to the drive had stopped on
// 25 Nov ("ADAM BJOORN" not mounted). Low disk is said, with what to do.
try {
  const d = fs.statfsSync("/System/Volumes/Data"); const gb = (d.bavail * d.bsize) / 1e9;
  if (gb < 6) add({ key: "disk-low", who: "machine", title: `The Mac has ${gb.toFixed(1)} GB free: no new clip starts under 6 GB, so new people get no gift`, detail: "Clips offload to the drive only while 'ADAM BJOORN' is mounted (com.outreach.clipoffload). Free space: old clip projects in _data/dream100, caches. Until then the carousel gift is the only one that can be made." });
} catch { /* no statfs */ }

// the Mac's Claude sign-in has an end date and cannot renew itself (17 Nov 2026: it passed its date at 22:22 Bali, kept answering for a few
// hours, then every video job and the Swedish finder failed all night with "this login reached its time limit"). Said three days ahead.
{
  try {
    const { execFileSync } = await import("node:child_process");
    const st = JSON.parse(execFileSync("/Users/you/.local/bin/claude", ["auth", "status"], { encoding: "utf8", timeout: 30_000 })) as { loginExpiresAt?: string };
    const ends = Date.parse(st.loginExpiresAt ?? "");
    if (Number.isFinite(ends) && ends - now < 72 * H) {
      const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ends);
      add({ key: "claude-signin", who: "adam", title: ends < now ? `The Mac's Claude sign-in ended ${when} Bali: videos, the finder and the answers stop` : `The Mac's Claude sign-in ends ${when} Bali`, detail: "After that date no video is made, nobody new is found and no reply is answered. Type `claude auth login` in Terminal and approve it in the browser: one minute." });
    }
  } catch { /* unknown: the failed jobs say it */ }
}

// messages the conversation check held (lib/conversation-check.ts, 18 Nov 2026): each one names what was said before. The loop reads them and
// decides the next message; they are counted here so a held follow-up never sits unseen.
{
  try {
    const held = JSON.parse(fs.readFileSync(path.join(APP, "conversation-held.json"), "utf8")) as Record<string, { name: string; at: string; problems?: string[] }>;
    const fresh = Object.values(held).filter((h) => Date.parse(h.at) > now - 7 * 24 * H);
    if (fresh.length) add({ key: "conversation-held", who: "machine", title: `${fresh.length} message${fresh.length === 1 ? "" : "s"} held by the conversation check: ${fresh.slice(0, 4).map((h) => h.name).join(", ")}`, detail: fresh.slice(0, 3).map((h) => `${h.name}: ${h.problems?.[0] ?? ""}`).join(" · ").slice(0, 400) });
  } catch { /* nothing held */ }
  // the check holding MORE follow-ups than it lets through is the check being wrong, not 30 wrong messages (21 Nov 2026: its personal rules,
  // applied to the sequence, held 55, 9 and 28 follow-ups on three days while 3, 6 and 0 went out; it showed here only as "N messages held")
  try {
    let sent = 0, held = 0;
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 1_500_000)) {
      let r: { at?: string; step?: number | null; result?: string } = {};
      try { r = JSON.parse(l); } catch { continue; }
      if (!r.at || !(Date.parse(r.at) > now - 24 * H)) continue;
      if (String(r.result ?? "").startsWith("held by the conversation check")) held++;
      else if (r.result === "sent" && typeof r.step === "number" && r.step >= 1 && r.step < 100) sent++;
    }
    if (held >= 10 && held > sent) add({ key: "check-holds-most", who: "machine", title: `The conversation check held ${held} messages in 24 h and ${sent} follow-ups went out`, detail: "A check that stops more than it passes is judging the sequence itself. Read lib/conversation-check.ts (SEQUENCE_RULES) and the reasons in conversation-held.json, fix the rule, release the held steps." });
  } catch { /* no log */ }
  // the same person, platform and step held twice inside 3 days: the sender is reading a held message again every lane instead of waiting
  // (19 Nov 2026: ten held follow-ups were re-checked each run and used up the attempt cap before Facebook first messages got their turn)
  try {
    const seen = new Map<string, number[]>();
    for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 1_500_000)) {
      let r: { at?: string; id?: string; ch?: string; result?: string } = {};
      try { r = JSON.parse(l); } catch { continue; }
      if (!r.id || !r.at || !String(r.result ?? "").startsWith("held by the conversation check")) continue;
      const t = Date.parse(r.at); if (!(t > now - 3 * 24 * H)) continue;
      const k = `${r.id}:${r.ch}`; seen.set(k, [...(seen.get(k) ?? []), t]);
    }
    const again = [...seen.entries()].filter(([, ts]) => ts.length >= 2 && Math.max(...ts) - Math.min(...ts) > 30 * 60_000).length;
    if (again) add({ key: "held-rechecked", who: "machine", title: `${again} held message${again === 1 ? " was" : "s were"} checked again within 3 days`, detail: "orca-send.mts should skip a touch held in the last 72 h (conversation-held.json); check that the key id:ch:step still matches." });
  } catch { /* no log */ }
  // an answer from the person they handed him to, standing on the card as the person's own (23 Nov 2026: Daniel Nash wrote "skickar vidare till
  // Viktor Hedlund", Viktor said yes the next morning, and the Looms card showed her words under Daniel's name. Adam read it as a yes the machine made up).
  // lib/value-mail writtenBy names the writer when the mail comes in; this names the ones that got past it and says so
  try {
    const { updateValuePlan } = await import("/Users/you/outreach-machine/lib/people.ts");
    const { data, error } = await db.from("contacts").select("id,full_name,first_name,reply:value_plan->reply,to:value_plan->followups_to").eq("dream100", true)
      .not("value_plan->>followups_to", "is", null).not("value_plan->>reply", "is", null).limit(300);
    if (error) throw new Error(error.message);
    const plain = (x: string) => x.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const has = (text: string, name: string) => !!name && new RegExp(`(^|[^a-z])${plain(name).replace(/[^a-z0-9 ]/g, "")}([^a-z]|$)`).test(plain(text));
    const named: string[] = [];
    for (const c of (data ?? []) as { id: string; full_name: string | null; first_name: string | null; reply: { channel?: string; at?: string; snippet?: string; from?: string | null } | null; to: { name?: string | null; who?: string | null } | null }[]) {
      const first = (c.first_name ?? c.full_name ?? "").trim().split(/\s+/)[0] ?? "", theirs = (c.to?.name ?? "").trim().split(/\s+/)[0] ?? "";
      if (!c.reply?.snippet || c.reply.from || !theirs || !has(c.reply.snippet, theirs) || has(c.reply.snippet, first)) continue;
      const from = (c.to?.who ?? "").replace(/\s*\(.*$/, "").trim() || (c.to?.name ?? "").trim();
      if (!DRY) await updateValuePlan(c.id, { reply: { ...c.reply, from } } as Record<string, unknown>);
      named.push(`${from} on ${c.full_name ?? "a card"}`);
    }
    if (named.length) add({ key: "handoff-reply-unnamed", who: "machine", title: `${named.length} answer${named.length === 1 ? "" : "s"} from the person they handed over to stood under the wrong name`, detail: `Named on the card now: ${named.join("; ")}. If it comes back, read lib/value-mail.ts writtenBy: it names the writer when the mail comes in.` });
  } catch (e) { add({ key: "handoff-reply-check", who: "machine", title: "The handoff-answer check could not run", detail: String((e as Error).message).slice(0, 200) }); }
  // a reply that names an address to write to, never acted on (24 Nov 2026: Company 029C wrote 16 Nov "skicka detta direkt till
  // person-72d99@example.com"; the machine kept mailing the old address for 8 days, FU4 on 23 Nov, until the sweep caught it).
  // [[feedback_redirect_reply_write_to_them]]: the same hour, to that address, then value_plan.followups_to + contacts.emails
  try {
    const { data, error } = await db.from("contacts").select("id,full_name,emails,reply:value_plan->reply,to:value_plan->followups_to").eq("dream100", true)
      .not("value_plan->>reply", "is", null).limit(1000);
    if (error) throw new Error(error.message);
    const open: string[] = [];
    for (const c of (data ?? []) as { full_name: string | null; emails: string[] | null; reply: { snippet?: string; at?: string } | null; to: unknown }[]) {
      if (c.to || !c.reply?.snippet || /unsubscribe|avregistrera|avsluta|nej tack|no thanks|not interested/i.test(c.reply.snippet)) continue;
      // only an ask to write there, not a signature: Arvid Vik's "Unsubscribe" carried his own address
      if (!/skicka|mejla|maila|kontakta|h[öo]r av dig|send|e-?mail (me|us)|reach|contact|write to|instead|ist[äa]llet|direkt/i.test(c.reply.snippet)) continue;
      const known = new Set((c.emails ?? []).map((e) => e.toLowerCase()));
      const named = (c.reply.snippet.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []).map((e) => e.toLowerCase()).filter((e) => !known.has(e) && !/bjoorn/.test(e));
      if (named.length) open.push(`${c.full_name ?? "a card"} → ${named[0]} (${(c.reply.at ?? "").slice(0, 10)})`);
    }
    if (open.length) add({ key: "redirect-unanswered", who: "machine", title: `${open.length} repl${open.length === 1 ? "y names" : "ies name"} an address nobody has written to`, detail: `${open.join("; ")}. Send the first-message words there now, then set value_plan.followups_to and add the address to the card's emails.` });
  } catch (e) { add({ key: "redirect-check", who: "machine", title: "The redirect check could not run", detail: String((e as Error).message).slice(0, 200) }); }
  // 23 Nov 2026, Adam: "It doesn't feel like you're sending follow ups properly, or answers to replies". Three things were wrong and none had a check:
  // (1) a mailbox that sends for the machine and is not read: the follow-ups left from you@yourbrand.example and nothing read it for 19 days
  //     (Patrik Pike Lundgren's question, Arvid Vik's "Unsubscribe", Jonas Hedlund' no). lib/value-mail syncOtherMailboxes reads it every 5 minutes
  try {
    const { getStep } = await import("/Users/you/outreach-machine/lib/playbook.ts");
    const send = (await getStep("send")) as { numbers?: { mailboxes?: string[] } };
    const named = (send.numbers?.mailboxes ?? []).map((m) => m.toLowerCase());
    const { data: used } = await db.from("messages").select("mailbox_id").eq("direction", "outbound").not("mailbox_id", "is", null).gte("created_at", new Date(now - 30 * 24 * H).toISOString()).limit(1000);
    const usedIds = [...new Set(((used ?? []) as { mailbox_id: string }[]).map((m) => m.mailbox_id))];
    const { data: boxes, error } = await db.from("email_mailboxes").select("id,email,last_synced_at");
    if (error) throw new Error(error.message);
    const unread = ((boxes ?? []) as { id: string; email: string; last_synced_at: string | null }[])
      .filter((b) => (named.includes(b.email.toLowerCase()) || usedIds.includes(b.id)) && !(b.last_synced_at && Date.parse(b.last_synced_at) > now - 2 * H));
    if (unread.length) add({ key: "mailbox-unread", who: "machine", title: `${unread.map((b) => b.email).join(", ")}: a mailbox the machine sent from has not been read for ${unread.map((b) => (b.last_synced_at ? `${Math.round((now - Date.parse(b.last_synced_at)) / H)} h` : "ever")).join(", ")}`, detail: "Answers to what left from there are sitting unread. lib/value-mail.ts syncOtherMailboxes runs on the five-minute job (app/api/cron/value); run scripts/sender/.scratch/other-dry.mts to see what it finds, and check the password is in the Mac's env." });
  } catch (e) { add({ key: "mailbox-unread-check", who: "machine", title: "The unread-mailbox check could not run", detail: String((e as Error).message).slice(0, 200) }); }
  // (2) an email follow-up outside the thread: "Since we send the follow-ups in the same thread" (Adam, 12 Nov 2026). 228 follow-ups left from the
  //     other mailbox as loose new emails between 9 and 23 Nov. Any mail from one of those mailboxes that is not a reply in its own thread is one
  try {
    const { data, error } = await db.from("messages").select("id,contact_id,created_at").eq("channel", "email").eq("direction", "outbound").eq("status", "sent").not("mailbox_id", "is", null).is("in_reply_to", null).gte("created_at", new Date(now - 24 * H).toISOString()).limit(200);
    if (error) throw new Error(error.message);
    // the day it was fixed: mail before 23 Nov 16:00 UTC is the old behaviour
    const loose = ((data ?? []) as { created_at: string }[]).filter((m) => Date.parse(m.created_at) > Date.parse("2026-11-23T16:00:00Z"));
    if (loose.length) add({ key: "followup-outside-thread", who: "machine", title: `${loose.length} email follow-up${loose.length === 1 ? "" : "s"} left outside the thread of the first email in 24 h`, detail: "lib/value-send.ts may only send in a thread its own mailbox started (thread_message_id); everyone else's follow-ups are replies in his Gmail thread, sent by orca-send.mts (app/api/send: auto must be false for them)." });
  } catch (e) { add({ key: "followup-thread-check", who: "machine", title: "The follow-up thread check could not run", detail: String((e as Error).message).slice(0, 200) }); }
  // (2b) an address they wrote in a chat that never reached the card (B0, 30 Nov 2026: Folke Ward's "@site-e775.example" on Facebook). The operator
  // saves it as it reads the reply (saveNamedContacts); this names any that slipped, e.g. a reply recorded by hand on the card
  try {
    const { namedContacts } = await import("/Users/you/outreach-machine/lib/email-reply.ts");
    const { data, error } = await db.from("messages").select("contact_id,channel,body,contacts(full_name,email,emails,instagram_handle)").eq("direction", "inbound").neq("channel", "email")
      .gte("created_at", new Date(now - 14 * 24 * H).toISOString()).or("body.ilike.%@%").limit(500);
    if (error) throw new Error(error.message);
    const miss: string[] = [];
    for (const m of (data ?? []) as any[]) {
      const c = m.contacts; if (!c) continue;
      const { emails, handles } = namedContacts(String(m.body ?? ""));
      const known = new Set([c.email, ...(c.emails ?? [])].filter(Boolean).map((a: string) => a.toLowerCase()));
      const lost = [...emails.filter((e) => !known.has(e)), ...(m.channel !== "instagram_dm" && !c.instagram_handle ? handles.map((h) => `@${h}`) : [])];
      if (lost.length) miss.push(`${c.full_name} (${lost.join(", ")})`);
    }
    if (miss.length) add({ key: "named-address-off-card", who: "machine", title: `${miss.length} address${miss.length === 1 ? "" : "es"} they wrote in a chat ${miss.length === 1 ? "is" : "are"} not on the card`, detail: `${[...new Set(miss)].slice(0, 8).join("; ")}. Put it on the card (email first, or the Instagram handle) so the next message goes where they asked; the operator's saveNamedContacts should have.` });
  } catch (e) { add({ key: "named-address-check-failed", who: "machine", title: "The check for addresses written in chats failed", detail: (e as Error).message.slice(0, 200) }); }
  // (3) his own message saved as their reply: Messenger's "You sent an attachment." went on seven cards on 23 Nov and paused their follow-ups
  try {
    const OWN = /^(You sent (an attachment|a photo|a video|a link|a gif|a sticker|a voice message|\d+ photos)|You unsent a message|Du skickade (en bilaga|ett foto|en video|en länk|en gif|ett klistermärke|ett röstmeddelande)|Du ångrade ett meddelande)\.?$/i;
    const { updateValuePlan } = await import("/Users/you/outreach-machine/lib/people.ts");
    const { data, error } = await db.from("messages").select("id,contact_id,body,created_at").eq("direction", "inbound").gte("created_at", new Date(now - 7 * 24 * H).toISOString()).or("body.ilike.You sent%,body.ilike.Du skickade%,body.ilike.You unsent%,body.ilike.Du ångrade%").limit(200);
    if (error) throw new Error(error.message);
    const own = ((data ?? []) as { id: string; contact_id: string; body: string | null }[]).filter((m) => OWN.test(String(m.body ?? "").trim()));
    for (const m of own) {
      if (DRY) continue;
      const { data: c } = await db.from("contacts").select("reply:value_plan->reply").eq("id", m.contact_id).maybeSingle();
      const reply = (c as { reply?: { snippet?: string } | null } | null)?.reply;
      await db.from("messages").delete().eq("id", m.id);
      if (reply && OWN.test(String(reply.snippet ?? "").trim())) await updateValuePlan(m.contact_id, { reply: null } as Record<string, unknown>);
    }
    if (own.length) add({ key: "own-words-as-reply", who: "machine", title: `${own.length} of his own messages had been saved as their reply`, detail: "Taken off the cards, so their follow-ups go on. A chat list words his own last message without \"You:\" when it carried a file (operator.mts OWN_PREVIEW): add the wording the reader missed." });
    // Messenger's own tip under a chat, "Follow <their name> on Facebook?", saved as their reply (20 Nov 2026 Rhys Ward; 24 Nov Niklas Ahl,
    // where the page's category stood in front: "Sales Coaching Follow Niklas Ahl Sales Coaching on Facebook?", past the reader's rule)
    const TIP = /(?:^|\s)(?:Follow|Följ) (.{1,80}?) (?:on|på) Facebook\??(?:\s|$)/i;
    const words = (x: string) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 2);
    const { data: tipRows, error: tipErr } = await db.from("messages").select("id,contact_id,body").eq("direction", "inbound").eq("channel", "facebook_dm").gte("created_at", new Date(now - 7 * 24 * H).toISOString()).or("body.ilike.%on Facebook%,body.ilike.%på Facebook%").limit(200);
    if (tipErr) throw new Error(tipErr.message);
    const tipped: string[] = [];
    for (const m of (tipRows ?? []) as { id: string; contact_id: string; body: string | null }[]) {
      const hit = String(m.body ?? "").trim().match(TIP);
      if (!hit) continue;
      const { data: c } = await db.from("contacts").select("full_name,reply:value_plan->reply").eq("id", m.contact_id).maybeSingle();
      const card = c as { full_name?: string | null; reply?: { snippet?: string } | null } | null;
      if (!words(card?.full_name ?? "").some((w) => words(hit[1]).includes(w))) continue;
      tipped.push(card?.full_name ?? "a card");
      if (DRY) continue;
      await db.from("messages").delete().eq("id", m.id);
      if (card?.reply && TIP.test(String(card.reply.snippet ?? ""))) await updateValuePlan(m.contact_id, { reply: null } as Record<string, unknown>);
    }
    if (tipped.length) add({ key: "messenger-tip-as-reply", who: "machine", title: `Messenger's own "Follow … on Facebook?" line had been saved as a reply on ${tipped.length} card${tipped.length === 1 ? "" : "s"}`, detail: `Taken off, so their follow-ups go on: ${tipped.join(", ")}. The Messenger reader should have skipped it (operator.mts, the FOLLOW_TIP rule in fbInbox): add the wording it missed.` });
  } catch (e) { add({ key: "own-words-check", who: "machine", title: "The own-words check could not run", detail: String((e as Error).message).slice(0, 200) }); }
  // (4) someone asked what he sells and is not on Record a Loom (24 Nov 2026, Patrik Pike Lundgren: "Vad är det du säljer?" got a typed pitch
  // with a booking link; Adam: "I would explain what I sell in the loom"). The readers put them there on arrival (lib/email-reply
  // asksWhatHeSells); this is the net under them: still cold, nothing sent to them since, and not taken back by his own hand.
  try {
    // 30 Nov 2026: also a question about the breakdown itself (Folke Ward's "På vilket sätt tappar jag köpare? Var?" got a typed draft)
    const { asksWhatHeSells, asksAboutBreakdown } = await import("/Users/you/outreach-machine/lib/email-reply.ts");
    const since = new Date(now - 21 * 24 * H).toISOString();
    const { data, error } = await db.from("messages").select("contact_id,channel,body,occurred_at").eq("direction", "inbound").gte("occurred_at", since).order("occurred_at", { ascending: false }).limit(1000);
    if (error) throw new Error(error.message);
    const asked = new Map<string, { contact_id: string; channel: string; body: string | null; occurred_at: string }>();
    for (const m of (data ?? []) as { contact_id: string; channel: string; body: string | null; occurred_at: string }[]) if (!asked.has(m.contact_id) && (asksWhatHeSells(m.body ?? "") || asksAboutBreakdown(m.body ?? ""))) asked.set(m.contact_id, m);
    const put: string[] = [];
    if (asked.size) {
      const { data: ppl } = await db.from("contacts").select("id,full_name,status:value_plan->>status").eq("dream100", true).in("id", [...asked.keys()]);
      const { markReplied } = await import("/Users/you/outreach-machine/lib/value-actions.ts");
      for (const p of (ppl ?? []) as { id: string; full_name: string | null; status: string | null }[]) {
        if (p.status !== "sent") continue;
        const m = asked.get(p.id)!;
        const { data: after } = await db.from("messages").select("direction,status,body").eq("contact_id", p.id).gt("occurred_at", m.occurred_at).limit(50);
        const rows = (after ?? []) as { direction: string; status: string | null; body: string | null }[];
        // a typed draft is not an answer: only something sent to them is (30 Nov 2026: Folke's draft hid him from this net)
        if (rows.some((x) => (x.direction === "outbound" && x.status !== "draft") || /^Taken back: that reply was marked by mistake/.test(x.body ?? ""))) continue;
        if (!DRY) await markReplied(p.id, { channel: m.channel.replace(/_dm$/, ""), at: m.occurred_at, snippet: String(m.body ?? "").slice(0, 600) });
        put.push(p.full_name ?? "a card");
      }
    }
    if (put.length) add({ key: "sells-question-no-loom", who: "machine", title: `${put.length} asked what he sells or about the breakdown and ${put.length === 1 ? "was" : "were"} not on Record a Loom`, detail: `On it now: ${put.join(", ")}. The reader that took the message in should have put them there (lib/email-reply.ts asksWhatHeSells, then readReply): add the wording it missed to SELLS and to tests/reply-rules.test.ts.` });
  } catch (e) { add({ key: "sells-question-check", who: "machine", title: "The what-he-sells check could not run", detail: String((e as Error).message).slice(0, 200) }); }
  // a held follow-up whose step already went on another platform: the sender's covered pass (orca-send.mts, before the tab opens) should have
  // recorded it as skipped (19 Nov 2026: 39 of 49 held were such steps, never recorded because no run got past its 4 sends to reach them)
  try {
    const held = JSON.parse(fs.readFileSync(path.join(APP, "conversation-held.json"), "utf8")) as Record<string, { name: string }>;
    const ids = [...new Set(Object.keys(held).map((k) => k.split(":")[0]))];
    if (ids.length) {
      const { data } = await db.from("contacts").select("id,value_plan").in("id", ids);
      const doneOf = new Map(((data ?? []) as { id: string; value_plan?: { cadence?: { done?: Record<string, { skipped?: boolean; closed?: boolean } | null> } } }[]).map((r) => [r.id, r.value_plan?.cadence?.done ?? {}]));
      const stale = Object.entries(held).filter(([k]) => { const [id, ch, step] = k.split(":"); return Object.entries(doneOf.get(id) ?? {}).some(([kk, d]) => kk.startsWith(`${step}:`) && kk !== `${step}:${ch}` && d && !d.skipped && !d.closed); });
      if (stale.length >= 3) add({ key: "covered-not-recorded", who: "machine", title: `${stale.length} held follow-ups already went on another platform and are not recorded as skipped`, detail: `${stale.slice(0, 5).map(([, h]) => h.name).join(", ")}. The covered pass at the start of an orca-send.mts --send run should record them; check it still runs before the tab opens.` });
    }
  } catch { /* nothing held */ }
  // an after-the-Loom follow-up the check REWROTE: the better words sat in conversation-held.json and went nowhere, while health called the
  // step "late" every hour (22 Nov 2026: Arvid Nash 44 h, Cole Lowe 35 h, Ross Ahl). These are warm people: words he has not seen go to
  // Today for his press (feedback_outreach_mandate), with the words ready. Not when anything went to them after the hold, or the step is done.
  try {
    const held = JSON.parse(fs.readFileSync(path.join(APP, "conversation-held.json"), "utf8")) as Record<string, { name: string; at: string; verdict?: string; words?: string | null; label?: string; ch?: string }>;
    const cand = Object.entries(held).filter(([k, h]) => Number(k.split(":")[2]) >= 100 && Number(k.split(":")[2]) < 1000 && h.verdict === "rewrite" && h.words && Date.parse(h.at) > now - 7 * 24 * H);
    if (cand.length) {
      const ids = [...new Set(cand.map(([k]) => k.split(":")[0]))];
      const [{ data: ppl }, { data: outs }] = await Promise.all([
        db.from("contacts").select("id,value_plan").in("id", ids),
        db.from("messages").select("contact_id,occurred_at").in("contact_id", ids).eq("direction", "outbound").eq("status", "sent").gte("occurred_at", new Date(now - 8 * 24 * H).toISOString()),
      ]);
      const doneOf = new Map(((ppl ?? []) as { id: string; value_plan?: { cadence?: { done?: Record<string, { skipped?: boolean } | null> } } }[]).map((r) => [r.id, r.value_plan?.cadence?.done ?? {}]));
      for (const [k, h] of cand) {
        const [id, ch, step] = k.split(":");
        if (Object.entries(doneOf.get(id) ?? {}).some(([kk, d]) => kk.startsWith(`${step}:`) && d)) continue;
        if (((outs ?? []) as { contact_id: string; occurred_at: string }[]).some((m) => m.contact_id === id && Date.parse(m.occurred_at) > Date.parse(h.at))) continue;
        // 24 Nov 2026: the sender sends the check's rewrite itself (orca-send.mts "goes as rewritten"); this only speaks when one is a day old
        if (now - Date.parse(h.at) > 26 * H) add({ key: `rewrite-not-sent-${k}`, who: "machine", person_id: id, title: `${h.name}: ${h.label ?? "follow-up after the Loom"} was rewritten by the check and has not gone out in a day (${ch})`, detail: `Read sender.jsonl for their name: the lane for ${ch} should send "${String(h.words).slice(0, 200)}" after its second look.` });
      }
    }
  } catch { /* nothing held */ }
}

// the job that gives a freshly opened T3 the machine's browser port has to run itself (18 Nov 2026: launchd could not read its script under
// ~/Documents, so it exited 127 on each of 1,422 runs, and a T3 that restarted at 15:56 came up without the port: no lane had a browser).
{
  try {
    const { execFileSync } = await import("node:child_process");
    const out = execFileSync("launchctl", ["print", `gui/${process.getuid?.()}/com.outreach.t3switch`], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
    const code = Number(/last exit code = (-?\d+)/.exec(out)?.[1] ?? 0);
    if (code !== 0) add({ key: "t3switch-failing", who: "machine", title: `The job that keeps T3's browser reachable fails (exit ${code})`, detail: "com.outreach.t3switch runs every 10 s. Its script has to live outside ~/Documents (~/Library/Application Support/outreach/bin/t3-switch.sh): launchd cannot read it there." });
  } catch { /* not installed: Orca is the browser */ }
}

// every outreach launchd job must be able to start (18 Nov 2026: com.outreach.sweep exited 127 every 3 h, "env: node: No such file or
// directory": npx under launchd has no node on PATH unless the plist sets EnvironmentVariables PATH)
{
  try {
    const { execFileSync } = await import("node:child_process");
    const rows = execFileSync("launchctl", ["list"], { encoding: "utf8", timeout: 10_000 }).split("\n").map((l) => l.split("\t")).filter((c) => c[2]?.startsWith("com.outreach."));
    const bad = rows.filter((c) => c[1] === "127" || c[1] === "126").map((c) => c[2]);
    if (bad.length) add({ key: "launchd-cannot-start", who: "machine", title: `${bad.length} outreach job${bad.length === 1 ? "" : "s"} cannot start (exit 127): ${bad.join(", ")}`, detail: "Exit 127 = the command was not found. Give the plist EnvironmentVariables PATH with ~/.nvm/versions/node/v24.14.0/bin, or keep the script outside ~/Documents." });
  } catch { /* launchctl missing */ }
}

// the inbox readers must run around the clock (18 Nov 2026: the operator had run since 17 Nov on code from before the machine's own browser,
// looked for Orca, found none and skipped every browser lane from 16:11 to 23:50 Bali: no inbox read, no message sent, while the browser was up)
{
  try {
    const f = path.join(LOGS, "operator.log"), size = fs.statSync(f).size, fd = fs.openSync(f, "r"), buf = Buffer.alloc(Math.min(size, 600_000));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length); fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n");
    const lastRead = lines.filter((l) => /▶ (ig_inbox|fb_inbox)$/.test(l)).map((l) => Date.parse(l.slice(0, 24))).filter(Number.isFinite).pop();
    const up = lines.filter((l) => / operator up /.test(l)).map((l) => Date.parse(l.slice(0, 24))).filter(Number.isFinite).pop() ?? 0;
    const since = Math.max(lastRead ?? 0, up);
    if (since && now - since > 3 * H) add({ key: "readers-stopped", who: "machine", title: `No inbox has been read for ${Math.round((now - since) / H)} h`, detail: `The operator ran no ig_inbox or fb_inbox lane since ${new Date(since).toISOString().slice(11, 16)} UTC. Check moves-machine.json (orca-down?) and whether the operator process is older than the newest sender commit: launchctl kickstart -k gui/$UID/com.outreach.operator between lanes.` });
  } catch { /* no log */ }
}

// the hub not answering the operator (28 Nov 2026: ~7 h without a connection; one lane held the loop 4 h 20 min and no message went out all day).
// operator.mts now gives a call 3 min and rests the hub 10 min after one gives up, logging "hub down:"; several in 6 h means the hub or the
// Mac's connection is down, and nothing that needs the hub (answers, moves, cards) is moving.
{
  const down = op.filter((l) => / hub down: /.test(l) && now - at(l) < 6 * H);
  // 30 Nov 2026: "no answer for 936 s" on a call with a 180 s timeout means the timer could not fire: the Mac was asleep (lid closed on
  // battery: pmset "Entering Sleep ... Using Batt"), not the hub. Runs kept looking into the hub. Sleep gets its own line, for Adam.
  let sleeps = 0;
  try {
    const { execFileSync } = await import("node:child_process");
    const pm = execFileSync("pmset", ["-g", "log"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 20_000 });
    for (const l of pm.split("\n")) {
      const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) ([+-]\d{4}) Sleep\s+Entering Sleep state.*Using Batt.*?(\d+) secs/.exec(l);
      if (m && now - Date.parse(`${m[1].replace(" ", "T")}${m[2].slice(0, 3)}:${m[2].slice(3)}`) < 6 * H && Number(m[3]) >= 120) sleeps++;
    }
  } catch { /* no pmset */ }
  const slept = down.filter((l) => Number(/no answer for (\d+) s/.exec(l)?.[1] ?? 0) > 300).length;
  if (sleeps >= 3) add({ key: "mac-sleeps-on-battery", who: "adam", title: `The Mac slept ${sleeps} times in 6 h on battery, so nothing was sent while it slept`, detail: `Plug the charger in, and leave the lid open if you can. With the lid closed on battery the Mac sleeps no matter what keeps it awake, and every lane waits (${slept} of the ${down.length} "hub down" lines were the Mac asleep, not the hub).` });
  if (down.length - slept >= 3) add({ key: "hub-down", who: "machine", title: `The hub did not answer the operator ${down.length} times in 6 h (last ${new Date(at(down.at(-1)!) + 8 * H).toISOString().slice(11, 16)} Bali)`, detail: `Answers, moves and cards wait while it is down. Check curl http://127.0.0.1:3007 and the Mac's connection (hourly-cron.log says "no response"). Last: ${down.at(-1)!.slice(25, 200)}` });
}

// a call in the next 24 hours with no prep on the card (17 Nov 2026: Anders Sandberg accepted Adam's own invite for 18 Nov; with no account the
// calendar sync never saw him, so Today had no call and no prep). The sync now makes the account; this catches any call still without prep.
{
  const { data: bare } = await db.from("accounts").select("id,name,contact_id,next_call_at").is("call_prep", null)
    .gte("next_call_at", new Date(now).toISOString()).lte("next_call_at", new Date(now + 24 * H).toISOString()).limit(20);
  for (const a of (bare ?? []) as { id: string; name: string; contact_id: string | null; next_call_at: string }[])
    add({ key: `noprep-${a.id}`, who: "adam", person_id: a.contact_id, title: `The call with ${a.name} is in ${Math.max(1, Math.round((Date.parse(a.next_call_at) - now) / H))} h and has no prep`, detail: "Open their card, Prep tab, and press the button (or tell Claude to prep the call)." });
}

// a draft that names a call by today/tomorrow: whose today? (13 Nov 2026, Tage Vik: "Vi hörs kl 14 idag" written on Bali's Friday for a Swede's
// Thursday evening). The writer is told to use weekdays; anything that slips through is reported for a look before it is sent
{
  const { data: drafts } = await db.from("messages").select("contact_id,body").eq("status", "draft").eq("direction", "outbound").gte("created_at", new Date(now - 3 * 24 * H).toISOString()).limit(500);
  for (const d of (drafts ?? []) as { contact_id: string; body: string | null }[])
    if (/\b(idag|imorgon|i morgon|today|tomorrow)\b[^.!?\n]{0,30}\b(kl\.?|at) ?\d|\b(kl\.?|at) ?\d{1,2}([.:]\d{2})?\b[^.!?\n]{0,20}\b(idag|imorgon|i morgon|today|tomorrow)\b/i.test(d.body ?? ""))
      add({ key: `relative-day-${d.contact_id}`, who: "machine", person_id: d.contact_id, title: "A draft names a call time by today/tomorrow", detail: (d.body ?? "").slice(0, 160) });
}

// a clip's moment picked from another video's words (13 Nov 2026: a cached transcript.json of video A was reused for video B after a
// failed run; Marcus Kvist, Grant Hallgren, Oscar Rowe and Alvar Norberg failed, Simon Pryce and Mattias Tate got another moment)
{
  const VAL = "/Users/you/outreach-machine/_data/dream100/value";
  for (const id of fs.existsSync(VAL) ? fs.readdirSync(VAL) : []) {
    try {
      const t = path.join(VAL, id, "transcript.json"), m = path.join(VAL, id, "moment.json");
      if (!fs.existsSync(t) || !fs.existsSync(m) || now - fs.statSync(m).mtimeMs > 3 * 24 * H) continue;
      const src = String((JSON.parse(fs.readFileSync(t, "utf8")) as { source?: string }).source ?? ""), vid = (JSON.parse(fs.readFileSync(m, "utf8")) as { video_id?: string }).video_id;
      if (vid && /youtube\.com/.test(src) && !src.includes(vid)) add({ key: `moment-video-${id}`, who: "machine", person_id: id, title: "A clip's moment was picked from another video's words", detail: `moment.json is of ${vid}, transcript.json of ${src}: delete both and make the clip again` });
    } catch { /* a half-written file */ }
  }
}

// the Mac's Claude sign-in: every unattended claude -p (answers, clips, rewrites) stops the day it ends, and only Adam can renew it
// (13 Nov 2026: claude -p warned "this sign-in ends between 2026-11-14 and 2026-11-17")
try {
  const { execFileSync } = await import("node:child_process");
  const st = JSON.parse(execFileSync("/Users/you/.local/bin/claude", ["auth", "status"], { encoding: "utf8", timeout: 30_000 })) as { loggedIn?: boolean; loginExpiresAt?: string };
  const ends = st.loginExpiresAt ? Date.parse(st.loginExpiresAt) : NaN;
  if (!st.loggedIn) add({ key: "claude-login", who: "adam", title: "The Mac's Claude is logged out", detail: "Answers, clips and rewrites have stopped. In a terminal: claude setup-token (a long-lived token for the machine's jobs)." });
  else if (Number.isFinite(ends) && ends - now < 6 * 24 * H) add({ key: "claude-login", who: "adam", title: `The Mac's Claude sign-in ends by ${new Date(ends).toISOString().slice(0, 10)}`, detail: "It can end up to three days earlier. Then answers, clips and rewrites stop. In a terminal: claude setup-token (a long-lived token for the machine's jobs)." });
} catch { /* claude not reachable from here: other checks see the failed jobs */ }

// The profile reader's sign-in (Apify): every read of an Instagram, LinkedIn or Facebook profile goes through it, and when the key is refused
// each read fails quietly inside a job's own log. 14 Nov 2026: the key had been refused since 12 Nov; Brandco's Loom notes were written from his X
// bio alone, because Instagram (where he had answered), LinkedIn and Facebook could not be read. Only Adam can make a new key.
try {
  const key = process.env.APIFY_TOKEN;
  if (key) {
    const r = await fetch("https://api.apify.com/v2/users/me", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
    if (r.status === 401) add({ key: "apify-signin", who: "adam", title: "The profile reader is signed out: it needs a new key from you", detail: "Its key is refused (Apify). Until there is a new one the Mac can't read anyone's Instagram, LinkedIn or Facebook profile: Loom notes and page steps are written without them, and new people can't be checked. One minute: console.apify.com, Settings, API & Integrations, copy the token, then write \"Apify key\" in the chat and a box opens for it." });
    // 26 Nov 2026: the month's usage ran out mid-run (HTTP 402 not-enough-usage-to-run-paid-actor); the key still works, so the 401 check
    // above stayed quiet while profile reads, Instagram reels for gift clips and the finders all stopped.
    else if (r.ok) {
      const l = await fetch("https://api.apify.com/v2/users/me/limits", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
      const d = (await l.json().catch(() => ({}))) as { data?: { limits?: { maxMonthlyUsageUsd?: number }; current?: { monthlyUsageUsd?: number }; monthlyUsageCycle?: { endAt?: string } } };
      const max = d.data?.limits?.maxMonthlyUsageUsd, used = d.data?.current?.monthlyUsageUsd, ends = d.data?.monthlyUsageCycle?.endAt?.slice(0, 10);
      if (max && used != null && used >= max * 0.97) add({ key: "apify-usage-out", who: "adam", title: `The profile reader's month is used up ($${used.toFixed(0)} of $${max.toFixed(0)}, renews ${ends ?? "next cycle"})`, detail: "Apify refuses paid reads until it renews or the limit is raised: no Instagram profiles, no reels for gift clips, no new people checked. Raise the monthly limit or the plan at console.apify.com, Östlund." });
    }
  }
} catch { /* no network right now: the next hour asks again */ }

// The breakdown goes out within minutes of his Loom link (Adam, 14 Nov 2026: "The Loom goes out as soon as possible"; Brandco's waited behind a
// 30-minute Facebook run). Its own every-minute job sends it; this reports a Loom that has been on its page for 20 minutes of their day (06-22)
// without the page going out, and the job itself when it has stopped (the loop then takes the lane back, every ten minutes behind other runs).
try {
  const hourIn = (tz: string) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: tz }).format(new Date(now)));
  const day = (h: number) => h >= 6 && h < 22;
  for (const r of (live ?? []) as Row[]) {
    const v = r.value_plan ?? {};
    if (!v.loom_id || v.page_sent_at || !["yes", "loom_owed", "page_live"].includes(v.status)) continue;
    const since = Date.parse(v.page_at ?? "");
    const awake = (r.language ?? (r.market === "en" ? "en" : "sv")) === "en" ? day(hourIn("Europe/London")) || day(hourIn("America/New_York")) : day(hourIn("Europe/Stockholm"));
    if (awake && Number.isFinite(since) && now - since > 20 * 60_000) add({ key: `breakdown-slow-${r.id}`, who: "machine", person_id: r.id, title: `${r.full_name ?? "Someone"}'s Loom has been on the page for ${Math.round((now - since) / 60_000)} minutes and the breakdown has not gone out`, detail: "It should go within a couple of minutes (job com.outreach.breakdown). Look at breakdown.launchd.log, the page steps (still being written?) and the sender's log for their name." });
  }
  // 21 Nov 2026: launchd stopped firing the StartInterval jobs under load (li_accept silent 18:05–22:30 Bali, reminders and breakdown too) while
  // the clock-based ones still ran. They are StartCalendarInterval now; a stale beat is still reported and the job is started by hand once.
  const JOBS: Record<string, { label: string; maxMin: number; what: string }> = {
    breakdown: { label: "com.outreach.breakdown", maxMin: 10, what: "the breakdown after his Loom" },
    reminders: { label: "com.outreach.reminders", maxMin: 10, what: "the call reminders (24 h / 1 h)" },
    li_accept: { label: "com.outreach.liaccept", maxMin: 25, what: "the LinkedIn first message after an accept (where the yeses come from)" },
  };
  const { execFileSync } = await import("node:child_process");
  for (const [name, j] of Object.entries(JOBS)) {
    let beat = NaN; try { beat = Date.parse(fs.readFileSync(path.join(os.homedir(), "Library", "Application Support", "outreach", `job-beat-${name}`), "utf8")); } catch { /* never ran */ }
    if (now - beat < j.maxMin * 60_000) continue;
    let kicked = false;
    if (!DRY) { try { execFileSync("launchctl", ["kickstart", `gui/${process.getuid?.() ?? 501}/${j.label}`], { timeout: 15_000 }); kicked = true; } catch { /* not loaded */ } }
    add({ key: `${name}-job`, who: "machine", title: `The ${name} job has not run for ${Number.isFinite(beat) ? Math.round((now - beat) / 60_000) + " min" : "ever"}`, detail: `It sends ${j.what}. ${kicked ? "Started by hand now; if" : "If"} it stays silent: launchctl print gui/$(id -u)/${j.label}, then bootstrap ~/Library/LaunchAgents/${j.label}.plist.` });
  }
} catch { /* the next hour checks again */ }

// On the Dream 100 list, but nobody ever asked for their video (lib/ledger NOT_STARTED): the sourcer queues everyone it finds since 29 Oct 2026
// ("I don't need to touch anything"), but people added before that sat as "queued" for months with no work order. Swedes are started here;
// English ones only once the making of English videos is no longer parked (his stop of 4 Nov, decision "english").
try {
  const { loadLedger, NOT_STARTED } = await import("/Users/you/outreach-machine/lib/ledger.ts");
  const never = (await loadLedger()).rows.filter((r) => r.problem === NOT_STARTED);
  const { count: parkedEn } = await db.from("work_orders").select("id", { count: "exact", head: true }).ilike("title", "Prepare value for %").eq("status", "blocked");
  let startedOne = false;
  for (const r of never) {
    if (r.market === "en" && (parkedEn ?? 0) > 0) continue;
    let started = false;
    // one an hour: a video is the heaviest job the Mac has, and the hub starts it the moment it is asked
    if (!DRY && !startedOne) { const res = await fetch(`${HUB}/api/people/${r.id}/value`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" }).catch(() => null); started = !!res?.ok; startedOne = started; }
    else if (!DRY) continue;
    if (!started) add({ key: `not-started-${r.id}`, who: "machine", person_id: r.id, title: `${r.name} is on the list and nobody is making their video`, detail: DRY ? "A real run starts it." : "Asking the hub to start it failed: POST /api/people/<id>/value." });
  }
} catch (e) { add({ key: "not-started-check", who: "machine", title: "The not-started check could not run", detail: e instanceof Error ? e.message : String(e) }); }

// Every platform for everyone (Adam, 16 Nov 2026: "Are we finding all the communication platforms for everyone?"). A person's channels are
// searched when their video is made; on 16 Nov 15 English people in play had never had that search and 14 had a single platform, while the one
// English yes that week (Mattias Hart) came 90 minutes after a first message on a platform added later. Counted on 16 Nov: everyone messaged
// had been searched once (6 English people kept a single platform because the search found no more); the unsearched were the ones whose video
// was never made. This keeps it that way: two people an hour, in play, two platforms or fewer, never searched or not for 30 days. The search
// fills gaps only (scripts/dream100/value.mts --channels).
try {
  const { data: inPlay } = await db.from("contacts").select("id,full_name,first_name,tags,email,emails,instagram_handle,linkedin_url,facebook_url,whatsapp,searched:value_plan->channels->>at,status:value_plan->>status")
    .eq("dream100", true).in("value_plan->>status", ["ready", "approved", "sent", "yes", "loom_owed", "page_live"]).limit(1000);
  const triedFile = path.join(os.homedir(), "Library", "Application Support", "outreach", "channels-tried.json");
  let tried: Record<string, string> = {}; try { tried = JSON.parse(fs.readFileSync(triedFile, "utf8")); } catch { /* first time */ }
  type C = { id: string; full_name: string | null; tags: string[] | null; email: string | null; emails: string[] | null; instagram_handle: string | null; linkedin_url: string | null; facebook_url: string | null; whatsapp: string | null; searched: string | null };
  // 19 Nov 2026: Jonas Vik's card held "person-b50f6@example.com" (a URL-encoded space), so his first email bounced and two
  // follow-ups went nowhere for a week. Any address on a live card that is not a plain address is a card to fix.
  const badMail = ((inPlay ?? []) as C[]).flatMap((c) => [c.email, ...(c.emails ?? [])].filter((e): e is string => !!e && (!/^[A-Za-z0-9._+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(e))).map((e) => `${c.full_name} (${e})`));
  if (badMail.length) add({ key: "bad-email-on-card", who: "machine", title: `${badMail.length} address${badMail.length === 1 ? "" : "es"} on a live card cannot be delivered to: ${badMail.slice(0, 5).join(", ")}`, detail: "Fix the address on the card (contacts.email / emails): a %20, a space or a missing part bounces every email to them." });
  // 20 Nov 2026: facebook.com/settings (Bo Boyd) and facebook.com/adpreferences (Vilgot Vance, Arvid Vik) sat on live cards; every
  // Facebook lane spent a "no box" run on them. A Facebook address that is Facebook's own page is a card to fix.
  const { parseSocial } = await import("/Users/you/outreach-machine/lib/page-steps.ts");
  const badFb = ((inPlay ?? []) as C[]).filter((c) => c.facebook_url && /facebook\.com|fb\.com/i.test(c.facebook_url) && !parseSocial(c.facebook_url)).map((c) => `${c.full_name} (${c.facebook_url})`);
  if (badFb.length) add({ key: "bad-facebook-on-card", who: "machine", title: `${badFb.length} live card${badFb.length === 1 ? " has" : "s have"} a Facebook address that is not a person or page: ${badFb.slice(0, 5).join(", ")}`, detail: "Clear facebook_url on the card or put their real page there (lib/page-steps.ts FB_SYSTEM_PATHS lists Facebook's own pages)." });
  // 19 Nov 2026: the finder wrote registry names ("Hugo Kvist Rudd", "Max Henrik Petrus Vance"), and the first message greets by the
  // first word. Three or more names on a sourced card that has not had its first message = check the name he goes by.
  // 19 Nov, later: "Simon C. Howard" (first_name Rick) and "Patrik Sandberg Rowe" (handle handle-12294) were flagged though the
  // greeting was right. A first_name someone set apart from the first word, or one his own handle or address carries, is the name he goes by.
  const goesBy = (c: C & { first_name?: string | null }) => {
    const first = (c.full_name ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    const fn = (c.first_name ?? "").trim().toLowerCase();
    if (fn && fn !== first) return true;
    const own = [c.instagram_handle, c.email, ...(c.emails ?? [])].filter(Boolean).join(" ").toLowerCase();
    return !!first && own.includes(first);
  };
  const legal = ((inPlay ?? []) as (C & { status?: string | null; first_name?: string | null })[]).filter((c) => (c.tags ?? []).includes("sourced") && (c.full_name ?? "").trim().split(/\s+/).length >= 3 && !/^(sent|replied|yes|no)/.test(c.status ?? "") && !goesBy(c)).map((c) => c.full_name);
  if (legal.length) add({ key: "legal-name-on-card", who: "machine", title: `${legal.length} new card${legal.length === 1 ? "" : "s"} may carry a registry name instead of the name he goes by: ${legal.slice(0, 5).join(", ")}`, detail: "The first message greets by the first word of the name. Set full_name and first_name to the name on his channel." });
  const platforms = (c: C) => [c.email || (c.emails ?? []).length, c.instagram_handle, c.linkedin_url, c.facebook_url, c.whatsapp].filter(Boolean).length;
  const thin = ((inPlay ?? []) as C[])
    .filter((c) => !(c.tags ?? []).includes("test") && !/\btest\b/i.test(c.full_name ?? "") && platforms(c) <= 2 && (!c.searched || now - Date.parse(c.searched) > 30 * 24 * H) && !(tried[c.id] && now - Date.parse(tried[c.id]) < 24 * H))
    .sort((a, b) => (a.searched ? 1 : 0) - (b.searched ? 1 : 0) || platforms(a) - platforms(b));
  if (thin.length && !DRY) {
    const pick = thin.slice(0, 2);
    for (const c of pick) tried[c.id] = new Date(now).toISOString();
    fs.writeFileSync(triedFile, JSON.stringify(tried));
    const { spawn } = await import("node:child_process");
    const out = fs.openSync(path.join(LOGS, "channels.log"), "a");
    // one after the other, on their own: a search takes a few minutes and this check must not wait for it
    spawn("/bin/zsh", ["-lc", pick.map((c) => `npx tsx scripts/dream100/value.mts --id ${c.id} --channels`).join(" ; ")], { cwd: "/Users/you/outreach-machine", detached: true, stdio: ["ignore", out, out] }).unref();
  }
  if (thin.length > 40) add({ key: "channels-thin", who: "machine", title: `${thin.length} people in play have two platforms or fewer and no recent search for more`, detail: "The hourly check searches two an hour (channels.log). This many means the search is not keeping up or keeps failing." });
} catch (e) { add({ key: "channels-check", who: "machine", title: "The platforms check could not run", detail: e instanceof Error ? e.message : String(e) }); }

// A platform that missed for someone goes to the back of the sender's line (sender-nobox.json), and the back was never reached: on 14 Nov 2026
// people whose chat had not opened on 11-12 Nov had not been tried again once, and sat as "behind schedule" with nothing ever going to send to
// them or close them. Two places a run are theirs now (scripts/sender/queue-order.mts); this reports it if they still wait four days.
try {
  const misses = JSON.parse(fs.readFileSync(path.join(os.homedir(), "Library", "Application Support", "outreach", "sender-nobox.json"), "utf8")) as Record<string, { n: number; last: string }>;
  const stale = Object.entries(misses).filter(([k, m]) => !k.startsWith("__") && m.n >= 1 && now - Date.parse(m.last) > 4 * 24 * H);
  // 25 Nov 2026: all 7 reported were nothing the sender still owed (Grant Yates said yes, Mattias Hart's Loom is owed, Sam Wallin and
  // Arvid Vik said no, Isak skipped; Bo Boyd and Vilgot Vance no longer have a Facebook on their card). Only a cold card the
  // sender still sends to, with that platform on it and not closed, is starved.
  const field: Record<string, string> = { facebook: "facebook_url", instagram: "instagram_handle", linkedin: "linkedin_url", email: "email" };
  const ids = [...new Set(stale.map(([k]) => k.split(":")[0]))];
  const { data: owed } = ids.length ? await db.from("contacts").select("id,facebook_url,instagram_handle,linkedin_url,email,vp:value_plan").in("id", ids) : { data: [] };
  const byId = new Map(((owed ?? []) as Record<string, any>[]).map((c) => [c.id as string, c]));
  const old = stale.filter(([k]) => {
    const [id, ch] = k.split(":"); const c = byId.get(id); const vp = c?.vp ?? {};
    return !!c && ["approved", "sent"].includes(vp.status) && !vp.said_no && !!c[field[ch] ?? ""] && !(vp.closed_channels ?? []).includes(ch);
  });
  if (old.length) {
    const per = new Map<string, number>(); for (const [k] of old) { const ch = k.split(":")[1] ?? "?"; per.set(ch, (per.get(ch) ?? 0) + 1); }
    add({ key: "sender-starved", who: "machine", title: `${old.length} people have a platform that missed and has not been tried again for four days`, detail: `${[...per].map(([c, n]) => `${c} ${n}`).join(", ")}. The sender should give two places a run to the longest waits (queue-order.mts): look at "orca-send.mts --market en --channels <platform> --order" and at whether that lane runs at all.` });
  }
} catch { /* no misses on file */ }

// Someone with no video must not get a word about a video (16 Nov 2026: the seven Swedes held without one had the subject "Din nästa video är
// klar att posta" and "Har du hunnit se videon?" waiting; nobody had been sent them). Cards not sent yet are written again from the templates
// (lib/value-actions refreshWords, which leaves the video out for them); one that still speaks of a video after that is reported.
try {
  const { refreshWords } = await import("/Users/you/outreach-machine/lib/value-actions.ts");
  const { data: nv } = await db.from("contacts").select("id,full_name,value_plan").eq("dream100", true).in("value_plan->>status", ["ready", "approved", "sent"]).is("value_plan->>asset_url", null).limit(300);
  const speaks = (v: Record<string, any>) => /video|klipp|\bclips?\b/i.test(JSON.stringify(v.cadence?.steps ?? []) + JSON.stringify(v.channel_copy ?? {}) + JSON.stringify(v.message ?? {}));
  for (const c of (nv ?? []) as { id: string; full_name: string | null; value_plan: Record<string, any> | null }[]) {
    const v = c.value_plan ?? {};
    if (!speaks(v)) continue;
    let still = true;
    if (!DRY && !v.sent_at) { await refreshWords(c.id).catch(() => false); const { data: again } = await db.from("contacts").select("value_plan").eq("id", c.id).single(); still = speaks(((again as { value_plan?: Record<string, any> } | null)?.value_plan) ?? {}); }
    if (still) add({ key: `novideo-words-${c.id}`, who: "machine", person_id: c.id, title: `${c.full_name ?? "Someone"} has no video, and their messages still speak of one`, detail: v.sent_at ? "Some of it has already gone out: read their sequence and fix the rounds still to come." : "Writing the words again from the templates did not remove it: look at lib/outreach-templates noClipFollowups." });
  }
} catch (e) { add({ key: "novideo-words-check", who: "machine", title: "The no-video words check could not run", detail: e instanceof Error ? e.message : String(e) }); }

// An email goes to whoever it is written to (16 Nov 2026: Henrik Holmgren's company inbox answered his first email by itself, it was read as an
// assistant answering, and the machine's reply opening "Hej Sam!" went to Henrik's own addresses six minutes after his first message).
// An automatic reply is now a note (lib/email-reply machineWrote) and the sender holds an email that greets someone else (operator.mts
// answerMail). This reads what did go out in the last three days: an emailed answer that greets someone else and went to the person's address.
try {
  const { greeted } = await import("/Users/you/outreach-machine/lib/email-reply.ts");
  const from = Date.now() - 3 * 86_400_000;
  const odd: { id: string; name: string; who: string; at: string; to: string[] }[] = [];
  for (const l of tailLines(path.join(LOGS, "sender.jsonl"), 3_000_000)) {
    let j: { at?: string; id?: string; name?: string; ch?: string; step?: number; result?: string; url?: string; first?: string };
    try { j = JSON.parse(l); } catch { continue; }
    if (j.ch !== "email" || j.result !== "sent" || (j.step ?? 0) < 1000 || !j.id || !j.at || Date.parse(j.at) < from) continue;
    const who = greeted(j.first ?? "");
    const first = String(j.name ?? "").split(/\s+/)[0] ?? "";
    const same = (a: string, b: string) => a.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase() === b.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (!who || String(j.name ?? "").split(/\s+/).some((n) => same(n, who))) continue;
    let to: string[] = [];
    try { to = (new URL(j.url ?? "").searchParams.get("to") ?? "").toLowerCase().split(",").filter(Boolean); } catch { /* a thread link: no addresses in it */ }
    odd.push({ id: j.id, name: j.name ?? first, who, at: j.at, to });
  }
  if (odd.length) {
    const { data: cs } = await db.from("contacts").select("id,email,emails").in("id", [...new Set(odd.map((o) => o.id))]);
    const theirs = new Map(((cs ?? []) as { id: string; email: string | null; emails: string[] | null }[]).map((c) => [c.id, [c.email, ...(c.emails ?? [])].filter((a): a is string => !!a).map((a) => a.toLowerCase())]));
    for (const o of odd) {
      const own = (theirs.get(o.id) ?? []).filter((a) => !o.to.length || o.to.includes(a));
      if (!own.length) continue;
      add({ key: `answer-wrong-inbox-${o.id}-${o.at.slice(0, 10)}`, who: "machine", person_id: o.id, title: `An email written to ${o.who} went to ${o.name}'s own address`, detail: `Sent ${o.at.slice(0, 16).replace("T", " ")} UTC to ${own.join(", ")}. It cannot be taken back. The sender should hold an email that greets someone other than the person (operator.mts answerMail): find how this one got through.` });
    }
  }
} catch (e) { add({ key: "answer-wrong-inbox-check", who: "machine", title: "The check on who answers are emailed to could not run", detail: e instanceof Error ? e.message : String(e) }); }

// A reply that reached the record as a count ("2 new messages"), not words: the chat list is all the machine reads while read receipts are on
// (16 Nov 2026: Brandco wrote twice after he booked and Ludvig Sharp twice after his first message; Adam had to ask what Brandco answered). Today
// says "read his 2 new messages" with the chat one press away (lib/moves); here the names go on the read-receipts decision, so the question he
// is asked carries what it has cost, and the log says how many are still unread.
try {
  const { countOnly } = await import("/Users/you/outreach-machine/lib/talk-shared.ts");
  const { data: inb } = await db.from("messages").select("contact_id,channel,body,created_at,occurred_at,contacts(full_name)").eq("direction", "inbound").in("channel", ["instagram_dm", "facebook_dm", "linkedin_dm"])
    .gte("created_at", new Date(now - 14 * 24 * H).toISOString()).order("created_at", { ascending: false }).limit(1000);
  type In = { contact_id: string; channel: string; body: string | null; created_at: string; occurred_at: string | null; contacts: { full_name: string | null } | { full_name: string | null }[] | null };
  const nameOf = (r: In) => (Array.isArray(r.contacts) ? r.contacts[0]?.full_name : r.contacts?.full_name) ?? "Someone";
  const latest = new Map<string, In>();
  for (const r of (inb ?? []) as In[]) { const k = `${r.contact_id}:${r.channel}`; if (!latest.has(k)) latest.set(k, r); }
  const day = (r: In) => new Date(r.occurred_at ?? r.created_at).toLocaleDateString("en-GB", { timeZone: "Asia/Makassar", day: "numeric", month: "short" });
  // every one of the last two weeks, newest per person: what the decision is told it has cost
  const ever = [...new Map(((inb ?? []) as In[]).filter((r) => countOnly(r.body)).reverse().map((r) => [r.contact_id, r])).values()].reverse();
  const list = ever.map((r) => `${nameOf(r)} (${day(r)})`).join(", ");
  // still a count and still open: nothing they wrote since has come in as words there, and nothing has gone to them since
  const hidden: In[] = [];
  for (const r of [...latest.values()].filter((x) => countOnly(x.body))) {
    const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", r.contact_id).eq("direction", "outbound").eq("status", "sent").gt("created_at", r.created_at);
    if (!count) hidden.push(r);
  }
  const open = hidden.map((r) => `${nameOf(r)} (${day(r)})`).join(", ");
  const receiptsOff = fs.existsSync(path.join(APP, "ig-read-receipts-off"));
  if (hidden.length) add({ key: `hidden-words-${hidden.map((r) => r.contact_id.slice(0, 8)).sort().join("-")}`, who: "machine", title: `${hidden.length} ${hidden.length === 1 ? "reply is" : "replies are"} on the record as a count, not words: ${open}`,
    detail: receiptsOff ? "Read receipts are off, so the inbox reader should have opened these chats and read them. Look at readOpenChat for these rows." : "Read receipts are on, so the chat list is all the machine reads. Today asks him to read them, and the 'ig-receipts' decision carries these names." });
  const LINE = "Replies the machine could not read because of this";
  const { data: dec } = await db.from("decisions").select("why,answered_at").eq("key", "ig-receipts").maybeSingle();
  const d = dec as { why: string | null; answered_at: string | null } | null;
  if (d && !d.answered_at && !DRY) {
    const kept = (d.why ?? "").split("\n").filter((l) => !l.startsWith(LINE));
    const at = kept.findIndex((l) => l.startsWith("In the app:"));
    const line = ever.length ? `${LINE}: ${list}. The chat list said only “new messages”, so you had to open the chat yourself.` : null;
    const next = (line ? [...kept.slice(0, at < 0 ? kept.length : at), line, ...(at < 0 ? [] : kept.slice(at))] : kept).join("\n");
    if (next !== (d.why ?? "")) await db.from("decisions").update({ why: next }).eq("key", "ig-receipts");
  }
} catch (e) { add({ key: "hidden-words-check", who: "machine", title: "The check on replies that came in as a count could not run", detail: e instanceof Error ? e.message : String(e) }); }

// On Record a Loom for a "yes" that only says they watched the video. 17 Nov 2026: Emil Rask's "Yes I watched it" and Rhys Ward's "Yep" (right
// after "Have you had a chance to watch the video?") were both filed as a yes to the breakdown; Adam: "He said just yes that he had watched it,
// not yes to the loom". The readers now know it (lib/email-reply watchedOnly, read against the last thing we sent them there). Anyone who gets
// through another way is moved back here and their words are filed for the answer that asks about the breakdown (his line to Emil, in English
// sent by the machine; in Swedish his to send).
try {
  const { quickIntent } = await import("/Users/you/outreach-machine/lib/email-reply.ts");
  const { lastSentOn, startTalk } = await import("/Users/you/outreach-machine/lib/talk.ts");
  const { updateValuePlan, addNote } = await import("/Users/you/outreach-machine/lib/people.ts");
  const { data: owed } = await db.from("contacts").select("id,full_name,value_plan").eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed"]).limit(200);
  const moved: string[] = [];
  for (const c of (owed ?? []) as Row[]) {
    const v = c.value_plan ?? {}; const r = v.reply as { at?: string; channel?: string; snippet?: string } | null;
    if (v.loom_id || v.pressed?.at || !r?.snippet || !r.at || !r.channel) continue;
    const chan = r.channel === "email" ? "email" : `${String(r.channel).replace(/_dm$/, "")}_dm`;
    // the same rule the readers and the door use: a yes that the rules say answered another question of ours (watched it, the file, someone
    // else handles it) is not a yes to the breakdown. Where no rule decides, the card shows the question it answered and he judges
    const q = quickIntent(r.snippet, await lastSentOn(c.id, chan, r.at));
    if (!q || q.intent === "interested") continue;
    moved.push(`${c.full_name ?? "Someone"} (${q.reason.split(":")[0]})`);
    if (DRY) continue;
    await updateValuePlan(c.id, { status: "sent", yes_at: null, reply: null } as never);
    await addNote(c.id, `"${r.snippet.replace(/\s+/g, " ").slice(0, 80)}" answered the reminder, it was not a yes to the breakdown: off Record a Loom. The answer that asks about the breakdown is next.`);
    await startTalk(c.id, { text: r.snippet, channel: chan as never, at: r.at });
  }
  if (moved.length) add({ key: `watched-not-yes-${moved.length}`, who: "machine", title: `${moved.length} on Record a Loom had said yes to another question: ${moved.join(", ")}`, detail: "Moved back to the rounds and their words filed for the right answer. A reader filed the yes without reading what it answered (lib/email-reply quickRead, the door in app/api/send): find which." });
} catch (e) { add({ key: "watched-not-yes-check", who: "machine", title: "The check on a yes that only says they watched it could not run", detail: e instanceof Error ? e.message : String(e) }); }

// Someone who said no after the breakdown and is in a sending status again. 17 Nov 2026, Robin Sandberg (400k followers): no on 10 Nov, taken
// off; a press on the old video link on 13 Nov counted as a new yes; the follow-ups after the Loom started again and four days later he got
// "hur går det? Har dina sociala medier växt något?". The press can no longer do that (lib/value-plan pressIsYes); whatever path does it next
// is caught here within the hour: a "Said no" on the card newer than the breakdown, nothing from them since, and a live status → off again.
// Only Adam puts such a person back, and when he does there is something from them after the no (their words on the card).
try {
  const { takeOffBoard } = await import("/Users/you/outreach-machine/lib/value-actions.ts");
  const { data: liveAfter } = await db.from("contacts").select("id,full_name,page_sent_at:value_plan->>page_sent_at,reply:value_plan->reply").eq("dream100", true)
    .in("value_plan->>status", ["yes", "loom_owed", "page_live"]).not("value_plan->>page_sent_at", "is", null).limit(500);
  const back: string[] = [];
  for (const c of (liveAfter ?? []) as { id: string; full_name: string | null; page_sent_at: string; reply: { at?: string | null } | null }[]) {
    const { data: no } = await db.from("messages").select("created_at,body").eq("contact_id", c.id).eq("direction", "note").ilike("body", "Said no on%").gt("created_at", c.page_sent_at).order("created_at", { ascending: false }).limit(1);
    const said = ((no ?? []) as { created_at: string; body: string | null }[])[0];
    if (!said) continue;
    const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", c.id).eq("direction", "inbound").gt("created_at", said.created_at);
    if (count || (c.reply?.at && c.reply.at > said.created_at)) continue; // they wrote again after the no: his to judge, not the machine's
    back.push(c.full_name ?? "Someone");
    if (!DRY) await takeOffBoard(c.id, `${(said.body ?? "").replace(/\s+/g, " ").slice(0, 200)} (taken off again by the hourly check: they were back in a sending status after their no)`);
  }
  if (back.length) add({ key: `no-after-loom-back-${back.length}`, who: "machine", title: `${back.length} ${back.length === 1 ? "person who" : "people who"} said no after the breakdown ${back.length === 1 ? "was" : "were"} in a sending status again: ${back.join(", ")}`, detail: "Taken off again before anything went. Find what put them back: only Adam may (lib/value-plan closedAfterLoom, lib/press recordPress)." });
} catch (e) { add({ key: "no-after-loom-check", who: "machine", title: "The check on people who said no after the breakdown could not run", detail: e instanceof Error ? e.message : String(e) }); }

// Their no in so many words, on the card as a reply while the card still sends. 19 Nov 2026, Wade Boyd: "Nej tack!" by email to the
// mail that says "säg bara nej"; the Gmail reader asked the model first and only then the rule, the model did not say "no", so the card kept
// status sent with the no as its reply and the next email was only stopped by the conversation check. The rule alone decides now
// (lib/outreach-inbox.ts); whatever path files one this way next is caught here: taken off, reported.
try {
  const { isExplicitNo } = await import("/Users/you/outreach-machine/lib/email-reply.ts");
  const { takeOffBoard } = await import("/Users/you/outreach-machine/lib/value-actions.ts");
  const { data: open } = await db.from("contacts").select("id,full_name,reply:value_plan->reply").eq("dream100", true)
    .in("value_plan->>status", ["sent", "yes", "loom_owed", "page_live"]).not("value_plan->reply", "is", null).limit(500);
  const off: string[] = [];
  for (const c of (open ?? []) as { id: string; full_name: string | null; reply: { at?: string | null; snippet?: string | null } | null }[]) {
    const said = c.reply?.snippet ?? "";
    if (!said || !isExplicitNo(said)) continue;
    // they wrote again after it: a conversation, his to judge. The no itself is stored a moment after the card's reply time (24 Nov 2026: Scott
    // Ward's message row was 0.1 s later, so his own no counted as "wrote again" and he stayed on for three days): two minutes' grace
    const after = c.reply?.at ? new Date(Date.parse(c.reply.at) + 2 * 60_000).toISOString() : "9999";
    const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", c.id).eq("direction", "inbound").gt("created_at", after);
    if (count) continue;
    off.push(c.full_name ?? "Someone");
    if (!DRY) await takeOffBoard(c.id, `Said no: ${said.replace(/\s+/g, " ").slice(0, 200)} (taken off by the hourly check: the no was on the card as a reply)`);
  }
  if (off.length) add({ key: `no-as-reply-${off.length}`, who: "machine", title: `${off.length} ${off.length === 1 ? "person's" : "people's"} no in so many words sat on the card as a reply: ${off.join(", ")}; taken off`, detail: "Find the reader that filed it without the rule (lib/outreach-inbox.ts, lib/value-mail.ts, operator handleReply)." });
} catch (e) { add({ key: "no-as-reply-check", who: "machine", title: "The check on a no filed as a reply could not run", detail: e instanceof Error ? e.message : String(e) }); }

// An automatic reply waiting on his list as something to answer. The rules that know an automatic reply grow (an out-of-office, a page's
// instant reply, a shared inbox, an inbox nobody reads), and a reply filed before a rule existed stays where it was: Erik Strid's Facebook
// page said "this inbox is not currently monitored" on 13 Nov 2026, it was read as "not now", sat on Today for four days and held every
// follow-up to him. What is waiting is read again with today's rules; an automatic one is noted on the card and the follow-ups go on.
try {
  const { quickIntent } = await import("/Users/you/outreach-machine/lib/email-reply.ts");
  const mv = await hub<{ items?: { kind: string; person_id?: string | null; name: string; said?: string | null; inbound_id?: string | null }[] }>("/api/moves");
  const released: string[] = [];
  for (const it of (mv.items ?? []).filter((x) => x.kind === "answer" && x.person_id && x.said)) {
    const q = quickIntent(it.said ?? "");
    if (q?.intent !== "auto_reply") continue;
    released.push(it.name);
    if (DRY) continue;
    // never markAnswered here, and never answered_at: both say "a person wrote back" and their reminders are skipped (it happened to Erik Strid,
    // twice, the night this check was written). The row on the record becomes a note and the card's reply goes; nothing else moves
    const { releaseAutoReply } = await import("/Users/you/outreach-machine/lib/value-actions.ts");
    await releaseAutoReply(it.person_id!, { id: it.inbound_id ?? null, text: it.said ?? "", why: q.reason });
  }
  if (released.length) add({ key: `auto-reply-waiting-${released.length}`, who: "machine", title: `${released.length} automatic ${released.length === 1 ? "reply was" : "replies were"} on his list as something to answer: ${released.join(", ")}`, detail: "Read again with today's rules and released: noted on the card, the follow-ups go on. If this comes back for the same person, the reader files it before the rule sees it (operator handleReply, lib/value-mail)." });
} catch (e) { add({ key: "auto-reply-waiting-check", who: "machine", title: "The check on automatic replies waiting as answers could not run", detail: e instanceof Error ? e.message : String(e) }); }

// "X: no chat on Facebook" on his list, for someone whose first message went out on another platform: never his job (16 Nov 2026: 18 of them,
// every one already reached on Instagram or email; the sender asked "did another platform go in THIS run" and a run holds one platform). The
// sender now reads the record before it writes one; any that is on the list anyway comes off here, and it is said once.
const reachedElsewhere = new Set<string>();
try {
  const CHAN: Record<string, string> = { instagram: "instagram_dm", facebook: "facebook_dm", linkedin: "linkedin_dm", email: "email" };
  let list: { kind: string; title: string }[] = [];
  try { list = JSON.parse(fs.readFileSync(path.join(APP, "moves-machine.json"), "utf8")); } catch { list = []; }
  const names: string[] = [];
  for (const it of list.filter((x) => x.kind.startsWith("nobox-"))) {
    const failing = CHAN[(it.title.match(/no chat on (\w+)\s*$/)?.[1] ?? "").toLowerCase()];
    if (!failing) continue;
    const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", it.kind.slice(6)).eq("direction", "outbound").eq("status", "sent").neq("channel", failing);
    if (count) { reachedElsewhere.add(it.kind); names.push(it.title.split(":")[0]); }
  }
  if (names.length) add({ key: `nobox-reached-${names.length}`, who: "machine", title: `${names.length} "no chat" ${names.length === 1 ? "item was" : "items were"} on his list for people already reached on another platform`, detail: `Taken off: ${names.slice(0, 20).join(", ")}. The sender must read the record before it writes one (orca-send.mts, "elsewhere").` });
} catch (e) { add({ key: "nobox-reached-check", who: "machine", title: "The check on \"no chat\" items could not run", detail: e instanceof Error ? e.message : String(e) }); }

// Someone who owes a Loom has notes in an older script (lib/loom-notes isCurrentNotes): the rewrite at the yes never ran or died. The pages hide
// such notes, so he would be waiting on "being written" for ever: the Mac is asked again, and it is reported once it has waited half an hour.
try {
  const { isCurrentNotes } = await import("/Users/you/outreach-machine/lib/loom-notes.ts");
  const { data: writing } = await db.from("work_orders").select("contact_id").ilike("title", "Rewrite words for %").eq("status", "running");
  const busy = new Set(((writing ?? []) as { contact_id: string }[]).map((w) => w.contact_id));
  for (const r of (live ?? []) as Row[]) {
    const v = r.value_plan ?? {};
    if (!["yes", "loom_owed"].includes(v.status) || v.loom_id || isCurrentNotes(v.loom_outline)) continue;
    const since = Date.parse(v.yes_at ?? v.pressed?.at ?? "") || now;
    if (!busy.has(r.id) && !DRY) {
      await db.from("work_orders").insert({ contact_id: r.id, title: `Rewrite words for ${r.full_name ?? "this person"}`, steps: [{ label: "Write the message and the email again", done: false }], status: "running", needs: "worker", created_at: new Date(Date.UTC(2026, 8, 1)).toISOString() });
    }
    if (now - since > 30 * 60_000) add({ key: `loom-notes-old-${r.id}`, who: "machine", person_id: r.id, title: `${r.full_name ?? "Someone"} said yes and the Loom notes are not in Adam's script yet`, detail: `${Math.round((now - since) / 60_000)} minutes since the yes. ${busy.has(r.id) ? "The Mac is writing them." : "The Mac has been asked to write them again."} Until then Today says the notes are being written and he can't record.` });
  }
} catch (e) { add({ key: "loom-notes-check", who: "machine", title: "The Loom-notes check could not run", detail: e instanceof Error ? e.message : String(e) }); }

// a reply on a card that is really Adam's own words, read off an inbox row ("… You: Hey Grant, I just made a video"): it stops their
// follow-ups and asks for an answer to nobody (13 Nov 2026, Grant Thorn)
{
  const { data: ins } = await db.from("messages").select("id,contact_id,body,occurred_at").eq("direction", "inbound").gte("created_at", new Date(now - 3 * 24 * H).toISOString()).limit(500);
  for (const m of (ins ?? []) as { id: string; contact_id: string; body: string | null }[]) {
    if (/(^|\s)(You|Du): /.test((m.body ?? "").slice(0, 200))) add({ key: `own-words-${m.id}`, who: "machine", person_id: m.contact_id, title: "A reply on a card is Adam's own message", detail: `message ${m.id}: "${(m.body ?? "").slice(0, 90)}": the inbox reader took his words for theirs; take it off the card` });
  }
}

// ── reports and the backlog ──────────────────────────────────────────────────────────────────────────────────────
try {
  const sent = JSON.parse(fs.readFileSync(path.join(APP, "reports-sent.json"), "utf8")) as Record<string, string>;
  if (baliHour() >= 9 && baliHour() <= 11 && sent.morning !== baliDay()) add({ key: `report-morning-${baliDay()}`, who: "machine", title: "The 08:00 report was not sent", detail: "The reports lane runs every 15 minutes from 08:00 Bali." });
  if (baliHour() >= 21 && baliHour() <= 23 && sent.evening !== baliDay()) add({ key: `report-evening-${baliDay()}`, who: "machine", title: "The 20:00 report was not sent", detail: "The reports lane runs every 15 minutes from 08:00 Bali." });
} catch { /* the first day: the lane makes the file */ }
for (const market of ["sv", "en"]) {
  try {
    const j = await hub<{ today?: { review?: boolean; approved?: boolean; overdue?: boolean; touches?: { ch: string; done: boolean; closed: boolean }[] }[] }>(`/api/send?market=${market}`);
    const late = (j.today ?? []).filter((i) => i.overdue && !(i.review && !i.approved) && (i.touches ?? []).some((t) => !t.done && !t.closed && ["email", "instagram", "facebook", "linkedin"].includes(t.ch))).length;
    if (late >= 25) add({ key: `backlog-${market}`, who: "machine", title: `${late} ${market === "sv" ? "Swedish" : "English"} messages are more than a day late`, detail: "More is due than the caps and hours send. Look at the caps, the lane hours and what fails." });
  } catch (e) { add({ key: `hub-${market}`, who: "machine", title: "The hub did not answer the health check", detail: String((e as Error).message).slice(0, 120) }); }
}

// ── words ready, no gift, nothing left to try (5 Dec 2026) ──────────────────────────────────────────────────────────
// 9 cards (4 right Swedes) sat "ready" up to 4 days with finished no-clip words: the hub puts a giftless card on noVideo and the approve lane only
// took breakdown-first ones. The approve lane now flips them (9eae873); this names any that still sit a day with no gift job queued or running.
try {
  const { data: bare } = await db.from("contacts").select("id,full_name,updated_at").eq("dream100", true).in("value_plan->>status", ["ready", "approved"]).not("value_plan->message->>body", "is", null).is("value_plan->>asset_url", null).is("value_plan->carousel->>ok_at", null).is("value_plan->>gift_first", null).not("disqualified", "is", true);
  const rows = (bare ?? []) as { id: string; full_name: string; updated_at: string }[];
  const busy = new Set<string>(rows.length ? (((await db.from("work_orders").select("contact_id").in("status", ["queued", "running"]).in("contact_id", rows.map((r) => r.id))).data ?? []) as { contact_id: string }[]).map((r) => r.contact_id) : []);
  const stuck = rows.filter((r) => !busy.has(r.id) && Date.now() - Date.parse(r.updated_at) > 86400_000);
  if (stuck.length) add({ key: "ready-no-gift-stranded", who: "machine", title: `${stuck.length} first messages written with no gift sit unsent over a day`, detail: `${stuck.slice(0, 8).map((r) => r.full_name).join(", ")}. The approve lane should make them breakdown-first (operator.mts approveLane); if they are still here it is not running.` });
} catch (e) { add({ key: "ready-no-gift-check", who: "machine", title: "The no-gift stranded check failed", detail: String(e).slice(0, 200) }); }

// ── who the machine is sending to (14 Nov 2026) ─────────────────────────────────────────────────────────────────
// Swedish had 14 yes of 44 messaged, English 2 of 72, and since the machine took over the sending 59 of its 61 first messages were English because
// the Swedish people had run out. Nothing said so: the day's counts looked fine. The stock and the week's mix are checked here.
try {
  const { loadScore } = await import("/Users/you/outreach-machine/lib/moves.ts");
  const score = await loadScore();
  const sv = score.find((x) => x.market === "sv"), en = score.find((x) => x.market === "en");
  const rate = (x?: { yes: number; messaged: number }) => (x && x.messaged ? `${x.yes} yes of ${x.messaged}` : "none messaged");
  if (sv && sv.left < 10) add({ key: "stock-sv", who: "machine", title: `${sv.left} Swedish people left to send to`, detail: `Swedish: ${rate(sv)}. English: ${rate(en)}. The sourcer has to bring Swedes with footage; ${sv.held} more wait for Adam's look.` });
  if (sv && en && en.week_messaged >= 20 && sv.week_messaged * 4 < en.week_messaged && sv.yes * en.messaged > 3 * en.yes * sv.messaged)
    add({ key: "mix-en", who: "machine", title: `This week's first messages: ${en.week_messaged} English, ${sv.week_messaged} Swedish`, detail: `The market that says yes is the one not being sent to. Swedish: ${rate(sv)}. English: ${rate(en)}.` });
} catch (e) { add({ key: "score", who: "machine", title: "The scoreboard could not be read", detail: String((e as Error).message).slice(0, 120) }); }

// An answer the writer marked to go by itself, handed back to Adam by the answers lane (25 Nov 2026: Millie's answer on Daniel Nash's thread
// sat on Today for 11 h because she wrote from a shared inbox). Nothing written for a prospect waits for his press: each one is a rule to fix.
{
  const back = op.filter((l) => /answers: .*(handed to Adam|handed back)/.test(l)).map((l) => l.replace(/^\S+\s+/, "").replace(/^answers: /, ""));
  if (back.length) add({ key: "answers-handed-back", who: "machine", title: `${back.length} answer${back.length === 1 ? "" : "s"} the machine wrote handed back to Adam in 24 h`, detail: `${back.slice(-4).join(" · ").slice(0, 600)}. Fix the rule in lib/email-reply.ts answerMailTo or the answers lane in operator.mts, then set the draft back to auto-warm.` });
}
// The Mac slept (22 Nov 2026: lid closed 12:41 Bali, charger out 12:56, then only dark wakes; no first-message lane ran 12:30–22:30 Bali, the
// Swedish lanes never opened, every hub call timed out). Nothing the machine can fix: a gap of 90+ min between operator lines in the last 12 h
// goes to Adam, with the power source, so he plugs in / opens the lid.
try {
  const tail = fs.readFileSync(path.join(LOGS, "operator.log"), "utf8").split("\n").slice(-1500);
  const ts = tail.map((l) => Date.parse(l.slice(0, 24))).filter((t) => Number.isFinite(t) && t > Date.now() - 12 * 3_600_000);
  let gap = 0, from = 0;
  for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] > gap) { gap = ts[i] - ts[i - 1]; from = ts[i - 1]; }
  if (gap >= 90 * 60_000) {
    const { execFileSync } = await import("node:child_process");
    const batt = (() => { try { return /Battery Power/.test(execFileSync("pmset", ["-g", "batt"], { encoding: "utf8" })); } catch { return false; } })();
    const bali = (t: number) => new Date(t).toLocaleTimeString("sv-SE", { timeZone: "Asia/Makassar", hour: "2-digit", minute: "2-digit" });
    add({ key: "mac-slept", who: "adam", title: `The machine stood still ${(gap / 3_600_000).toFixed(1)} h (${bali(from)}–${bali(from + gap)} Bali): the Mac slept`, detail: `Nothing was sent or read in that time.${batt ? " The Mac is on battery now: plug in the charger; with the lid closed on battery it sleeps whatever the machine does." : " Keep the charger in when the lid is closed."}` });
  }
} catch { /* no log yet */ }

// ── nobody slips: the ledger (14 Nov 2026) ──────────────────────────────────────────────────────────────────────
// lib/ledger works out, from each card alone, whose move it is and when the next thing is due: a second opinion on the sender, which had skipped the
// follow-ups after the Loom for a week (it read every yes as an unanswered message) while its own log said "0 touches due". A machine step long past
// due is reported here by name; a step that is Adam's and is not on his list is reported too; so is a message he approved that never went.
try {
  const { loadLedger } = await import("/Users/you/outreach-machine/lib/ledger.ts");
  const { loadMoves } = await import("/Users/you/outreach-machine/lib/moves.ts");
  const [{ summary, rows: ledgerRows }, moves] = await Promise.all([loadLedger(), loadMoves()]);
  // warm people first, each by name: someone who said yes and is not being followed up is the most expensive miss there is
  for (const r of summary.late.filter((x) => x.stage === "after" || x.stage === "breakdown"))
    add({ key: `late-${r.stage}-${r.id}`, who: "machine", person_id: r.id, title: `${r.name}: ${r.next.toLowerCase()} is ${r.late_h + (r.stage === "after" ? 30 : 14)} h late`, detail: "Someone past the yes is not getting their next message. Read sender.jsonl for their name to see why it is skipped or blocked." });
  const cold = summary.late.filter((x) => x.stage === "chasing");
  const firsts = cold.filter((x) => /^First message/.test(x.next)), fus = cold.filter((x) => !/^First message/.test(x.next));
  if (firsts.length >= 5) add({ key: "late-first", who: "machine", title: `${firsts.length} people have the first message on one platform and still wait for it on another`, detail: `More than a day late. ${firsts.slice(0, 6).map((x) => x.name).join(", ")}${firsts.length > 6 ? "…" : ""}. The first message goes on every platform the same day: look at the Instagram and Facebook lanes' hours, caps and misses.` });
  if (fus.length >= 5) add({ key: "late-followups", who: "machine", title: `${fus.length} follow-ups are more than a day late`, detail: `${fus.slice(0, 6).map((x) => `${x.name} (${x.next})`).join(", ")}${fus.length > 6 ? "…" : ""}.` });
  // a warm person did something hot (pressed the button again, watched the Loom and opened the calendar) and nothing has gone to them since: the Mac writes
  // the follow-up now, once per moment, so Today shows the words with "Send it" instead of a job to think about. If he never presses it, the sequence's own
  // follow-ups still go: this only adds a personal one on top.
  try {
    const askedFile = path.join(APP, "asked-followups.json");
    let asked: Record<string, string> = {}; try { asked = JSON.parse(fs.readFileSync(askedFile, "utf8")); } catch { asked = {}; }
    for (const m of moves.items.filter((x) => x.kind === "follow" && !x.card_id && !x.text && x.person_id && x.due_at)) {
      if (asked[m.person_id!] === m.due_at) continue;
      if (!DRY) { const r = await fetch(`${HUB}/api/people/${m.person_id}/talk`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "ask", hint: `[machine] ${m.title}. ${m.detail} Write the one personal follow-up for this moment, where they talk to Adam.`.slice(0, 1400) }) }).catch(() => null); if (!r?.ok) continue; }
      asked[m.person_id!] = m.due_at!;
    }
    if (!DRY) fs.writeFileSync(askedFile, JSON.stringify(asked));
  } catch { /* the next hour tries again */ }

  // ── 24 Nov 2026. Adam: "they have just piled up in the dashboard … I haven't even seen them … make this leak-proof." Three things waited on a
  // press that did not come; each is the machine's own job now, and what it writes goes out through the answers lane (source auto-warm) after
  // the conversation check. Asked once per moment (asked-followups.json).
  try {
    const askedFile = path.join(APP, "asked-followups.json");
    let asked: Record<string, string> = {}; try { asked = JSON.parse(fs.readFileSync(askedFile, "utf8")); } catch { asked = {}; }
    // the switch file is made once the hub runs the build that reads the "[machine]" hint (an older build would write these for his press)
    const asksOn = fs.existsSync(path.join(APP, "machine-asks-on"));
    const ask = async (id: string, key: string, hint: string): Promise<boolean> => {
      if (asked[key] || !asksOn) return false;
      if (!DRY) { const r = await fetch(`${HUB}/api/people/${id}/talk`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ action: "ask", hint: `[machine] ${hint}`.slice(0, 1400) }) }).catch(() => null); if (!r?.ok) return false; }
      asked[key] = new Date(now).toISOString();
      return true;
    };
    // (a) a follow-up after the Loom that the conversation check stopped. A REWRITE is sent by the sender itself now (orca-send.mts): an entry
    // from before that change is cleared so the next lane reads it again. A HOLD used to be read again every 72 h and nothing else happened
    // (Arvid Nash: "send one short link-free Instagram message where he replies" stood in the file for 4 days): the writer is asked for the
    // message the check says they need, or it says wait.
    const HELDF = path.join(APP, "conversation-held.json");
    let heldNow: Record<string, { name: string; at?: string; verdict?: string; words?: string | null; label?: string; body?: string; problems?: string[]; next_step?: string }> = {};
    try { heldNow = JSON.parse(fs.readFileSync(HELDF, "utf8")); } catch { heldNow = {}; }
    let cleared = 0; const askedFor: string[] = [];
    // 1 Dec 2026: an ask was keyed on the day the hold began, so the writer was asked ONCE; when it answered "wait" or wrote nothing that
    // passed, the follow-up after the Loom sat for ever (Arvid Nash's follow-up 4: stuck 30 Nov, asked once, 139 h late on 1 Dec). Adam's
    // rule is "never stop until no or booked": while the hold stands, the writer is asked again every 2 days.
    const again2d = Math.floor(now / (48 * H));
    for (const [k, h] of Object.entries(heldNow)) {
      const [id, , step] = k.split(":"); const n = Number(step);
      if (!(n >= 100 && n < 1000) || !h.at) continue;
      const age = now - Date.parse(h.at);
      // a rewrite that two more looks would not pass (orca-send marks it stuck): replaying the same chain every lane gets nowhere, the writer
      // writes a fresh message from the whole record instead. Any other parked rewrite is read again at the next lane.
      const stuck = (h as { stuck?: boolean }).stuck === true;
      if (h.verdict === "rewrite" && h.words && !stuck && age > 2 * H) { delete heldNow[k]; cleared++; continue; }
      if (h.verdict === "rewrite" && stuck && age < 7 * 24 * H
        && await ask(id, `stuck:${id}:${step}:${h.at.slice(0, 10)}:${again2d}`, `The follow-up "${h.label ?? "after the Loom"}" ("${String(h.body ?? "").slice(0, 200)}") was not sent, and neither was the check's rewrite ("${String(h.words).slice(0, 240)}"), because: ${(h.problems ?? []).slice(-3).join(" ")} What they need next, read from the whole conversation: ${h.next_step ?? ""} Write that ONE message with ONE ask, on the platform where they answer him. If it is too soon, status wait and no replies.`)) askedFor.push(h.name);
      if (h.verdict === "hold" && age > 6 * H && age < 7 * 24 * H
        && await ask(id, `hold:${id}:${step}:${h.at.slice(0, 10)}:${again2d}`, `The follow-up "${h.label ?? "after the Loom"}" ("${String(h.body ?? "").slice(0, 200)}") was not sent, because: ${(h.problems ?? []).slice(0, 3).join(" ")} What they need next, read from the whole conversation: ${h.next_step ?? ""} If that message should go now, write it, on the platform where they answer him. If it is too soon, status wait and no replies.`)) askedFor.push(h.name);
    }
    if (cleared && !DRY) fs.writeFileSync(HELDF, JSON.stringify(heldNow, null, 1));
    // (b) a Later day that has come ("vi kan höras efter den 10 december"): the check-in with two real times goes by itself, it is not a card
    const { data: dueTouches } = await db.from("touches").select("id,contact_id,label,due_at").eq("sequence_key", "manual").ilike("label", "Get back in touch%").in("status", ["pending", "claimed"]).lte("due_at", new Date(now).toISOString()).limit(50);
    for (const t of (dueTouches ?? []) as { id: string; contact_id: string; label: string; due_at: string }[]) {
      if (await ask(t.contact_id, `later:${t.id}`, `Their Later day has come (${String(t.due_at).slice(0, 10)}). ${t.label} Adam promised to be in touch now: write that check-in, with two concrete times for the 20-minute call.`)) askedFor.push(`check-in ${t.contact_id.slice(0, 8)}`);
    }
    // (e) quiet after an answer (25 Nov 2026). A cold person wrote, got an answer, and went quiet: an answer marks the rest of the cold
    // follow-ups skipped, so nothing else ever went (Rhys Ward wrote "Yep" on Facebook 17 Nov, was asked if he wanted the breakdown the same
    // day, and heard nothing for 8 days). After 3 quiet days the writer is asked once per answer for ONE short follow-up where they wrote;
    // it goes through the answers lane (auto-warm unless it is his). People past the yes have their own follow-ups and are not in this.
    try {
      const cold = ledgerRows.filter((r) => r.stage === "quiet" || (r.stage === "chasing" && (!r.due_at || Date.parse(r.due_at) < now - 24 * H)));
      if (cold.length) {
        const { data: msgs } = await db.from("messages").select("contact_id,direction,channel,body,occurred_at,created_at").in("contact_id", cold.map((r) => r.id))
          .in("direction", ["inbound", "outbound"]).neq("status", "draft").gte("created_at", new Date(now - 30 * 24 * H).toISOString()).limit(5000);
        // an inbox preview or an autoreply is not them writing
        const noise = /^\s*\d+ new messages?\s*$|unread notification|tack för ditt (mejl|mail)|autosvar|automatic reply|auto-?reply|out of (the )?office|frånvaro/i;
        for (const r of cold) {
          const ms = ((msgs ?? []) as { contact_id: string; direction: string; channel: string | null; body: string | null; occurred_at: string | null; created_at: string }[])
            .filter((m) => m.contact_id === r.id).map((m) => ({ ...m, t: Date.parse(m.occurred_at ?? m.created_at) })).sort((a, b) => a.t - b.t);
          const lastIn = [...ms].reverse().find((m) => m.direction === "inbound");
          if (!lastIn || noise.test(String(lastIn.body ?? ""))) continue;
          const out = ms.filter((m) => m.direction === "outbound" && m.t > lastIn.t);
          const lastOut = out.at(-1);
          if (!lastOut || now - lastOut.t < 3 * 24 * H || now - lastOut.t > 21 * 24 * H) continue;
          const ch = String(lastIn.channel ?? "").replace(/_dm$/, "");
          const day = (t: number) => new Date(t).toISOString().slice(0, 10);
          if (await ask(r.id, `quiet:${r.id}:${day(lastOut.t)}`, `They wrote on ${ch} on ${day(lastIn.t)} ("${String(lastIn.body ?? "").replace(/\s+/g, " ").slice(0, 240)}"), Adam answered on ${day(lastOut.t)} ("${String(lastOut.body ?? "").replace(/\s+/g, " ").slice(0, 300)}"), and nothing has come from them since (${Math.floor((now - lastOut.t) / (24 * H))} days). The cold follow-ups stopped when he answered, so nothing else is going to them. Write ONE short follow-up on ${ch}, built from Adam's last message. Never ask again a question Adam already asked them (25 Nov: Rhys Ward's draft re-asked 'want the breakdown?' a fourth time and the check held it): give one real finding from the record (Adam's notes, value_plan, the breakdown), never a claim about their profile or page that the record does not show, and end with an easy way in that is not the old question (\"It's ready whenever you want it.\"). If the record shows a no, a redirect already followed, an assistant who said they will pass it on and was answered, or a reason to wait, status wait and no replies.`)) askedFor.push(`quiet ${r.name}`);
        }
      }
    } catch (e) { add({ key: "quiet-after-answer-check", who: "machine", title: "The check for people who went quiet after an answer could not run", detail: e instanceof Error ? e.message : String(e) }); }
    if (!DRY) fs.writeFileSync(askedFile, JSON.stringify(asked));
    if (askedFor.length) console.log(`asked the writer for: ${askedFor.join(", ")}`);
  } catch (e) { add({ key: "machine-asks-check", who: "machine", title: "The check that turns held follow-ups and Later days into messages could not run", detail: e instanceof Error ? e.message : String(e) }); }

  // (d) a booked call whose invite does not reach everyone who decides, or that nobody has accepted (24 Nov 2026, the review of Mattias and
  // Tobias's Call 2: Mattias left before the price; the invite for the next call went to person-d7c1b@example.com only, not the Gmail she writes from,
  // not Mattias, and she had not accepted). The machine never edits an invite he sent, so it is one line for him, with what to add.
  try {
    const { googleAccessToken, googleCreds } = await import("/Users/you/outreach-machine/lib/google-oauth.ts");
    const creds = googleCreds();
    // A call whose time has passed with the account still saying "booked" (25 Nov 2026: Brandco's card said "booked" for a call two days gone,
    // put back by the old Cal.com booking after it had been cleared). Past a day, something is unrecorded: how the call went, a no-show, or a
    // move. The loop settles it from the recording and the chat; it is never left standing.
    {
      const { data: stale } = await db.from("accounts").select("id,name,contact_id,next_call_at,status").eq("kind", "prospect").in("status", ["call_booked", "sales_call_booked"])
        .lt("next_call_at", new Date(now - 24 * H).toISOString());
      for (const a of (stale ?? []) as { id: string; name: string; contact_id: string | null; next_call_at: string; status: string }[])
        add({ key: `call-passed-${a.id}`, who: "machine", title: `${a.name}: the account still says a call is booked, for ${a.next_call_at.slice(0, 10)}, which has passed`, detail: `Look for the recording (Fathom) and the chat: did it happen, was it missed, was it moved? Then set the account and the card to what is true (a held call moves the stage on; a missed one goes back to page_live with a Later day). A Cal.com booking counts once (lib/press-sync.ts), so it stays as set.`, person_id: a.contact_id });
    }
    const { data: calls } = await db.from("accounts").select("id,name,email,contact_id,next_call_at,google_event_id").eq("kind", "prospect").not("google_event_id", "is", null)
      .gte("next_call_at", new Date(now).toISOString()).lte("next_call_at", new Date(now + 8 * 24 * H).toISOString());
    if (creds && (calls ?? []).length) {
      const token = await googleAccessToken(creds);
      for (const a of (calls ?? []) as { id: string; name: string; email: string | null; contact_id: string | null; next_call_at: string; google_event_id: string }[]) {
        const res = await fetch(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(a.google_event_id)}`, { headers: { Authorization: `Bearer ${token}` } });
        const when = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(a.next_call_at)).replace(",", "");
        // the event behind a booked call is gone (24 Nov 2026, Brandco: the event for that evening's call was deleted two hours before it; the card still
        // said "call 18:20" and the only trace was the reminder lane quietly sending nothing)
        const gone = res.status === 404 || res.status === 410;
        if (!res.ok && !gone) continue;
        const ev = gone ? { status: "cancelled" } : (await res.json()) as { status?: string; attendees?: { email?: string; responseStatus?: string; self?: boolean }[] };
        if (ev.status === "cancelled") {
          add({ key: `call-gone-${a.id}`, who: "adam", person_id: a.contact_id ?? undefined, title: `${a.name}: the calendar event for the call ${when} Bali is gone`, detail: "It was deleted or cancelled, so no reminder goes and they hold no invite for that time. If the call is off, say so and the card is cleared. If it is on, put it back in the calendar with them as a guest." });
          continue;
        }
        const guests = (ev.attendees ?? []).filter((g) => !g.self && g.email).map((g) => ({ email: g.email!.trim().toLowerCase(), status: g.responseStatus ?? "needsAction" }));
        const declined = guests.filter((g) => g.status === "declined").map((g) => g.email);
        if (declined.length) add({ key: `call-declined-${a.id}`, who: "adam", person_id: a.contact_id ?? undefined, title: `${a.name}: ${declined.join(", ")} declined the invite for ${when} Bali`, detail: "No reminder goes to someone who declined. They wait to hear from you about a new time." });
        const { data: c } = a.contact_id ? await db.from("contacts").select("email,emails,value_plan").eq("id", a.contact_id).maybeSingle() : { data: null };
        // a booked call they have since said "not now" to (moved to Later) is no invite gap: the call is off, not short of a guest
        // (27 Nov 2026: Mattias + Tobias wrote "för tidigt för oss" and the report still said the Sunday invite missed Mattias's address)
        if ((c as { value_plan?: { later?: { until?: string } } } | null)?.value_plan?.later?.until) continue;
        const known = [...new Set([a.email, (c as { email?: string | null } | null)?.email, ...(((c as { emails?: string[] | null } | null)?.emails) ?? [])].filter((x): x is string => !!x && /@/.test(x)).map((x) => x.trim().toLowerCase()))];
        // a shared inbox (info@, support@) is not a person who decides
        const missing = known.filter((m) => !guests.some((g) => g.email === m) && !/^(info|hello|hej|kontakt|contact|support|cs|admin|office|team|booking|bokning)@/.test(m));
        const open = guests.filter((g) => g.status === "needsAction").map((g) => g.email);
        const hoursTo = (Date.parse(a.next_call_at) - now) / H;
        const parts = [missing.length ? `not on the invite: ${missing.join(", ")}` : "", open.length && hoursTo < 72 ? `not accepted yet: ${open.join(", ")}` : ""].filter(Boolean);
        if (parts.length) add({ key: `invite-${a.id}`, who: "adam", person_id: a.contact_id ?? undefined, title: `${a.name}: the invite for ${when} Bali does not reach everyone`, detail: `${parts.join("; ")}. Add them as guests on the calendar event yourself (the machine never edits an invite you sent).` });
      }
    }
  } catch (e) { add({ key: "invite-check", who: "machine", title: "The check on call invites could not run", detail: e instanceof Error ? e.message : String(e) }); }

  // (c) an answer that already went from his Gmail (by his hand, or from a chat session through the Gmail connector) is not on the record,
  // so its card stayed on Today as unanswered (24 Nov 2026: Company 029C's "send it to my Gmail" stood as "waiting 8 d" a day after the
  // mail had gone). Every waiting answer is looked up in his Sent folder; a mail to their addresses after they wrote closes the card.
  try {
    const waitingAnswers = moves.items.filter((x) => x.kind === "answer" && x.person_id && x.due_at);
    if (waitingAnswers.length) {
      const { sentTo } = await import("/Users/you/outreach-machine/lib/gmail.ts");
      const { data: ppl } = await db.from("contacts").select("id,full_name,email,emails,followups_to:value_plan->followups_to").in("id", waitingAnswers.map((x) => x.person_id!));
      const closedNow: string[] = [];
      for (const r of (ppl ?? []) as { id: string; full_name: string | null; email: string | null; emails: string[] | null; followups_to?: { email?: string | null } | null }[]) {
        const w = waitingAnswers.find((x) => x.person_id === r.id)!;
        const addrs = [r.email, ...(r.emails ?? []), r.followups_to?.email].filter((a): a is string => !!a && /@/.test(a));
        if (!addrs.length) continue;
        const sent = (await sentTo(addrs, w.due_at!, { cc: false })).filter((m) => Date.parse(m.at) > Date.parse(w.due_at!)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
        if (!sent) continue;
        if (!DRY) {
          const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", r.id).eq("direction", "outbound").eq("message_id", `gmail:${sent.id}`);
          if (!count) await db.from("messages").insert({ contact_id: r.id, channel: "email", direction: "outbound", status: "sent", source: "manual", subject: sent.subject || null, body: `(Sent from Gmail${sent.snippet ? `: ${sent.snippet.slice(0, 600)}` : ""})`, message_id: `gmail:${sent.id}`, occurred_at: sent.at });
          await db.from("messages").delete().eq("contact_id", r.id).eq("status", "draft").in("source", ["worker", "auto", "auto-warm"]).lt("created_at", sent.at);
        }
        closedNow.push(r.full_name ?? r.id);
      }
      if (closedNow.length) console.log(`answered from Gmail, card closed: ${closedNow.join(", ")}`);
    }
  } catch (e) { add({ key: "gmail-sent-check", who: "machine", title: "The look in Adam's Sent folder for answers he already sent could not run", detail: e instanceof Error ? e.message : String(e) }); }
  // what the ledger says is his must be on his list (the list is what he reads): a Loom, an answer, a call
  const listed = new Set(moves.items.map((m) => m.person_id).filter(Boolean));
  for (const r of summary.yours.filter((x) => ["loom", "answer", "booked"].includes(x.stage) && !listed.has(x.id) && !(x.stage === "booked" && Date.parse(x.due_at ?? "") - now > 48 * H)))
    add({ key: `unlisted-${r.stage}-${r.id}`, who: "machine", person_id: r.id, title: `${r.name}: "${r.next}" is his to do and is not on Your moves`, detail: "lib/ledger and lib/moves disagree about this person. Find which rule is wrong." });
} catch (e) { add({ key: "ledger", who: "machine", title: "The ledger could not be read", detail: String((e as Error).message).slice(0, 160) }); }
// a made video whose first message is still held after two days (19 Nov 2026: 55 English people sat behind clip warnings, a parked order or a
// failed render for up to 16 days while new people a day was ~5). The approve lane fixes once and then approves; anything older is a leak.
try {
  const { data: held } = await db.from("contacts").select("id,full_name,value_plan->>status,value_plan->>prepared_at,value_plan->>clip_note,value_plan->>asset_url,value_plan->>sent_at,value_plan->>queued_at")
    .eq("dream100", true).in("value_plan->>status", ["ready", "failed"]).is("value_plan->>sent_at", null).not("tags", "cs", "{test}").not("tags", "cs", "{rejected}").or("disqualified.is.null,disqualified.eq.false").limit(1000);
  // a disqualified or rejected card is off the board: its failed video is never made again, so it is no held first message (25 Nov 2026:
  // Neil Rask, disqualified, kept this said every hour though the retry rule above already skips him)
  const old = ((held ?? []) as { id: string; full_name: string | null; status: string; prepared_at: string | null; clip_note: string | null; asset_url: string | null; queued_at: string | null }[])
    .filter((c) => (c.status === "ready" ? !!c.asset_url : true) && now - Date.parse(c.prepared_at ?? c.queued_at ?? "") > 48 * H);
  if (old.length) add({ key: "first-held-2d", who: "machine", title: `${old.length} first message${old.length === 1 ? "" : "s"} held more than 2 days`, detail: `${old.slice(0, 8).map((c) => `${c.full_name} (${c.status === "failed" ? "video failed" : c.clip_note ? "clip warning" : "not approved"})`).join(", ")}${old.length > 8 ? "…" : ""}. One fix, then approve (operator approve lane); a failed video gets one more Prepare value.` });
} catch (e) { add({ key: "first-held-check", who: "machine", title: "The held-first-messages check could not run", detail: String((e as Error).message).slice(0, 120) }); }
// approved but sent on no platform at all after two days (25 Nov 2026: the late-first check above only sees people who had it on one platform
// and not another; someone with nothing sent anywhere was invisible). A LinkedIn invite still waiting under 7 days is the message on its way.
try {
  const { data: appr } = await db.from("contacts").select("full_name,value_plan->>approved_at,value_plan->>li_invited_at,value_plan->>li_accepted_at,value_plan->>sent_on")
    .eq("dream100", true).eq("value_plan->>status", "approved").is("value_plan->>sent_at", null).not("tags", "cs", "{test}").not("tags", "cs", "{rejected}").or("disqualified.is.null,disqualified.eq.false").limit(500);
  const late = ((appr ?? []) as { full_name: string | null; approved_at: string | null; li_invited_at: string | null; li_accepted_at: string | null; sent_on: string | null }[])
    .filter((c) => now - Date.parse(c.approved_at ?? "") > 48 * H && (!c.sent_on || c.sent_on === "{}"))
    .filter((c) => !(c.li_invited_at && !c.li_accepted_at && now - Date.parse(c.li_invited_at) < 7 * 24 * H));
  if (late.length) add({ key: "approved-unsent", who: "machine", title: `${late.length} approved first message${late.length === 1 ? "" : "s"} sent on no platform after 2 days`, detail: `${late.slice(0, 8).map((c) => `${c.full_name} (approved ${String(c.approved_at).slice(5, 10)}${c.li_invited_at ? `, LinkedIn invite ${String(c.li_invited_at).slice(5, 10)} not accepted` : ""})`).join(", ")}. Find a platform the sender can reach (contact finder), or close the card.` });
} catch (e) { add({ key: "approved-unsent-check", who: "machine", title: "The approved-but-unsent check could not run", detail: String((e as Error).message).slice(0, 120) }); }
// Someone Adam removed himself as not a fit is back as a yes or a Loom owed (1 Dec 2026, Folke Ward: "I told you to remove him"):
// take him off again at once; a reply stays on the card, nothing starts.
try {
  const { data: back } = await db.from("contacts").select("id,full_name").contains("tags", ["not-a-fit"]).in("value_plan->>status", ["yes", "loom_owed", "page_live", "ready", "approved"]);
  for (const c of back ?? []) {
    const { takeOffBoard } = await import("/Users/you/outreach-machine/lib/value-actions.ts");
    await takeOffBoard(c.id, "Back on the board after Adam removed him as not a fit: taken off again by health.");
    add({ key: `not-a-fit-back-${c.id}`, who: "machine", person_id: c.id, title: `${c.full_name} was back on the board after Adam removed him: taken off again`, detail: "Find what put him back (a reply reader, a press, a hand action) and make it respect the not-a-fit tag." });
  }
} catch (e) { add({ key: "not-a-fit-check", who: "machine", title: "The removed-by-Adam check could not run", detail: String((e as Error).message).slice(0, 120) }); }
// an accepted LinkedIn request whose first LinkedIn message is still owed an hour later (19 Nov 2026: the two yeses that day pressed 1–2 min after
// the LinkedIn message; before li_accept the message came a median 27 h after the accept was seen). li_accept (com.outreach.liaccept, every 10 min) sends it.
try {
  const { data: acc } = await db.from("contacts").select("id,full_name,value_plan").eq("dream100", true).not("value_plan->>li_accepted_at", "is", null)
    .in("value_plan->>status", ["approved", "sent"]).gte("value_plan->>li_accepted_at", new Date(now - 3 * 24 * H).toISOString()).limit(300);
  const late = ((acc ?? []) as { id: string; full_name: string | null; value_plan: Record<string, any> }[]).filter((r) => { const v = r.value_plan ?? {}; const d = v.cadence?.done?.["0:linkedin"];
    return !(d && !d.skipped) && !v.sent_on?.linkedin && !(v.closed_channels ?? []).includes("linkedin") && now - Date.parse(v.li_accepted_at) > H; });
  if (late.length) add({ key: "li-accept-late", who: "machine", title: `${late.length} LinkedIn accept${late.length === 1 ? "" : "s"} without the first LinkedIn message after 1 h`, detail: `${late.slice(0, 8).map((r) => r.full_name).join(", ")}. li_accept should send within ~10 min: read the li_accept lines in operator.log and ~/Library/Logs/outreach/liaccept.launchd.log.` });
} catch (e) { add({ key: "li-accept-check", who: "machine", title: "The LinkedIn accept check could not run", detail: String((e as Error).message).slice(0, 120) }); }
// a message he pressed "Send it" on that has not gone after half a day: his to send by hand, with the words (the yours lane pushes it)
try {
  const { data: stuck } = await db.from("messages").select("id,contact_id,channel,body,occurred_at,created_at,contacts(full_name)").eq("status", "draft").eq("source", "approved").limit(100);
  for (const m of (stuck ?? []) as unknown as { id: string; contact_id: string; channel: string; body: string | null; occurred_at: string | null; created_at: string; contacts?: { full_name?: string | null } | null }[]) {
    const age = now - Date.parse(m.occurred_at ?? m.created_at);
    if (age > 14 * H) add({ key: `approved-stuck-${m.id}`, who: "adam", person_id: m.contact_id, title: `Your message to ${m.contacts?.full_name ?? "someone"} did not go out: send it by hand`, detail: `You pressed Send it ${Math.round(age / H)} h ago and the machine could not send it on ${m.channel.replace(/_dm$/, "")}. The words are on their card.` });
  }
} catch (e) { add({ key: "approved-check", who: "machine", title: "The approved-messages check could not run", detail: String((e as Error).message).slice(0, 120) }); }

// ── his decisions from Today that the Mac can act on by itself (table decisions) ────────────────────────────────
// "Done, they are off" on the Instagram read-receipts card: the switch file the readers look for is made here, so he never tells anyone in a chat.
try {
  const { data: dec } = await db.from("decisions").select("key,answer,applied_at").not("answered_at", "is", null).is("applied_at", null).limit(50);
  for (const d of (dec ?? []) as { key: string; answer: string | null }[]) {
    if (d.key === "ig-receipts") {
      const flag = path.join(APP, "ig-read-receipts-off");
      if (d.answer === "done" && !DRY) { if (!fs.existsSync(flag)) fs.writeFileSync(flag, new Date().toISOString()); await db.from("decisions").update({ applied_at: new Date().toISOString(), applied_note: "The machine now opens the chats it could not place by name and reads warm people's chats every two hours." }).eq("key", d.key); }
      if (d.answer === "later" && !DRY) await db.from("decisions").update({ applied_at: new Date().toISOString(), applied_note: "Left as it is: a reply from someone whose Instagram name is not on their card can still be missed." }).eq("key", d.key);
    }
    // The Swedes for whom no video could be made (decision "sv-no-video", 16 Nov 2026): on his yes each of them is allowed to go out without
    // one (the same switch the "No video" button sets, /api/send no_video_ok), with the words he was shown on the card. On his no they stay held.
    if (d.key === "sv-no-video" && !DRY) {
      if (d.answer === "yes") {
        const { data: held } = await db.from("contacts").select("id,full_name,value_plan").eq("dream100", true).eq("market", "sv").in("value_plan->>status", ["ready", "approved"]);
        const names: string[] = [];
        for (const c of (held ?? []) as { id: string; full_name: string | null; value_plan: Record<string, any> | null }[]) {
          const v = c.value_plan ?? {};
          if (v.asset_url || v.no_video_ok_at || v.sent_at) continue;
          const r = await fetch(`${HUB}/api/send`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ id: c.id, action: "no_video_ok" }) }).catch(() => null);
          if (r?.ok) names.push(c.full_name ?? "someone");
        }
        await db.from("decisions").update({ applied_at: new Date().toISOString(), applied_note: names.length ? `The first message without a video goes to ${names.join(", ")} in Swedish daytime, with the follow-ups you saw.` : "Nobody was waiting without a video any more." }).eq("key", d.key);
      }
      if (d.answer === "no") await db.from("decisions").update({ applied_at: new Date().toISOString(), applied_note: "They stay held: nothing is sent to anyone without a video." }).eq("key", d.key);
    }
  }
  // a decision of his that nobody has acted on for a day is the machine's failure, not his
  const { data: waiting } = await db.from("decisions").select("key,question,answered_at").not("answered_at", "is", null).is("applied_at", null).lt("answered_at", new Date(now - 24 * H).toISOString()).limit(20);
  for (const d of (waiting ?? []) as { key: string; question: string }[]) add({ key: `decision-unapplied-${d.key}`, who: "machine", title: `His answer to "${d.question.slice(0, 60)}" has not been acted on for a day`, detail: "Read the decisions table and do what he chose, then stamp applied_at with what was done." });
} catch (e) { add({ key: "decisions", who: "machine", title: "The decisions could not be read", detail: String((e as Error).message).slice(0, 120) }); }

// ── out ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// ── New clients: nobody gets stuck between "yes" and the first weekly call (14 Nov 2026) ──
// The client walks five steps in their portal; each of these is a place where it can stop
// without anyone noticing: signed with no payable invoice, an invoice past its date, a step
// untouched for two days, a Stripe draft that still shows the wrong seller.
try {
  const { data: obs } = await db.from("client_onboarding").select("account_id,sent_at,details_at,signed_at,invoices,uploads_done_at,call_booked_at").not("sent_at", "is", null);
  const ids = (obs ?? []).map((o: any) => o.account_id);
  const { data: accts } = ids.length ? await db.from("accounts").select("id,name").in("id", ids) : { data: [] as any[] };
  const nameOf = new Map((accts ?? []).map((a: any) => [a.id, a.name]));
  const today = new Date().toISOString().slice(0, 10);
  for (const o of (obs ?? []) as any[]) {
    const name = nameOf.get(o.account_id) ?? "A client";
    const inv = (o.invoices ?? []) as any[];
    const first = inv.find((i) => i.n === 1);
    const paid = first?.status === "paid";
    if (o.signed_at && !paid && first?.status !== "open" && now - Date.parse(o.signed_at) > H / 2)
      add({ key: `onb-no-invoice-${o.account_id}`, who: "adam", title: `${name} signed but has no invoice to pay`, detail: "Invoice 1 never became payable in Stripe. Open their Onboarding tab and rebuild the drafts." });
    for (const i of inv) if (i.status === "open" && i.dueOn < today && (Date.parse(today) - Date.parse(i.dueOn)) / 86400_000 > 10)
      add({ key: `onb-overdue-${o.account_id}-${i.n}`, who: "adam", title: `${name}: instalment ${i.n} is more than 10 days late`, detail: "The agreement says work pauses until it is paid. Check Nordea for a transfer first, then mark it paid on their Onboarding tab." });
    const last = Math.max(...[o.sent_at, o.details_at, o.signed_at, first?.paidAt, o.uploads_done_at, o.call_booked_at].filter(Boolean).map((x: string) => Date.parse(x)));
    const done = paid && o.uploads_done_at && o.call_booked_at;
    if (!done && now - last > 48 * H)
      add({ key: `onb-stalled-${o.account_id}`, who: "adam", title: `${name} has not moved in their onboarding for two days`, detail: !o.signed_at ? "Not signed yet." : !paid ? "Signed, not paid." : !o.call_booked_at ? "Paid, weekly call not booked." : "Paid, nothing uploaded." });
  }
} catch (e) { add({ key: "onb-check", who: "machine", title: "The onboarding check could not run", detail: String(e).slice(0, 200) }); }

// 2 Dec 2026: the carousel maker could not find yt-dlp (not on the worker's PATH), so every video still failed as "no stream ()" with no error and
// T5 made 0 of 5 carousels. Empty-error misses in the worker log, with no still taken since, mean a tool the worker calls is missing.
try {
  const lines = tailLines("/tmp/outreach-dashboard.log", 2_000_000);
  const lastOk = lines.map((l, i) => (/video stills: [1-9]\d* from/.test(l) ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  const blind = lines.slice(lastOk + 1).filter((l) => /video stills [\w-]{11}: no stream \(\)/.test(l)).length;
  if (blind >= 3) add({ key: "video-stills-blind", who: "machine", title: `${blind} carousel video stills failed with no error since the last one that worked`,
    detail: "The worker could not run yt-dlp at all (an empty error is a missing tool, not a bad video). Check the PATH the worker gives sh() in lib/worker/carousel-jobs.ts (SH_ENV) and that the 3007 build has it." });
} catch { /* no worker log */ }

// 3 Dec 2026 (T46): the non-stop finder's Norway lane (tag t32-lane31) filed 6 Norwegians as "Sweden", so the test could not count them.
// A Dream 100 card whose own site is .no/.dk but whose country says Sweden means the finder's country rule broke again.
try {
  // Adam, 25 Nov 2026: "No Norway/Denmark." The night runs of 3 Dec opened both anyway (T46/T47); any such card on the board is a leak.
  const { data: nordic } = await db.from("contacts").select("id,full_name,country,website").eq("dream100", true).eq("market", "sv").or("country.ilike.%norway%,country.ilike.%denmark%,website.ilike.%.no/%,website.ilike.%.dk/%").limit(50);
  const wrong = (nordic ?? []).filter((c: { country: string | null; website: string | null }) => /norw|denmark/i.test(c.country ?? "") || /\.(no|dk)(\/|$)/i.test(c.website ?? ""));
  if (wrong.length) add({ key: "nordic-on-board", who: "machine", title: `${wrong.length} Norwegian/Danish card(s) on the board: ${wrong.slice(0, 4).map((c: { full_name: string }) => c.full_name).join(", ")}`,
    detail: "Adam 25 Nov: no Norway/Denmark. Take them off (dream100 false, tag rejected + outside-market) before anything is sent; check source.mts's Swedish gate." });
} catch (e) { add({ key: "nordic-check", who: "machine", title: "The Nordic country check could not run", detail: String(e).slice(0, 200) }); }

const file = path.join(APP, "health.json");
let before: { issues?: Issue[] } = {};
try { before = JSON.parse(fs.readFileSync(file, "utf8")); } catch { before = {}; }
const fresh = issues.filter((i) => !(before.issues ?? []).some((b) => b.key === i.key));
if (!DRY) {
  fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), issues }, null, 1));
  // only what Adam can fix goes on his list; it leaves the list when the check no longer finds it
  const mf = path.join(APP, "moves-machine.json");
  let items: { kind: string; title: string; detail: string; at: string; person_id?: string | null }[] = [];
  try { items = JSON.parse(fs.readFileSync(mf, "utf8")); } catch { items = []; }
  const mine = issues.filter((i) => i.who === "adam");
  const kept = items.filter((x) => !reachedElsewhere.has(x.kind) && (!x.kind.startsWith("health-") || mine.some((i) => `health-${i.key}` === x.kind)));
  for (const i of mine) if (!kept.some((x) => x.kind === `health-${i.key}`)) kept.push({ kind: `health-${i.key}`, title: i.title, detail: i.detail, at: new Date().toISOString(), person_id: i.person_id ?? null });
  if (JSON.stringify(kept) !== JSON.stringify(items)) fs.writeFileSync(mf, JSON.stringify(kept, null, 1));
}
for (const i of fresh) console.log(`new: [${i.who}] ${i.title} · ${i.detail}`);
console.log(`health: ${issues.length ? `${issues.length} issue${issues.length === 1 ? "" : "s"} (${fresh.length} new): ${issues.map((i) => i.title).join("; ").slice(0, 400)}` : "nothing wrong"}`);
