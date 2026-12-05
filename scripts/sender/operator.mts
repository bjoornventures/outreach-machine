// The operator: Adam's whole outreach day, done by the machine in his own logged-in Orca browser (his decision, 10-11 Nov 2026).
// One loop, one tab at a time, human pace. Every few minutes it looks at the clock and the caps and runs the next lane that is due:
//   approve   first messages whose clip passed the gates go live without his tap (a clip with a warning still waits for him)
//   email     the sender writes first emails and follow-ups in his Gmail            (all day; Swedish in Swedish office hours)
//   instagram the sender writes the DMs due today                                   (Bali 09-21, caps, 4-12 min apart)
//   facebook  the same on Messenger                                                 (Bali 09-21)
//   linkedin  messages to people who accepted, when their touch is due              (Bali 09-21)
//   li_sync   reads his LinkedIn connections and sent invitations into the hub      (accepted / invited, every 3 h)
//   li_connect sends connection requests, no note, to the day's connect list        (Bali 07-23, up to 6 a run)
//   li_inbox  reads the LinkedIn messaging list for answers from prospects          (every 3 h)
//   fb_inbox  reads the Messenger list for answers from prospects                   (every 2 h)
// Gmail answers are read by the worker's own 5-minute tick (lib/value-mail.ts). WhatsApp is never touched.
// An answer is classified (lib/email-reply.ts: an explicit yes → the Looms tab; a clear no → off the list; anything else → the card says
// "they wrote back, what is it?" and the Mac drafts the reply for Adam's one tap). The sender never reads; this reads, and never sends.
//
//   npx tsx scripts/sender/operator.mts            # the loop (launchd: com.outreach.operator)
//   npx tsx scripts/sender/operator.mts --once li_sync   # one lane, now, then exit (also: --dry to read without writing)
// Kill switch: ~/Library/Application Support/outreach/sender.STOP (shared with the sender).
// One lane resting: ~/Library/Application Support/outreach/pause-<lane> (e.g. pause-facebook), optionally holding the last Bali date it rests.
import { createHmac } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { matchRow, matchStart } from "./row-match.mts";
import { browser, backend } from "./browser.mts";
import os from "node:os";
import path from "node:path";

const ROOT = "/Users/you/outreach-machine";
const { loadEnv } = await import(`${ROOT}/scripts/_env.mjs`);
loadEnv(ROOT);
const { readReply } = await import(`${ROOT}/lib/email-reply.ts`);
const { db } = await import(`${ROOT}/lib/db.ts`);
const { paneJs, fbMessagesUrl, bubblesJs, lastInbound, bubblesAreThem, labelTime } = await import(`${ROOT}/scripts/sender/thread-gate.mts`);
const { alert, cardUrl } = await import(`${ROOT}/scripts/sender/alert.mts`);

const args = process.argv.slice(2);
const flag = (k: string) => args.includes(`--${k}`);
const opt = (k: string, d: string) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const ONCE = opt("once", "");
const DRY = flag("dry");
const HUB = process.env.SENDER_HUB ?? "http://127.0.0.1:3007";
const ORCA = process.env.ORCA_CLI_COMMAND ?? "/Applications/Orca.app/Contents/Resources/bin/orca";
const CYCLE_MIN = Number(process.env.OPERATOR_CYCLE_MIN ?? 5);

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const STOP = path.join(APP, "sender.STOP");
const REMINDERS_JOB = path.join(os.homedir(), "Library", "LaunchAgents", "com.outreach.reminders.plist");
// The breakdown after his Loom has its own every-minute job too (Adam, 14 Nov 2026: "The Loom goes out as soon as possible … right after
// recording". Brandco's sat behind a 30-minute Facebook send run, and the lane itself came round every ten minutes). The sender works in its own
// tab, so it runs beside whatever lane is going.
/** Lanes that run from their own every-minute job (com.outreach.reminders, com.outreach.breakdown): they log only when they send or fail, and leave
 *  the operator's state alone. Each run writes a beat; the loop leaves the lane to its job while that beat is fresh, and takes it back when the
 *  job has been silent for five minutes, so a job that is not loaded never means "nothing sends it". */
const MINUTE_JOBS = ["reminders", "breakdown", "li_accept"];
const jobBeat = (name: string) => path.join(os.homedir(), "Library", "Application Support", "outreach", `job-beat-${name}`);
// li_accept's job runs every 10 minutes, the others every minute: silent for 1.5 intervals = the loop takes the lane back
const jobAlive = (name: string): boolean => { try { return Date.now() - Date.parse(fs.readFileSync(jobBeat(name), "utf8")) < (name === "li_accept" ? 15 : 5) * 60_000; } catch { return false; } };
const STATE = path.join(APP, "operator-state.json");
const LOG = path.join(os.homedir(), "Library", "Logs", "outreach", "operator.log");
fs.mkdirSync(APP, { recursive: true }); fs.mkdirSync(path.dirname(LOG), { recursive: true });

// ── caps and windows (Bali hours). Cautious on purpose: his LinkedIn has six restrictions. ───────────────────────────
// Adam, 11 Nov: "I've been sending 50 DMs per day and also follow-ups … we just have to make sure that it looks like a human." The caps count first
// messages and follow-ups together; LinkedIn connects stay under its ~100-a-week limit.
// email: 25 first emails to new people + 30 follow-ups as replies in the thread (23 Nov 2026); orca-send.mts keeps the two apart (CAPS.email, CAPS.email_fu)
const CAP = { email: 55, instagram: 50, facebook: 30, linkedin: 25, connects: Number(process.env.LI_CONNECT_CAP ?? 15), approve: 60 };
type Lane = { name: string; window: [number, number]; everyMin: number; run: () => Promise<string> };

const baliDay = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const baliHour = (d = new Date()) => Number(d.toLocaleTimeString("sv-SE", { timeZone: "Asia/Makassar", hour: "2-digit", hour12: false }).slice(0, 2));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = (minS: number, maxS: number) => sleep((minS + Math.random() * (maxS - minS)) * 1000);
const log = (line: string) => { const row = `${new Date().toISOString()} ${line}`; fs.appendFileSync(LOG, row + "\n"); console.log(row); };

type State = { day: string; lanes: Record<string, { lastAt?: string; today: number }>; seen: Record<string, string>; seenAt?: Record<string, string>; nudged?: Record<string, string>; quietSince?: Record<string, string>; answered?: Record<string, Record<string, number>> };
function readState(): State {
  // a new day starts the lanes and the day's counts again, but keeps what outlives a day: the moves already pushed (13 Nov 2026: dropping them at
  // midnight re-learned the list silently, so a move that came in then was never pushed) and LinkedIn's connect misses
  try {
    const s = JSON.parse(fs.readFileSync(STATE, "utf8")) as State & { pushedMoves?: Record<string, string>; liMiss?: Record<string, { n: number; at: string }> };
    if (s.day === baliDay()) return { ...s, seen: s.seen ?? {} };
    const fresh = (o: Record<string, string> | undefined, days = 14) => Object.fromEntries(Object.entries(o ?? {}).filter(([, at]) => Date.now() - Date.parse(at) < days * 86_400_000));
    // 25 Nov 2026: what has been SAID to him outlives a day too. `nudged` was dropped at midnight, so every morning at 08:16 all seven "Record X's
    // Loom" pushes came again, the day after the rule "a Loom owed is said once" went in. With it: how long a machine fault has lasted, and when
    // each reply was seen.
    const kept = { ...(s.nudged ? { nudged: fresh(s.nudged, 120) } : {}), ...(s.quietSince ? { quietSince: fresh(s.quietSince, 14) } : {}), ...(s.seenAt ? { seenAt: fresh(s.seenAt, 120) } : {}) };
    return { day: baliDay(), lanes: {}, seen: s.seen ?? {}, ...kept, ...(s.pushedMoves ? { pushedMoves: fresh(s.pushedMoves) } : {}), ...(s.liMiss ? { liMiss: s.liMiss } : {}), ...((s as { machineMirror?: string }).machineMirror ? { machineMirror: (s as { machineMirror?: string }).machineMirror } : {}) } as State;
  } catch { return { day: baliDay(), lanes: {}, seen: {} }; }
}
let state = readState();
const saveState = () => { if (!DRY) fs.writeFileSync(STATE, JSON.stringify(state)); };
const lane = (n: string) => (state.lanes[n] ??= { today: 0 });

// ── hub ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
if (!secret) { console.error("no SESSION_SECRET/APP_PASSWORD"); process.exit(1); }
const cookie = `outreach_session=ok.${createHmac("sha256", secret).update("ok").digest("hex")}`;
// The hub restarts for a few seconds whenever a session ships, and its first answers after a restart can be 500s: a connection error or a 5xx is tried
// again for about a minute before a lane gives up (14 Nov 2026: a reply read off an inbox was lost to "/api/send → 500" right after a restart). A 4xx is an answer.
// 28 Nov 2026: the Mac lost its connection for ~7 h; every hub call still tried 9 times at 90 s (up to 15 min a call), so the "yours" lane alone
// held the loop 4 h 20 min (03:35–07:56 UTC) and no send lane ran all day. Now one call gives up after 3 minutes of trying, and once a call has
// given up the hub counts as down for 10 minutes: every call in that time fails at once, so the lanes that need no hub (the sends) still run.
let hubDownUntil = 0;
async function hub<T>(pathname: string, init?: RequestInit): Promise<T> {
  if (Date.now() < hubDownUntil) throw new Error(`${pathname}: the hub is not answering (resting until ${new Date(hubDownUntil).toISOString().slice(11, 16)} UTC)`);
  const started = Date.now();
  let last: unknown = null;
  for (let i = 0; i < 9 && (i === 0 || Date.now() - started < 3 * 60_000); i++) {
    try {
      // 21 Nov 2026: a hub call with no timeout held the reminders lane 95 min (04:52–06:27 UTC) and every lane behind it: 90 s per try.
      const r = await fetch(`${HUB}${pathname}`, { signal: AbortSignal.timeout(90_000), ...init, headers: { cookie, "content-type": "application/json", ...(init?.headers ?? {}) } });
      if (r.ok) return (await r.json()) as T;
      const err = new Error(`${pathname} → ${r.status}`);
      if (r.status < 500) throw Object.assign(err, { final: true });
      last = err;
    } catch (e) {
      if ((e as { final?: boolean }).final) throw e;
      last = e;
    }
    await new Promise((res) => setTimeout(res, Math.min(12_000, 2_000 * (i + 1))));
  }
  hubDownUntil = Date.now() + 10 * 60_000;
  log(`hub down: ${pathname} gave no answer for ${Math.round((Date.now() - started) / 1000)} s; hub calls rest 10 min`);
  throw last instanceof Error ? last : new Error(`${pathname}: the hub did not answer`);
}
const post = (pathname: string, body: object, method = "POST") => (DRY ? Promise.resolve({ dry: true }) : hub(pathname, { method, body: JSON.stringify(body) }));

type Person = { id: string; name: string; market: string; linkedin?: string | null; status?: string; ig?: string | null; fb?: string | null; chatNames?: Record<string, string> | null };
type Lists = { people: Person[]; connect: { id: string; name: string; href: string; market: string }[]; invited: { id: string; name: string; href: string; market: string }[]; today: Record<string, unknown>[] };
const norm = (s: string) => (s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
const slugOf = (href: string) => { try { return decodeURIComponent((href ?? "").replace(/\?.*$/, "").replace(/\/+$/, "").split("/in/")[1] ?? "").toLowerCase(); } catch { return ""; } };
let lists: Lists = { people: [], connect: [], invited: [], today: [] };
async function loadLists(): Promise<Lists> {
  const out: Lists = { people: [], connect: [], invited: [], today: [] };
  for (const market of ["en", "sv"]) {
    const j = await hub<Record<string, unknown>>(`/api/send?market=${market}`);
    for (const c of (j.connect as Lists["connect"]) ?? []) out.connect.push({ ...c, market });
    for (const c of (j.invited as Lists["invited"]) ?? []) out.invited.push({ ...c, market });
    for (const i of (j.today as Record<string, unknown>[]) ?? []) out.today.push({ ...i, market });
  }
  // everyone on the Dream 100, straight from the database: the people API pages, and a reply can come from anyone ever messaged
  const { data } = await db.from("contacts").select("id,full_name,market,linkedin_url,instagram_handle,facebook_url,value_plan->>status,chat_names:value_plan->chat_names").eq("dream100", true).limit(2000);
  for (const p of (data ?? []) as { id: string; full_name: string | null; market: string | null; linkedin_url: string | null; instagram_handle: string | null; facebook_url: string | null; status: string | null; chat_names: Record<string, string> | null }[])
    out.people.push({ id: p.id, name: p.full_name ?? "", market: p.market ?? "sv", linkedin: p.linkedin_url, status: p.status ?? undefined, ig: p.instagram_handle, fb: p.facebook_url, chatNames: p.chat_names });
  lists = out;
  return out;
}
const byName = () => { const m = new Map<string, Person>(); for (const p of lists.people) if (p.name) m.set(norm(p.name), p); return m; };
/** Who a chat row is, from the name it shows (scripts/sender/row-match.mts: remembered chat names, full names anywhere in the row, the handle). */
const personOfRow = (display: string): Person | undefined => matchRow(display, lists.people);
/** Their Facebook chat id or username, from the card's link (the inbox lists chats by it). */
const fbIdOf = (p: Person): string | null => { try { return p.fb ? (fbMessagesUrl(p.fb) ?? "").match(/\/messages\/t\/([^/]+)/)?.[1] ?? null : null; } catch { return null; } };
const byLiSlug = () => { const m = new Map<string, Person>(); for (const p of lists.people) if (p.linkedin) m.set(slugOf(p.linkedin), p); return m; };

// ── orca: one tab, opened at the start of a lane and closed at its end ───────────────────────────────────────────────
type OrcaResult = { ok: boolean; result?: Record<string, unknown>; error?: unknown };
// every browser step goes through the machine's browser door (browser.mts): Orca's built-in browser, or the machine's own Chrome
const orca = (...a: string[]): OrcaResult => browser(...a) as OrcaResult;
let PAGE = "";
/**
 * Orca is the machine's browser: closed, nothing is sent and no inbox is read. The machine uses it while it is open and NEVER opens it
 * (Adam, 16 Nov 2026: "Fix it so that orca doesn't get opened all the time, as soon as I quit it it gets reopened. I wanna uninstall it").
 * From 14 to 16 Nov it was reopened within a minute of being quit, by a launchd job and by this function; both are gone. A closed browser is
 * said once on his moves, the lanes that need it wait without failing, and Today says the machine is waiting for its browser.
 */
/** The app runs AND has a window: with its window closed it still answers `tab list` and then refuses every new tab (14 Nov 2026). */
const orcaReady = (): boolean => { const st = orca("status").result as { app?: { running?: boolean; desktopWindowStatus?: string }; runtime?: { reachable?: boolean } } | undefined; return st?.app?.running === true && st.app.desktopWindowStatus === "available" && st.runtime?.reachable !== false && orca("tab", "list").ok === true; };
/** T3 Code's own process is running (with or without the machine's browser port). */
function t3Running(): boolean { try { return execFileSync("ps", ["-axo", "command="], { encoding: "utf8" }).split("\n").some((l) => /T3 Code \(Beta\)\.app\/Contents\/MacOS\/T3 Code \(Beta\)\s*$/.test(l)); } catch { return false; } }
function orcaUp(): boolean {
  if (orcaReady()) { machineMoveDone("orca-down"); return true; }
  // T3 open without the port is not "closed": the switch job restarts it with the port the first time nobody is using it (t3-switch.sh)
  if (backend() === "t3" && t3Running()) machineMove("orca-down", "T3 is open without the machine's browser: it restarts itself when you step away", "T3 Code started without the machine's browser port, so no message goes out and no inbox is read. The first time no chat is working and the keyboard has been still for 5 minutes, T3 restarts itself with the port (a few seconds, your chats come back) and the machine carries on.");
  else if (backend() === "t3") machineMove("orca-down", "T3 is closed: nothing is sent or read", "The machine sends and reads through T3's own browser. While T3 Code is closed no message goes out, no inbox is read, and a breakdown after your Loom waits. It carries on by itself the moment T3 is open again.");
  else if (backend() === "chrome" || backend() === "machine") machineMove("orca-down", "The machine's own browser did not start: nothing is sent or read", "The machine's Chrome (its own, without a window) did not start or does not answer. No message goes out and no inbox is read until it does. Look at ~/Library/Logs/outreach/machine-browser.log.");
  else machineMove("orca-down", "The machine's browser is closed: nothing is sent or read", "The machine sends and reads through Orca's browser, and it no longer opens Orca by itself. While Orca is closed no message goes out, no inbox is read, and a breakdown after your Loom waits. It carries on by itself the moment Orca is open again.");
  return false;
}
/** Lanes that never touch the browser: they keep running while it is closed. Every other lane waits for it. */
const NO_BROWSER_LANES = new Set(["approve", "nudges", "yours", "reports", "health"]);
const newTab = () => { const r = orca("tab", "create", "--url", "about:blank"); PAGE = String((r.result as { browserPageId?: string } | undefined)?.browserPageId ?? ""); return r; };
const openTab = () => { let r = newTab(); if (!PAGE && orcaUp()) r = newTab(); if (!PAGE) throw new Error("no Orca tab: " + (typeof r.error === "string" ? r.error : JSON.stringify(r.error ?? null)).slice(0, 160)); };
const closeTab = () => { if (PAGE) orca("tab", "close", "--page", PAGE); PAGE = ""; };
const page = (...a: string[]) => orca(...a, "--page", PAGE);
async function goto(url: string, dwellS = [5, 12]) { page("goto", "--url", url); page("wait", "--load", "load"); await jitter(dwellS[0], dwellS[1]); }
const evalJs = (expr: string): string => { const r = page("eval", "--expression", expr).result as { result?: unknown } | undefined; const v = r?.result; return typeof v === "string" ? v : JSON.stringify(v ?? ""); };
const snapshotText = (): string => String((page("snapshot").result as { snapshot?: string } | undefined)?.snapshot ?? "");
function refs(): Record<string, { role?: string; name?: string }> { return ((page("snapshot", "--interactive", "--compact").result as { refs?: Record<string, { role?: string; name?: string }> } | undefined)?.refs) ?? {}; }
function findRef(role: string, name: RegExp): string | null { for (const [ref, r] of Object.entries(refs())) if (r.role === role && name.test(r.name ?? "")) return ref; return null; }
const clickNamed = (role: string, name: RegExp): boolean => { const ref = findRef(role, name); return !!ref && page("click", "--element", `@${ref}`).ok; };
/** A platform warning on the page: stop that lane for the day. */
const blocked = (): string | null => { const t = snapshotText().slice(0, 20_000); const m = t.match(/action blocked|try again later|you.ve reached the weekly invitation limit|unusual activity|verify (it.s you|your identity)|temporarily restricted|security check|captcha/i); return m ? m[0] : null; };

// ── answers from prospects: classify, then the hub does the rest ────────────────────────────────────────────────────
const notify = (title: string, text: string) => { try { execFileSync("osascript", ["-e", `display notification ${JSON.stringify(text.replace(/\s+/g, " ").slice(0, 200))} with title ${JSON.stringify(title.slice(0, 80))} sound name "Glass"`]); } catch { /* no notification centre */ } };
/** Their words already on the card (the sender's gate or another reader got there first)? */
async function onCard(id: string, text: string): Promise<boolean> {
  const { data } = await db.from("messages").select("body").eq("contact_id", id).eq("direction", "inbound").order("created_at", { ascending: false }).limit(12);
  const key = text.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 50);
  return ((data ?? []) as { body: string | null }[]).some((m) => (m.body ?? "").replace(/\s+/g, " ").trim().toLowerCase().includes(key));
}
/** An inbox row or bubble that is only a reaction or a like, on any platform, either language. */
const REACTION = /^(\S+ )?(reacted|reagerade|liked|gillade)\b.{0,24}\b(to |on |på )?(your|ditt|din|a|ett|en) (message|meddelande|story|berättelse)\.?$|^(liked a message|gillade ett meddelande)$/iu;
/** Words in a chat that the machine (or the hub) already has on record as sent to them. */
async function machineSent(id: string, text: string): Promise<boolean> {
  const key = norm(text).slice(0, 40);
  if (key.length < 6) return true;
  const { data } = await db.from("messages").select("body").eq("contact_id", id).eq("direction", "outbound").order("occurred_at", { ascending: false }).limit(15);
  return ((data ?? []) as { body: string | null }[]).some((m) => norm(m.body ?? "").includes(key));
}
const ATTACHMENT_ONLY = /^(?:[\p{L}.' -]{1,40} )?(?:sent|skickade) (?:an? |en |ett )?(?:attachment|bilaga)\.?$/iu;
async function addNoteOnce(id: string, body: string) {
  const seen = await db.from("messages").select("id").eq("contact_id", id).eq("body", body).limit(1);
  if (!seen.data?.length) await db.from("messages").insert({ contact_id: id, direction: "note", channel: "note", status: "sent", body, occurred_at: new Date().toISOString() });
}
const WORDLESS = /^(\d+\+? (new messages?|nya meddelanden)|(sent|skickade) (an? |ett |en )?(attachment|voice message|photo|video|reel|post|bilaga|röstmeddelande|foto|inlägg)\b.{0,20})$/i;
/** They wrote, and the list row shows no words. New when the card holds nothing of theirs since the last thing that went to them; then it is
 *  put on the card as waiting and Adam is told at once, whoever they are: the machine cannot read it without opening the chat (they would see
 *  "Seen" with no answer), so it cannot answer it either. Once per batch: after that their line on the card is the newest thing there. */
async function wordless(p: Person, channel: "linkedin_dm" | "facebook_dm" | "instagram_dm", text: string, source: string): Promise<string> {
  if (p.status === "no" || p.status === "skipped") return "off the list";
  const [ins, outs, card] = await Promise.all([
    db.from("messages").select("occurred_at").eq("contact_id", p.id).eq("direction", "inbound").eq("channel", channel).order("occurred_at", { ascending: false }).limit(1),
    db.from("messages").select("occurred_at").eq("contact_id", p.id).eq("direction", "outbound").neq("status", "draft").order("occurred_at", { ascending: false }).limit(1),
    db.from("contacts").select("answered:value_plan->>answered_at").eq("id", p.id).single(),
  ]);
  const lastIn = Date.parse(String((ins.data ?? [])[0]?.occurred_at ?? "")) || 0;
  const lastOut = Math.max(Date.parse(String((outs.data ?? [])[0]?.occurred_at ?? "")) || 0, Date.parse(String((card.data as { answered?: string | null } | null)?.answered ?? "")) || 0);
  if (lastIn && lastIn > lastOut) return "seen";
  if (DRY) return `wrote (${text}), not on the card yet (dry)`;
  await post(`/api/people/${p.id}/talk`, { action: "save", who: "them", channel, text: `${text} (the machine has not opened the chat: they would see "Seen")` });
  await alert(`${p.name} wrote on ${source}: ${text}`, "The machine cannot read these without opening the chat, which would show them Seen. Read them on your phone.", { url: cardUrl(p.id), priority: "high", phoneBody: "Read them on your phone", key: `wordless:${p.id}:${channel}:${new Date().toISOString().slice(0, 13)}` });
  log(`reply ${source}: ${p.name}: ${text}, no words in the row; on the card as waiting, Adam told`);
  return "wrote (no words in the row), Adam told";
}
/** A row's age as the earliest moment its last message can have been written: "2h" = up to three hours ago, "1w" = up to two weeks ago.
 *  A weekday or a clock time says too little and gives null. */
function rowEarliest(stamp: string, now = Date.now()): number | null {
  const t = (stamp ?? "").trim().toLowerCase();
  if (/^(now|nu|just now)$/.test(t)) return now - 10 * 60_000;
  if (/^(yesterday|igår)$/.test(t)) return now - 48 * 3600_000;
  const UNIT: Record<string, number> = { s: 1000, m: 60_000, h: 3600_000, d: 86_400_000, w: 7 * 86_400_000 };
  const short = t.match(/^(\d+)\s?([smhdw])$/);
  if (short) return now - (Number(short[1]) + 1) * UNIT[short[2]];
  const long = t.match(/^(?:about\s+|ungefär\s+|cirka\s+)?(\d+|an?|one|en|ett)\s+(minutes?|mins?|minuter|minut|hours?|hrs?|timmar|timme|days?|dagar|dag|weeks?|veckor|vecka)\s+(?:ago|sedan)$/);
  if (long) { const n = /^\d+$/.test(long[1]) ? Number(long[1]) : 1; const u = /^min/.test(long[2]) ? UNIT.m : /^(hour|hr|tim)/.test(long[2]) ? UNIT.h : /^(day|dag)/.test(long[2]) ? UNIT.d : UNIT.w; return now - (n + 1) * u; }
  return null;
}
/** The same words a second time. "Tack", "Ja" and "👍" read the same every time, so the seen-list and "already on the card" both took the
 *  second one for the first (the 24 Nov leak again, with words in it). It is a new message when the row's last word was written after these
 *  words were last recorded. `when` = the time they wrote if the reader has it, else the earliest the row's age allows. */
async function saidAgain(id: string, text: string, key: string, at: string | null, earliest: number | null): Promise<boolean> {
  // a known time is trusted from six hours on (a time label read twice can drift a little); a row's age is already rounded to the safe side
  const when = at && !Number.isNaN(Date.parse(at)) ? Date.parse(at) - 5.5 * 3600_000 : earliest;
  if (!when || when > Date.now()) return false;
  const { data } = await db.from("messages").select("body,occurred_at,created_at").eq("contact_id", id).eq("direction", "inbound").order("created_at", { ascending: false }).limit(20);
  const k = text.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 50);
  const same = ((data ?? []) as { body: string | null; occurred_at: string | null; created_at: string | null }[]).filter((m) => (m.body ?? "").replace(/\s+/g, " ").trim().toLowerCase().includes(k));
  const last = Math.max(Date.parse(state.seenAt?.[key] ?? "") || 0, ...same.map((m) => Math.max(Date.parse(m.occurred_at ?? "") || 0, Date.parse(m.created_at ?? "") || 0)));
  return last > 0 && when - last > 30 * 60_000;
}
async function saveNamedContacts(p: Person, channel: string, text: string): Promise<void> {
  const { namedContacts } = await import(`${ROOT}/lib/email-reply.ts`);
  const { emails, handles } = namedContacts(text);
  if (!emails.length && !handles.length) return;
  const { data: c } = await db.from("contacts").select("email,emails,instagram_handle").eq("id", p.id).maybeSingle();
  if (!c) return;
  const known = new Set([c.email, ...(c.emails ?? [])].filter(Boolean).map((a: string) => a.toLowerCase()));
  const patch: Record<string, unknown> = {};
  const given = emails[0];
  if (given && (c.email ?? "").toLowerCase() !== given) {
    patch.email = given;
    patch.emails = [given, ...[c.email, ...(c.emails ?? [])].filter((a: string | null) => a && a.toLowerCase() !== given)];
  }
  // a handle written on another platform is their Instagram when the card has none (never over one the card already has)
  const h = channel !== "instagram_dm" ? handles[0] : undefined;
  if (h && !c.instagram_handle) patch.instagram_handle = h;
  if (!Object.keys(patch).length) return;
  const { error } = await db.from("contacts").update(patch).eq("id", p.id);
  if (error) throw new Error(error.message);
  log(`named contacts ${p.name}: ${JSON.stringify(patch)}${given && known.has(given) ? " (known address, now first)" : ""}`);
}
/** A reply is marked seen with the moment it was, so the same words can be told from a second time. */
function markSeen(key: string, label: string) { if (DRY) return; state.seen[key] = label; (state.seenAt ??= {})[key] = new Date().toISOString(); saveState(); }
async function handleReply(p: Person, channel: "linkedin_dm" | "facebook_dm" | "instagram_dm", text: string, source: string, warm = false, at: string | null = null, adamAnswered = false, earliest: number | null = null) {
  // his own message as a chat list words it is never their reply, whichever reader hands it over (23 Nov 2026)
  if (OWN_PREVIEW.test(text.trim())) return "ours, not theirs";
  // a row with none of their words in it ("2 new messages", "sent an attachment") reads the same every time, so the seen-list below took every
  // later batch for the first one (24 Nov 2026: Brandco wrote at 01:59 Bali, the row said "2 new messages" as it had on 16 Nov, and the reader
  // answered "seen" for eight and a half hours; Ludvig Sharp's on 15 Nov went the same way)
  // a bare "X sent an attachment" is an automatic reply, not an answer (Adam, 1 Dec 2026, Folke Strid: "An attachment like that is just an
  // auto reply so just keep following up"): a note on the card once, nothing waits on him, the follow-ups go on
  if (ATTACHMENT_ONLY.test(text.trim())) {
    const akey = `${p.id}:${channel}:attachment:${norm(text).slice(0, 60)}`;
    if (state.seen[akey]) return "seen";
    if (!DRY) { await addNoteOnce(p.id, `${text.trim()} on ${channel.replace(/_dm$/, "")}: an automatic reply, not an answer. The follow-ups go on.`); markSeen(akey, "attachment only"); }
    return "attachment only: an automatic reply, follow-ups go on";
  }
  if (WORDLESS.test(text.trim())) return wordless(p, channel, text.trim(), source);
  const key = `${p.id}:${channel}:${norm(text).slice(0, 60)}`;
  const again = await saidAgain(p.id, text, key, at, earliest).catch(() => false);
  if (again) log(`reply ${source}: ${p.name}: the same words as before, written after the last time they were recorded: a new message`);
  if (state.seen[key] && !again) return "seen";
  // off the list (they said no, or Adam took them off): nothing goes on the card, so nothing is drafted or sent to them (13 Nov 2026,
  // Adam on Troy Rudd: "don't send more to him"). Adam still hears it, once, in case it changes his mind
  if (p.status === "no" || p.status === "skipped") {
    if (!DRY) { markSeen(key, "off the list"); await alert(`${p.name} wrote on ${source} (off the list)`, text.slice(0, 600), { url: cardUrl(p.id), priority: "default", phoneBody: "Off the list: nothing is sent to them", key: `off:${key}:${baliDay()}` }); }
    return "off the list, Adam told";
  }
  // a reaction is not a reply (13 Nov 2026: Grant Sharp's "Reacted 😂 to your message" to Adam's goodbye sat on Adam's list as "Answer Grant")
  if (REACTION.test(text.trim())) { markSeen(key, "reaction"); return "a reaction, nothing to answer"; }
  if (!again && await onCard(p.id, text)) { markSeen(key, "on card"); return "already on the card"; }
  // what a bare "yes" answers: the last thing we sent them there ("Yep" after "Have you had a chance to watch the video?" is not a yes to the breakdown)
  const { lastSentOn } = await import(`${ROOT}/lib/talk.ts`);
  const read = await readReply({ full_name: p.name }, text, { lastOurs: await lastSentOn(p.id, channel, at).catch(() => null) });
  const said = text.slice(0, 600);
  const ch = channel.replace("_dm", "");
  if (read.intent === "auto_reply") { markSeen(key, "auto"); log(`reply ${source}: ${p.name}: auto-reply ignored`); return "auto"; }
  // an address or a handle they name in the chat goes on the card at once, and an email they give becomes the one we write to: the answer
  // goes where they asked (B0, 30 Nov 2026: Folke Ward's "@site-e775.example" on Facebook never reached his card)
  if (!DRY) await saveNamedContacts(p, channel, text).catch((e) => log(`named contacts ${p.name}: ${(e as Error).message}`));
  // the machine never decides a no on its own reading (Alessandro: "don't take no for an answer"): only an explicit opt-out in their words
  // takes someone off the list; everything else that is not a plain yes goes on the card for Adam's decision, with the Mac's draft ready
  // past the yes already (their page is out, a Loom or a call on the way): what they write needs an answer drafted, not a second yes
  // "what do you sell?" is answered in the Loom only before the Loom has gone out: cold, or already owed one (then it stays on that Loom card).
  // After the Loom it is a reply he answers, drafted like any other (Adam, 24 Nov 2026)
  const sellsQ = read.intent === "interested" && /what he sells/.test(read.reason);
  const toLoom = read.intent === "interested" && (!warm || (sellsQ && ["yes", "loom_owed"].includes(p.status ?? "")));
  if (toLoom) await post("/api/send", { id: p.id, action: "replied", by: "machine", channel: ch, said, ...(at ? { at } : {}) });
  else if (read.intent === "no" && /explicit opt-out/.test(read.reason)) await post("/api/send", { id: p.id, action: "said_no", channel: ch, said });
  else await post(`/api/people/${p.id}/talk`, { action: "wrote", channel, text: said, ...(at ? { at } : {}) });
  markSeen(key, read.intent);
  // Adam hears it the moment it is found, not at the next briefing (Robin Pryce's question waited two days, 11 Nov 2026)
  const ago = at ? ` (${Math.max(0, Math.round((Date.now() - Date.parse(at)) / 3600_000))} h ago)` : "";
  const hardNo = read.intent === "no" && /explicit opt-out/.test(read.reason);
  // once the machine answers by itself (auto-answers-on), the push waits for the writer's verdict: only Adam's lane reaches his phone
  // (12 Nov 2026: "it has just been all the replies, way too many"); a yes always does, it is his Loom
  const autoOn = fs.existsSync(path.join(APP, "auto-answers-on"));
  // the push says what it is: before the Loom "record the Loom, answer it there", after the Loom "answer them" (24 Nov 2026)
  if (!DRY && !adamAnswered && (!autoOn || read.intent === "interested")) await alert(`${p.name} ${sellsQ ? "asked what you sell" : read.intent === "interested" ? "said yes" : hardNo ? "said no" : "wrote"} on ${source}${ago}`, said,
    { url: cardUrl(p.id), priority: hardNo ? "default" : "high", phoneBody: sellsQ ? (toLoom ? "Record the Loom: answer it there" : "After the Loom: the answer is drafted on the card") : read.intent === "interested" ? "A yes: record the Loom" : hardNo ? "Off the list" : "Answer them: the reply is drafted on the card", key: `reply:${key}:${(at ?? new Date().toISOString()).slice(0, 13)}` });
  log(`reply ${source}: ${p.name}: ${read.intent} (${read.reason}) "${said.slice(0, 80).replace(/\n/g, " ")}"`);
  return read.intent;
}
// two weeks back: an answer is an answer however old, and the card dedupes what is already there (11 Nov 2026: three days was too short)
const recent = (when: string): boolean => {
  if (/new notification|just now|minute|hour|today|yesterday|\b\d{1,2} days? ago|\b[1-2] weeks? ago|\b\d{1,2}[mhd]\b|\b[12]w\b|\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/i.test(when)) return true;
  const m = when.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+(\d{1,2})\b/);
  if (!m) return false;
  const d = new Date(`${m[1]} ${m[2]} ${new Date().getFullYear()}`); return Date.now() - d.getTime() < 14 * 86_400_000;
};

// ── the lanes ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A sender run sends a handful, then the loop moves on to reading inboxes and the other lanes: bursts of a few, like a person, never one platform for hours. */
// 4 per market per run (12 Nov 2026: 8 kept Instagram busy 1.5 h while nobody read the inboxes; the caps still fill)
const BURST = Number(process.env.OPERATOR_BURST ?? 4);
function senderLane(market: string, channel: string, max: number, pace: string, hours: string): string {
  max = Math.min(max, BURST);
  if (!DRY && !orcaUp()) return `${channel} ${market}: the browser is closed, nothing sent`; // said as it is, never "0 sent" as if there were nothing to send
  const r = spawnSync("npx", ["tsx", "scripts/sender/orca-send.mts", "--market", market, "--channels", channel, DRY ? "--dry" : "--send", "--max", String(max), "--pace", pace, "--hours", hours], { cwd: ROOT, encoding: "utf8", timeout: 5 * 3_600_000, env: { ...process.env } });
  const tail = (r.stdout ?? "").trim().split("\n").slice(-2).join(" | ");
  const sent = (r.stdout ?? "").split("\n").filter((l) => l.startsWith("sent")).length;
  lane(`${channel}:${market}`).today += sent; saveState();
  if (/could not open an Orca tab/.test(r.stderr ?? "")) throw new Error(`${channel} ${market}: the sender could not open an Orca tab`);
  return `${channel} ${market}: ${sent} sent · ${tail.slice(0, 160)}`;
}
const remaining = (channel: "email" | "instagram" | "facebook" | "linkedin") => Math.max(0, CAP[channel] - (lane(`${channel}:sv`).today + lane(`${channel}:en`).today));
/** Swedish emails still due today (first messages, follow-ups, after the Loom): the English run leaves this many sends for them. */
const svEmailDue = () => (lists.today as { market?: string; review?: boolean; approved?: boolean; touches?: { ch?: string; done?: boolean; closed?: boolean }[] }[])
  .filter((i) => i.market === "sv" && !(i.review && !i.approved)).reduce((n, i) => n + (i.touches ?? []).filter((t) => t.ch === "email" && !t.done && !t.closed).length, 0);

/** scripts/sender/audit.mts: a message in the wrong conversation writes the STOP file itself; anything else becomes a note on the card. */
async function auditLane(): Promise<string> {
  const r = spawnSync("npx", ["tsx", "scripts/sender/audit.mts", ...(DRY ? ["--no-browser"] : [])], { cwd: ROOT, encoding: "utf8", timeout: 20 * 60_000 });
  return ((r.stdout ?? "").trim().split("\n").pop() || `audit: no output (exit ${r.status})`).slice(0, 600);
}

/** pause-<lane> holds the last Bali day the lane rests (empty = until the file goes) */
const paused = (laneName: string): boolean => { const f = path.join(APP, `pause-${laneName}`); if (!fs.existsSync(f)) return false; const until = fs.readFileSync(f, "utf8").trim(); return !until || until >= baliDay(); };

/**
 * The warm sweep (11 Nov 2026): every person who said yes, has a page out, a Loom owed or a call booked gets their chat opened directly,
 * on each platform we wrote them on, and the last words are read. Robin Pryce asked "vad exakt är det ni håller i?" on 9 Nov and it
 * sat two days under newer chats where the inbox reader never looked. Reading only: nothing is typed here.
 */
const igReceiptsOff = () => fs.existsSync(path.join(APP, "ig-read-receipts-off"));
async function warmSweep(): Promise<string> {
  if (!igReceiptsOff()) return "warm_sweep: off while Instagram read receipts are on (opening a chat shows Seen); the inbox readers cover warm answers";
  const { data } = await db.from("contacts").select("id,full_name,company,market,language,instagram_handle,facebook_url,linkedin_url,value_plan")
    .eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed", "page_live", "booked", "replied"]).limit(300);
  const out: string[] = []; let read = 0;
  openTab();
  try {
    for (const r of (data ?? []) as Record<string, any>[]) {
      if (fs.existsSync(STOP)) break;
      const v = r.value_plan ?? {};
      const keys = Object.keys(v.cadence?.done ?? {});
      const wroteOn = (ch: string) => keys.some((k) => k.endsWith(`:${ch}`)) || !!(v.sent_on ?? {})[ch] || (v.reply?.channel ?? "").startsWith(ch.slice(0, 2));
      const person = { id: r.id, name: r.full_name ?? "", company: r.company ?? null, lang: (r.language === "en" ? "en" : "sv") as "sv" | "en", slug: v.page_slug ?? null,
        ig: r.instagram_handle ?? null, fb: r.facebook_url ?? null, li: r.linkedin_url ?? null,
        ours: ((v.cadence?.steps ?? []) as { dm?: string; email?: { body?: string } }[]).flatMap((x) => [x?.dm, x?.email?.body]).filter((x): x is string => !!x) };
      const targets: { ch: "instagram" | "facebook"; url: string }[] = [];
      // opening a chat shows "Seen" on their side, and a warm person's answer is Adam's to write, so it would sit there seen and unanswered
      // (Adam, 12 Nov 2026). Instagram is opened only once its read receipts are off; Messenger has no such switch, so never: the inbox
      // readers save warm answers from the list rows, unopened, every 45 minutes around the clock.
      if (igReceiptsOff() && person.ig && wroteOn("instagram") && !(v.closed_channels ?? []).includes("instagram")) targets.push({ ch: "instagram", url: `https://ig.me/m/${String(person.ig).replace(/^@/, "")}` });
      for (const t of targets) {
        const sel = 'div[role="textbox"][contenteditable="true"]';
        await goto(t.url, [5, 9]);
        if (t.ch === "instagram" && !/instagram\.com/.test(evalJs("location.href"))) {
          await goto(`https://www.instagram.com/${String(person.ig).replace(/^@/, "")}/`, [3, 6]);
          if (clickNamed("button", /^(Message|Meddelande|Skicka meddelande)$/i)) await jitter(3, 5);
        }
        read++;
        const got = await readOpenChat({ id: person.id, name: person.name, market: r.market ?? "sv", status: v.status }, t.ch, t.ch, true);
        if (got) out.push(`${person.name} (${t.ch}): ${got}`);
        await jitter(3, 7);
      }
    }
  } finally { closeTab(); }
  return `warm_sweep: ${read} conversations read; ${out.join("; ") || "nothing unanswered"}`;
}

/**
 * Nudges (12 Nov 2026, Adam: "We need to answer every message as fast as possible, send the looms as fast as possible"): a phone push when a
 * Loom has been owed over 12 hours or a reply has waited over 2 hours without an answer. At most one push per person per 6 hours.
 */
async function nudges(): Promise<string> {
  const { data } = await db.from("contacts").select("id,full_name,last_outbound_at,value_plan").eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed", "page_live", "sent", "approved", "booked"]).limit(1000);
  const now = Date.now(); const out: string[] = [];
  const nudged = (state as unknown as { nudged?: Record<string, string> }).nudged ??= {};
  for (const r of (data ?? []) as Record<string, any>[]) {
    const v = r.value_plan ?? {}; const name = r.full_name ?? "someone";
    // 24 Nov 2026, Adam: "the notifications are going crazy on things I don't care about so I never check them" (seven "Record X's Loom" pushes at
    // once, again every six hours). A Loom owed is said ONCE, twelve hours after the yes; after that it is one line in the morning list. A reply
    // that is his to answer: after two hours, then once a day.
    const last = nudged[r.id];
    let what = "";
    const yesAt = v.yes_at ?? v.pressed?.at;
    if (v.status === "loom_owed") {
      const lk = `loom:${r.id}:${String(yesAt ?? "").slice(0, 19)}`;
      if (nudged[lk]) continue;
      // a Loom already nagged about under the old rule counts as said
      if (last) { nudged[lk] = last; continue; }
      if (yesAt && now - Date.parse(yesAt) > 12 * 3600_000) { what = `Record ${name.split(" ")[0]}'s Loom: waiting ${Math.round((now - Date.parse(yesAt)) / 3600_000)} h`; nudged[lk] = new Date().toISOString(); }
    }
    else if (last && now - Date.parse(last) < 24 * 3600_000) continue;
    if (!what && v.status !== "loom_owed" && v.reply?.at && !v.later && now - Date.parse(v.reply.at) > 2 * 3600_000) {
      // answered when Adam's last real answer anywhere (his answer, the Loom page, a message by hand) came after their words
      const answered = await lastAnswerAt(r.id);
      if (!answered || Date.parse(answered) < Date.parse(v.reply.at)) what = `Answer ${name.split(" ")[0]}: waiting ${Math.round((now - Date.parse(v.reply.at)) / 3600_000)} h`;
    }
    if (!what) continue;
    if (!DRY) { await alert(what, String(v.reply?.snippet ?? "").slice(0, 160), { url: cardUrl(r.id), priority: "high", phoneBody: v.status === "loom_owed" ? "The outline is on the card" : "The answer is drafted on the card",
      routine: true, ...(v.status === "loom_owed" ? { key: `loom:${r.id}:${String(yesAt ?? "").slice(0, 19)}`, once: true } : { key: `answer:${r.id}:${String(v.reply?.at ?? "").slice(0, 19)}`, again: 23 }) }); nudged[r.id] = new Date().toISOString(); saveState(); }
    out.push(what);
  }
  return `nudges: ${out.join("; ") || "nothing waiting"}`;
}

/** A decision of his from Today (table decisions): the answer, whether the question is on Today at all, and a stamp for "acted on". */
async function decisionOf(key: string): Promise<{ asked: boolean; answer: string | null; applied: boolean }> {
  const { data } = await db.from("decisions").select("answer,applied_at").eq("key", key).maybeSingle();
  const r = data as { answer: string | null; applied_at: string | null } | null;
  return { asked: !!r, answer: r?.answer ?? null, applied: !!r?.applied_at };
}
const decisionApplied = async (key: string, note: string) => { if (!DRY) await db.from("decisions").update({ applied_at: new Date().toISOString(), applied_note: note }).eq("key", key).is("applied_at", null); };
/** No new English first messages while this file is there (his answer "stop" to the English decision). The sender reads it too. */
const NO_FIRST_EN = path.join(APP, "no-first-en");

async function approveLane(): Promise<string> {
  let n = 0;
  // English: his call on Today (14 Nov 2026: 2 yes of 72 messaged, and 29 English videos waited for a look he does not want to give).
  //   stop   no new English first messages (people already messaged keep their follow-ups), nothing about the held videos on his list
  //   clean  the clean ones go, the held ones are left where they are and never asked about
  //   all    as before: the clean ones go and the held ones are on his list to look at
  const english = await decisionOf("english");
  if (english.answer === "stop") { if (!fs.existsSync(NO_FIRST_EN) && !DRY) fs.writeFileSync(NO_FIRST_EN, new Date().toISOString()); if (!english.applied) await decisionApplied("english", "No new English first messages go out. People already messaged still get their follow-ups. The held and parked English videos stay where they are."); }
  else if (fs.existsSync(NO_FIRST_EN) && english.answer && !DRY) fs.unlinkSync(NO_FIRST_EN);
  if (english.answer === "clean" && !english.applied) await decisionApplied("english", "The clean English videos keep going out. The ones with a warning are left where they are and are no longer on your list.");
  if (english.answer === "all" && !english.applied) await decisionApplied("english", "English keeps going. The videos with a warning are on your list under The machine needs you.");
  // the English solo test (tag en-solo, 19 Nov 2026) goes through the stop: those are the 30 the stop was made for
  const soloIds = new Set<string>(((await db.from("contacts").select("id").contains("tags", ["en-solo"])).data ?? []).map((r: { id: string }) => r.id));
  // A clip warning never waits for Adam (19 Nov 2026: "if there's a person in the frame but we don't have any other option, then we have to send
  // that video anyways … much better than if they get stuck"; 55 made English videos sat unused). One automatic fix (a recut opening on another
  // hook of the same video), then it is approved, fixed or not. Only real dealbreakers stay held, and they are not put on his list either.
  const warned = (lists.today as { id: string; review: boolean; approved: boolean; clip_note: string | null; clip: { url: string | null } | null }[]).filter((i) => i.review && !i.approved && i.clip?.url && i.clip_note);
  const recuts = warned.length ? (((await db.from("work_orders").select("contact_id,status,created_at").like("title", "Recut clip for %").in("contact_id", warned.map((i) => i.id))).data ?? []) as { contact_id: string; status: string }[]) : [];
  // one clip job at a time on the 8 GB Mac: a new fix is only queued when no clip is being cut
  let clipBusy = ((await db.from("work_orders").select("id", { count: "exact", head: true }).eq("needs", "worker").eq("status", "running").or("title.like.Recut clip for %,title.like.Prepare value for %,title.like.Cut more reels for %")).count ?? 0) > 0;
  let fixing = 0, kept = 0;
  const kept_names: string[] = [];
  // a cleared carousel is the gift for a man with no video (27 Nov 2026), so it is approved like a clip. 30 Nov 2026: this lane only
  // approved cards with a clip url, so Neil Rask, Marcus Dahlberg, Tage Boyd and Viktor Pryce sat "ready" 1-3 days with a finished carousel
  const carouselIds = new Set<string>(((await db.from("contacts").select("id").eq("dream100", true).in("value_plan->>status", ["ready"]).not("value_plan->carousel->>ok_at", "is", null).not("disqualified", "is", true)).data ?? []).map((r: { id: string }) => r.id));
  // T38 (1 Dec 2026): breakdown-first cards carry no gift by design (his no-clip words), so they are approved without a clip url; only 1 of
  // 10 went out in 3 hours because this lane skipped them
  const breakdownIds = new Set<string>(((await db.from("contacts").select("id").eq("dream100", true).in("value_plan->>status", ["ready"]).eq("value_plan->>gift_first", "breakdown").not("disqualified", "is", true)).data ?? []).map((r: { id: string }) => r.id));
  // 5 Dec 2026: a card whose words were written with NO gift (no clip, no cleared carousel: the words are his no-clip breakdown offer) and no
  // gift job left queued or running was never breakdown-first, so it sat "ready" for good: 11 cards, 4 of them right Swedes (Viktor
  // Hale 4 days, Erik Ekström, Viktor Shaw, Ludvig Ljung). It is breakdown-first now (T56 for Swedes, T38 for English) and goes.
  {
    const bare = ((await db.from("contacts").select("id,market,tags,value_plan").eq("dream100", true).eq("value_plan->>status", "ready").not("value_plan->message->>body", "is", null).is("value_plan->>asset_url", null).is("value_plan->carousel->>ok_at", null).not("disqualified", "is", true)).data ?? []) as { id: string; market: string; tags: string[] | null; value_plan: Record<string, unknown> }[];
    const busy = new Set<string>(bare.length ? (((await db.from("work_orders").select("contact_id").in("status", ["queued", "running"]).in("contact_id", bare.map((r) => r.id))).data ?? []) as { contact_id: string }[]).map((r) => r.contact_id) : []);
    for (const r of bare) {
      if (breakdownIds.has(r.id) || busy.has(r.id) || (r.tags ?? []).some((t) => ["test", "adam-handles", "not-a-fit"].includes(t))) continue;
      breakdownIds.add(r.id);
      if (DRY) continue;
      const tag = r.market === "sv" ? "t56" : "t38";
      const { updateValuePlan } = await import(`${ROOT}/lib/people.ts`);
      await updateValuePlan(r.id, { gift_first: "breakdown" } as never);
      await db.from("contacts").update({ tags: [...new Set([...(r.tags ?? []), tag])] }).eq("id", r.id);
      log(`approve: words with no gift and no job left → breakdown-first (${tag}) ${r.id}`);
    }
  }
  for (const i of lists.today as { id: string; name: string; review: boolean; approved: boolean; clip_note: string | null; clip: { url: string | null } | null; market: string }[]) {
    if (!i.review || i.approved || (!i.clip?.url && !carouselIds.has(i.id) && !breakdownIds.has(i.id))) continue;
    if (english.answer === "stop" && i.market === "en" && !soloIds.has(i.id)) continue;
    if (i.clip_note && !breakdownIds.has(i.id)) {
      if (dealbreaker(i.clip_note)) { kept++; kept_names.push(i.name); continue; }
      const mine = recuts.filter((r) => r.contact_id === i.id);
      if (mine.some((r) => r.status === "running")) { fixing++; continue; }   // the fix is being cut: approved on the next lane
      if (!mine.length && fixable(i.clip_note)) {
        if (clipBusy) { fixing++; continue; }
        if (!DRY) await db.from("work_orders").insert({ title: `Recut clip for ${i.name}`, steps: [{ done: false, label: `Automatic fix: open on another hook of the same video (warning: ${i.clip_note.slice(0, 140)})` }], step_done: 0, status: "running", blocked_reason: "hook", needs: "worker", contact_id: i.id });
        clipBusy = true; fixing++; log(`approve: recut queued for ${i.name} (${i.clip_note.slice(0, 80)})`);
        continue;
      }
      // the fix was tried (done or failed) or nothing can be fixed: it goes as it is
    }
    if (lane("approve").today >= CAP.approve) break;
    if (DRY) { n++; log(`approve (dry): ${i.name} ${i.market} ${i.clip_note ? "warned" : "clean"}`); continue; }   // a dry run only counts (11 Nov 2026: a "--once approve --dry" test approved six for real)
    await post(`/api/people/${i.id}/value`, { action: "approve", ...(i.clip_note ? { feedback: "Approved by the machine after one fix attempt (19 Nov 2026 rule)" } : {}) }, "PATCH");
    lane("approve").today++; n++; saveState();
  }
  // the old "N videos wait for your look" item comes off his list for good
  const f = path.join(APP, "moves-machine.json");
  try { const items = JSON.parse(fs.readFileSync(f, "utf8")) as { kind: string }[]; if (!DRY && items.some((x) => x.kind === "clip-review")) fs.writeFileSync(f, JSON.stringify(items.filter((x) => x.kind !== "clip-review"), null, 1)); } catch { /* no file */ }
  return `approved ${n} first messages; ${fixing} being fixed first${kept ? `; ${kept} held for a dealbreaker (${kept_names.slice(0, 5).join(", ")})` : ""}`;
}

/** A warning that stops a video for good (19 Nov 2026): someone else the whole clip, captions that don't match the voice, a broken file. Anything else goes after one fix. */
const dealbreaker = (note: string) =>
  /someone else (is )?(talking|on screen) (the whole|all|for the whole)|not (him|her|them) (at all|anywhere)|never (him|her|them)|whole clip (shows|is) (a different|another|someone)|captions? (do not|don't|doesn't|does not) match|captions? .{0,20}(off|out of sync) (the|from the) voice|broken|empty video|no picture|no sound/i.test(note);
/** A warning a recut on another hook can realistically fix: another person or a text card in some frames, a caption error, stock cutaways. */
const fixable = (note: string) =>
  /different (man|woman|person)|a woman|another (man|person)|someone else|the host|not \w+ \(|, not \w+|text-only|no person on screen|caption reads|stock|cutaway/i.test(note);

async function liSync(): Promise<string> {
  openTab(); let accepted = 0, invited = 0;
  try {
    await goto("https://www.linkedin.com/mynetwork/invite-connect/connections/", [6, 12]);
    for (let i = 0; i < 4; i++) { page("scroll", "--direction", "down", "--amount", "3000"); await jitter(2, 4); } // the page loads 10 at a time
    const text = String((page("snapshot", "--urls").result as { snapshot?: string } | undefined)?.snapshot ?? "");
    const slugs = byLiSlug(), names = byName();
    const connected = new Set<string>();
    for (const m of text.matchAll(/url=https:\/\/www\.linkedin\.com\/in\/([^/?\s"\]]+)/g)) connected.add(decodeURIComponent(m[1]).toLowerCase());
    for (const m of text.matchAll(/link "Send a message to ([^"]+)"/g)) connected.add("name:" + norm(m[1]));
    for (const inv of lists.invited) {
      const p = slugs.get(slugOf(inv.href)) ?? names.get(norm(inv.name));
      const hit = connected.has(slugOf(inv.href)) || connected.has("name:" + norm(inv.name));
      if (p && hit) {
        await post("/api/send", { id: inv.id, action: "accepted" }); accepted++; log(`li_sync: ${inv.name} accepted`);
        // their contact info opens once they accepted (no captcha, unlike YouTube): an email there goes on the card
        try {
          await goto(`${inv.href.replace(/\/+$/, "")}/overlay/contact-info/`, [4, 8]);
          const found = JSON.parse(evalJs('JSON.stringify(Array.from(document.querySelectorAll("a[href^=\"mailto:\"]")).map(a => a.getAttribute("href").replace(/^mailto:/, "").split("?")[0]))') || "[]") as string[];
          if (found.length) { await post("/api/send", { id: inv.id, action: "fill", text: found.join(" ") }); log(`li_sync: ${inv.name}: email from LinkedIn contact info`); }
        } catch (e) { log(`li_sync: contact info for ${inv.name} failed: ${String((e as Error).message).slice(0, 80)}`); }
      }
    }
    await goto("https://www.linkedin.com/mynetwork/invitation-manager/sent/", [5, 10]);
    const sent = snapshotText();
    const pending = new Set<string>(); for (const m of sent.matchAll(/Withdraw invitation sent to ([^"\n]+)"/g)) pending.add(norm(m[1]));
    for (const c of lists.connect) if (pending.has(norm(c.name))) { await post("/api/send", { id: c.id, action: "invited" }); invited++; log(`li_sync: ${c.name} already invited by hand`); }
  } finally { closeTab(); }
  return `li_sync: ${accepted} accepted, ${invited} pending marked`;
}

/**
 * The accept, answered within minutes (19 Nov 2026). Both yeses that day came the same way: LinkedIn connection accepted → the first LinkedIn
 * message → "yes, send the breakdown" pressed on the video page 1–2 minutes later (Sam Wallin, Ross Ahl). Someone who just accepted is on
 * LinkedIn NOW. Measured before this lane: detected accept → LinkedIn message median 27 h (li_sync every 3 h in Bali 08–22, then the linkedin
 * lane every 90 min and only in their day: Ross accepted 12:20 Bali, London night, messaged 4.3 h later).
 * Every 10 minutes, any hour (launchd com.outreach.liaccept; the loop takes it over if that job is silent): one look at the newest connections,
 * an accept is marked, and that person's LinkedIn message goes at once through the sender (all its checks, its LinkedIn cap of 25 a day).
 * Also sends for anyone accepted in the last 3 days whose LinkedIn first message is still due (li_sync found them, or a run was busy).
 * A LinkedIn warning pauses li_accept, li_connect and the linkedin lane for the day.
 */
const LI_ACCEPT_TRIES = path.join(APP, "li-accept-tries.json");
async function liAccept(): Promise<string> {
  if (fs.existsSync(STOP) || paused("li_accept")) return "li_accept: resting, nothing to send";
  const { data } = await db.from("contacts").select("id,full_name,market,linkedin_url,value_plan").eq("dream100", true)
    .not("linkedin_url", "is", null).not("value_plan->>li_invited_at", "is", null).not("value_plan->>status", "in", "(no,skipped)").limit(1000);
  const rows = (data ?? []) as { id: string; full_name: string | null; market: string | null; linkedin_url: string; value_plan: Record<string, any> }[];
  let withdrawn: Record<string, unknown> = {}; try { withdrawn = JSON.parse(fs.readFileSync(LI_WITHDRAWN, "utf8")); } catch { withdrawn = {}; }
  const waiting = rows.filter((r) => !r.value_plan?.li_accepted_at && !withdrawn[r.id]);
  const out: string[] = [];
  if (waiting.length) {
    openTab();
    try {
      // the connections page lists the newest first ("Recently added"): the first screen and one scroll hold every accept since the last look
      await goto("https://www.linkedin.com/mynetwork/invite-connect/connections/", [4, 8]);
      if (loggedOut("linkedin")) return "li_accept: logged out of LinkedIn, nothing to send";
      const warn = blocked();
      if (warn) { liWarned(warn, "li_accept"); return `li_accept: LinkedIn says "${warn}", LinkedIn lanes rest today`; }
      page("scroll", "--direction", "down", "--amount", "1500"); await jitter(2, 3);
      const text = String((page("snapshot", "--urls").result as { snapshot?: string } | undefined)?.snapshot ?? "");
      const connected = new Set<string>();
      for (const m of text.matchAll(/url=https:\/\/www\.linkedin\.com\/in\/([^/?\s"\]]+)/g)) connected.add(decodeURIComponent(m[1]).toLowerCase());
      for (const m of text.matchAll(/link "Send a message to ([^"]+)"/g)) connected.add("name:" + norm(m[1]));
      for (const r of waiting) {
        if (!connected.has(slugOf(r.linkedin_url)) && !connected.has("name:" + norm(r.full_name ?? ""))) continue;
        await post("/api/send", { id: r.id, action: "accepted" });
        r.value_plan = { ...r.value_plan, li_accepted_at: new Date().toISOString() };
        log(`li_accept: ${r.full_name} accepted (invited ${String(r.value_plan.li_invited_at).slice(0, 16)})`);
        out.push(`${r.full_name}: accepted`);
      }
    } finally { closeTab(); }
  }
  // who is owed the LinkedIn message now: accepted at any time (Adam, 19 Nov: everyone who connects gets the LinkedIn message, even when the
  // other platforms went weeks before; a video approved days after the accept still goes), first message not on LinkedIn yet, a video that may go (approved, or already sent elsewhere)
  let tries: Record<string, number> = {}; try { tries = JSON.parse(fs.readFileSync(LI_ACCEPT_TRIES, "utf8")); } catch { tries = {}; }
  const owed = rows.filter((r) => { const v = r.value_plan ?? {}; const d = v.cadence?.done?.["0:linkedin"];
    return v.li_accepted_at && !(d && !d.skipped) && !v.sent_on?.linkedin
      && ["approved", "sent"].includes(v.status) && (tries[r.id] ?? 0) < 3 && !(v.closed_channels ?? []).includes("linkedin"); });
  // a LinkedIn send run already going (the loop's lane): it would meet the same chat; the next tick, ten minutes on, tries again
  const busy = liSenderBusy();
  for (const r of owed) {
    if (busy) { out.push(`${r.full_name}: LinkedIn run going, next tick`); break; }
    if (fs.existsSync(STOP) || paused("li_accept")) break;
    tries[r.id] = (tries[r.id] ?? 0) + 1; if (!DRY) fs.writeFileSync(LI_ACCEPT_TRIES, JSON.stringify(tries));
    const s = spawnSync("npx", ["tsx", "scripts/sender/orca-send.mts", "--market", r.market === "en" ? "en" : "sv", "--channels", "linkedin", DRY ? "--dry" : "--send", "--person", r.id, "--max", "1", "--pace", "0,0", "--hours", "00-24"], { cwd: ROOT, encoding: "utf8", timeout: 15 * 60_000, env: { ...process.env } });
    const said = (s.stdout ?? "").split("\n").filter((l) => /^(sent|dry|blocked|nobox|failed|unverified|skipped)\s/.test(l)).join("; ") || ((s.stdout ?? "").trim().split("\n").pop() ?? "").slice(0, 100);
    const lag = r.value_plan.li_accepted_at ? Math.round((Date.now() - Date.parse(r.value_plan.li_accepted_at)) / 60_000) : null;
    log(`li_accept: ${r.full_name}: ${said}${lag != null ? ` (${lag} min after the accept was seen)` : ""}`);
    out.push(`${r.full_name}: ${said}`);
  }
  return `li_accept: ${out.join("; ") || "no new accept, nothing to send"}`;
}
/** A LinkedIn send run is going in another process (the loop's lane, or li_accept's own): two at once could meet the same chat. */
const liSenderBusy = (): boolean => { try { return /orca-send\.mts[^\n]*--channels linkedin/.test(execFileSync("ps", ["-axo", "command="], { encoding: "utf8" })); } catch { return false; } };
/** LinkedIn put up a warning: every LinkedIn lane rests the rest of the Bali day, and Adam hears it once. Never worked around. */
function liWarned(warn: string, from: string) {
  if (DRY) return;
  for (const l of ["li_accept", "li_connect", "li_withdraw", "linkedin"]) fs.writeFileSync(path.join(APP, `pause-${l}`), baliDay());
  log(`${from}: LinkedIn says "${warn}": li_accept, li_connect, li_withdraw and linkedin rest until tomorrow`);
  machineMove("linkedin-warning", `LinkedIn showed a warning ("${warn}")`, "The machine stopped every LinkedIn lane for the rest of the day and starts again tomorrow. Nothing to do unless it repeats.");
}

/**
 * Stale invites withdrawn (19 Nov 2026): a request pending more than 21 days is almost never accepted (English big names don't accept; ~10 of 94),
 * and a long pending list counts against the account. Once a day, in his hours, at most 10, a person's pace. The card keeps li_invited_at, so the
 * connect lane never asks them again; the withdrawal is written to li-withdrawn.json and as a note on the card.
 */
const LI_WITHDRAWN = path.join(APP, "li-withdrawn.json");
async function liWithdraw(): Promise<string> {
  const DAYS = Number(process.env.LI_WITHDRAW_DAYS ?? 21);
  let done: Record<string, { name: string; at: string; invited: string }> = {}; try { done = JSON.parse(fs.readFileSync(LI_WITHDRAWN, "utf8")); } catch { done = {}; }
  const { data } = await db.from("contacts").select("id,full_name,value_plan").eq("dream100", true).not("value_plan->>li_invited_at", "is", null).is("value_plan->>li_accepted_at", null).limit(1000);
  const stale = ((data ?? []) as { id: string; full_name: string | null; value_plan: Record<string, any> }[])
    // a warm person (said yes, has the Loom, booked, wrote back) keeps the invite: they may still accept, and that chat is worth more than a slot
    .filter((r) => !done[r.id] && !["yes", "loom_owed", "page_live", "booked", "replied", "later"].includes(r.value_plan.status) && Date.now() - Date.parse(r.value_plan.li_invited_at) > DAYS * 86_400_000)
    .sort((a, b) => String(a.value_plan.li_invited_at).localeCompare(String(b.value_plan.li_invited_at)));
  if (!stale.length) return `li_withdraw: no invite pending over ${DAYS} days, nothing to send`;
  openTab(); const out: string[] = [];
  try {
    await goto("https://www.linkedin.com/mynetwork/invitation-manager/sent/", [5, 10]);
    if (loggedOut("linkedin")) return "li_withdraw: logged out of LinkedIn";
    const warn = blocked(); if (warn) { liWarned(warn, "li_withdraw"); return `li_withdraw: LinkedIn says "${warn}"`; }
    // the list shows 10 and loads 10 more each time its last row comes into view (a window scroll loads nothing; measured 19 Nov 2026, 806 pending
    // in all, most older than the Dream 100). Newest first, so the Dream 100's oldest invites sit a few hundred rows down at most
    const COUNT = `document.querySelectorAll('[aria-label^="Withdraw invitation sent to"]').length`;
    for (let i = 0, last = -1; i < 40; i++) {
      const n = Number(evalJs(COUNT)) || 0;
      const have = evalJs(`Array.from(document.querySelectorAll('[aria-label^="Withdraw invitation sent to"]')).map(a => a.getAttribute('aria-label')).join('|')`);
      if (n === last || stale.slice(0, 10).every((r) => norm(have).includes(norm(r.full_name ?? "")))) break;
      last = n;
      evalJs(`(() => { const a = Array.from(document.querySelectorAll('[aria-label^="Withdraw invitation sent to"]')).pop(); if (a) a.scrollIntoView({ block: "end" }); return 1; })()`);
      await jitter(2.5, 4);
    }
    for (const r of stale.slice(0, 10)) {
      if (fs.existsSync(STOP)) break;
      const name = r.full_name ?? ""; const esc = norm(name).split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      // the button is "Withdraw invitation sent to <their name>": first and last word of the card's name, accents and case aside
      const re = new RegExp(`^withdraw invitation sent to .*\\b${esc[0] ?? ""}\\b.*${esc.length > 1 ? `\\b${esc[esc.length - 1]}\\b` : ""}`);
      const ref = Object.entries(refs()).find(([, x]) => (x.role === "link" || x.role === "button") && re.test(norm(x.name ?? "")))?.[0];
      if (!ref) { out.push(`${name}: not on the sent list`); continue; }
      if (DRY) { out.push(`${name}: dry, would withdraw (invited ${String(r.value_plan.li_invited_at).slice(0, 10)})`); continue; }
      page("click", "--element", `@${ref}`); await jitter(1.5, 3);
      // 21 Nov 2026: the confirm's "Withdraw" button is not in the page snapshot (checked by hand on the sent list), so press it in the page:
      // exactly one button that says only "Withdraw", or nothing
      const ok = clickNamed("button", /^Withdraw$/) || evalJs(`(() => { const b = Array.from(document.querySelectorAll("button")).filter((x) => /^withdraw$/i.test(x.innerText.trim())); if (b.length !== 1) return "no"; b[0].click(); return "yes"; })()`) === "yes";
      await jitter(2, 4);
      if (!ok) { page("keypress", "--key", "Escape"); out.push(`${name}: the confirm did not show`); continue; }
      const w = blocked(); if (w) { liWarned(w, "li_withdraw"); break; }
      done[r.id] = { name, at: new Date().toISOString(), invited: r.value_plan.li_invited_at };
      fs.writeFileSync(LI_WITHDRAWN, JSON.stringify(done, null, 1));
      await post(`/api/people/${r.id}/notes`, { body: `LinkedIn: connection request withdrawn by the machine (pending since ${String(r.value_plan.li_invited_at).slice(0, 10)}, over ${DAYS} days, no accept). Not asked again; the other platforms carry on.` }).catch(() => null);
      log(`li_withdraw: ${name} withdrawn (invited ${String(r.value_plan.li_invited_at).slice(0, 10)})`);
      out.push(`${name}: withdrawn`);
      await jitter(20, 60);
    }
  } finally { closeTab(); }
  return `li_withdraw: ${out.join("; ") || "nothing"}`;
}

async function liConnect(): Promise<string> {
  // at most 6 per run (was 4): the evening lanes crowd li_connect out after 16:00 Bali (21 Nov: 4 runs, 11 invites against a cap of 15), and
  // LinkedIn accept → first message gave the newest yeses, so the cap is reached in the morning runs (22 Nov 2026)
  const left = Math.min(CAP.connects - lane("li_connect").today, 6);
  if (left <= 0) return "li_connect: cap reached";
  // people whose profile showed no way to connect in three runs are left out, so the lane moves on (13 Nov 2026: the same four, Anders Falk Jr.,
  // Bo Lindqvist, Erik Strid, Lyle Nyberg, came first every run all day and 25 others never got a request)
  const miss = ((state as State & { liMiss?: Record<string, { n: number; at: string }> }).liMiss ??= {});
  // LinkedIn first, day one (19 Nov 2026: LinkedIn gave 2 of 11 English first messages a yes against 1 of 82 by email): the newest cards go first,
  // Swedes and the small solo coaches (tag en-solo, the kind that accepts) before the English big names, so a person added today is invited today
  const { data: meta } = await db.from("contacts").select("id,created_at,market,tags").in("id", lists.connect.map((c) => c.id));
  const info = new Map(((meta ?? []) as { id: string; created_at: string; market: string | null; tags: string[] | null }[]).map((m) => [m.id, m]));
  const rank = (id: string) => { const m = info.get(id); return m?.market === "sv" || (m?.tags ?? []).includes("en-solo") ? 0 : 1; };
  // 27 Nov 2026: Adam's own network (tag promoted, test T14) is mostly his 1st-degree connections; the 1st-degree check below missed them, so
  // their misses from before it (no "v") do not count
  const missN = (id: string) => { const m = miss[id] as { n: number; v?: number } | undefined; return !m ? 0 : !m.v && (info.get(id)?.tags ?? []).includes("promoted") ? 0 : m.n; };
  const todo = lists.connect.filter((c) => c.href && missN(c.id) < 3)
    .sort((a, b) => missN(a.id) - missN(b.id) || rank(a.id) - rank(b.id) || String(info.get(b.id)?.created_at ?? "").localeCompare(String(info.get(a.id)?.created_at ?? "")));
  if (!todo.length) return "li_connect: nobody to connect with";
  openTab(); const done: string[] = [];
  try {
    for (const c of todo.slice(0, left)) {
      if (fs.existsSync(STOP)) break;
      await goto(c.href, [8, 20]);
      const warn = blocked(); if (warn) { liWarned(warn, "li_connect"); lane("li_connect").today = CAP.connects; saveState(); break; }
      const r = refs();
      const has = (re: RegExp) => Object.values(r).some((x) => x.role === "button" && re.test(x.name ?? ""));
      if (has(/^Pending$/)) { await post("/api/send", { id: c.id, action: "invited" }); done.push(`${c.name}: already pending`); continue; }
      // LinkedIn names the button "Connect" or "Invite <Name> to connect"; the sidebar's "Invite X to connect" buttons are other people, so
      // the surname must be in it too (13 Nov 2026: first name only, a suggested "Invite Josh Smith to connect" would have passed for Erik Strid)
      const parts = c.name.replace(/\(.*?\)/g, " ").split(/\s+/).filter((w) => w && !/^(jr|sr|ii|iii|iv|phd|mba|md|dr)\.?$/i.test(w));
      const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const first = parts[0] ?? c.name, last = parts.length > 1 ? parts[parts.length - 1] : "";
      const W = (w: string) => `(?<!\\p{L})${esc(w)}(?!\\p{L})`; // whole words, Swedish letters too ("Båth")
      const CONNECT = new RegExp(`^Connect$|^Invite ${W(first)}${last ? `.*${W(last)}` : ""}.* to connect$`, "iu");
      // already connected: LinkedIn now draws the top card's Message as a LINK too (27 Nov 2026: all five of Adam's own network who passed T14,
      // Wilmer Strid, Tage Boyd, Hugo Vance, Viktor Thorn, Carl Falk, came back "no Connect option" three times and were left out),
      // so a Message button or link, or the top card's "1st" degree, with no Connect, is a connection: the accepted lane sends the first message
      const msgAny = Object.values(r).some((x) => (x.role === "button" || x.role === "link") && /^Message(\s|$)/i.test(x.name ?? ""));
      const firstDeg = (evalJs(`(()=>{const s=document.querySelector('main section');return /\\b1st\\b/.test((s&&s.innerText)||'')?'1st':'no'})()`) || "").includes("1st");
      // 1 Dec 2026: a Message button alone is not a connection. Creators with an open profile show Message + Follow and keep Connect under More;
      // taken as "already connected", their first message then failed "no box" every hour (19 a day on 27 and 30 Nov: Erik Hallgren, Reid Sandberg,
      // Mattias Webb, Wade Rask). Only the "1st" degree counts at once; Message alone is a connection only when no More menu holds Connect.
      const connected = async (why: string) => { await post("/api/send", { id: c.id, action: "accepted" }); done.push(`${c.name}: already connected`); log(`li_connect: ${c.name} already a connection (${why})`); };
      if (firstDeg && !has(CONNECT)) { await connected("1st"); continue; }
      let opened = false;
      // 20 Nov 2026: LinkedIn now draws the top card's Connect as a LINK ("Invite Noel Vance to connect", href
      // /preload/custom-invite/?vanityName=handle-5a134). Only buttons were looked for, so Noel Vance, Hugh Rask and Henrik Lindqvist failed every
      // hour. That page opens the same "Add a note to your invitation?" dialog with "Send without a note" (checked in the machine's browser).
      const linkHas = Object.values(r).some((x) => x.role === "link" && CONNECT.test(x.name ?? ""));
      const vanity = decodeURIComponent(c.href.match(/linkedin\.com\/in\/([^/?#]+)/i)?.[1] ?? "");
      if (has(CONNECT)) opened = clickNamed("button", CONNECT);
      else if (linkHas && vanity) {
        await goto(`https://www.linkedin.com/preload/custom-invite/?vanityName=${encodeURIComponent(vanity)}`, [6, 10]);
        opened = Object.values(refs()).some((x) => x.role === "button" && /Send without a note|Send now|^Send$/.test(x.name ?? ""));
      } else {
        // creator profiles keep Connect under the top card's More. Which "More" that is changes with the page (13 Nov 2026: the second one
        // was a post's on Erik Strid's profile), so each is opened in turn until one holds "Invite <Name> to connect"
        const mores = Object.entries(r).filter(([, x]) => x.role === "button" && x.name === "More").map(([k]) => k);
        for (const more of mores.slice(0, 4)) {
          if (!page("click", "--element", `@${more}`).ok) continue;
          await jitter(1.5, 2.5);
          opened = clickNamed("menuitem", CONNECT) || clickNamed("button", CONNECT);
          if (opened) break;
          page("keypress", "--key", "Escape"); await jitter(0.5, 1);
        }
      }
      if (!opened && msgAny && !has(CONNECT) && !linkHas) { page("keypress", "--key", "Escape"); await connected("Message, no Connect under More"); continue; }
      if (!opened) {
        page("keypress", "--key", "Escape");
        const n = missN(c.id) + 1; miss[c.id] = { n, at: new Date().toISOString(), v: 2 } as { n: number; at: string }; saveState();
        done.push(`${c.name}: no Connect option${n >= 3 ? " (third time: left out from now on)" : ""}`);
        if (n >= 3 && !DRY) await post(`/api/people/${c.id}/notes`, { body: "LinkedIn: no way to send a connection request on their profile in three tries (no Connect, not under More). The machine stopped trying; they get their messages on the other platforms." }).catch(() => null);
        continue;
      }
      await jitter(2, 4);
      if (DRY) { page("keypress", "--key", "Escape"); done.push(`${c.name}: dry, would send without a note`); continue; }
      // 22 Nov 2026: 13 of 15 tries failed "the note dialog did not offer a send" although the dialog held "Send without a note" (probed on
      // Arvid Ahl: artdeco-modal "Add a note to your invitation?" | Add a note | Send without a note). The snapshot missed it (profiles
      // with a featured video add a video.js "This is a modal window." dialog, and an open messaging overlay has its own "Send"). Now: the
      // snapshot first, then the button pressed inside the invitation dialog itself, then the custom-invite page and the same press there.
      const pressInDialog = () => (evalJs(`(()=>{const d=[...document.querySelectorAll('[role=dialog],.artdeco-modal')].find(x=>/invitation/i.test(x.innerText||''));if(!d)return 'no';const b=[...d.querySelectorAll('button')].find(x=>/^(Send without a note|Send now|Send)$/i.test((x.innerText||x.getAttribute('aria-label')||'').trim())&&!x.disabled);if(!b)return 'no';b.click();return 'ok'})()`) || "").includes("ok");
      let sent = clickNamed("button", /^(Send without a note|Send now)$/);
      if (!sent) { await jitter(2, 3); sent = pressInDialog(); }
      if (!sent && vanity) {
        page("keypress", "--key", "Escape");
        await goto(`https://www.linkedin.com/preload/custom-invite/?vanityName=${encodeURIComponent(vanity)}`, [6, 10]);
        sent = pressInDialog();
      }
      await jitter(2, 4);
      if (sent) { await post("/api/send", { id: c.id, action: "invited" }); lane("li_connect").today++; saveState(); done.push(`${c.name}: invited`); log(`li_connect: ${c.name} invited`); }
      else {
        // 20 Nov 2026: Noel Vance, Hugh Rask, Henrik Lindqvist hit this every hour and were never counted as a miss, so they came first each
        // run and ate the slots. Now: name what the dialog offered, stop the lane on LinkedIn's weekly limit, count it like a missing Connect
        const seen = Object.values(refs()).filter((x) => x.role === "button" && x.name).map((x) => x.name as string).slice(0, 8);
        const text = (evalJs('([...document.querySelectorAll("[role=dialog],.artdeco-modal")].find(x=>/invitation|connect/i.test(x.innerText||""))?.innerText||document.querySelector("[role=dialog]")?.innerText||"").replace(/\\s+/g," ").slice(0,200)') || "").replace(/^""$/, "").trim();
        page("keypress", "--key", "Escape");
        if (/weekly invitation limit|invitation limit|too many invitations/i.test(text)) {
          lane("li_connect").today = CAP.connects; saveState();
          done.push(`${c.name}: LinkedIn's invitation limit reached, lane stopped for today`); log(`li_connect: invitation limit: ${text}`); break;
        }
        const n = (miss[c.id]?.n ?? 0) + 1; miss[c.id] = { n, at: new Date().toISOString() }; saveState();
        done.push(`${c.name}: the note dialog did not offer a send${n >= 3 ? " (third time: left out from now on)" : ""} [${text || seen.join(" | ")}]`);
        if (n >= 3) await post(`/api/people/${c.id}/notes`, { body: `LinkedIn: the connect dialog offered no send in three tries (it showed: ${text || seen.join(" | ")}). The machine stopped trying; they get their messages on the other platforms.` }).catch(() => null);
      }
      if (!DRY) await jitter(240, 600); // 4-10 min between requests, like a person reading profiles
    }
  } finally { closeTab(); }
  return `li_connect: ${done.join("; ") || "nothing"}`;
}

async function liInbox(): Promise<string> {
  openTab(); const out: string[] = [];
  try {
    await goto("https://www.linkedin.com/messaging/", [8, 14]);
    if (loggedOut("linkedin")) return "li_inbox: logged out, Adam has to log in again";
    const rows = JSON.parse(evalJs('JSON.stringify(Array.from(document.querySelectorAll("li.msg-conversation-listitem, li[class*=conversation]")).slice(0, 25).map(li => li.innerText.replace(/\\s+/g, " ").slice(0, 220)))') || "[]") as string[];
    const names = byName();
    for (const row of rows) {
      // "Status is online Gustav Björk Aug 18 Aug 18 Gustav: Ok, skicka den Adam. 1 1 new notification …"
      // 12 Nov 2026: "[A-Z][a-z]{2}" (meant for weekdays) matched "Lap" inside "Grant", so every name was cut to its first word
      const m = row.match(/^(?:Status is \w+ )?(?:Mobile • \S+ ago )?(.+?) ((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}\b|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b|\d{1,2}:\d{2} [AP]M|Yesterday|Today)/);
      if (!m) continue;
      const name = m[1].trim(), when = row.slice(m[1].length), p = names.get(norm(name)) ?? personOfRow(name);
      if (!p || !recent(when)) continue;
      const first = name.split(" ")[0];
      const preview = row.match(new RegExp(`${first}: (.+?)(?: \\d+ \\d+ new notification| Press return|$)`))?.[1];
      // Adam wrote last, from his phone: their message may have come and been answered between two reads, so it never reached the card
      // (21 Nov 2026: Sam Wallin's "wrong audience, good luck" at 23:40 Bali, Adam's answer 20 minutes later, the reader skipped his chat
      // for good). Words of his the machine did not send = he answered by hand: open the chat and read what came before them.
      const mine = !preview || /^You:/.test(preview) ? row.match(/\bYou: (.+?)(?: \d+ \d+ new notification| Press return|$)/)?.[1] ?? null : null;
      if ((!preview || /^You:/.test(preview)) && (!mine || await machineSent(p.id, mine))) continue;
      // the row shows 60 characters; the thread has their whole message. Open it (a person would), read what they wrote last, then decide
      // open THEIR thread by its own link (11 Nov 2026: clicking the row and reading "the" header kept landing on Reid Pike's chat,
      // so Gustav Marsh's reply never reached his card), then prove it is theirs by the profile link, not by a name in a header
      // LinkedIn's list has no links: a chat opens on a click, and the address changes to /messaging/thread/<id>/ once it has
      const before = evalJs("location.href");
      const clicked = evalJs(`(() => { const lis = Array.from(document.querySelectorAll("li.msg-conversation-listitem, li[class*=conversation]")); const li = lis.find(l => l.innerText.replace(/\\s+/g, " ").includes(${JSON.stringify(name)})); const a = li && (li.querySelector(".msg-conversation-listitem__link") || li.querySelector("[tabindex='0']")); if (a) a.click(); return a ? "clicked" : "no row"; })()`);
      if (clicked !== "clicked") { log(`li_inbox: no row to open for ${name}`); continue; }
      let moved = false;
      for (let w = 0; w < 20 && !moved; w++) { await sleep(500); const now = evalJs("location.href"); moved = now !== before && /\/messaging\/thread\//.test(now); }
      if (!moved) { log(`li_inbox: ${name}'s chat did not open, skipped`); continue; }
      await jitter(3, 6);
      const prof = evalJs(`(() => { const links = Array.from(document.querySelectorAll('a[href*="/in/"]')).filter(a => a.closest(".msg-thread, .msg-title-bar, .msg-s-message-list-container, [class*=msg-thread], [class*=title-bar]")); return links.map(a => a.href).join(" "); })()`).toLowerCase();
      const slug = slugOf(p.linkedin ?? "");
      const header = evalJs('(() => { const h = document.querySelector(".msg-title-bar h2, .msg-entity-lockup__entity-title, h2#thread-detail-jump-target, .msg-thread__link-to-profile"); return h ? h.innerText.trim() : ""; })()');
      // a thread links people by an internal id (/in/ACoAA…), not always the public name: then the header's first line must BE their full name
      const theirsThread = (!!slug && prof.includes(`/in/${slug}`)) || norm(header.split("\n")[0] ?? "") === norm(name);
      if (!theirsThread) { log(`li_inbox: the thread for ${name} could not be confirmed (header "${header.slice(0, 60)}"), skipped`); continue; }
      // the last messages with their sender and the time label above them; Adam's words last = nothing waiting
      const msgs = JSON.parse(evalJs('JSON.stringify((() => { const items = Array.from(document.querySelectorAll(".msg-s-message-list__time-heading, .msg-s-message-list__event, li.msg-s-message-list__event")); const out = []; let who = "", day = "", time = ""; for (const g of items) { if (g.classList.contains("msg-s-message-list__time-heading")) { day = g.innerText.trim(); continue; } const n = g.querySelector(".msg-s-message-group__name"); if (n) who = n.innerText.trim(); const t = g.querySelector("time, .msg-s-message-group__timestamp"); if (t) time = t.innerText.trim(); const b = g.querySelector(".msg-s-event-listitem__body"); if (b) out.push({ who, text: b.innerText.trim(), when: (day + " " + time).trim() }); } return out.slice(-8); })())') || "[]") as { who: string; text: string; when: string }[];
      if (mine) {
        let k = msgs.length - 1; const his: typeof msgs = [], theirs: typeof msgs = [];
        while (k >= 0 && /Adam Bj/i.test(msgs[k].who)) his.unshift(msgs[k--]);
        while (k >= 0 && !/Adam Bj/i.test(msgs[k].who)) theirs.unshift(msgs[k--]);
        const said = theirs.map((x) => x.text).join("\n").trim(), wrote = his.map((x) => x.text).join("\n").trim();
        if (said && !(await onCard(p.id, said))) out.push(`${name} (answered by Adam): ${await handleReply(p, "linkedin_dm", said, "linkedin", WARM.includes(p.status ?? ""), labelTime(theirs[0].when), true)}`);
        if (wrote && !DRY) await post(`/api/people/${p.id}/talk`, { action: "save", who: "me", channel: "linkedin_dm", text: wrote.slice(0, 600) });
        await jitter(3, 6);
        continue;
      }
      if (!msgs.length || /Adam Bj/i.test(msgs[msgs.length - 1].who)) continue;
      const run: typeof msgs = [];
      for (let k = msgs.length - 1; k >= 0 && !/Adam Bj/i.test(msgs[k].who); k--) run.unshift(msgs[k]);
      const last = run.map((m) => m.text).join("\n").trim() || preview;
      const at = run.length ? labelTime(run[0].when) : null;
      const answered = await lastAnswerAt(p.id);
      if (answered && at && Date.parse(at) <= Date.parse(answered)) continue;
      out.push(`${name}: ${await handleReply(p, "linkedin_dm", last, "linkedin", WARM.includes(p.status ?? ""), at)}`);
      await jitter(3, 6);
    }
  } finally { closeTab(); }
  return `li_inbox: ${out.join("; ") || "no new answers from prospects"}`;
}

/**
 * A Messenger row's age. 13 Nov 2026: Messenger writes "27 minutes ago", "7 hours ago", "a day ago" (not "7h"), so every row where they
 * wrote last was dropped as "older than a week" and no Messenger reply was read since 12 Nov. Both forms count, Swedish too.
 */
const FB_AGE = String.raw`\d+\s?[mhdw]|(?:about\s+|ungefär\s+|cirka\s+)?(?:\d+|an?|one|en|ett)\s+(?:minutes?|mins?|hours?|hrs?|days?|weeks?|minuter|minut|timmar|timme|dagar|dag|veckor|vecka)\s+(?:ago|sedan)|now|just now|Yesterday|igår|\d{1,2}:\d{2}(?:\s?[AP]M)?|Mon|Tue|Wed|Thu|Fri|Sat|Sun|mån|tis|ons|tors|fre|lör|sön`;
const FB_AGE_RE = new RegExp(String.raw`(?:^|\s)(?:${FB_AGE})(?=\s|$|·)`, "i");
/** Their words from a row: without "Unread message:", the age and what Messenger puts after it ("Reply?", "Follow up?", "Seen by …"). */
const fbRowWords = (rest: string): string => rest.replace(/^(Unread message:|Oläst meddelande:)\s*/i, "")
  .replace(/\s+(Seen by .*|Sett av .*|Reply\?|Svara\?|Follow up\?|Följ upp\?)\s*$/i, "").replace(/\s+(Reply\?|Svara\?|Follow up\?|Följ upp\?)\s*$/i, "")
  .replace(new RegExp(String.raw`\s*·?\s*(?:${FB_AGE})\s*$`, "i"), "").trim();

/** A chat list's words for his own last message when there is no "You:" before them (Messenger and Instagram, English and Swedish). */
const OWN_PREVIEW = /^(You sent (an attachment|a photo|a video|a link|a gif|a sticker|a voice message|\d+ photos)|You unsent a message|Du skickade (en bilaga|ett foto|en video|en länk|en gif|ett klistermärke|ett röstmeddelande)|Du ångrade ett meddelande)\b/i;
async function fbInbox(): Promise<string> {
  openTab(); const out: string[] = []; const skipped: string[] = []; let rowsSeen = 0; const undated: string[] = [];
  try {
    await goto("https://www.facebook.com/messages/", [8, 14]);
    if (loggedOut("facebook")) return "fb_inbox: logged out, Adam has to log in again";
    for (let i = 0; i < 3; i++) { page("scroll", "--direction", "down", "--amount", "1200"); await jitter(1.5, 3); }
    const text = String((page("snapshot", "--urls").result as { snapshot?: string } | undefined)?.snapshot ?? "").normalize("NFC");
    // every chat row is a link to messages/t/<id or username>/ or the encrypted messages/e2ee/t/<id>/ (12 Nov 2026: only numeric links
    // were read, encrypted chats never, and the name was cut from the preview by guesswork: 12 runs, 0 replies found)
    const byFb = new Map<string, Person>(); for (const x of lists.people) { const id = fbIdOf(x); if (id) byFb.set(id.toLowerCase(), x); }
    const names = lists.people.filter((x) => x.name).map((x) => ({ p: x, n: norm(x.name) })).sort((a, b) => b.n.length - a.n.length);
    const seen = new Set<string>();
    rowsSeen = [...text.matchAll(/url=https:\/\/www\.facebook\.com\/messages\/(?:e2ee\/)?t\//g)].length;
    for (const m of text.matchAll(/link "([^"]+)"\s*\[ref=\w+, url=(https:\/\/www\.facebook\.com\/messages\/(?:e2ee\/)?t\/([^/\]\s]+)\/?)\]/g)) {
      // "Active now" stands before the name of someone who is online: it is not part of the name
      const row = m[1].replace(/\s+/g, " ").trim().replace(/^(Active now|Aktiv nu)\s+/i, ""), url = m[2], tid = m[3].toLowerCase();
      if (seen.has(tid)) continue; seen.add(tid);
      const rn = norm(row);
      // a page answers under the page's name, not the person's: the name their Messenger chat showed when the machine wrote there is on the
      // card (chat_names.facebook). 16 Nov 2026: Simon Pryce' "Hi Adam, …" came from "Traders Support Club" and sat unread for two days
      // as "no card for this chat", because this reader only knew the card's own name and the link's id
      const byChat = matchStart(row, lists.people, "facebook");
      const hit = byFb.get(tid) ?? names.find((x) => x.n.length >= 5 && (rn === x.n || rn.startsWith(`${x.n} `)))?.p ?? byChat?.p;
      // the words after the name: "You: …" means his were last; "Unread message:" or plain words are theirs
      let rest = row;
      if (hit && rn.startsWith(norm(hit.name))) rest = row.split(" ").slice(norm(hit.name).split(" ").length).join(" ");
      else if (byChat && hit === byChat.p) rest = row.split(" ").slice(byChat.words).join(" ");
      // a page's subtitle can sit between the name and "You:" (13 Nov 2026: "Grant Thorn Business Academy for the Rehab Chiropractor
      // You: Hey Grant…" was past the old 40-character window and Adam's own first message went on the card as Grant's reply)
      if (/(^|\s)(You|Du): /.test(rest.slice(0, 200))) {
        const mine = rest.replace(/^.*?\b(You|Du): /, "");
        if (hit && !/bjoorn ?ventures|bjoornventures\.com|^(Har du hunnit|Have you had a chance|Vill du ha videon som fil|Want the video as a file|Är det någon annan|Is someone else handling|Sista meddelandet|Last message from me)/i.test(mine)) await answeredHere(hit, "facebook_dm", mine);
        continue;
      }
      if (!FB_AGE_RE.test(rest)) { if (!/^Group chat:/i.test(row)) undated.push(row.slice(-40)); continue; } // no age the reader knows: health reports it
      if (!hit) { skipped.push(`${row.slice(0, 30)}: no card for this chat`); continue; }
      // Messenger has no read-receipts switch: the reply is saved from the row, unopened, so they never see "Seen" without an answer
      const said = fbRowWords(rest);
      if (!said || /^(Reacted|Liked|reagerade|gillade)\b/i.test(said)) continue;
      // Messenger's preview of HIS message when it carried a file or a link card has no "You:" in front (23 Nov 2026: "You sent an attachment."
      // went on seven cards as their reply, read as "unclear", and their follow-ups stopped)
      if (OWN_PREVIEW.test(said)) continue;
      // Messenger's own suggestion under a chat is not their words (20 Nov 2026: "Follow Rhys Ward on Facebook? about" went on the card as a reply)
      // 24 Nov 2026: with the page's category in front ("Sales Coaching Follow Niklas Ahl Sales Coaching on Facebook?") it got past this
      // rule and paused Niklas Ahl's follow-ups. Anywhere in the row now, when the name after "Follow" is the card's own
      if (/^(Follow .{1,80} on Facebook\??|Följ .{1,80} på Facebook\??)(\s|$)/i.test(said)) continue;
      const tip = said.match(/(?:^|\s)(?:Follow|Följ) (.{1,80}?) (?:on|på) Facebook\??(?:\s|$)/i);
      if (tip && norm(hit.name).split(" ").some((w) => w.length > 2 && norm(tip[1]).split(" ").includes(w))) continue;
      const got = await handleReply(hit, "facebook_dm", said, "facebook", WARM.includes(hit.status ?? ""), null, false, rowEarliest((rest.match(FB_AGE_RE)?.[0] ?? "").trim()));
      out.push(`${hit.name}: ${got}`);
      void url;
    }
  } finally { closeTab(); }
  if (skipped.length) log(`fb_inbox skipped: ${skipped.slice(0, 20).join("; ")}`);
  if (undated.length) log(`fb_inbox undated rows: ${undated.slice(0, 10).map((x) => JSON.stringify(x)).join("; ")}`);
  return `fb_inbox: ${out.filter((x) => !/nothing new$/.test(x)).join("; ") || "no new answers from prospects"} (${out.length} read from the list, none opened, ${skipped.length} skipped, ${rowsSeen} rows, ${undated.length} undated)`;
}

/**
 * Adam's last real answer to them on ANY channel: his answer on the card, the Loom page, a message he sent by hand or from the card.
 * Automated follow-ups don't count: they are not answers. A message of theirs older than this was dealt with elsewhere (Arvid Nash
 * asked on Instagram, Adam answered by email on 6 Nov: his Instagram chat still ends with his words, and that is fine).
 */
async function lastAnswerAt(id: string): Promise<string | null> {
  const { data: c } = await db.from("contacts").select("value_plan").eq("id", id).single();
  const v = ((c ?? {}) as { value_plan?: Record<string, any> }).value_plan ?? {};
  const { data: m } = await db.from("messages").select("created_at,occurred_at").eq("contact_id", id).eq("direction", "outbound").eq("status", "sent").in("source", ["manual", "talk"]).order("created_at", { ascending: false }).limit(1);
  const mine = ((m ?? []) as { created_at: string; occurred_at: string | null }[])[0];
  const times = [v.answered_at, v.page_sent_at, mine?.occurred_at ?? mine?.created_at].filter((x): x is string => !!x && !Number.isNaN(Date.parse(x)));
  return times.length ? times.sort().pop()! : null;
}

/** The chat open in the tab: is it theirs, and did they write last? Then on the card with the time they wrote. Reading only. */
async function readOpenChat(p: Person, ch: "instagram" | "facebook", source: string, warm: boolean): Promise<string | null> {
  const sel = 'div[role="textbox"][contenteditable="true"]';
  if (!page("wait", "--selector", sel, "--timeout", "25000").ok) return null;
  await jitter(2, 4);
  let b; try { b = JSON.parse(evalJs(bubblesJs(sel))); } catch { return null; }
  const { data } = await db.from("contacts").select("full_name,company,language,instagram_handle,facebook_url,linkedin_url,value_plan").eq("id", p.id).single();
  const r = (data ?? {}) as Record<string, any>;
  const person = { id: p.id, name: r.full_name ?? p.name, company: r.company ?? null, lang: (r.language === "en" ? "en" : "sv") as "sv" | "en", slug: r.value_plan?.page_slug ?? null,
    ig: r.instagram_handle ?? null, fb: r.facebook_url ?? null, li: r.linkedin_url ?? null, ours: [] as string[] };
  if (!bubblesAreThem(person, ch, b)) return null;
  const last = lastInbound(b);
  if (!last) return null;
  // answered on another channel after they wrote: nothing waits here
  const answered = await lastAnswerAt(p.id);
  if (answered && last.at && Date.parse(last.at) <= Date.parse(answered)) return null;
  return handleReply(p, `${ch}_dm` as "instagram_dm" | "facebook_dm", last.text, source, warm, last.at);
}
const WARM = ["yes", "loom_owed", "page_live", "booked", "replied"];

/** Adam answered in the chat himself (on his phone): an open reply on the card is closed with his words, so it leaves "Your moves" and
 *  "Waiting" by itself (12 Nov 2026: Grant Sharp still showed as waiting after Adam's "hahah got you, good luck with everything you do!!"). */
async function answeredHere(p: Person, channel: "instagram_dm" | "facebook_dm" | "linkedin_dm", text: string): Promise<boolean> {
  const { data } = await db.from("contacts").select("value_plan").eq("id", p.id).single();
  const v = ((data ?? {}) as { value_plan?: Record<string, any> }).value_plan ?? {};
  const open = typeof v.reply?.at === "string" && (!v.answered_at || v.reply.at > v.answered_at);
  if (!open) return false;
  if (!DRY) await post(`/api/people/${p.id}/talk`, { action: "save", who: "me", channel, text: text.replace(/^(You|Du):\s*/i, "").slice(0, 600) });
  log(`${channel}: ${p.name} answered by Adam in the chat, closed on the card`);
  return true;
}

/**
 * He answered in the chat himself and the card knows nothing of it (24 Nov 2026, Brandco: he wrote on Instagram, Adam answered on his phone and
 * deleted the calendar event; the card still said "call 18:20" and held neither message. Adam: "You're slacking behind on what is happening …
 * I catch these things myself … so I do stuff myself"). The inbox row then starts with "You:", so the reader used to pass it by. When his last
 * words in the row are not on the card, the chat is opened and everything after the last message the card has is saved, theirs and his, with
 * the times in the chat. Opening is safe: the last word is his, so he has read all of theirs and nothing new shows as "Seen". No alert and
 * no answer is asked for: he has answered. At most the last 12 messages; once per preview.
 */
const HAND_FILE = path.join(APP, "ig-hand-read.json");
const handSeen = (): Record<string, string> => { try { return JSON.parse(fs.readFileSync(HAND_FILE, "utf8")); } catch { return {}; } };
const handDone = (id: string, mark: string) => { if (DRY) return; const seen = handSeen(); seen[id] = mark; fs.writeFileSync(HAND_FILE, JSON.stringify(seen, null, 1)); };
type CardMsg = { dir: string; n: string };
const cardHas = (known: CardMsg[], text: string, dir?: string) => { const n = norm(text); const k = n.slice(0, 28); return k.length >= 4 && known.some((m) => (!dir || m.dir === dir) && (m.n.startsWith(k) || n.startsWith(m.n.slice(0, 28)))); };
/** Does the card lack what he last wrote in this chat? null = nothing to read (already there, or already tried for these words). */
async function handNeeded(p: Person, preview: string): Promise<{ mark: string; known: CardMsg[] } | null> {
  const mine = preview.replace(/^(You|Du):\s*/i, "").replace(/…$/, "").trim();
  const mark = norm(mine).slice(0, 40);
  if (mark.length < 4 || handSeen()[p.id] === mark) return null;
  const { data: have } = await db.from("messages").select("direction,body").eq("contact_id", p.id).eq("channel", "instagram_dm").neq("status", "draft").order("occurred_at", { ascending: false }).limit(15);
  const known = ((have ?? []) as { direction: string; body: string | null }[]).map((m) => ({ dir: m.direction, n: norm(m.body ?? "") })).filter((m) => m.n.length >= 4);
  if (cardHas(known, mine, "outbound")) { handDone(p.id, mark); return null; }
  return { mark, known };
}
/** The chat is open: everything after the last message the card has goes on the card, in order, with the chat's own times. */
async function readHandOpen(p: Person, need: { mark: string; known: CardMsg[] }): Promise<string | null> {
  const sel = 'div[role="textbox"][contenteditable="true"]';
  const why = (w: string) => { log(`ig_inbox hand read ${p.name}: ${w}`); return null; };
  if (!page("wait", "--selector", sel, "--timeout", "25000").ok) return why("the chat did not open");
  await jitter(2, 4);
  let b; try { b = JSON.parse(evalJs(bubblesJs(sel))); } catch { return why("the chat could not be read"); }
  const { data } = await db.from("contacts").select("full_name,company,language,instagram_handle,facebook_url,linkedin_url,value_plan").eq("id", p.id).single();
  const r = (data ?? {}) as Record<string, any>;
  const person = { id: p.id, name: r.full_name ?? p.name, company: r.company ?? null, lang: (r.language === "en" ? "en" : "sv") as "sv" | "en", slug: r.value_plan?.page_slug ?? null,
    ig: r.instagram_handle ?? null, fb: r.facebook_url ?? null, li: r.linkedin_url ?? null, ours: [] as string[] };
  if (!bubblesAreThem(person, "instagram", b)) return why(`the open chat is not theirs (${String(b.head ?? "").slice(0, 60)}${b.err ? `, ${b.err}` : ""})`);
  const SYSTEM = /^(seen|sett|delivered|levererat|sent|active|aktiv|message request|meddelandeförfrågan|unsent a message|tog tillbaka|liked a message|reacted|reagerade)/i;
  const items = (b.items as { kind: "in" | "out" | "time" | "center"; text: string }[]).filter((i) => !SYSTEM.test(i.text) && !/^(for|till) .{1,60} · bjoorn ventures$/i.test(i.text) && !/^app\.bjoornventures\.com$/i.test(i.text));
  // from the bottom up, each message with the time label above it, until one the card already has
  const tail: { dir: "in" | "out"; text: string; at: string | null }[] = [];
  for (let k = items.length - 1; k >= 0 && tail.length < 12; k--) {
    const it = items[k];
    if (it.kind !== "in" && it.kind !== "out") continue;
    // a link card's caption under a message ("meet.google.com", "cal.com") is not a message
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(it.text.trim()) || /^\[(image|video|photo|gif|sticker)\]$/i.test(it.text.trim()) || /\|\s*(Cal\.com|Loom|YouTube|Google Meet)\s*$/i.test(it.text.trim())) continue;
    if (cardHas(need.known, it.text, it.kind === "in" ? "inbound" : "outbound")) break;
    let at: string | null = null;
    for (let j = k - 1; j >= 0; j--) { if (items[j].kind === "time" || (items[j].kind === "center" && /\d{1,2}[:.]\d{2}/.test(items[j].text))) { at = labelTime(items[j].text); if (at) break; } }
    tail.unshift({ dir: it.kind, text: it.text, at });
  }
  // only a chat whose last word is his: their words unanswered are the reader's own job (handleReply)
  if (!tail.length || tail[tail.length - 1].dir !== "out") { handDone(p.id, need.mark); return why(tail.length ? "their words are last in the chat, left to the reader" : `nothing new found in ${items.length} lines of the chat`); }
  let last = 0; let n = 0;
  for (const m of tail) {
    // times never run backwards on the card: a message without its own label follows the one before it by a second
    let t = m.at ? Date.parse(m.at) : NaN; if (!Number.isFinite(t) || t <= last) t = last ? last + 1000 : Date.now() - (tail.length - n) * 1000;
    last = t;
    await post(`/api/people/${p.id}/talk`, { action: "save", who: m.dir === "out" ? "me" : "them", channel: "instagram_dm", text: m.text.slice(0, 4000), at: new Date(t).toISOString() });
    n++;
  }
  const theirs = tail.filter((m) => m.dir === "in").length;
  if (DRY) for (const m of tail) log(`  dry ${m.dir === "in" ? "THEM" : "ADAM"} ${m.at ?? "-"}: ${m.text.replace(/\s+/g, " ").slice(0, 160)}`);
  log(`instagram_dm: ${p.name} answered by Adam in the chat: ${theirs} of theirs and ${n - theirs} of his put on the card`);
  handDone(p.id, need.mark);
  return `${p.name}: answered by Adam by hand, ${n} message(s) put on the card`;
}

/**
 * The name each person's Instagram chat shows, onto their card (value_plan.chat_names.instagram). The inbox list shows that name and nothing else, and for
 * some people it is nothing like the card's (Brandco is "Sefer Grant Holmgren"), so their reply could not be placed (14 Nov 2026). The sender reports the
 * name when it writes to someone; this fills it in for everyone already messaged, off their profile page's title ("Name (@handle) • Instagram …"). A
 * profile page is opened, never a chat: nobody is shown anything. Warm people first, then the most recently messaged. `IG_NAMES_MAX` people a run.
 */
async function igNames(): Promise<string> {
  const max = Number(process.env.IG_NAMES_MAX ?? 12);
  const { data } = await db.from("contacts").select("id,full_name,instagram_handle,last_outbound_at,status:value_plan->>status,chat_names:value_plan->chat_names,done:value_plan->cadence->done").eq("dream100", true).not("instagram_handle", "is", null).limit(3000);
  type Row = { id: string; full_name: string | null; instagram_handle: string | null; last_outbound_at: string | null; status: string | null; chat_names: Record<string, string> | null; done: Record<string, { skipped?: boolean }> | null };
  const warm = (st: string | null) => (["loom_owed", "yes", "page_live", "booked"].includes(st ?? "") ? 0 : 1);
  const todo = ((data ?? []) as unknown as Row[])
    .filter((r) => (r.instagram_handle ?? "").trim() && !r.chat_names?.instagram && Object.entries(r.done ?? {}).some(([k, d]) => k.endsWith(":instagram") && !d?.skipped))
    .sort((a, b) => warm(a.status) - warm(b.status) || String(b.last_outbound_at ?? "").localeCompare(String(a.last_outbound_at ?? "")));
  if (!todo.length) return "ig_names: everyone messaged on Instagram has their chat's name on their card";
  openTab(); const got: string[] = []; let misses = 0;
  try {
    for (const r of todo.slice(0, max)) {
      if (fs.existsSync(STOP)) break;
      const handle = r.instagram_handle!.replace(/^@/, "").replace(/\/+$/, "").trim();
      await goto(`https://www.instagram.com/${handle}/`, [3, 6]);
      if (loggedOut("instagram")) return `ig_names: logged out, Adam has to log in again (${got.length} done)`;
      // the page's own share title carries it; the tab's title stays "(1) Instagram" while the tab runs out of sight (measured 14 Nov 2026)
      const title = evalJs(`(document.querySelector('meta[property="og:title"]') || {}).content || document.title || ""`);
      // "Sefer Grant Holmgren (@handle-c9970) • Instagram photos and videos"; with no display name the list shows the handle itself
      const m = title.match(/^(.*?)\s*\(@([A-Za-z0-9._]+)\)/);
      const name = m && m[2].toLowerCase() === handle.toLowerCase() ? (m[1].trim() || handle) : /^@?[A-Za-z0-9._]+\s*[•·]/.test(title) ? handle : "";
      if (!name) { misses++; if (misses >= 4 && !got.length) return `ig_names: the profile pages are not giving a name (title "${title.slice(0, 60)}"), stopped`; continue; }
      await post("/api/send", { id: r.id, action: "chat_name", ch: "instagram", name });
      got.push(`${r.full_name} = ${name}`);
    }
  } finally { closeTab(); }
  return `ig_names: ${got.length} of ${todo.length} named (${got.slice(0, 6).join("; ")}${got.length > 6 ? "…" : ""})${misses ? `, ${misses} without a readable name` : ""}`;
}

async function igInbox(): Promise<string> {
  openTab(); const out: string[] = []; const skipped: string[] = []; let opened = 0; let rowsSeen = 0; const handTodo: { p: Person; head: string; preview: string; need: { mark: string; known: CardMsg[] } }[] = [];
  try {
    await goto("https://www.instagram.com/direct/inbox/", [8, 14]);
    if (loggedOut("instagram")) return "ig_inbox: logged out, Adam has to log in again";
    // deep enough to reach answers under a day of new sends (11 Nov 2026: ~20 new chats pushed Robin Pryce's question out of reach)
    // the list scrolls inside its own panel, not the page (13 Nov 2026: scrolling the page moved nothing, the reader saw the top ~12 chats,
    // and Troy Rudd's "Vi har redan någon på content" sat below a day of sends unread by the machine). Scroll that panel and gather
    // the rows at every step: the list may drop rows that scroll out of view
    const SCROLL_LIST = '(() => { const left = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left < window.innerWidth * 0.45; }; const ok = (el) => el && el.scrollHeight > el.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(el).overflowY); let el = null; const row = Array.from(document.querySelectorAll("div[role=\\"button\\"]")).filter(left).find(e => /\\n·\\n/.test(e.innerText || "")); for (let x = row; x && !el; x = x.parentElement) if (ok(x)) el = x; if (!el) el = Array.from(document.querySelectorAll("div")).filter(d => left(d) && ok(d)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0] || null; if (!el) return "none"; const before = el.scrollTop; el.scrollTop += 1400; return el.scrollTop > before ? "moved" : "end"; })()';
    const gathered = new Map<string, string[]>();
    // 14 Nov 2026: a row with a NEW message ends with the word "Unread" after the age ("Name", their words, "·", "42m", "Unread"). The age had to be the
    // last line, so every unread row was thrown away: the reader only ever saw a reply after Adam had opened it himself. Brandco's yes sat 45 minutes
    // unseen by the machine. Whatever comes after the age (Unread, a badge) is cut off before the row is judged.
    const gather = () => { for (const l of JSON.parse(evalJs('JSON.stringify(Array.from(document.querySelectorAll("div[role=\\"button\\"]")).filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left < window.innerWidth * 0.45; }).map(e => e.innerText.normalize("NFC").split("\\n").map(s => s.trim()).filter(Boolean)).map(l => { for (let k = l.length - 1; k >= 2 && k >= l.length - 3; k--) if (/^(\\d+[mhdw]|now|Yesterday|Igår|[A-Z][a-z]{2}|[A-ZÅÄÖ][a-zåäö]{1,3})$/.test(l[k])) return l.slice(0, k + 1); return l; }).filter(l => l.length >= 3 && l.length <= 7 && /^(\\d+[mhdw]|now|Yesterday|Igår|[A-Z][a-z]{2}|[A-ZÅÄÖ][a-zåäö]{1,3})$/.test(l[l.length - 1])).slice(0, 120))')) as string[][]) gathered.set(l.join("\n"), l); };
    gather();
    // the list can still be loading (or a pop-up sits on top): "none" is tried again a few times before giving up
    let misses = 0, how = "";
    for (let i = 0; i < 30; i++) { const r = evalJs(SCROLL_LIST); how = r; await jitter(1.2, 2.2); gather(); if (r === "moved") continue; if (r === "none" && ++misses < 4) { await sleep(2500); continue; } break; }
    // out of sight (Orca in the background) Instagram shows about 15 chats and loads no more, whatever is scrolled; fewer than 8 means the list itself did not load
    if (gathered.size < 8) log(`ig_inbox: only ${gathered.size} rows (list scroll: ${how})`);
    // a chat row the reader can't read (a dot between the words and no age it knows near the end) is said out loud, with the row: that is how a new
    // shape of row is found by the machine and not by Adam (the "Unread" word after the age hid every new message until 14 Nov 2026). Health reports it.
    try {
      const odd = JSON.parse(evalJs('JSON.stringify(Array.from(document.querySelectorAll("div[role=\\"button\\"]")).filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left < window.innerWidth * 0.45; }).map(e => e.innerText.normalize("NFC").split("\\n").map(s => s.trim()).filter(Boolean)).filter(l => l.length >= 3 && l.length <= 9 && l.includes("·") && !l.slice(-3).some(x => /^(\\d+[mhdw]|now|Yesterday|Igår|[A-Z][a-z]{2}|[A-ZÅÄÖ][a-zåäö]{1,3})$/.test(x))).map(l => l[0].slice(0, 30) + " … " + l.slice(-2).join(" | ").slice(0, 40)).slice(0, 5))')) as string[];
      if (odd.length) log(`ig_inbox unreadable rows: ${odd.join("; ")}`);
    } catch { /* the check itself must never stop a read */ }
    // the inbox rows on the left, each as the lines a person reads: the display name, the preview ("You: …" when the last word was his,
    // "2 new messages" when theirs is unread), "·", the age. Only the left panel: the open chat on the right is buttons too.
    const rows = [...gathered.values()];
    const receiptsOff = fs.existsSync(path.join(APP, "ig-read-receipts-off"));
    rowsSeen = rows.length;
    for (const lines of rows) {
      const head = lines[0] ?? "";
      const glued = norm(head).replace(/ /g, "");
      const content = lines.slice(1, -1).filter((l) => l !== "·" && !/^(Verified|Verifierad|Active now|Aktiv nu)$/i.test(l) && norm(l) !== norm(head) && norm(l).replace(/ /g, "") !== glued);
      const preview = content.join(" ").trim();
      if (!head || !preview) continue;
      // ours, not theirs: "Du:" as well as "You:", "You sent …", our own page's link card, Instagram's own notices
      if (/^(You|Du):\s/i.test(preview) || /^(You|Du) (sent|skickade|replied|svarade|reacted|reagerade|unsent|liked|gillade)\b/i.test(preview)) {
        const me = /^(You|Du):\s/i.test(preview) ? personOfRow(head) : undefined;
        if (DRY) log(`  dry own row: ${head.slice(0, 40)} | ${preview.slice(0, 90)} | ${lines[lines.length - 1] ?? ""} | card ${me?.name ?? "-"}`);
        if (me) {
          const TEMPLATE = /^(You|Du):\s*(Har du hunnit|Have you had a chance|Vill du ha videon som fil|Want the video as a file|Är det någon annan|Is someone else handling|Sista meddelandet|Last message from me)/i;
          // his own words, written in the last three days, that the card does not have: the whole exchange is read into it after the list has been gone
          // through (readHandOpen). A sequence step and our own page's link are the machine's and already on the card. His booking link is not our page:
          // "bjoornventures" alone used to rule the row out, which is how his answer to Brandco (cal.com/your-handle/…) was passed by on 24 Nov 2026.
          const stampOf = lines[lines.length - 1] ?? "";
          const recent = /^\d+\s*[smh]$/i.test(stampOf) || /^[1-3]\s*d$/i.test(stampOf) || /^(now|nu|just now|yesterday|igår)$/i.test(stampOf);
          const machines = TEMPLATE.test(preview) || /app\.bjoornventures\.com|·\s*bjoorn ?ventures/i.test(preview);
          const need = recent && !machines && handTodo.length < 4 ? await handNeeded(me, preview).catch(() => null) : null;
          if (DRY && recent && !machines) log(`  dry hand: ${me.name} ${need ? "the card lacks his words, chat to be read" : "nothing to read"}`);
          if (need) handTodo.push({ p: me, head, preview, need });
          else if (!TEMPLATE.test(preview) && !/bjoorn ?ventures|bjoornventures\.com/i.test(preview)) await answeredHere(me, "instagram_dm", preview);
        }
        continue;
      }
      if (/bjoorn ?ventures|bjoornventures\.com/i.test(preview)) continue;
      // Instagram refused our message to someone on the list ("This account can't receive your message because they don't allow new message
      // requests"): the sender had marked it sent (Robin Pike, 16 and 19 Nov 2026). Their Instagram is closed on the card, once.
      if (/can.t receive your message|don.t allow new message requests|kan inte ta emot ditt meddelande/i.test(preview)) {
        const who = personOfRow(head);
        const F = path.join(APP, "ig-refused.json");
        let seen: Record<string, string> = {}; try { seen = JSON.parse(fs.readFileSync(F, "utf8")); } catch { seen = {}; }
        if (who && !seen[who.id]) {
          await hub("/api/send", { method: "POST", body: JSON.stringify({ id: who.id, step: 0, ch: "instagram", action: "cant" }) }).catch(() => null);
          seen[who.id] = new Date().toISOString(); fs.writeFileSync(F, JSON.stringify(seen, null, 1));
          out.push(`${who.name}: Instagram refuses message requests, closed on the card`);
        }
        continue;
      }
      if (/message unavailable|meddelandet är inte tillgängligt|^Liked a message$|^Gillade ett meddelande$/i.test(preview)) continue;
      // two weeks back: "35m", "4h", "3d", "1w", "Yesterday" and a weekday all count
      const stamp = lines[lines.length - 1] ?? "";
      const m = stamp.match(/^(\d+)([mhdw])$/);
      if (m && ((m[2] === "w" && Number(m[1]) > 2) || (m[2] === "d" && Number(m[1]) > 14))) continue;
      const p = personOfRow(head);
      if (!p && !receiptsOff) { skipped.push(`${head.slice(0, 30)}: no card for this name`); continue; }
      // read receipts still on: the reply is saved from the row, unopened, so they never see "Seen" without an answer (Adam, 12 Nov 2026).
      // Every follow-up stops and Adam gets it; the whole message is read when it is answered.
      if (p && !receiptsOff) {
        const got = await handleReply(p, "instagram_dm", preview, "instagram", WARM.includes(p.status ?? ""), null, false, rowEarliest(stamp));
        out.push(`${p.name}: ${got}`);
        continue;
      }
      // open THIS row: found again by its first line (the list re-renders after every click), never by a pattern over the page's names
      const clicked = evalJs(`(() => { const want = ${JSON.stringify(norm(head))}; const n = (s) => (s || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\\s+/g, " ").trim(); const row = Array.from(document.querySelectorAll('div[role="button"]')).find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left < window.innerWidth * 0.45 && n((e.innerText || "").split("\\n")[0]) === want; }); if (!row) return "no row"; row.click(); return "clicked"; })()`);
      if (clicked !== "clicked") { skipped.push(`${head.slice(0, 30)}: row not found to open`); continue; }
      opened++;
      // no card by the name: the chat's own handle decides (only when read receipts are off, so opening shows nothing on their side)
      let who = p;
      if (!who) {
        await sleep(3500);
        const handle = evalJs(`(() => { const a = Array.from(document.querySelectorAll('a[href^="/"]')).map(x => x.getAttribute("href")).find(h => /^\\/[A-Za-z0-9._]+\\/?$/.test(h || "") && !/^\\/(direct|explore|reels|accounts|stories)\\b/.test(h || "")); return (a || "").replace(/\\//g, ""); })()`).toLowerCase();
        who = lists.people.find((x) => (x.ig ?? "").replace(/^@/, "").toLowerCase() === handle);
        if (!who) { skipped.push(`${head.slice(0, 30)}: not on the board`); continue; }
      }
      const got = await readOpenChat(who, "instagram", "instagram", WARM.includes(who.status ?? ""));
      out.push(`${who.name}: ${got ?? "nothing new"}`);
      await jitter(2, 5);
    }
    // chats he answered by hand that the card knows nothing of: opened one by one from a fresh list (their row is near the top: he just wrote there)
    for (const h of handTodo) {
      if (fs.existsSync(STOP)) break;
      await goto("https://www.instagram.com/direct/inbox/", [5, 9]);
      const click = () => evalJs(`(() => { const want = ${JSON.stringify(norm(h.head))}; const n = (s) => (s || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\\s+/g, " ").trim(); const row = Array.from(document.querySelectorAll('div[role="button"]')).find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left < window.innerWidth * 0.45 && n((e.innerText || "").split("\\n")[0]) === want; }); if (!row) return "no row"; row.click(); return "clicked"; })()`);
      let clicked = click();
      // the list may still be loading after the reload ("none"): tried a few times, then scrolled down until their row is there
      for (let i = 0, misses = 0; clicked !== "clicked" && i < 40; i++) { const r = evalJs(SCROLL_LIST); if (r === "none") { if (++misses >= 4) break; await sleep(2500); } else if (r !== "moved") { clicked = click(); break; } else await jitter(1.0, 1.8); clicked = click(); }
      let got: string | null = null;
      if (clicked !== "clicked") log(`ig_inbox hand read ${h.p.name}: their row was not found in the list`);
      if (clicked === "clicked") got = await readHandOpen(h.p, h.need).catch((e) => { log(`ig_inbox hand read ${h.p.name}: ${String((e as Error).message).slice(0, 120)}`); return null; });
      if (got) out.push(got); else await answeredHere(h.p, "instagram_dm", h.preview);
      await jitter(2, 5);
    }
  } finally { closeTab(); }
  if (skipped.length) log(`ig_inbox skipped: ${skipped.slice(0, 20).join("; ")}`);
  // "read" = from the list row; "opened" = the chat was clicked open (only when read receipts are off, so they see nothing)
  return `ig_inbox: ${out.filter((x) => !/nothing new$/.test(x)).join("; ") || "no new answers from prospects"} (${out.length} read, ${opened} opened, ${skipped.length} skipped, ${rowsSeen} rows)`;
}

/** His moves (lib/moves.ts, the same list as the Today page): one push the first time each one appears. Nothing else reaches his phone
 *  from here (12 Nov 2026: this lane pushed every unsent draft, first messages included, as "yours to answer"). */
/** The machine's list goes to the database whenever it changes, so the hosted hub (where Adam looks) shows it too (lib/moves.ts machineEntries). */
async function mirrorMachineMoves(): Promise<void> {
  let raw = "[]";
  try { raw = fs.readFileSync(path.join(APP, "moves-machine.json"), "utf8"); } catch { /* none yet: an empty list */ }
  const st = state as unknown as { machineMirror?: string };
  if (st.machineMirror === raw || DRY) return;
  let items: unknown[] = [];
  try { items = JSON.parse(raw); } catch { return; }
  const { error } = await db.from("outreach_events").insert({ lead_id: null, event: "machine_moves", at: new Date().toISOString(), meta: { items } });
  if (!error) { st.machineMirror = raw; saveState(); }
}
/**
 * A client did a step of their onboarding (signed, paid, answered the questions, uploaded, booked the call): Adam hears it within five minutes
 * (21 Nov 2026: Stripe's webhook only ticked the step, so nothing told him the money had come and the client got silence). Once per step, kept
 * in its own file so a new day never repeats one; only steps from the last two days, so a first run says nothing about old clients.
 */
const ONB_PUSHED = path.join(APP, "onboarding-pushed.json");
async function onboardingPushes(): Promise<number> {
  const { data: obs, error } = await db.from("client_onboarding").select("account_id,signed_at,invoices,uploads_done_at,call_booked_at").not("sent_at", "is", null);
  if (error) throw new Error(error.message);
  const rows = (obs ?? []) as { account_id: string; signed_at: string | null; invoices: { n: number; status?: string; paidAt?: string | null }[] | null; uploads_done_at: string | null; call_booked_at: string | null }[];
  if (!rows.length) return 0;
  const { data: accts } = await db.from("accounts").select("id,name,onboarding_submitted_at").in("id", rows.map((o) => o.account_id));
  const acct = new Map(((accts ?? []) as { id: string; name: string | null; onboarding_submitted_at: string | null }[]).map((a) => [a.id, a]));
  let pushed: Record<string, string> = {};
  try { pushed = JSON.parse(fs.readFileSync(ONB_PUSHED, "utf8")); } catch { /* first run */ }
  let n = 0;
  for (const o of rows) {
    const a = acct.get(o.account_id), name = a?.name ?? "A client";
    const steps: [string, string | null | undefined, string, string][] = [
      ["signed", o.signed_at, `${name} signed the agreement`, "Invoice 1 is theirs to pay now."],
      ...(o.invoices ?? []).filter((i) => i.status === "paid").map((i) => [`paid-${i.n}`, i.paidAt, `${name} paid invoice ${i.n}`, "The money is in. Say welcome today."] as [string, string | null | undefined, string, string]),
      ["questions", a?.onboarding_submitted_at, `${name} answered the onboarding questions`, "Their answers are on the account."],
      ["uploads", o.uploads_done_at, `${name} uploaded their material`, "It is in their Drive folder."],
      ["call", o.call_booked_at, `${name} booked the onboarding call`, "It is in your calendar."],
    ];
    for (const [step, at, title, body] of steps) {
      const key = `${o.account_id}:${step}`;
      if (!at || pushed[key] || Date.now() - Date.parse(at) > 48 * 3600_000) continue;
      pushed[key] = new Date().toISOString();
      if (!DRY) { fs.writeFileSync(ONB_PUSHED, JSON.stringify(pushed)); await alert(title, body, { url: `https://hub.yourbrand.example/onboarding-flow/${o.account_id}`, priority: "high", phoneBody: body }); }
      log(`onboarding: ${title}`);
      n++;
    }
  }
  return n;
}
async function yoursLane(): Promise<string> {
  await mirrorMachineMoves().catch(() => null);
  const onb = await onboardingPushes().catch((e) => { log(`onboarding pushes failed: ${String((e as Error).message).slice(0, 120)}`); return 0; });
  if (onb) log(`yours: ${onb} onboarding step(s) pushed`);
  if (!fs.existsSync(path.join(APP, "auto-answers-on"))) return "yours: the machine is not answering by itself yet, every reply already pushed";
  let j: { items?: { kind: string; person_id?: string | null; name: string; title: string; detail?: string | null; due_at?: string | null }[] };
  try { j = await hub("/api/moves"); } catch (e) { return `yours: moves not available (${String((e as Error).message).slice(0, 80)})`; }
  // the first run only learns what is already on his list (he has seen it on Today); from then on, only new moves reach his phone
  const firstRun = !(state as unknown as { pushedMoves?: Record<string, string> }).pushedMoves;
  const pushed = ((state as unknown as { pushedMoves?: Record<string, string> }).pushedMoves ??= {});
  let n = 0;
  for (const it of j.items ?? []) {
    if (!["answer", "checkin", "gift", "machine"].includes(it.kind)) continue; // Looms and calls have their own pushes (nudges, call reminders)
    const key = `${it.kind}:${it.person_id ?? it.name}:${(it.detail ?? "").slice(0, 60)}`;
    if (pushed[key]) continue;
    // 24 Nov 2026, Adam: "the notifications are going crazy on things I don't care about so I never check them". His phone hears what a PERSON did
    // and is his to answer. A check-in, a gift and the machine's own notes (an invite to fix, a fault) wait on Today and in the morning list. The one
    // exception: the machine cannot send or read at all, and has not been able to for two hours.
    if (it.kind !== "answer") {
      const dead = it.kind === "machine" && /nothing is sent or read|stopped itself/i.test(it.title);
      const first = ((state as unknown as { quietSince?: Record<string, string> }).quietSince ??= {});
      first[key] ??= new Date().toISOString();
      if (!dead || Date.now() - Date.parse(first[key]) < 2 * 3600_000) continue;
    }
    pushed[key] = new Date().toISOString();
    if (firstRun) continue;
    if (!DRY) await alert(`${it.name}: your move`, `${it.title}${it.detail ? `: ${it.detail.slice(0, 200)}` : ""}`, { url: it.person_id ? cardUrl(it.person_id) : undefined, priority: "high", phoneBody: it.title, routine: it.kind !== "answer" });
    n++;
  }
  saveState();
  return `yours: ${n} pushed`;
}

/** scripts/sender/health.mts: every bug found by hand on 13 Nov 2026 is a check there, so the machine finds the next one before Adam does. */
async function healthLane(): Promise<string> {
  const r = spawnSync("npx", ["tsx", "scripts/sender/health.mts", ...(DRY ? ["--dry"] : [])], { cwd: ROOT, encoding: "utf8", timeout: 10 * 60_000, env: { ...process.env } });
  for (const l of (r.stdout ?? "").split("\n").filter((x) => x.startsWith("new: "))) log(`health ${l}`);
  return (r.stdout ?? "").trim().split("\n").slice(-1)[0]?.slice(0, 300) || `health: no answer (${(r.stderr ?? "").trim().slice(-120)})`;
}

/** The two reports of plan v2 (12 Nov 2026): 08:00 Bali today's moves, 20:00 what the machine did. Built as GET /api/report, but nothing
 *  sent them (found 13 Nov 2026), so Adam never got either. Once a day each, to his Mac and phone, the Today page as the link. */
async function reportsLane(): Promise<string> {
  const f = path.join(APP, "reports-sent.json");
  let sent: Record<string, string> = {};
  try { sent = JSON.parse(fs.readFileSync(f, "utf8")); } catch { sent = {}; }
  const day = baliDay(), h = baliHour(), out: string[] = [];
  for (const [kind, at] of [["morning", 8], ["evening", 20]] as const) {
    if (h < at || sent[kind] === day) continue;
    // a morning report at 15:00 tells him nothing new: the Mac was off; the next one comes on time
    if (h > at + 3) { sent[kind] = day; continue; }
    let j: { title?: string; lines?: string[]; push?: string };
    try { j = await hub(`/api/report?kind=${kind}`); } catch (e) { out.push(`${kind}: not available (${String((e as Error).message).slice(0, 60)})`); continue; }
    if (!DRY) await alert(j.title ?? (kind === "morning" ? "Your moves today" : "What the machine did today"), j.push ?? (j.lines ?? []).join(" · ").slice(0, 180), { url: "https://hub.yourbrand.example/today", priority: "default", phoneBody: j.push ?? undefined, routine: true, key: `report:${kind}:${day}` });
    sent[kind] = day; out.push(`${kind} sent`);
    // the outreach loop's own report (skill /outreach-loop writes loop-report.txt each run): with the evening one, once per new text.
    // Adam was told he gets one short report a day; until 19 Nov 2026 it only sat in the loop's T3 thread.
    if (kind === "evening") {
      try {
        const txt = fs.readFileSync(path.join(APP, "loop-report.txt"), "utf8").trim();
        if (txt && sent.loop_text !== txt) {
          // not pushed since 24 Nov 2026 (Adam: too many notifications): the evening report above is the one message a day; the loop's text stays in its file
          sent.loop_text = txt; out.push("loop report kept in its file");
        }
      } catch { /* no loop report yet */ }
    }
  }
  if (!DRY) fs.writeFileSync(f, JSON.stringify(sent));
  return `reports: ${out.join("; ") || "none due"}`;
}

// ── messages sent BECAUSE of them: the breakdown after a yes, the machine's answers, call reminders (12 Nov 2026) ────────────
type Ch4 = "email" | "instagram" | "facebook" | "linkedin";
type Custom = { kind: "page" | "answer" | "reminder"; id: string; name: string; lang?: "sv" | "en"; ch: Ch4; href: string; body: string; subject?: string | null; to?: string[] | null; key?: string; message_id?: string; file?: string; fileUrl?: string; approved?: boolean };
/** Their day: Swedes 07-22 Stockholm time; English 08-22 in London or New York. Nothing goes out to anyone at night.
 *  `from`: an earlier first hour. The breakdown after his Loom goes from 06:00 their time (Adam, 14 Nov 2026: "The Loom goes out as soon as
 *  possible … their daytime is actually good, but then we can send it at 6 a.m."). */
function theirDay(lang: string | null | undefined, from?: number): boolean {
  const hourIn = (tz: string) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: tz }).format(new Date()));
  if (lang === "en") { const l = hourIn("Europe/London"), n = hourIn("America/New_York"), f = from ?? 8; return (l >= f && l < 22) || (n >= f && n < 22); }
  const st = hourIn("Europe/Stockholm"); return st >= (from ?? 7) && st < 22;
}
/** One run per queue at a time, whoever starts it (the loop or an every-minute job): the same breakdown is never sent twice. */
function queueLock(label: string): (() => void) | null {
  const f = path.join(APP, `queue-${label}.lock`);
  try {
    const cur = JSON.parse(fs.readFileSync(f, "utf8")) as { pid: number; at: number };
    let alive = false; try { process.kill(cur.pid, 0); alive = true; } catch { /* that run is gone */ }
    if (alive && cur.pid !== process.pid && Date.now() - cur.at < 2 * 3_600_000) return null;
  } catch { /* no lock */ }
  fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: Date.now() }));
  return () => { try { fs.unlinkSync(f); } catch { /* already gone */ } };
}
function runQueue(entries: Custom[], label: string): string {
  if (!entries.length) return `${label}: nothing to send`;
  const unlock = DRY ? () => {} : queueLock(label);
  if (!unlock) return `${label}: nothing to send here, another run is sending it`;
  try { return runQueueNow(entries, label); } finally { unlock(); }
}
function runQueueNow(entries: Custom[], label: string): string {
  // a breakdown, an answer or a call reminder is due and the browser is closed: opened first, never "0 sent" (14 Nov 2026: only the send lanes reopened it)
  if (!DRY && !orcaUp()) return `${label}: nothing to send while the browser is closed (${entries.length} waiting)`;
  const f = path.join(APP, `queue-${label}.json`); fs.writeFileSync(f, JSON.stringify(entries));
  const chans = [...new Set(entries.map((e) => e.ch))].join(",");
  const r = spawnSync("npx", ["tsx", "scripts/sender/orca-send.mts", "--queue", f, "--channels", chans, DRY ? "--dry" : "--send", "--max", String(entries.length), "--pace", "0,1", "--hours", "00-24"], { cwd: ROOT, encoding: "utf8", timeout: 2 * 3_600_000, env: { ...process.env } });
  const sent = (r.stdout ?? "").split("\n").filter((l) => l.startsWith("sent")).length;
  return `${label}: ${sent} sent of ${entries.length} · ${(r.stdout ?? "").trim().split("\n").slice(-1)[0]?.slice(0, 160) ?? ""}`;
}
/** A yes, his Loom on the page: the breakdown goes out at once on the platforms they talk to him on ("Underbart, här är genomgången: …").
 *  Adam (12 Nov 2026): the first message says it is already made, so nothing goes in between. */
/**
 * His one-time logins in the machine's own Chrome (decision "browser-login" on Today, 16 Nov 2026): one press, and a normal Chrome window on
 * the machine's profile opens with Instagram, Facebook, LinkedIn and Gmail. Asked from the every-minute breakdown job, so the window is there
 * within a minute of the press and not after the loop's current run. Opened once: the answer is stamped as acted on.
 */
async function browserLoginAsked(): Promise<void> {
  const d = await decisionOf("browser-login");
  if (d.answer !== "open" || d.applied || DRY) return;
  spawn("npx", ["tsx", "scripts/sender/browser.mts", "login"], { cwd: ROOT, detached: true, stdio: "ignore" }).unref();
  await decisionApplied("browser-login", "The window is open: log in to Instagram, Facebook, LinkedIn and Gmail, then close that window. The machine checks the logins and moves over by itself after that.");
  log("browser-login: the login window was opened on the machine's profile");
}
async function breakdownLane(): Promise<string> {
  try { await browserLoginAsked(); } catch { /* the next minute asks again */ }
  // asked every minute by its own job (com.outreach.breakdown): one count, and the cards are read only when a Loom is on a page that never went out
  const { count, error } = await db.from("contacts").select("id", { count: "exact", head: true }).eq("dream100", true)
    .in("value_plan->>status", ["yes", "loom_owed", "page_live"]).not("value_plan->>loom_id", "is", null).is("value_plan->>page_sent_at", null);
  if (!error && !count) return "breakdown: nothing to send";
  const j = await hub<{ send?: { id: string; name: string; lang: "sv" | "en"; steps?: { status?: string | null; since?: string | null }; sends?: { ch: string; href: string | null; body: string }[]; others?: { ch: string; href: string | null; body: string }[] }[] }>("/api/looms");
  const entries: Custom[] = [];
  for (const it of j.send ?? []) {
    if (it.steps?.since || it.steps?.status === "running" || !theirDay(it.lang, 6)) continue; // the page is still being written, or it is before 06:00 / after 22:00 for them
    // T49 (3 Dec 2026): the breakdown goes on EVERY platform they have, not only the one they said yes on. The Loom is the step before the call
    // and only 22 % of English Looms were opened (Swedes 62 %): a breakdown in a chat they don't read is a Loom never played. WhatsApp never.
    for (const x of [...(it.sends ?? []), ...(it.others ?? [])]) if (x.href && x.body && ["email", "instagram", "facebook", "linkedin"].includes(x.ch) && !entries.some((e) => e.id === it.id && e.ch === x.ch)) entries.push({ kind: "page", id: it.id, name: it.name, lang: it.lang, ch: x.ch as Ch4, href: x.href, body: x.body });
  }
  if (!entries.length) return "breakdown: nothing to send";
  return runQueue(entries, "breakdown");
}
/** 24 h and 1 h before a booked call: by email (the address they booked with) and on the platform they talk to Adam on. */
async function remindersLane(): Promise<string> {
  let j: { due?: { key: string; person_id: string; name: string; ch: string; to?: string; href?: string; subject?: string; body: string; lang?: "sv" | "en" }[] };
  try { j = await hub("/api/reminders/due"); } catch (e) { return `reminders: not available (${String((e as Error).message).slice(0, 80)})`; }
  const entries: Custom[] = [];
  for (const d of j.due ?? []) {
    const href = d.ch === "email" ? (d.to ? `https://mail.google.com/mail/?authuser=adam%40yourbrand.example&view=cm&fs=1&to=${encodeURIComponent(d.to)}&su=${encodeURIComponent(d.subject ?? "")}` : "") : d.href ?? "";
    if (href && d.body && ["email", "instagram", "facebook", "linkedin"].includes(d.ch)) entries.push({ kind: "reminder", id: d.person_id, name: d.name, lang: d.lang, ch: d.ch as Ch4, href, body: d.body, subject: d.subject ?? null, to: d.to ? [d.to] : null, key: d.key });
  }
  return runQueue(entries, "reminders");
}
/**
 * Where an emailed answer goes (lib/email-reply answerMailTo). One that greets the person goes to their addresses; one that greets someone else
 * (an assistant, a colleague) goes to that one address only, or is held with the reason. 16 Nov 2026: an answer opening "Hej Sam!" went to
 * Henrik Holmgren's own addresses, because every emailed answer went to the addresses on the card whoever it was written to.
 */
async function answerMail(row: Record<string, any>, m: { id: string; contact_id: string; body: string; subject: string | null }, own: string | null): Promise<{ href: string | null; to: string[] } | { hold: string }> {
  const { answerMailTo } = await import(`${ROOT}/lib/email-reply.ts`);
  const { draftedTo } = await import(`${ROOT}/lib/talk.ts`);
  const { data: inb } = await db.from("messages").select("body").eq("contact_id", m.contact_id).eq("channel", "email").eq("direction", "inbound").order("occurred_at", { ascending: false }).limit(1);
  const lastIn = ((inb ?? []) as { body: string | null }[])[0]?.body ?? null;
  const goes = answerMailTo(m.body ?? "", row, await draftedTo(m.contact_id, m.id).catch(() => null), lastIn) as { to: string[]; inThread?: true } | { hold: string };
  if ("hold" in goes) return goes;
  // written to the one who signed their last mail: only as a reply in that thread (it goes to the address they wrote from), never a new mail to every address
  if (goes.inThread && !/#(all|inbox)\/|\/#.*thread|th=|thread/i.test(own ?? "")) return { hold: "written to the one who wrote last, and there is no thread to answer in" };
  const theirs = [row.email, ...(row.emails ?? [])].filter(Boolean).map((a: string) => a.trim().toLowerCase());
  if (goes.to.every((a) => theirs.includes(a))) return { href: own, to: goes.to };
  if (!(m.subject ?? "").trim()) return { hold: "written to someone else, and a new email to them needs a subject" };
  return { href: `https://mail.google.com/mail/?authuser=adam%40yourbrand.example&view=cm&fs=1&to=${encodeURIComponent(goes.to.join(","))}&su=${encodeURIComponent(m.subject ?? "")}`, to: goes.to };
}
/** An emailed answer with no subject of its own is a reply in the thread of the first email, when there is one. Without this the link was a
 *  compose window: a new email with an empty subject (24 Nov 2026, the answer to Patrik Pike Lundgren had subject null). */
const threadSubject = (ch: string, subject: string | null | undefined, row: Record<string, any>): string | null =>
  (subject ?? "").trim() || (ch === "email" && row.value_plan?.gmail_thread ? `Re: ${row.value_plan?.cadence?.steps?.[0]?.email?.subject ?? ""}`.trim() : null);
/** What he pressed "Send it" on: see the comment inside. Works whether or not the machine's own answers are switched on. */
async function approvedEntries(): Promise<Custom[]> {
  const { chatLinks } = await import(`${ROOT}/lib/send-links.ts`);
  // what he pressed "Send it" on (source "approved", lib/talk approveSend): his press is the look, so no second one, no daily count, every one of them
  // (he may approve a DM and an email to the same person), a week to go out. Only an unfilled field stops it. In their daytime like everything else.
  const { data: okd } = await db.from("messages").select("id,contact_id,channel,body,subject,created_at,occurred_at,source").eq("status", "draft").eq("source", "approved")
    .gte("created_at", new Date(Date.now() - 30 * 24 * 3600_000).toISOString()).order("occurred_at", { ascending: true }).limit(50);
  const mine: Custom[] = [];
  for (const m of (okd ?? []) as { id: string; contact_id: string; channel: string; body: string; subject: string | null; occurred_at: string | null; created_at: string }[]) {
    if (Date.now() - Date.parse(m.occurred_at ?? m.created_at) > 7 * 24 * 3600_000) continue;
    const { data: r } = await db.from("contacts").select("id,full_name,first_name,language,market,email,emails,instagram_handle,facebook_url,linkedin_url,whatsapp,value_plan").eq("id", m.contact_id).single();
    if (!r) continue;
    const row = r as Record<string, any>; const lang = row.market === "en" || (row.market !== "sv" && row.language === "en") ? "en" : "sv";
    if (!theirDay(lang)) continue;
    const ch = (m.channel ?? "").replace("_dm", "") as Ch4;
    if (!["email", "instagram", "facebook", "linkedin"].includes(ch) || !(m.body ?? "").trim() || /\{[a-z_]+\}/i.test(m.body ?? "")) { await db.from("messages").update({ source: "worker" }).eq("id", m.id); log(`answers: ${row.full_name}'s approved message handed back (can't be sent as it is)`); continue; }
    let href = ch === "facebook" ? (fbMessagesUrl(row.facebook_url) ?? null) : ch === "linkedin" ? row.linkedin_url : chatLinks(row)(ch, { subject: threadSubject(ch, m.subject, row), body: m.body });
    let to: string[] | null = null;
    if (ch === "email") {
      const goes = await answerMail(row, m, href);
      if ("hold" in goes) { await db.from("messages").update({ source: "worker" }).eq("id", m.id); log(`answers: ${row.full_name}'s approved message handed back (${goes.hold})`); continue; }
      href = goes.href; to = goes.to;
    }
    if (!href) { log(`answers: ${row.full_name}'s approved message has nowhere to go on ${ch}`); continue; }
    mine.push({ kind: "answer", id: m.contact_id, name: row.full_name ?? "", lang, ch, href, body: m.body, subject: m.subject, to, message_id: m.id, approved: true });
  }
  return mine;
}
/** The machine's own answers (lib/worker/talk-jobs marks them source "auto"): only after Adam has gone through every message
 *  (the file auto-answers-on), in their day, at most 3 a person a day, the newest draft per person. */
async function answersLane(): Promise<string> {
  if (!fs.existsSync(path.join(APP, "auto-answers-on"))) { const mine = await approvedEntries(); return mine.length ? runQueue(mine, "answers") : "answers: off until Adam has gone through the message list"; }
  // "auto-warm" (24 Nov 2026): every other answer the writer wrote that is not his alone (lib/worker/talk-jobs.ts). Ten minutes old before it
  // goes (nobody answers in forty seconds), two days to go out in their daytime.
  const since = new Date(Date.now() - 48 * 3600_000).toISOString(), ripe = new Date(Date.now() - 2 * 60_000).toISOString();
  const { data } = await db.from("messages").select("id,contact_id,channel,body,subject,created_at,source").eq("status", "draft").in("source", ["auto", "auto-file", "auto-warm"]).gte("created_at", since).lte("created_at", ripe).order("created_at", { ascending: false });
  const { chatLinks } = await import(`${ROOT}/lib/send-links.ts`);
  const latest = new Map<string, { id: string; contact_id: string; channel: string; body: string; subject: string | null; source: string; created_at: string }>();
  for (const m of (data ?? []) as { id: string; contact_id: string; channel: string; body: string; subject: string | null; source: string; created_at: string }[]) if (!latest.has(m.contact_id)) latest.set(m.contact_id, m);
  const today = baliDay(); state.answered ??= {}; const counts = (state.answered[today] ??= {});
  const entries: Custom[] = [];
  for (const m of latest.values()) {
    if ((counts[m.contact_id] ?? 0) >= 3) continue;
    if (m.source === "auto-warm" && Date.now() - Date.parse((m as { created_at?: string }).created_at ?? "") < 10 * 60_000) continue;
    const { data: r } = await db.from("contacts").select("id,full_name,first_name,language,email,emails,instagram_handle,facebook_url,linkedin_url,whatsapp,value_plan").eq("id", m.contact_id).single();
    if (!r) continue;
    const row = r as Record<string, any>; const lang = row.language === "en" ? "en" : "sv";
    if (!theirDay(lang)) continue;
    const ch = (m.channel ?? "").replace("_dm", "") as Ch4;
    // a platform the machine can't write on (WhatsApp, X): his, said at once instead of sitting in the machine's lane for 12 h
    if (!["email", "instagram", "facebook", "linkedin"].includes(ch)) { if (m.source === "auto-warm") { await db.from("messages").update({ source: "worker" }).eq("id", m.id); log(`answers: ${row.full_name}'s answer handed to Adam (the machine can't send on ${ch})`); } continue; }
    // the second look before the machine speaks for him: short, one link at most, no price, no "pitch", no dashes, his language.
    // Anything else becomes his (the yours lane pushes it) instead of going out
    const words = m.body ?? "";
    const { bannedWords } = await import(`${ROOT}/lib/words-gate.ts`);
    const why = bannedWords(words) || words.length > (m.source === "auto-warm" && ch === "email" ? 1200 : 700) ? "too long" : (words.match(/https?:\/\//g) ?? []).length > 1 ? "more than one link" : /\b\d[\d .]*\s?(kr|kronor|sek|usd|eur|dollars?)\b|[$€£]\s?\d/i.test(words) ? "a price"
      : /pitch|inte en sälj|not a sales/i.test(words) ? "the word pitch" : /\u2014|\u2013/.test(words) ? "a dash" : /\{[a-z_]+\}/i.test(words) ? "an unfilled field"
      : (lang === "sv" ? /\b(the|and|you|your)\b/i.test(words) && !/[åäö]/i.test(words) : /[åäö]/i.test(words)) ? "the wrong language" : "";
    // their own words ask what it costs: his to answer, whatever the draft says (20 Nov 2026, Folke Ward's "What do you charge")
    const { data: lastIn } = await db.from("messages").select("body").eq("contact_id", m.contact_id).eq("direction", "inbound").order("occurred_at", { ascending: false }).limit(1).maybeSingle();
    const { PRICE } = await import(`${ROOT}/lib/moves.ts`);
    if (PRICE.test(String((lastIn as { body?: string } | null)?.body ?? ""))) { await db.from("messages").update({ source: "worker" }).eq("id", m.id); log(`answers: ${row.full_name}'s answer handed to Adam (they asked the price)`); continue; }
    if (why) { await db.from("messages").update({ source: "worker" }).eq("id", m.id); log(`answers: ${row.full_name}'s answer handed to Adam (${why})`); continue; }
    let href = ch === "facebook" ? (fbMessagesUrl(row.facebook_url) ?? null) : ch === "linkedin" ? row.linkedin_url : chatLinks(row)(ch, { subject: threadSubject(ch, m.subject, row), body: m.body });
    let to: string[] | null = null;
    if (ch === "email") {
      const goes = await answerMail(row, m, href);
      if ("hold" in goes) { await db.from("messages").update({ source: "worker" }).eq("id", m.id); log(`answers: ${row.full_name}'s answer handed to Adam (${goes.hold})`); continue; }
      href = goes.href; to = goes.to;
    }
    if (!href) continue;
    // the video file, when that is what they asked for: fetched to the Mac once, attached by the sender
    let file: string | undefined, fileUrl: string | undefined;
    if (m.source === "auto-file") {
      fileUrl = row.value_plan?.asset_url ?? undefined;
      if (!fileUrl) continue;
      file = path.join(APP, "files", `${m.contact_id}.mp4`);
      if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), { recursive: true }); const got = spawnSync("curl", ["-sL", "--max-time", "120", "-o", file, fileUrl]); if (got.status !== 0 || !fs.existsSync(file) || fs.statSync(file).size < 10_000) { try { fs.unlinkSync(file); } catch { /* none */ } continue; } }
    }
    entries.push({ kind: "answer", id: m.contact_id, name: row.full_name ?? "", lang, ch, href, body: m.body, subject: m.subject, to, message_id: m.id, file, fileUrl });
    counts[m.contact_id] = (counts[m.contact_id] ?? 0) + 1;
  }
  const mine = await approvedEntries();
  saveState();
  return runQueue([...mine, ...entries], "answers");
}

// ── Skool: join the prospect's free community, or a free one the same owner runs (Adam, 11 Nov) ─────────────────────
const SKOOL_EMAIL = process.env.SKOOL_EMAIL ?? "you@yourbrand.example";
const SKOOL_PHONE = process.env.SKOOL_PHONE ?? "";
async function skoolAnswers(group: string, about: string, questions: string[]): Promise<string[]> {
  const { runClaude, extractJson } = await import(`${ROOT}/lib/claude.ts`);
  // written for THIS group (Adam, 12 Nov 2026: "saying that I run a brand marketing business will not let me into other groups … look at
  // the question, look at the actual group and then answer from there"): a keen new member of exactly this community, in its own words
  const prompt = `Write the answers Adam Bjöörn (24, Swedish, lives in Bali) gives to the membership questions of the free Skool community "${group}", so the admins see right away that he belongs in THIS group and let him in.
About the community (its own words): ${about.slice(0, 1500)}
Rules:
- Read what the group is about and who it is for, and answer as a keen new member of exactly that group: his interest in its topic, what he wants to learn or get better at there, why this owner's way of doing it appeals to him, how he will take part.
- Use the group's own words and topic. Specific beats generic. One or two plain sentences per answer, first person, warm, in the language the questions are written in.
- Never mention his business, marketing, content services, clients or selling anything. No links.
- Don't claim credentials, numbers or results he would have to prove (no job titles, revenue, client counts).
- A question asking for an email: person-c463b@example.com A question asking for a phone number: ${SKOOL_PHONE || "leave it empty"}. A yes/no or rule-agreement question: agree.
- Never leave a question empty unless told to.
Questions:
${questions.map((q, i) => `${i + 1}. ${q}`).join("\n")}
Return JSON {"answers": ["...", ...]} with exactly ${questions.length} items.`;
  try { const j = extractJson(await runClaude({ prompt, model: "sonnet", noMcp: true, timeoutMs: 90_000, label: "skool-answers" })) as { answers?: string[] }; if ((j.answers ?? []).length === questions.length) return (j.answers ?? []).map(String); } catch { /* fall through */ }
  return questions.map(() => `I've been following ${group} and want to learn and take part here.`);
}
/** On a group's About page: "Free" or a price, and the JOIN GROUP button. Returns what happened. */
async function joinHere(url: string): Promise<"joined" | "pending" | "paid" | "no-button" | "failed"> {
  await goto(url.replace(/\?.*$/, "").replace(/\/about$/, "") + "/about", [5, 10]);
  const text = snapshotText();
  if (/MEMBERSHIP PENDING|You're a member|Cancel membership request/i.test(text)) return "pending";
  const price = text.match(/\$\s?\d[\d,.]*\s*\/\s*(month|year|mo)|\$\s?\d[\d,.]*/i);
  if (price && !/StaticText "Free"/.test(text)) return "paid";
  if (!clickNamed("button", /^JOIN GROUP$|^JOIN$|^REQUEST TO JOIN/i)) return "no-button";
  await jitter(3, 5);
  // questions, if the owner set any: every textbox in the dialog gets an answer, email and phone get his
  const r = refs();
  const boxes = Object.entries(r).filter(([, x]) => x.role === "textbox").map(([k, x]) => ({ ref: k, name: x.name ?? "" }));
  if (boxes.length) {
    const group = (text.match(/title[^\n]*/)?.[0] ?? "").slice(0, 80);
    const asked = boxes.filter((b) => !/e-?mail|phone|telefon/i.test(b.name)).map((b) => b.name || "Why do you want to join?");
    const answers = asked.length ? await skoolAnswers(group, text.slice(0, 1200), asked) : [];
    let n = 0;
    for (const b of boxes) {
      const v = /e-?mail/i.test(b.name) ? SKOOL_EMAIL : /phone|telefon/i.test(b.name) ? SKOOL_PHONE : (answers[n++] ?? "");
      if (!v) continue;
      page("click", "--element", `@${b.ref}`); page("type", "--input", v); await jitter(1, 2);
    }
    if (!clickNamed("button", /^(SUBMIT|SEND|SEND REQUEST|JOIN|JOIN GROUP|DONE|CONTINUE)$/i)) return "failed";
    await jitter(3, 5);
  }
  // the page answers with a GOT IT dialog, then the button reads MEMBERSHIP PENDING (or the group opens): read the buttons, not the prose
  await jitter(3, 5);
  clickNamed("button", /^GOT IT$/i);
  await jitter(2, 3);
  const names = Object.values(refs()).filter((x) => x.role === "button").map((x) => x.name ?? "");
  if (names.some((n) => /MEMBERSHIP PENDING|Cancel membership request/i.test(n))) return "pending";
  if (!names.some((n) => /^JOIN GROUP$|^JOIN$/i.test(n))) return "joined";
  return "failed";
}
async function skoolJoin(): Promise<string> {
  const CAPJ = 5;
  if (lane("skool_join").today >= CAPJ) return "skool_join: cap reached";
  const todo: { id: string; name: string; href: string; market: string }[] = [];
  for (const market of ["en", "sv"]) {
    const j = await hub<{ communities?: { id: string; name: string; label: string; href: string; state: string; joined: string | null }[] }>(`/api/send?market=${market}`);
    for (const c of j.communities ?? []) if (c.label === "Skool" && !c.joined && !state.seen[`skool:${c.id}`]) todo.push({ ...c, market });
  }
  if (!todo.length) return "skool_join: nothing to join";
  openTab(); const out: string[] = [];
  try {
    for (const c of todo.slice(0, CAPJ - lane("skool_join").today)) {
      if (fs.existsSync(STOP)) break;
      let where = c.href, result = await joinHere(c.href);
      if (result === "paid") {
        // the owner may run a free one too: their profile lists every group with "Free" or a price
        const owner = String((page("snapshot", "--urls").result as { snapshot?: string } | undefined)?.snapshot ?? "").match(/url=(https:\/\/www\.skool\.com\/@[^\]\s"]+)/)?.[1];
        if (owner) {
          await goto(owner, [4, 8]);
          const t = String((page("snapshot", "--urls").result as { snapshot?: string } | undefined)?.snapshot ?? "");
          const lines = t.split("\n"); let free: string | null = null;
          for (let i = 0; i < lines.length && !free; i++) {
            const m = lines[i].match(/link "([^"]+)" \[ref=\w+, url=(https:\/\/www\.skool\.com\/([a-z0-9-]+))\/about/);
            if (m && m[3] !== "skoolers" && /StaticText "Free"/.test(lines.slice(i, i + 6).join("\n"))) free = m[2];
          }
          if (free) { where = free; result = await joinHere(free); } else result = "paid";
        }
      }
      state.seen[`skool:${c.id}`] = result; saveState();
      if (result === "joined" || result === "pending") {
        await post("/api/send", { id: c.id, action: "co_join" });
        await post(`/api/people/${c.id}/notes`, { body: `Joined ${where.replace(/\?.*$/, "")} on Skool (${result}). The machine did it.` }).catch(() => null);
        lane("skool_join").today++; saveState();
      }
      out.push(`${c.name}: ${result}${where !== c.href ? " (a free group by the same owner)" : ""}`);
      log(`skool_join: ${c.name}: ${result} ${where}`);
      await jitter(60, 180);
    }
  } finally { closeTab(); }
  return `skool_join: ${out.join("; ") || "nothing"}`;
}

/** The inbox list shows only the ~15 most recent chats to a tab that runs out of sight (Orca in the background: Instagram loads no more rows there, measured
 *  14 Nov 2026), and every message the machine sends moves that chat to the top. So the inbox is read right before a send run: a reply is caught while it is
 *  still near the top, never buried under the run's own sends. A failed read never stops the sends (the chat gate still reads each chat before typing). */
async function readFirst(reader: () => Promise<string>): Promise<string> {
  try { return await reader(); } catch (e) { try { closeTab(); } catch { /* already closed */ } return `inbox read before sending failed (${String((e as Error).message).slice(0, 80)})`; }
}
const LANES: Lane[] = [
  // all day (23 Nov 2026): approving sends nothing by itself (each platform keeps its own hours), but with 07-21 three English solo videos made
  // on 22 Nov morning waited until the next morning once the Mac slept at 12:41 and the operator came back at 22:27 Bali, and missed a night of English lanes
  { name: "approve", window: [0, 24], everyMin: 60, run: approveLane },
  // Swedish first, and room kept for them: 11 Nov 2026, 25 English cold first emails used the whole cap before 14:00 and the after-Loom
  // emails to Hugo Nash, Arvid Nash and Tage Ekström (people who already said yes) waited a day
  { name: "email", window: [7, 24], everyMin: 45, run: async () => {
    const svTime = baliHour() >= 14 && baliHour() < 23;
    const sv = svTime ? senderLane("sv", "email", remaining("email"), "3,9", "00-24") : "";
    // English gets only what the Swedish emails still due today leave, in their hours too (12 Nov 2026: with 4 a run the English run took
    // turns and used the cap while 13 Swedish touches waited); the list is from the start of the cycle, so it errs toward Swedish
    const en = senderLane("en", "email", Math.max(0, remaining("email") - svEmailDue()), "3,9", "00-24");
    return [sv, en].filter(Boolean).join(" · ");
  } },
  // in their day as well as his (13 Nov 2026): 09-21 Bali alone sent Swedes their DMs from 02:00 Stockholm time.
  // 14 Nov 2026: 08-24 Bali. With 09-21 the English DMs had seven hours a day (New York's evening, London's morning) and ~40 people who had the email
  // waited 2-3 days for the first message on Instagram and Facebook; until midnight Bali is London's afternoon and New York's morning
  { name: "instagram", window: [8, 24], everyMin: 60, run: async () => { const read = await readFirst(igInbox); return `${read} · ` + `${theirDay("sv") ? senderLane("sv", "instagram", remaining("instagram"), "3,8", "08-24") : "instagram sv: night in Sweden"} · ${theirDay("en") ? senderLane("en", "instagram", remaining("instagram"), "3,8", "08-24") : "instagram en: night in London and New York"}`; } },
  { name: "facebook", window: [8, 24], everyMin: 60, run: async () => { const read = await readFirst(fbInbox); return `${read} · ` + `${theirDay("sv") ? senderLane("sv", "facebook", remaining("facebook"), "3,8", "08-24") : "facebook sv: night in Sweden"} · ${theirDay("en") ? senderLane("en", "facebook", remaining("facebook"), "3,8", "08-24") : "facebook en: night in London and New York"}`; } },
  { name: "linkedin", window: [8, 24], everyMin: 90, run: async () => liSenderBusy() ? "linkedin: li_accept is sending right now, next round" : `${theirDay("sv") ? senderLane("sv", "linkedin", remaining("linkedin"), "5,12", "08-24") : "linkedin sv: night in Sweden"} · ${theirDay("en") ? senderLane("en", "linkedin", remaining("linkedin"), "5,12", "08-24") : "linkedin en: night in London and New York"}` },
  { name: "li_sync", window: [8, 22], everyMin: 180, run: liSync },
  // 07-23 Bali (22 Nov 2026, was 10-20): the evening lanes crowd it out after 16:00, so 21 Nov had four runs and 11 invites against 15; LinkedIn gave the newest yeses
  { name: "li_connect", window: [7, 23], everyMin: 60, run: liConnect },
  // an accept answered within minutes, any hour (19 Nov 2026; its own job com.outreach.liaccept every 10 min, the loop only when that job is silent)
  { name: "li_accept", window: [0, 24], everyMin: 10, run: liAccept },
  // invites pending over 21 days withdrawn, at most 10 a day
  { name: "li_withdraw", window: [10, 20], everyMin: 24 * 60, run: liWithdraw },
  // around the clock (13 Nov 2026): a Swede answering at 19:00 is 02:00 in Bali and waited until 08:00 Bali, ten hours, while the
  // machine could have answered in their evening. The rows are read from the inbox list, never opened, so nothing shows on their side
  { name: "li_inbox", window: [0, 24], everyMin: 90, run: liInbox },
  { name: "fb_inbox", window: [0, 24], everyMin: 45, run: fbInbox },
  { name: "ig_inbox", window: [0, 24], everyMin: 45, run: igInbox },
  // the name each person's Instagram chat shows, so the reader can place their reply (12 profile pages a run, no chat is opened)
  { name: "ig_names", window: [8, 24], everyMin: 30, run: igNames },
  { name: "skool_join", window: [9, 21], everyMin: 180, run: skoolJoin },
  // the machine checks its own day (11 Nov 2026): every chat message opened again, the day's sends against the cards
  { name: "audit", window: [8, 23], everyMin: 60, run: auditLane },
  // every warm person's chat opened and read, so an answer never waits under newer chats again (Robin Pryce, 11 Nov 2026)
  { name: "warm_sweep", window: [8, 23], everyMin: 120, run: warmSweep },
  // Looms owed and answers waiting push Adam's phone (Bali waking hours)
  { name: "nudges", window: [8, 23], everyMin: 60, run: nudges },
  { name: "breakdown", window: [0, 24], everyMin: 10, run: breakdownLane },
  { name: "reminders", window: [0, 24], everyMin: 10, run: remindersLane },
  { name: "answers", window: [0, 24], everyMin: 5, run: answersLane },
  { name: "yours", window: [0, 24], everyMin: 5, run: yoursLane },
  { name: "reports", window: [8, 24], everyMin: 15, run: reportsLane },
  { name: "health", window: [0, 24], everyMin: 60, run: healthLane },
];

async function runLane(l: Lane) {
  // the every-minute reminders job (com.outreach.reminders) logs only when it sends or fails, and leaves the operator's state alone
  const quiet = MINUTE_JOBS.includes(ONCE);
  if (!quiet) log(`▶ ${l.name}`);
  // 18 Nov 2026: "nothing to send while the browser is closed (1 waiting)" was kept quiet too, so Anders Sandberg's 1 h reminder sat unsent with
  // no line anywhere (T3 ran without the browser port). Only a lane with truly nothing to send stays quiet.
  try { const s = await l.run(); if (!(quiet && /nothing to send(?! while)/.test(s))) log(`${/while the browser is closed/.test(s) ? "✗" : "✓"} ${s}`); }
  catch (e) { log(`✗ ${l.name}: ${String((e as Error).message).slice(0, 200)}`); try { closeTab(); } catch { /* already closed */ } }
  if (quiet) return;
  lane(l.name).lastAt = new Date().toISOString(); saveState();
}

if (ONCE) {
  if (!MINUTE_JOBS.includes(ONCE)) await loadLists(); // the every-minute jobs need no lists
  else if (!DRY) { try { fs.writeFileSync(jobBeat(ONCE), new Date().toISOString()); } catch { /* disk */ } }
  const l = LANES.find((x) => x.name === ONCE); if (!l) { console.error("no lane", ONCE); process.exit(1); }
  await runLane(l); process.exit(0);
}
log(`operator up (cycle ${CYCLE_MIN} min, caps ${JSON.stringify(CAP)})`);
// the Mac stays awake while the operator runs (12 Nov 2026: a sleeping Mac stops everything without a word)
try { spawn("/usr/bin/caffeinate", ["-ims", "-w", String(process.pid)], { detached: true, stdio: "ignore" }).unref(); } catch { /* caffeinate missing */ }
/** The watchdog (scripts/sender/watchdog.mts, every 5 min) reads this: no beat for 40 minutes = "the machine has stopped" on Adam's phone. */
// the file is for the Mac's watchdog; the row (every ten minutes at most) is for the hosted hub, where Adam looks: Today says "the machine is running"
// from it and goes red when it is old (14 Nov 2026: Orca was closed for nine hours and nothing on the hub said so)
let lastBeatRow = 0;
let lastBrowser: boolean | null = null;
const beat = () => {
  try { fs.writeFileSync(path.join(APP, "heartbeat"), new Date().toISOString()); } catch { /* disk */ }
  if (DRY) return;
  // the row also says whether the browser is there, and a change goes out at once: Today must not say "running" for ten minutes after it closed
  const browser = orcaReady();
  if (Date.now() - lastBeatRow > 10 * 60_000 || browser !== lastBrowser) { lastBeatRow = Date.now(); lastBrowser = browser; void db.from("outreach_events").insert({ lead_id: null, event: "operator_beat", at: new Date().toISOString(), meta: { browser } }).then(() => null, () => null); }
};
/** Something only Adam can fix (logged out of a platform, a block): on his moves list and on his phone, once per 6 h per kind. */
function machineMove(kind: string, title: string, detail: string) {
  const f = path.join(APP, "moves-machine.json");
  let items: { kind: string; title: string; detail: string; at: string }[] = [];
  try { items = JSON.parse(fs.readFileSync(f, "utf8")); } catch { items = []; }
  const old = items.find((x) => x.kind === kind);
  items = [...items.filter((x) => x.kind !== kind), { kind, title, detail, at: old?.at ?? new Date().toISOString() }];
  fs.writeFileSync(f, JSON.stringify(items, null, 1));
  if (!old || Date.now() - Date.parse(old.at) > 6 * 3600_000) void alert(title, detail, { priority: "high", phoneBody: detail });
}
function machineMoveDone(kind: string) {
  const f = path.join(APP, "moves-machine.json");
  try { const items = JSON.parse(fs.readFileSync(f, "utf8")) as { kind: string }[]; fs.writeFileSync(f, JSON.stringify(items.filter((x) => x.kind !== kind), null, 1)); } catch { /* none */ }
}
/** A login page instead of the inbox: everything on that platform stops until Adam logs in again in Orca. */
function loggedOut(platform: "instagram" | "facebook" | "linkedin"): boolean {
  const url = evalJs("location.href"), text = evalJs("document.body ? document.body.innerText.slice(0, 3000) : ''");
  const out = platform === "instagram" ? /\/accounts\/login|\/challenge\//.test(url) || /^\s*Log in\b|Log into Instagram|Logga in på Instagram/m.test(text)
    : platform === "facebook" ? /\/login|checkpoint/.test(url) || /Log in to Facebook|Logga in på Facebook/.test(text)
    : /\/login|\/checkpoint|\/authwall|uas\/login/.test(url) || /Sign in to LinkedIn|Logga in på LinkedIn/.test(text);
  if (out) machineMove(`login-${platform}`, `Log in to ${platform[0].toUpperCase()}${platform.slice(1)} again in ${backend() === "t3" ? "T3's browser" : "Orca"}`, `The machine is logged out of ${platform}: nothing is sent or read there until you log in again.`);
  else machineMoveDone(`login-${platform}`);
  return out;
}
for (;;) {
  try {
    beat();
    // a new day keeps what outlives it (readState: LinkedIn's connect misses, pushed moves): 19 Nov 2026, the misses were dropped here every
    // midnight, so the same no-Connect profiles (Bo Lindqvist, Linus Rask: they truly have none) took the first slots of every connect run
    if (baliDay() !== state.day) { saveState(); state = readState(); saveState(); log("new day"); }
    if (fs.existsSync(STOP)) { log("STOP file present, idle"); await sleep(CYCLE_MIN * 60_000); continue; }
    await loadLists();
    const h = baliHour();
    // is a lane due now: in its hours, not resting, its interval passed
    // the browser is looked at once a cycle; while it is closed only the lanes that don't need it run
    const browser = DRY || orcaUp();
    const due = (l: Lane): boolean => {
      if (!browser && !NO_BROWSER_LANES.has(l.name)) return false;
      const hr = baliHour(); // a long cycle crosses hours: the window is checked when the lane is picked, not when the cycle began
      if (hr < l.window[0] || hr >= l.window[1]) return false;
      // call reminders have their own launchd job, every minute (com.outreach.reminders: Adam, 13 Nov 2026, "it has to go out 1 h before",
      // and a send run here held Tage Vik's 1 h reminder until it ended); the loop runs them only if that job isn't installed
      if (MINUTE_JOBS.includes(l.name) && (jobAlive(l.name) || (l.name === "reminders" && fs.existsSync(REMINDERS_JOB) && !fs.existsSync(jobBeat("reminders"))))) return false;
      // one lane resting: ~/Library/Application Support/outreach/pause-<lane> holds a Bali date (YYYY-MM-DD) it rests until, or nothing for "until removed"
      const pause = path.join(APP, `pause-${l.name}`);
      if (fs.existsSync(pause)) { const until = fs.readFileSync(pause, "utf8").trim(); if (!until || until >= baliDay()) return false; fs.unlinkSync(pause); log(`${l.name}: pause over`); }
      const last = lane(l.name).lastAt; return !(last && Date.now() - new Date(last).getTime() < l.everyMin * 60_000);
    };
    // the inbox readers jump the queue between lanes (12 Nov 2026: a long Instagram run held every reader back for 1.5 h)
    const READERS = new Set(["ig_inbox", "fb_inbox", "li_inbox", "nudges", "breakdown", "reminders", "answers", "yours", "reports", "health"]);
    // the most overdue lane next, readers first (12 Nov 2026: in list order a cycle of long send runs took 3 hours, so email, listed
    // first, ran once in 3 hours instead of every 45 minutes)
    const lateness = (l: Lane) => { const last = lane(l.name).lastAt; return last ? (Date.now() - Date.parse(last)) / (l.everyMin * 60_000) : Number.POSITIVE_INFINITY; };
    for (let n = 0; n < 60 && !fs.existsSync(STOP); n++) {
      const ready = LANES.filter(due);
      if (!ready.length) break;
      const next = ready.filter((l) => READERS.has(l.name)).sort((a, b) => lateness(b) - lateness(a))[0] ?? ready.sort((a, b) => lateness(b) - lateness(a))[0];
      await runLane(next);
      await jitter(READERS.has(next.name) ? 20 : 60, READERS.has(next.name) ? 60 : 180); // a breath between lanes, like a person switching tabs
      beat();
    }
  } catch (e) { log(`cycle error: ${String((e as Error).message).slice(0, 200)}`); }
  await sleep(CYCLE_MIN * 60_000);
}
