// The sender: does what Adam does by hand, from his own logged-in Orca browser (his decision, 10 Nov 2026).
// Reads today's touches from the hub, opens each chat or compose in one Orca tab, types the hub's words with real
// keystrokes, presses Send, and marks the touch sent in the hub. Human pace: a random gap between sends, waking
// hours only, hard caps per platform per day. Before typing into a chat it reads the open conversation and checks it is THEIRS
// (scripts/sender/thread-gate.mts, since 11 Nov 2026); after Send it checks the words landed there, or it stops every lane.
//
//   npx tsx scripts/sender/orca-send.mts --market sv --channels email --dry            # navigate + locate the box, send nothing
//   npx tsx scripts/sender/orca-send.mts --market sv --channels email,instagram --send --max 10
//   npx tsx scripts/sender/orca-send.mts --market en --channels email --send --person <contact id>
//
// Kill switch: touch ~/Library/Application Support/outreach/sender.STOP (checked before every send).
// Log: ~/Library/Logs/outreach/sender.jsonl, one line per attempt.
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { paneJs, checkBefore, checkAfter, fbMessagesUrl, theirLastMessage, bubblesJs, lastInbound, browserFault, type Person, type Pane, type Bubbles } from "./thread-gate.mts";
import { alert, cardUrl } from "./alert.mts";
import { orderQueue } from "./queue-order.mts";
import { browser } from "./browser.mts";

const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");

type Ch = "email" | "instagram" | "facebook" | "linkedin" | "whatsapp" | "x" | "other";
type Touch = { ch: Ch; done: boolean; closed: boolean; auto: boolean; href: string | null; subject: string | null; body: string | null; to: string[] | null; file: boolean; dueDay?: string | null };
type Item = { id: string; name: string; company?: string | null; lang?: "sv" | "en"; step: number; label: string; review: boolean; approved: boolean; touches: Touch[]; clip?: { url?: string | null } | null };

// ── settings ────────────────────────────────────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const flag = (k: string) => args.includes(`--${k}`);
const opt = (k: string, d: string) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const MARKET = opt("market", "sv");
const CHANNELS = opt("channels", "email").split(",").map((s) => s.trim()) as Ch[];
const SEND = flag("send") && !flag("dry");
const MAX = Number(opt("max", "10"));
const ONLY = opt("person", "");
/** --queue <file.json>: messages the operator hands over (the breakdown after a yes, an answer, a call reminder), not the follow-up rounds.
 *  [{ kind: "page"|"answer"|"reminder", id, name, lang, ch, href, body, subject?, to?, key?, message_id? }] (12 Nov 2026) */
const QUEUE = opt("queue", "");
type Custom = { kind: "page" | "answer" | "reminder"; id: string; name: string; lang?: "sv" | "en"; ch: Ch; href: string; body: string; subject?: string | null; to?: string[] | null; key?: string; message_id?: string; file?: string; fileUrl?: string; approved?: boolean };
const KIND_STEP: Record<Custom["kind"], number> = { page: 1001, answer: 1002, reminder: 1003 };
const [GAP_MIN, GAP_MAX] = opt("pace", SEND ? "3,10" : "0,0").split(",").map(Number); // minutes between sends
const HOURS = opt("hours", "08-22").split("-").map(Number); // Bali hours the sender may work in
const HUB = process.env.SENDER_HUB ?? "http://127.0.0.1:3007";
const ORCA = process.env.ORCA_CLI_COMMAND ?? "orca";

// Daily caps per platform (his numbers, 10 Nov): first messages + follow-ups count together here.
const CAPS: Record<string, number> = { email: Number(process.env.SENDER_CAP_EMAIL ?? 25), instagram: 50, facebook: 30, linkedin: 25, whatsapp: 0, x: 0, other: 0, email_fu: Number(process.env.SENDER_CAP_EMAIL_FU ?? 30) };
/**
 * What a send counts against. An email follow-up of the sequence is a reply in the thread of the first email, from his Gmail (23 Nov 2026; until
 * then lib/value-send sent them from the other mailbox, 30 a day, outside the thread). It has its own 30 a day, so the 25 first emails to new
 * people are never used up by follow-ups, and the follow-ups never wait behind them.
 */
const capKey = (item: { step: number }, t: { ch: string }, custom: unknown): string => (t.ch === "email" && !custom && item.step >= 1 && item.step < 100 ? "email_fu" : t.ch);

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const STOP = path.join(APP, "sender.STOP");
const STATE = path.join(APP, "sender-state.json");
const LOG = path.join(os.homedir(), "Library", "Logs", "outreach", "sender.jsonl");
fs.mkdirSync(APP, { recursive: true });
fs.mkdirSync(path.dirname(LOG), { recursive: true });

const baliDay = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const baliHour = (d = new Date()) => Number(d.toLocaleTimeString("sv-SE", { timeZone: "Asia/Makassar", hour: "2-digit", hour12: false }).slice(0, 2));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (row: Record<string, unknown>) => fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n");

type State = { day: string; sent: Record<string, number> };
function readState(): State {
  try { const s = JSON.parse(fs.readFileSync(STATE, "utf8")) as State; if (s.day === baliDay()) return s; } catch { /* fresh */ }
  return { day: baliDay(), sent: {} };
}
const state = readState();
// people whose conversation page shows no chat box while other people's do (they don't take messages from strangers, or the link
// is off): they go to the back of the queue, and after three such runs the platform comes off their card (11 Nov 2026)
const NOBOX = path.join(APP, "sender-nobox.json");
/** Something the machine could not do lands on Adam's moves (lib/moves.ts reads moves-machine.json; the operator's yours lane pushes it once). */
function machineMove(kind: string, title: string, detail: string) {
  const f = path.join(APP, "moves-machine.json");
  let items: { kind: string; title: string; detail: string; at: string }[] = [];
  try { items = JSON.parse(fs.readFileSync(f, "utf8")); } catch { items = []; }
  // a missing chat is news for three days; after that it has been seen or it no longer matters
  items = items.filter((x) => !x.kind.startsWith("nobox-") || Date.now() - Date.parse(x.at) < 3 * 86_400_000);
  if (items.some((x) => x.kind === kind)) return;
  fs.writeFileSync(f, JSON.stringify([...items, { kind, title, detail, at: new Date().toISOString() }], null, 1));
}
/** It went out after all (a fixed link, a second try): off his list. */
function machineMoveDone(kind: string) {
  const f = path.join(APP, "moves-machine.json");
  try { const items = JSON.parse(fs.readFileSync(f, "utf8")) as { kind: string }[]; if (items.some((x) => x.kind === kind)) fs.writeFileSync(f, JSON.stringify(items.filter((x) => x.kind !== kind), null, 1)); } catch { /* none */ }
}
let lastBoxFound = false; // set by sendOne once a chat box showed: the platform worked in this run
let lastWhy = ""; // the last reason a conversation could not be confirmed, for the note when the platform comes off a card
// 3 Dec 2026: Gmail's login page in the machine's browser stopped every email for 14 h+. Once a run sees it, the rest of the run's emails
// (and the one that met the login page) go through the Gmail API from his main account instead (lib/google-write.ts sendGmail).
let gmailViaApi = process.argv.includes("--gmail-api");
let lastFault = ""; // what the browser showed instead of the chat when the miss was the browser's doing ("login page", "page did not load")
const closeNow = new Set<string>(); // "id:ch" a platform that can never take a typed message for this person: closed after this run, not after three
const TOLD = path.join(APP, "sender-told.json"); // notes already written ("they wrote …"), so a waiting reply is noted once
const told: Record<string, string> = (() => { try { return JSON.parse(fs.readFileSync(TOLD, "utf8")); } catch { return {}; } })();
const nobox: Record<string, { n: number; last: string }> = (() => { try { return JSON.parse(fs.readFileSync(NOBOX, "utf8")); } catch { return {}; } })();
const saveState = () => fs.writeFileSync(STATE, JSON.stringify(state));

// ── the Instagram test without the link (decision ig-no-link-words, 20 Nov 2026) ─────────────────────────────────────
// Instagram first messages (step 0 only) go with Adam's own words minus the link line, and the person's video goes into the chat as a FILE.
// Switch: ~/Library/Application Support/outreach/ig-no-link-test, JSON { on, limit, gate, sent: [{ id, name, at, shown }] }. The first `gate`
// (5) are each opened again after Send and the video must show in the conversation; one that does not turns the switch off and Adam is told.
// The rest (up to `limit`, 20) follow only when all of the first `gate` showed. No file, or on: false = every Instagram first message as before.
// Email, Facebook, LinkedIn and every follow-up keep the link.
const IG_TEST = path.join(APP, "ig-no-link-test");
type IgTest = { on: boolean; limit: number; gate: number; sent: { id: string; name: string; at: string; shown: boolean | null }[]; off_why?: string; off_at?: string };
function igTest(): IgTest | null { try { const t = JSON.parse(fs.readFileSync(IG_TEST, "utf8")) as IgTest; return { ...t, limit: t.limit ?? 20, gate: t.gate ?? 5, sent: t.sent ?? [] }; } catch { return null; } }
/** Does the next Instagram first message go without the link? */
function igTestTakes(): boolean {
  const t = igTest();
  if (!t?.on || t.sent.length >= t.limit) return false;
  if (t.sent.length < t.gate) return true;
  return t.sent.slice(0, t.gate).every((x) => x.shown === true);
}
function igTestRecord(row: { id: string; name: string; shown: boolean | null }, off?: string) {
  const t = igTest(); if (!t) return;
  const at = new Date().toISOString();
  t.sent = [...t.sent.filter((x) => x.id !== row.id), { ...row, at }];
  if (off) { t.on = false; t.off_why = off; t.off_at = at; }
  if (t.sent.length >= t.limit && !off) { t.on = false; t.off_why = `done: ${t.limit} sent`; t.off_at = at; }
  fs.writeFileSync(IG_TEST, JSON.stringify(t, null, 1));
}
/** His words with only the link line taken out: a line that is nothing but a URL. Null when a link sits inside a sentence (then it goes as before). */
function withoutLinkLine(body: string): string | null {
  const out = body.replace(/\r/g, "").split("\n").filter((l) => !/^\s*https?:\/\/\S+\s*$/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return out !== body.trim() && !/https?:\/\//.test(out) ? out : null;
}
/** The person's video, downloaded for the chat's file input; null when it can't be had. */
async function videoFile(url: string, id: string): Promise<string | null> {
  try {
    const dir = path.join(os.tmpdir(), "outreach-ig-video"); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `${id.replace(/[^a-z0-9-]/gi, "")}.mp4`);
    const r = await fetch(url);
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 50_000 || buf.length > 95_000_000) return null; // not a video, or more than a DM takes
    fs.writeFileSync(f, buf);
    return f;
  } catch { return null; }
}
/** The chat's own file input, marked so the engine can reach it: the input nearest the chat box (on a profile, Message opens a small chat
 *  window beside the page and the input sits there, not in [role=main]; tested on @bjoornventures 20 Nov 2026). "ok" when marked. */
const markFileJs = `(() => { const boxes = [...document.querySelectorAll('div[role="textbox"][contenteditable="true"], textarea[placeholder]')].filter((e) => e.getClientRects().length); const box = boxes[boxes.length - 1]; if (!box) return "no box"; let a = box.parentElement; while (a && !a.querySelector('input[type="file"]')) a = a.parentElement; if (!a) return "no input"; document.querySelectorAll('[data-outreach-file]').forEach((e) => e.removeAttribute('data-outreach-file')); a.querySelector('input[type="file"]').setAttribute('data-outreach-file', '1'); return "ok"; })()`;
/** Media in the open conversation: a sent video shows as a large thumbnail with Instagram's play glyph (images/mercury) over it, not as a
 *  <video> (measured 20 Nov 2026). Counted in the chat's own column only (the width of the row that holds the box and its file input), so a profile grid beside the chat window never counts. */
const videosJs = `(() => { const boxes = [...document.querySelectorAll('div[role="textbox"][contenteditable="true"], textarea[placeholder]')].filter((e) => e.getClientRects().length); const box = boxes[boxes.length - 1]; if (!box) return JSON.stringify({ vids: 0, play: 0, failed: false, nobox: true }); let row = box.parentElement; while (row && !row.querySelector('input[type="file"]')) row = row.parentElement; const b = (row || box).getBoundingClientRect(), bt = box.getBoundingClientRect(); const L = b.left - 20, R = b.right + 20; const inCol = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= L && r.right <= R && r.bottom <= bt.top + 5; }; const imgs = [...document.querySelectorAll('img, video')].filter(inCol); const vids = imgs.filter((e) => e.tagName === 'VIDEO' || (e.getBoundingClientRect().width >= 120 && e.getBoundingClientRect().height >= 120 && !/images\\/mercury/.test(e.src || ''))).length; const play = imgs.filter((e) => /images\\/mercury/.test(e.src || '')).length; let col = box; for (let i = 0; i < 14 && col.parentElement; i++) col = col.parentElement; const failed = /couldn.t send|failed to send|not sent|kunde inte skickas|tap to retry|tryck för att försöka igen/i.test((col.innerText || '').slice(-3000)); return JSON.stringify({ vids, play, failed }); })()`;

// ── hub ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
if (!secret) { console.error("no SESSION_SECRET/APP_PASSWORD in env"); process.exit(1); }
const cookie = `outreach_session=ok.${createHmac("sha256", secret).update("ok").digest("hex")}`;
// The hub restarts for a few seconds whenever a session ships (several a day). A message that has just gone out must still be reported, or it comes up
// as "not sent" and goes out twice (14 Nov 2026): a connection error or a 5xx is tried again for about a minute; a 4xx is an answer and is not.
async function hub<T>(pathname: string, init?: RequestInit): Promise<T> {
  let last: unknown = null;
  for (let i = 0; i < 9; i++) {
    try {
      const r = await fetch(`${HUB}${pathname}`, { ...init, headers: { cookie, "content-type": "application/json", ...(init?.headers ?? {}) } });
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
  throw last instanceof Error ? last : new Error(`${pathname}: the hub did not answer`);
}

// ── orca ────────────────────────────────────────────────────────────────────────────────────────────────────────
type OrcaResult = { ok: boolean; result?: Record<string, unknown>; error?: unknown };
// every browser step goes through the machine's browser door (browser.mts): Orca's built-in browser, or the machine's own Chrome
const orca = (...a: string[]): OrcaResult => browser(...a) as OrcaResult;
let PAGE = "";
const page = (...a: string[]) => orca(...a, "--page", PAGE);
const evalJs = (expr: string): string => String((page("eval", "--expression", expr).result as { result?: unknown } | undefined)?.result ?? "");
const goto = (url: string) => { page("goto", "--url", url); page("wait", "--load", "load"); };
// Gmail's full-screen compose (view=cm) closes its own window after Send and after Discard draft. Tested 19 Nov 2026: after the discard the
// engine answers "tab_gone: bound tab is gone", so the NEXT touch in the run opened its link in a dead tab, saw an empty page, and every second
// email cost a fresh-tab retry (or, before 8760ebb, three such misses stopped the Swedish email lane). Before every touch: a tab that no
// longer answers is replaced (new first, then the old one closed, so the run's browser session never ends).
function ensureTab(): boolean {
  if (String((page("eval", "--expression", "1+1").result as { result?: unknown } | undefined)?.result ?? "") === "2") return false;
  const again = orca("tab", "create", "--url", "about:blank");
  const fresh = String((again.result as { browserPageId?: string } | undefined)?.browserPageId ?? "");
  if (!fresh) return false;
  orca("tab", "close", "--page", PAGE);
  PAGE = fresh;
  return true;
}
const waitFor = (selector: string, ms = 20_000) => page("wait", "--selector", selector, "--timeout", String(ms)).ok;
/** The chat box, in-page: the page itself first; LinkedIn's shadow root after (12 Nov 2026), where the focused box wins when several
 *  chat windows are open, so the box typed into is the window the check read. An expression for evalJs; null when there is none. */
const boxJs = (sel: string) => `(() => { const vis = (e) => e.getClientRects().length > 0; const deep = (q) => { const out = []; const walk = (r) => { out.push(...r.querySelectorAll(q)); for (const e of r.querySelectorAll("*")) if (e.shadowRoot) walk(e.shadowRoot); }; walk(document); return out; }; let els = Array.from(document.querySelectorAll(${JSON.stringify(sel)})).filter(vis), shadow = false; if (!els.length) { els = deep(${JSON.stringify(sel)}).filter(vis); shadow = true; } let el = els[els.length - 1]; if (shadow) { let a = document.activeElement; while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; if (a && els.includes(a)) el = a; } return el || null; })()`;
/** Real keystrokes into the focused box; each newline is a key the platform treats as a new line, never as Send. */
function typeLines(body: string, newline: "Enter" | "Shift+Enter") {
  const lines = body.replace(/\r/g, "").split("\n");
  lines.forEach((line, i) => {
    if (line) page("type", "--input", line);
    if (i < lines.length - 1) page("keypress", "--key", newline);
  });
}
/** The snapshot's refs map (ref → {role, name}) is the cheap way to find one named control. */
function findRef(role: string, name: RegExp): string | null {
  const snap = orca("snapshot", "--page", PAGE, "--interactive", "--compact");
  const refs = ((snap.result as { refs?: Record<string, { role?: string; name?: string }> } | undefined)?.refs) ?? {};
  for (const [ref, r] of Object.entries(refs)) if (r.role === role && name.test(r.name ?? "")) return ref;
  return null;
}
const clickNamed = (role: string, name: RegExp): boolean => { const ref = findRef(role, name); return !!ref && page("click", "--element", `@${ref}`).ok; };

// ── who they are, and whose conversation is open ───────────────────────────────────────────────────────────────
const DM: Ch[] = ["instagram", "facebook", "linkedin"];
const CH_NAME: Record<string, string> = { email: "Email", instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn" };
const persons = new Map<string, Person>();
/** Adam's last real answer per person on any channel (his answer on the card, the Loom page, a message by hand): automated follow-ups don't count. */
const answeredAt = new Map<string, string>();
const sentSteps = new Map<string, Set<string>>();
async function loadPersons(items: Item[]) {
  const ids = [...new Set(items.map((i) => i.id))];
  if (!ids.length) return;
  const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
  const { data, error } = await db.from("contacts").select("id,full_name,company,language,instagram_handle,facebook_url,linkedin_url,value_plan").in("id", ids);
  if (error) throw new Error(`cards: ${error.message}`);
  // messages Adam sent by hand or from the card count as answers too
  const { data: mine } = await db.from("messages").select("contact_id,created_at,occurred_at").in("contact_id", ids).eq("direction", "outbound").eq("status", "sent").in("source", ["manual", "talk"]).order("created_at", { ascending: false }).limit(2000);
  for (const m of (mine ?? []) as { contact_id: string; created_at: string; occurred_at: string | null }[]) {
    const at = m.occurred_at ?? m.created_at; const had = answeredAt.get(m.contact_id);
    if (!had || at > had) answeredAt.set(m.contact_id, at);
  }
  const byId = new Map(items.map((i) => [i.id, i]));
  for (const r of (data ?? []) as Record<string, any>[]) {
    const steps = (r.value_plan?.cadence?.steps ?? []) as { dm?: string; email?: { body?: string } }[];
    const lang = byId.get(r.id)?.lang ?? (r.language === "en" ? "en" : "sv");
    const times = [r.value_plan?.answered_at, r.value_plan?.page_sent_at].filter((x: unknown): x is string => typeof x === "string" && !Number.isNaN(Date.parse(x)));
    if (times.length) answeredAt.set(r.id, times.sort().pop()!);
    persons.set(r.id, { id: r.id, name: r.full_name ?? "", company: r.company ?? null, lang, slug: r.value_plan?.page_slug ?? null,
      ig: r.instagram_handle ?? null, fb: r.facebook_url ?? null, li: r.linkedin_url ?? null,
      ours: steps.flatMap((x) => [x?.dm, x?.email?.body]).filter((x): x is string => !!x), aka: r.value_plan?.chat_names ?? null,
      firstWords: r.value_plan?.ig_variant?.kind === "no_link_file" ? (String(steps[0]?.dm ?? "").split("\n").find((l) => l.trim()) ?? null) : null });
    // the cadence steps that really went out, per platform ("2:email"), for the covered-elsewhere rule in the run
    const dn = (r.value_plan?.cadence?.done ?? {}) as Record<string, { skipped?: boolean; closed?: boolean }>;
    sentSteps.set(r.id, new Set(Object.entries(dn).filter(([, d]) => d && !d.skipped && !d.closed).map(([k]) => k)));
  }
}
const readPane = (sel: string): Pane => { try { return JSON.parse(evalJs(paneJs(sel))) as Pane; } catch { return { url: "", head: "", text: "", hrefs: [], err: "unreadable" }; } };
const note = (id: string, body: string) => hub(`/api/people/${id}/notes`, { method: "POST", body: JSON.stringify({ body }) }).catch(() => null);
const notify = (title: string, text: string) => { try { execFileSync("osascript", ["-e", `display notification ${JSON.stringify(text.replace(/\s+/g, " ").slice(0, 200))} with title ${JSON.stringify(title.slice(0, 80))} sound name "Glass"`]); } catch { /* no notification centre */ } };
/** The same words from them already on the card (the inbox reader or an earlier run got there first)? */
async function onCard(id: string, text: string): Promise<boolean> {
  const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
  const { data } = await db.from("messages").select("body").eq("contact_id", id).eq("direction", "inbound").order("created_at", { ascending: false }).limit(12);
  const key = text.replace(/\s+/g, " ").trim().toLowerCase().slice(0, 50);
  return ((data ?? []) as { body: string | null }[]).some((m) => (m.body ?? "").replace(/\s+/g, " ").trim().toLowerCase().includes(key));
}
/** A message in someone else's conversation: every lane stops until Adam (or a fix) lifts the STOP file. */
function halt(reason: string) {
  fs.writeFileSync(STOP, `${new Date().toISOString()} ${reason}\n`);
  log({ result: "HALT", reason });
  try { execFileSync("osascript", ["-e", `display notification ${JSON.stringify(reason.slice(0, 200))} with title "Outreach stopped itself"`]); } catch { /* no notification centre */ }
}

// ── the platforms: open, find the box, type, send, verify ──────────────────────────────────────────────────────
const BODY_SEL: Record<string, string> = {
  email: 'div[aria-label="Meddelandetext"][contenteditable="true"], div[aria-label="Message Body"][contenteditable="true"]',
  instagram: 'div[role="textbox"][contenteditable="true"], textarea[placeholder]',
  facebook: 'div[role="textbox"][contenteditable="true"]',
  linkedin: 'div.msg-form__contenteditable[contenteditable="true"], div[role="textbox"][contenteditable="true"]',
};
const SEND_BUTTON: Record<string, RegExp> = { email: /^(Skicka|Send)( |‪|$)/, instagram: /^(Send|Skicka)$/, facebook: /^(Send|Skicka)|Press enter to send/i, linkedin: /^(Send|Skicka)$/ };

/** A breakdown, an answer or a call reminder went (or was already in the chat): each reports back where it belongs. */
async function reportAsked(id: string, custom: Custom, t: Touch): Promise<void> {
  if (custom.kind === "page") await hub("/api/send", { method: "POST", body: JSON.stringify({ id, action: "page_sent", ch: t.ch, body: t.body, by: "sender" }) });
  else if (custom.kind === "answer") await hub(`/api/people/${id}/talk`, { method: "POST", body: JSON.stringify({ action: "sent", message_id: custom.message_id, body: t.body }) });
  else if (custom.kind === "reminder") await hub("/api/reminders/sent", { method: "POST", body: JSON.stringify({ key: custom.key, ok: true }) });
}
/** The email, sent through the Gmail API (see gmailViaApi). New emails carry his signature, as Gmail's compose adds it; replies do not. */
async function sendEmailApi(item: Item, t: Touch): Promise<"sent" | "dry" | "failed" | "blocked"> {
  const threadId = t.href?.match(/#all\/([0-9a-f]{12,})/)?.[1] ?? null;
  let to = t.to ?? null, subject = t.subject ?? null;
  try { const u = new URL(t.href ?? ""); to ??= u.searchParams.get("to")?.split(",").filter(Boolean) ?? null; subject ??= u.searchParams.get("su"); } catch { /* not a compose link */ }
  if (!threadId && !(to ?? []).length) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "blocked: Gmail API send has no address and no thread", url: t.href }); return "blocked"; }
  const { signed } = await import("/Users/you/outreach-machine/lib/outreach-templates.ts");
  const body = threadId ? t.body! : signed(t.body!);
  if (!SEND) { console.log(`dry     email via the Gmail API: ${item.name} ${threadId ? `(reply in ${threadId})` : `to ${(to ?? []).join(", ")}`}`); return "dry"; }
  let r: { id: string; threadId: string; to: string[] };
  try {
    const { sendGmail } = await import("/Users/you/outreach-machine/lib/google-write.ts");
    r = await sendGmail({ to, subject, body, threadId });
  } catch (e) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `Gmail API send failed: ${String((e as Error).message).slice(0, 160)}`, url: t.href }); return "failed"; }
  const custom = (item as Item & { custom?: Custom }).custom;
  if (custom) await reportAsked(item.id, custom, t);
  else await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "sent", body: t.body, by: "sender" }) });
  { const k = capKey(item, t, custom); state.sent[k] = (state.sent[k] ?? 0) + 1; saveState(); }
  log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "sent", variant: "gmail_api", url: t.href, thread: `https://mail.google.com/mail/?authuser=adam%40yourbrand.example#all/${r.threadId}`, to: r.to, first: (t.body!.split("\n").find((l) => l.trim()) ?? "").slice(0, 80) });
  return "sent";
}

async function sendOne(item: Item, t: Touch, retried = false): Promise<"sent" | "dry" | "skipped" | "failed" | "nobox" | "nobrowser" | "blocked" | "unverified"> {
  if (!t.href || !t.body) return "skipped";
  // the Instagram test without the link: his words minus the link line, the video as a file (decided once per touch, kept on a retry)
  let igFile: string | null = (t as Touch & { igFile?: string }).igFile ?? null;
  if (!igFile && !retried && t.ch === "instagram" && item.step === 0 && !(item as Item & { custom?: Custom }).custom && SEND && igTestTakes()) {
    const words = withoutLinkLine(t.body);
    const url = item.clip?.url ?? null;
    const file = words && url ? await videoFile(url, item.id) : null;
    if (words && file) { igFile = file; t = { ...t, body: words, igFile: file, linkLines: t.body.replace(/\r/g, "").split("\n").filter((l) => /^\s*https?:\/\/\S+\s*$/.test(l)).map((l) => l.trim()) } as Touch; log({ id: item.id, name: item.name, ch: t.ch, step: 0, result: "ig test: words without the link, video as a file", variant: "no_link_file" }); }
    else log({ id: item.id, name: item.name, ch: t.ch, step: 0, result: `ig test: not this one (${!words ? "no link line to take out" : !url ? "no video on the card" : "video could not be downloaded"}), sent as before` });
  }
  if (ensureTab()) log({ id: item.id, name: item.name, ch: t.ch, result: "tab was closed by the last page (Gmail compose), a fresh one made" });
  const person = persons.get(item.id);
  if (!person) { log({ id: item.id, name: item.name, ch: t.ch, result: "blocked: card not readable" }); return "blocked"; }
  // a reply on ANY platform, saved since this run's list was made, stops this follow-up (12 Nov 2026: Patrik Pike Lundgren answered on
  // Instagram at 13:14 and still got LinkedIn and email follow-ups at 16:54 and 17:03). Not for answers, the breakdown or reminders.
  // 14 Nov 2026: one rule, the same one Your moves and Conversations use (lib/talk waitingOn). The old check here compared last_inbound_at with answered_at
  // only, so a yes (answered by the page, which never set answered_at) or a second button press held every follow-up after the Loom, silently.
  if (item.step < 1000) {
    const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
    const { waitingOn } = await import("/Users/you/outreach-machine/lib/talk.ts");
    const { data: fresh } = await db.from("contacts").select("value_plan").eq("id", item.id).single();
    const v = ((fresh ?? {}) as { value_plan?: Record<string, any> }).value_plan ?? {};
    const wrote = await waitingOn(item.id).catch((e: Error) => { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `could not check for a reply (${String(e.message).slice(0, 80)}): not sent` }); return "unknown" as const; });
    if (wrote === "unknown") return "blocked";
    // the card moved on since this run's list was made (a yes by button press leaves no words): a follow-up of the stage they left never goes
    const st = String(v.status ?? ""), after = item.step >= 100;
    const moved = after ? (st !== "page_live" || !!v.booked_at || !!v.followups_off) : !["ready", "approved", "sent"].includes(st);
    // follow-ups after the Loom by Adam's own hand only (19 Nov 2026, Anders Lowe: "only the Loom … remind me in the dashboard"): the
    // machine never sends them; the Loom follow-up page still shows "Follow-up N: send today" to him
    if (after && v.fu_by_hand) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "skipped: follow-ups after the Loom go by Adam's hand for this person" }); return "skipped"; }
    if (moved) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `skipped: the card moved on (${st || "no status"}${v.followups_off ? ", follow-ups off" : ""})` }); return "skipped"; }
    if (wrote && !v.later) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `skipped: they wrote ${wrote.at.slice(0, 16)} (${wrote.channel}), waiting for an answer, not a follow-up` }); return "skipped"; }
  }
  if (t.ch === "email") {
    const g = checkBefore(person, t.ch, item.step, t.body, { url: "", head: "", text: "", hrefs: [] });
    if (!g.ok) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `blocked: ${g.why}` }); return "blocked"; }
  }
  if (t.ch === "email" && gmailViaApi) return sendEmailApi(item, t);
  // Facebook: only from THEIR conversation page (messages/t/<id>). A profile page shows chats already open with other people,
  // and 11 Nov 2026 two messages went into Tradeco's open chat that way.
  const fbPage = t.ch === "facebook" ? fbMessagesUrl(person.fb) ?? fbMessagesUrl(t.href) : null;
  if (t.ch === "facebook" && !fbPage) { log({ id: item.id, name: item.name, ch: t.ch, result: "blocked: no Facebook link that opens a conversation", url: t.href }); return "blocked"; }
  const href = fbPage ?? t.href;
  goto(href);
  // ig.me (Instagram's chat link) timed out from Bali on 11 Nov evening while instagram.com worked: then their profile and its Message
  // button, the way Adam does it by hand. The gate still checks the conversation is theirs before a key is typed.
  if (t.ch === "instagram" && person.ig && !/instagram\.com/.test(evalJs("location.href"))) {
    log({ id: item.id, name: item.name, ch: t.ch, result: "ig.me did not open, going through their profile", url: t.href, where: evalJs("location.href").slice(0, 120) });
    goto(`https://www.instagram.com/${person.ig.replace(/^@/, "").replace(/\/+$/, "")}/`);
    await sleep(3000 + Math.random() * 2000);
    if (clickNamed("button", /^(Message|Meddelande|Skicka meddelande)$/i)) await sleep(4000 + Math.random() * 2000);
  }
  const sel = BODY_SEL[t.ch];
  // a follow-up email opens their thread, not a compose: press Reply, then the body appears with his signature in it
  if (t.ch === "email" && /#all\//.test(t.href)) {
    // 18 Nov 2026, Grant Yates: four runs found no reply box although the thread had opened. Checked by hand in T3's browser the same day:
    // either "Svara" (the icon in the header, the link under the last message) opens the box when it is clicked on the page, so the old single
    // click 1.5 s after the page load landed on a thread that was still drawing. Now: wait for the thread's Reply, click the last one on the
    // page itself, and try again up to three times before the box counts as missing
    const replyJs = `(() => { const b = [...document.querySelectorAll('[role="button"],button,[role="link"]')].filter((e) => e.getClientRects().length && /^(svara|reply)$/i.test((e.getAttribute("aria-label") || e.innerText || "").trim())); if (!b.length) return "none"; b[b.length - 1].click(); return "clicked"; })()`;
    let opened = false, anyButton = false;
    for (let i = 0; i < 3 && !opened; i++) {
      await sleep(i ? 3000 : 2500);
      const c = evalJs(replyJs);
      if (c === "clicked") anyButton = true;
      else if (i === 2 && !anyButton && clickNamed("button", /^(Svara|Reply)$/)) anyButton = true;
      opened = anyButton && waitFor(BODY_SEL.email, 12_000);
    }
    // 3 Dec 2026: 8 follow-ups in a row failed "no reply button" at 10:12 Bali while Gmail was logged out: a thread link never reached the
    // login-page check below, so the run never switched to the Gmail API. Off Gmail = the login page (this and the rest go by the API); on
    // Gmail with no Reply, this one reply goes by the API in its own thread (the thread id is in the link).
    if (!anyButton) {
      const where = evalJs("location.href");
      if (!/^https:\/\/mail\.google\.com\//.test(where)) { lastFault = "login page"; log({ id: item.id, name: item.name, ch: t.ch, result: "no box", url: t.href, where: where.slice(0, 120), fault: "login page" }); return "nobrowser"; }
      if (!retried) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "no reply button: this reply goes through the Gmail API", url: t.href }); return sendEmailApi(item, t); }
      log({ id: item.id, ch: t.ch, result: "no reply button", url: t.href }); return "failed";
    }
  }
  // Messenger asks once per session to continue as Adam
  if (t.ch === "facebook") { await sleep(1500); clickNamed("button", /^(Continue as|Fortsätt som)/); }
  // LinkedIn: the href is their profile; Message (only there once they accepted) opens the compose overlay
  if (t.ch === "linkedin") {
    await sleep(2500 + Math.random() * 2500);
    // their own "Message <name>" control, a link or a button (LinkedIn turned it into a link; the sidebar's "Message <someone else>" must
    // never be clicked). None = not connected, whatever the card said (12 Nov 2026: nine "accepted" people had no Message, every run failed)
    const firstName = (item.name ?? "").trim().split(/\s+/)[0] ?? "";
    const own = new RegExp(`^(Message|Meddelande)( ${firstName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b|$)`, "i");
    // chat windows left open by an earlier person come back on every LinkedIn page, a few seconds after it loads, and cover the
    // Message link ("covered by <div#interop-outlet>"): closed first, so the only window is theirs (12 Nov 2026)
    const closeWindows = async () => { for (let i = 0; i < 6 && clickNamed("button", /^(Close your (draft )?conversation|Stäng (ditt|din) (utkast|konversation))/i); i++) { await sleep(700); clickNamed("button", /^(Discard|Ignorera|Kasta)$/i); } };
    await sleep(2500);
    await closeWindows();
    // the top card draws after the page: looked for three times before anything is decided
    let ref: string | null = null;
    for (let i = 0; i < 3 && !ref; i++) { ref = findRef("button", own) ?? findRef("link", own); if (!ref) await sleep(3000); }
    let clicked = !!ref && page("click", "--element", `@${ref}`).ok;
    // a window that came back late covers it: closed again, one more try
    if (!clicked && ref) { await closeWindows(); await sleep(1500); ref = findRef("button", own) ?? findRef("link", own); clicked = !!ref && page("click", "--element", `@${ref}`).ok; }
    if (!clicked) {
      // not connected only when LinkedIn says so: Connect, Pending, or the Premium upsell in place of Message
      const topCard = Object.values(((orca("snapshot", "--page", PAGE, "--interactive", "--compact").result as { refs?: Record<string, { role?: string; name?: string }> } | undefined)?.refs) ?? {}).map((r) => r.name ?? "");
      // (a plain Message anywhere means a click problem, not a lost connection; "Message with Premium" also shows in the sidebar)
      const notConnected = !topCard.some((n) => /^(Message|Meddelande)$/i.test(n)) && topCard.some((n) => /^(Invite .{1,60} to connect|Connect|Anslut|Pending|Väntar)/i.test(n));
      if (!notConnected) { log({ id: item.id, name: item.name, ch: t.ch, result: ref ? "LinkedIn: the Message click did not go through, tried again next run" : "LinkedIn: no Message found yet, tried again next run", url: t.href }); return "nobox"; }
      log({ id: item.id, name: item.name, ch: t.ch, result: "not connected on LinkedIn (no Message for them): back to invited", url: t.href });
      if (SEND) {
        const { updateValuePlan } = await import("/Users/you/outreach-machine/lib/people.ts");
        await updateValuePlan(item.id, { li_accepted_at: undefined } as any).catch(() => null);
        await note(item.id, "LinkedIn: their profile shows no Message for Adam, so they are not connected yet. Back to invited; li_sync marks them again when they accept.");
      }
      return "skipped";
    }
    await sleep(2000);
  }
  // the chat box by its name in the accessibility tree ("Message...", "Aa", "Write a message…"): what a person sees, whatever the DOM is called today.
  // Instagram's thread took longer than 25 s for 24 people on the first morning; a profile page shows a Message button first
  const BOX_NAME: Record<string, RegExp> = { instagram: /^(Message|Meddelande)/i, facebook: /^(Aa|Message|Meddelande)/i, linkedin: /^(Write a message|Skriv ett meddelande)/i };
  // LinkedIn's chat box lives in a shadow root, where a selector wait never sees it (12 Nov 2026): straight to the accessibility tree
  // Facebook's end-to-end chats ask a fresh browser for Adam's Messenger PIN (the machine's own browser, 18 Nov 2026). The PIN lives only in the
  // Mac's Keychain (service outreach-messenger-pin). With it the dialog is filled once and the chats open; without it this run stops Facebook
  // like a login page, and nobody's card loses Facebook over it.
  // From 21 Nov 2026 ~17:30 Bali a new Messenger chat opens behind "This chat is now secured with end-to-end encryption. Continue", and the
  // chat box only appears after Continue: 11 first messages in a row were "no chat box" and two Facebook lanes stopped (Grant Bergman,
  // Axel Björk, Ben Webb, Isak Ljung, Dean Finch…). Pressed here, once, before the PIN check and the box wait.
  if (t.ch === "facebook" && evalJs("String(/now secured with end-to-end encryption|skyddas nu med end-to-end-kryptering/i.test(document.body.innerText))") === "true") {
    const r = evalJs(`(()=>{const b=[...document.querySelectorAll('[role=button],button')].filter(e=>/^(Continue|Fortsätt)$/i.test((e.innerText||e.getAttribute('aria-label')||'').trim())&&e.getClientRects().length);if(!b.length)return 'none';b[b.length-1].click();return 'clicked'})()`);
    if (r === "clicked") { log({ id: item.id, name: item.name, ch: t.ch, result: "messenger end-to-end notice: Continue pressed" }); await sleep(4000); }
  }
  // A business Page with a Messenger welcome bot shows only "Get started" and no chat box (23 Nov 2026: Alvar Thorn, Dean Finch,
  // Mattias Tully, Rhys G; three in a row stopped the whole English Facebook lane). Pressing it would send "Get started" in Adam's name to a
  // bot, so it is never pressed: Facebook comes off their card after this run, their other platforms carry them, and it does not count
  // toward "no chat box three times in a row".
  if (t.ch === "facebook" && evalJs(`String([...document.querySelectorAll('[role=button],button')].some(e=>/^(Get started|Kom igång)$/i.test((e.innerText||e.getAttribute('aria-label')||'').trim())&&e.getClientRects().length) && ![...document.querySelectorAll('[role=textbox],[contenteditable=true],textarea')].some(e=>e.getClientRects().length))`) === "true") {
    lastWhy = "a Facebook Page that only shows 'Get started' (a welcome bot), no chat box";
    closeNow.add(`${item.id}:${t.ch}`);
    log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `blocked: ${lastWhy}`, url: t.href });
    return "unverified";
  }
  if (t.ch === "facebook" && evalJs("String(/Enter your PIN to restore|Ange din PIN/.test(document.body.innerText))") === "true") {
    let pin = "";
    try { pin = execFileSync("/usr/bin/security", ["find-generic-password", "-s", "outreach-messenger-pin", "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* not stored yet */ }
    if (/^\d{6}$/.test(pin)) {
      evalJs("(()=>{const i=[...document.querySelectorAll('[role=dialog] input')][0]; if(i){i.focus(); return 'ok'} return 'none'})()");
      page("type", "--input", pin);
      await sleep(8000);
      log({ id: item.id, name: item.name, ch: t.ch, result: "messenger PIN entered" });
    } else {
      log({ id: item.id, name: item.name, ch: t.ch, result: "no box", url: t.href, where: "messenger PIN dialog", seen: "Enter your PIN to restore your chats", fault: "login page" });
      lastFault = "login page";
      return "nobrowser";
    }
  }
  let boxFound = t.ch === "linkedin" ? false : waitFor(sel, 40_000);
  if (!boxFound && BOX_NAME[t.ch] && t.ch !== "facebook") {
    // LinkedIn: their own Message was clicked above; a second "Message" on the page may be someone else's
    if (t.ch !== "linkedin" && clickNamed("button", /^(Message|Send message|Skicka meddelande)$/)) await sleep(3000);
    let ref = findRef("textbox", BOX_NAME[t.ch]);
    for (let i = 0; t.ch === "linkedin" && !ref && i < 4; i++) { await sleep(2500); ref = findRef("textbox", BOX_NAME[t.ch]); }
    if (ref && page("click", "--element", `@${ref}`).ok) boxFound = true;
  }
  if (!boxFound) {
    // what the platform showed instead of the chat box, so a bad day is readable in the log (11 Nov: 102 Instagram "no box" with no trace)
    const where = evalJs("location.href + ' | ' + document.title").slice(0, 200);
    const seen = evalJs("document.body.innerText.replace(/\\s+/g, ' ').slice(0, 160)");
    // the platform's login page, or a page that never loaded: the browser's doing, not theirs. The miss is logged as before (the hourly check
    // counts it) and is never counted against the person (18 Nov 2026, the machine's first hours in T3's browser: Facebook was logged out and
    // each run added a miss to Reid Anders'tröm and Patrik Pike Lundgren, one run from Facebook coming off their cards). A login page is
    // the same in every tab, so no fresh tab is tried for it.
    const fault = browserFault(where, seen);
    if (fault && (retried || fault === "login page")) {
      log({ id: item.id, name: item.name, ch: t.ch, result: "no box", url: t.href, where, seen, fault });
      lastFault = fault;
      return "nobrowser";
    }
    if (!retried) {
      // once per touch: the same link in a fresh tab, in case this tab is the problem
      log({ id: item.id, name: item.name, ch: t.ch, result: "no box, trying a fresh tab", url: t.href, where, seen });
      // the new tab is made BEFORE the old one closes: closing a run's last tab ends its browser session, and the window made after that could
      // not be pinned ("No tab with target id"), so every later touch saw an empty page (19 Nov 2026: 2 emails sent, then Erik Rowe,
      // Anders Lowe and Sam Wallin "page did not load" and the Swedish email lane stopped)
      const again = orca("tab", "create", "--url", "about:blank");
      const fresh = String((again.result as { browserPageId?: string } | undefined)?.browserPageId ?? "");
      if (fresh) { orca("tab", "close", "--page", PAGE); PAGE = fresh; }
      await sleep(4000 + Math.random() * 4000);
      return sendOne(item, t, true);
    }
    // Instagram holds everything after the first message until they accept the request: then follow-ups there are pointless, email carries them
    if (t.ch === "instagram" && /can'?t send (more )?messages? until|until (they|.{1,40}) accepts?|accepts? your (message )?request|kan inte skicka fler|tills .{1,40} accepterar/i.test(evalJs("document.body.innerText.slice(0, 30000)"))) {
      log({ id: item.id, name: item.name, ch: t.ch, result: "Instagram: request not accepted yet, follow-ups there stop", url: t.href });
      if (SEND && item.step >= 1) {
        await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "cant" }) }).catch(() => null);
        await note(item.id, "Instagram: they haven't accepted the message request, so Instagram won't take more messages. The follow-ups go by email and the other platforms; a reply on Instagram is still read.");
      }
      return "skipped";
    }
    log({ id: item.id, name: item.name, ch: t.ch, result: "no box", url: t.href, where, seen });
    return "nobox";
  }
  lastBoxFound = true;
  // whose conversation is this? Theirs, with our first message in it before a follow-up, and our words last. Or nothing is typed.
  let pane: Pane | null = null;
  if (DM.includes(t.ch)) {
    // the box shows before the header and the messages do ("Loading...", "Facebook user"): settle, then read up to four times
    await sleep(2500 + Math.random() * 1500);
    // who wrote last comes from where the bubbles sit (Instagram, Facebook); LinkedIn keeps the text check
    const lastIn = () => { if (t.ch === "linkedin") return undefined; try { return lastInbound(JSON.parse(evalJs(bubblesJs(sel))) as Bubbles); } catch { return undefined; } };
    pane = readPane(sel);
    // SENDER_DUMP_PANE=<file>: what the gate read, whole, for a dry run on one person (17 Nov 2026: Cole Lowe's LinkedIn chat was misread
    // for three days and the log keeps only the first 120 characters)
    if (process.env.SENDER_DUMP_PANE) try { fs.writeFileSync(process.env.SENDER_DUMP_PANE, JSON.stringify(pane, null, 1)); } catch { /* a debug aid only */ }
    let g = checkBefore(person, t.ch, item.step, t.body, pane, item.step >= 1 ? lastIn() : undefined);
    for (let i = 0; i < 3 && !g.ok && !/^words are/.test(g.why) && !g.theyWrote; i++) { await sleep(3000); pane = readPane(sel); g = checkBefore(person, t.ch, item.step, t.body, pane, item.step >= 1 ? lastIn() : undefined); }
    // their last words here are older than Adam's last answer on another channel (Arvid Nash: Instagram question, email answer): dealt with
    const answered = answeredAt.get(item.id);
    if (!g.ok && g.theyWrote && g.theyAt && answered && Date.parse(g.theyAt) <= Date.parse(answered)) {
      log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "their last words here were answered elsewhere: the follow-up goes" });
      g = { ok: true, why: "answered elsewhere" };
    }
    // already in the chat, by hand or by an earlier run (13 Nov 2026: Adam sent Cole Lowe his breakdown on LinkedIn at 23:59 and the machine
    // sent it again at 02:08, because nothing on the card said it had gone): the same page link, or the same words, in this conversation =
    // it went. The card is marked and nothing is typed; a double message is worse than a late one
    const asked = (item as Item & { custom?: Custom }).custom;
    if (g.ok && asked) {
      const link = (t.body.match(/https?:\/\/\S+/)?.[0] ?? "").replace(/[.,!?)]+$/, "").replace(/\/(ig|fb|li|em|e|wa|x|co|tt)$/, "");
      const there = `${pane.text ?? ""}\n${(pane.hrefs ?? []).join("\n")}`;
      const words = t.body.replace(/\s+/g, " ").trim().slice(0, 50);
      // the breakdown by its own link (/v/<slug>, theirs alone); an answer or a reminder by its words, since the booking or Meet link repeats
      // across messages (the 1 h reminder carries the same link as the 24 h one)
      if (asked.kind === "page" && link ? there.includes(link) : words.length >= 20 && there.replace(/\s+/g, " ").includes(words)) {
        log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "already in the chat: marked, nothing sent", url: t.href, thread: pane.url });
        if (SEND) await reportAsked(item.id, asked, t);
        return "skipped";
      }
    }
    if (!g.ok) {
      log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `blocked: ${g.why}`, url: t.href, where: pane.url, head: pane.head.slice(0, 120) });
      if (SEND && g.badLink) {
        // their link opens someone else's conversation: the platform comes off their card until the link is fixed
        await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "cant" }) }).catch(() => null);
        await note(item.id, `${CH_NAME[t.ch]} link on the card opens someone else's conversation (${g.why}). Nothing was sent; ${CH_NAME[t.ch]} is off their channels until the link is fixed.`);
      }
      // a follow-up into a chat that has never had a message (Facebook's "When you send a message, X will see your public info"): the first
      // message went somewhere else, by hand (12 Nov 2026: Reid Pike's page was empty). Asked again every run it only reopens the page,
      // so Facebook comes off their channels with a note; the other platforms carry the follow-ups.
      else if (SEND && item.step >= 1 && /first message to them is not in this conversation/.test(g.why) && /when you send a message, .{1,80} will see your public info/i.test(pane.text ?? "")) {
        await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "cant" }) }).catch(() => null);
        await note(item.id, `The ${CH_NAME[t.ch]} chat the card links to is empty: the first message went to another profile. Nothing was sent; ${CH_NAME[t.ch]} is off their channels, the other platforms carry the follow-ups.`);
      }
      const tk = `${item.id}:${t.ch}:${g.theyWrote ?? ""}`;
      // only a reply the bubbles confirmed goes on the card with an alert; anything else stays a skipped follow-up (LinkedIn has its own reader)
      if (SEND && g.theyWrote && g.fromBubbles && !told[tk]) {
        // on the card as a reply, not a quiet note: the Mac drafts an answer and Adam gets told (Robin Pryce waited two days, 11 Nov 2026)
        told[tk] = new Date().toISOString(); fs.writeFileSync(TOLD, JSON.stringify(told));
        const full = g.theyWrote;
        if (!(await onCard(item.id, full))) {
          await hub(`/api/people/${item.id}/talk`, { method: "POST", body: JSON.stringify({ action: "wrote", channel: `${t.ch}_dm`, text: full, ...(g.theyAt ? { at: g.theyAt } : {}) }) }).catch(() => null);
          const ago = g.theyAt ? ` (${Math.max(0, Math.round((Date.now() - Date.parse(g.theyAt)) / 3600_000))} h ago)` : "";
          // once the machine answers by itself, his phone waits for the writer's verdict: only what is his to answer reaches it (operator yoursLane).
          // 24 Nov 2026: Reid Anders'tröm's ManyChat recipe autoreply came to him as "wrote on Instagram" from here every time the sender met it.
          if (!fs.existsSync(path.join(APP, "auto-answers-on"))) await alert(`${item.name} wrote on ${CH_NAME[t.ch]}${ago}`, full, { url: cardUrl(item.id), phoneBody: "Answer them: the reply is drafted on the card" });
        }
      }
      lastWhy = g.why;
      // Messenger names a deactivated or unavailable account "Facebook user", and it still reads so after four settled reads: it never turns
      // into them, so Facebook closes after this run, not after three (23 Nov 2026: Vilgot Ekström, Elias Thorn, Neil Pryce took 5 tries
      // each, Tom Ljung 4, Simon Rudd 3, each one an attempt out of the run's cap of 8)
      if (t.ch === "facebook" && g.unverified && /^the open conversation is "Facebook user"/.test(g.why)) closeNow.add(`${item.id}:${t.ch}`);
      // the gate's own "no chat box" was a plain "blocked": never counted, so never sent to the back and never closed. Reid Blank's and Axel
      // Hunsaker's Facebook were opened at the front of every run, four times on 14 Nov 2026 alone, using up the run's attempts
      return g.unverified ? "unverified" : /^no chat box/.test(g.why) ? "nobox" : "blocked";
    }
  }
  await sleep(1500 + Math.random() * 2500); // a person looks before typing
  if (t.ch === "email") {
    // the compose opens with the address and subject in it and the caret at the top of the body, above the signature
    // a reply goes to the address they wrote from, which may differ from the ones on the card: the domain or the exact address has to match
    const to = evalJs('Array.from(document.querySelectorAll("div[role=\\"option\\"][data-hovercard-id], span[email]")).map(e => (e.getAttribute("email") || e.getAttribute("data-hovercard-id") || "").toLowerCase()).join(",")');
    const recipients = to.split(",").filter((m) => m && !m.startsWith("you@yourbrand.example"));
    const known = (t.to ?? []).map((m) => m.toLowerCase());
    const domains = new Set(known.map((m) => m.split("@")[1]).filter(Boolean));
    const matches = recipients.some((m) => known.includes(m) || domains.has(m.split("@")[1]));
    // the thread they are in is only a bounce (27 Nov 2026: Ross Moss and Folke Holmgren, the reply opened on mailer-daemon, refused 3-6 times a
    // day): their address is dead, so email closes for them and the other platforms carry the follow-ups, instead of failing every run
    if (SEND && known.length && !matches && recipients.length && recipients.every((m) => /^(mailer-daemon|postmaster)@/.test(m))) {
      await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "cant" }) }).catch(() => null);
      await note(item.id, `Email bounced: the thread with ${known.join(", ")} holds only a delivery failure. Nothing was sent; email is off their channels, the other platforms carry the follow-ups.`);
      clickNamed("button", /^(Släng utkast|Discard draft)/);
      log({ id: item.id, name: item.name, ch: t.ch, result: "bounced, email closed", to, known }); return "failed";
    }
    if (known.length && !matches) { log({ id: item.id, ch: t.ch, result: "wrong recipient", to, known }); return "failed"; }
  }
  // focus the box by clicking it (the first match that is visible), then type
  const focused = evalJs(`(() => { const el = ${boxJs(sel)}; if (!el) return "none"; el.focus(); if (${t.ch === "email"}) { const r = document.createRange(); r.setStart(el, 0); r.collapse(true); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } return "ok"; })()`);
  if (focused !== "ok") { log({ id: item.id, ch: t.ch, result: "no focus" }); return "failed"; }
  if (!SEND) {
    log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `dry: box found${pane ? `, their conversation (${pane.url.slice(0, 70)})` : ""}`, url: t.href });
    if (t.ch === "email") clickNamed("button", /^(Släng utkast|Discard draft)/); // leave no empty drafts behind
    return "dry";
  }
  // they asked for the video as a file (Adam, 12 Nov 2026: "make sure that the file is sent as well"): attached first, by the chat's own
  // attach button; if it can't be attached, nothing is sent and Adam gets the file link to send it himself
  const wantFile = igFile ? { file: igFile, fileUrl: item.clip?.url ?? "" } : (item as Item & { custom?: Custom }).custom;
  let vidsBefore = 0;
  if (wantFile?.file) {
    const ATTACH: Record<string, RegExp> = {
      instagram: /^(Add Photo or Video|Add photo or video|Lägg till foto eller video|Attach|Bifoga)/i, facebook: /^(Attach a file|Attach file|Bifoga en fil|Bifoga fil|Lägg till filer)/i,
      linkedin: /^(Attach a file|Bifoga en fil)/i, email: /^(Attach files|Bifoga filer)/i,
    };
    // Instagram: the chat's own file input (accepts .mp4; the "Add photo or video" button opens a system dialog the engine can't fill, 20 Nov 2026)
    if (t.ch === "instagram") try { vidsBefore = (JSON.parse(evalJs(videosJs)) as { vids: number }).vids; } catch { vidsBefore = 0; }
    const igInput = t.ch === "instagram" && evalJs(markFileJs) === "ok";
    const ref = igInput ? null : findRef("button", ATTACH[t.ch] ?? /^Attach/i);
    const up = igInput ? page("upload", "--files", wantFile.file, "--element", "input[data-outreach-file]") : ref ? page("upload", "--files", wantFile.file, "--element", `@${ref}`) : { ok: false, error: "no attach button" };
    if (!up.ok && igFile) {
      // the test can't run if the file can't be attached: the switch goes off, this person gets the message with the link on the next run
      igTestRecord({ id: item.id, name: item.name, shown: null }, `the video could not be attached on Instagram (${String((up as { error?: unknown }).error ?? "").slice(0, 80)})`);
      log({ id: item.id, name: item.name, ch: t.ch, step: 0, result: "ig test: video not attached, nothing sent, the test is off", variant: "no_link_file" });
      notify("Instagram test stopped", "The video could not be attached in the Instagram chat. First messages go with the link again.");
      return "failed";
    }
    if (!up.ok) {
      log({ id: item.id, name: item.name, ch: t.ch, result: `file not attached (${String((up as { error?: unknown }).error ?? "").slice(0, 80)}), nothing sent`, url: t.href });
      await alert(`${item.name} asked for the video file`, `The machine couldn't attach it on ${CH_NAME[t.ch]}. Send it yourself: ${wantFile.fileUrl ?? ""}`, { url: cardUrl(item.id), priority: "high", phoneBody: "Your move: send the video file" });
      return "failed";
    }
    // the video uploads before anything else goes
    await sleep(8000 + Math.random() * 4000);
  }
  typeLines(t.body, t.ch === "email" ? "Enter" : "Shift+Enter");
  await sleep(800 + Math.random() * 1200);
  // read back: the first line of the words must be in the box before anything is sent
  const firstLine = t.body.split("\n").find((l) => l.trim()) ?? "";
  const inBox = evalJs(`(() => { const el = ${boxJs(sel)}; return el ? el.innerText.slice(0, 400) : ""; })()`);
  if (!inBox.includes(firstLine.slice(0, 30))) { log({ id: item.id, ch: t.ch, result: "words not in box", inBox: inBox.slice(0, 120) }); return "failed"; }
  // send: Gmail and LinkedIn by the button, Instagram and Messenger by Enter
  const pressed = t.ch === "instagram" || t.ch === "facebook" ? page("keypress", "--key", "Enter").ok : clickNamed("button", SEND_BUTTON[t.ch]);
  if (!pressed) { log({ id: item.id, ch: t.ch, result: "no send button" }); return "failed"; }
  await sleep(2500);
  // verify: Gmail shows its toast; in a chat the box is empty again and the words sit in the thread
  const okSent = t.ch === "email"
    ? page("wait", "--text", "skickat", "--timeout", "15000").ok || page("wait", "--text", "sent", "--timeout", "5000").ok
    : evalJs(`(() => { const el = ${boxJs(sel)}; const where = el && el.getRootNode() !== document ? (el.closest('.msg-overlay-conversation-bubble, [role="dialog"]') || el).innerText : document.body.innerText; return (el ? el.innerText.trim().length < 3 : false) && where.includes(${JSON.stringify(firstLine.slice(0, 30))}) ? "yes" : "no"; })()`) === "yes";
  if (DM.includes(t.ch)) {
    let landed = checkAfter(person, t.ch, t.body, readPane(sel));
    // a chat redraws the message right after Send: two reads 4 s apart must both say "wrong conversation" before everything stops
    if (!landed.ok) { await sleep(4000); landed = checkAfter(person, t.ch, t.body, readPane(sel)); }
    if (landed.wrongThread) { await sleep(4000); const again = checkAfter(person, t.ch, t.body, readPane(sel)); if (!again.wrongThread) landed = again; }
    if (landed.wrongThread) {
      halt(`${CH_NAME[t.ch]}: ${item.name}'s message ${landed.why}`);
      await note(item.id, `The machine sent ${item.name.split(" ")[0]}'s ${item.step === 0 ? "first message" : "follow-up"} on ${CH_NAME[t.ch]} into the wrong conversation. Not marked sent; every lane stopped.`);
      return "failed";
    }
    if (!landed.ok) log({ id: item.id, name: item.name, ch: t.ch, result: `after Send: ${landed.why}` });
    // the platform refused it: Instagram draws our words in the thread and then "This account can't receive your message because they don't
    // allow new message requests" under them. Robin Pike's first message was marked sent twice that way (16 and 19 Nov 2026).
    if (/can.t receive your message|don.t allow new message requests|kan inte ta emot ditt meddelande|tillåter inte nya meddelandeförfrågningar/i.test(readPane(sel).text.slice(-1500) || evalJs(`((document.querySelector("[role=main]") || document.body).innerText || "").slice(-400)`))) { // the open chat only: the inbox list beside it shows other people's refusals
      await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "cant" }) }).catch(() => null);
      log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "refused by the platform: they take no message requests; channel closed" });
      return "blocked";
    }
  }
  // an unconfirmed chat send is looked at again before anything is marked (18 Nov 2026: Robin Pryce's and Niklas Alihodzic's Instagram
  // messages were typed in T3's browser, Enter emptied the box, nothing reached the chat, and both cards said sent; seen by hand at 17:15 Bali).
  // Read again after 6 s: in the chat = sent. Still in the box = Enter once more. Box empty and not in the chat = NOT sent: not marked, the
  // touch stays due, and the next run's gate sees whether it arrived late (their chat ends on our words = nothing typed twice)
  let confirmed = okSent;
  if (!okSent && (t.ch === "instagram" || t.ch === "facebook")) {
    const probe = `(() => { const el = ${boxJs(sel)}; const box = el ? el.innerText.trim() : ""; return JSON.stringify({ box: box.slice(0, 60), there: document.body.innerText.includes(${JSON.stringify(firstLine.slice(0, 30))}) && !box.includes(${JSON.stringify(firstLine.slice(0, 30))}) }); })()`;
    const look = (): { box: string; there: boolean } => { try { return JSON.parse(evalJs(probe)); } catch { return { box: "", there: false }; } };
    await sleep(6000);
    let l = look();
    if (!l.there && l.box.includes(firstLine.slice(0, 20))) { page("keypress", "--key", "Enter"); await sleep(4000); l = look(); }
    confirmed = l.there;
    if (!confirmed) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "send not confirmed: not in the chat, not marked sent", url: t.href, inBox: l.box }); return "failed"; }
  }
  if (!confirmed) log({ id: item.id, name: item.name, ch: t.ch, result: "send not confirmed, marked sent anyway", url: t.href });
  const custom = (item as Item & { custom?: Custom }).custom;
  // the name the chat shows (its first line), for the inbox readers: they see only that name, never the handle this chat was opened by
  const chatName = DM.includes(t.ch) ? (pane?.head ?? "").split("\n").map((l) => l.trim()).find((l) => l && !/^conversation (with|titled)/i.test(l) && l.length <= 80) ?? "" : "";
  if (custom) await reportAsked(item.id, custom, t);
  else await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "sent", body: t.body, by: "sender", ...(chatName ? { chat_name: chatName } : {}) }) });
  { const k = capKey(item, t, custom); state.sent[k] = (state.sent[k] ?? 0) + 1; saveState(); }
  log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "sent", url: t.href, thread: pane?.url ?? null, first: (t.body.split("\n").find((l) => l.trim()) ?? "").slice(0, 80), ...(igFile ? { variant: "no_link_file" } : {}) });
  if (igFile) {
    // the words went: the card says which version they got, then the chat is opened again and the video has to be in it
    const { updateValuePlan } = await import("/Users/you/outreach-machine/lib/people.ts");
    const at = new Date().toISOString();
    await updateValuePlan(item.id, { ig_variant: { kind: "no_link_file", at, shown: null } }).catch((e: Error) => log({ id: item.id, result: `ig test: card not marked (${e.message.slice(0, 80)})` }));
    const thread = evalJs("location.href");
    await sleep(15_000); // the upload finishes after the words show
    // opened again from scratch: the thread page, or their profile and its Message (the small chat window)
    const direct = /instagram\.com\/direct\/t\//.test(thread);
    goto(direct ? thread : person.ig ? `https://www.instagram.com/${person.ig.replace(/^@/, "").replace(/\/+$/, "")}/` : t.href);
    await sleep(5000 + Math.random() * 2000);
    if (!direct && !waitFor(sel, 4000) && clickNamed("button", /^(Message|Meddelande|Skicka meddelande)$/i)) await sleep(7000);
    let seen = { vids: 0, play: 0, failed: false, nobox: false };
    for (let i = 0; i < 4; i++) { await sleep(5000); try { seen = JSON.parse(evalJs(videosJs)); } catch { /* read again */ } if (seen.failed || seen.vids > vidsBefore || seen.play > 0) break; }
    const shown = !seen.failed && !seen.nobox && (seen.vids > vidsBefore || seen.play > 0);
    let shot = "";
    try { const dir = path.join(path.dirname(LOG), "ig-no-link"); fs.mkdirSync(dir, { recursive: true }); shot = path.join(dir, `${baliDay()}-${item.name.replace(/[^a-z0-9]+/gi, "_")}.png`); if (!page("screenshot", "--path", shot).ok) shot = ""; } catch { shot = ""; }
    await updateValuePlan(item.id, { ig_variant: { kind: "no_link_file", at, shown } }).catch(() => null);
    log({ id: item.id, name: item.name, ch: t.ch, step: 0, result: shown ? "ig test: the video shows in the chat" : `ig test: the video does NOT show in the chat${seen.failed ? " (Instagram says it failed)" : ""}, the test is off`, variant: "no_link_file", seen, thread, shot });
    const t0 = igTest();
    const inGate = !!t0 && t0.sent.length < t0.gate;
    igTestRecord({ id: item.id, name: item.name, shown }, shown ? undefined : `${item.name}: the video did not show in the Instagram chat after Send${seen.failed ? " (Instagram said it failed)" : ""}`);
    if (!shown) {
      // the words said "I made a video for you" and nothing came with them (20 Nov 2026: Axel Björk got only the words): the link
      // line that was taken out goes into the same chat at once, so the first message is whole
      const links = ((t as Touch & { linkLines?: string[] }).linkLines ?? []).join("\n");
      let linked = false;
      if (links && waitFor(sel, 6000) && evalJs(`(() => { const el = ${boxJs(sel)}; if (!el) return "none"; el.focus(); return "ok"; })()`) === "ok") {
        typeLines(links, "Shift+Enter");
        await sleep(800);
        if (page("keypress", "--key", "Enter").ok) { await sleep(4000); const l0 = links.split("\n")[0].slice(0, 40); linked = evalJs(`(() => { const el = ${boxJs(sel)}; return document.body.innerText.includes(${JSON.stringify(l0)}) && !(el && el.innerText.includes(${JSON.stringify(l0)})) ? "yes" : "no"; })()`) === "yes"; }
      }
      log({ id: item.id, name: item.name, ch: t.ch, step: 0, result: linked ? "ig test: link sent after the words, the first message is whole" : "ig test: link NOT sent after the words", variant: "no_link_file" });
      await note(item.id, `Instagram test without the link: the words went, but the video did not show in the chat afterwards${seen.failed ? " (Instagram said it failed)" : ""}. The test is off; Instagram first messages carry the link again.`);
      await alert(`Instagram test stopped: ${item.name}'s video did not show`, `The first message went without the link, but the video is not in the chat. Every Instagram first message carries the link again.`, { url: cardUrl(item.id), phoneBody: "Instagram test stopped" });
    } else if (inGate) console.log(`  ig test: video shows for ${item.name}`);
    try { fs.unlinkSync(igFile); } catch { /* gone */ }
  }
  return "sent";
}

// ── the run ─────────────────────────────────────────────────────────────────────────────────────────────────────
const h = baliHour();
if (SEND && (h < HOURS[0] || h >= HOURS[1])) { console.log(`outside sending hours (${HOURS[0]}-${HOURS[1]} Bali), nothing sent`); process.exit(0); }
const data = QUEUE
  ? { today: (JSON.parse(fs.readFileSync(QUEUE, "utf8")) as Custom[]).map((c) => ({ id: c.id, name: c.name, lang: c.lang, step: KIND_STEP[c.kind], label: c.kind, review: false, approved: true, custom: c,
      touches: [{ ch: c.ch, done: false, closed: false, auto: false, href: c.href, subject: c.subject ?? null, body: c.body, to: c.to ?? null, file: false }] }) as Item & { custom: Custom }) }
  : await hub<{ today: Item[] }>(`/api/send?market=${MARKET}`);
// the English solo test (tag en-solo, source.mts --market en --solo): the only English first messages that pass the stop
const SOLO_IDS = new Set<string>();
if (MARKET === "en") {
  const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
  const { data } = await db.from("contacts").select("id").contains("tags", ["en-solo"]);
  for (const r of (data ?? []) as { id: string }[]) SOLO_IDS.add(r.id);
}
const queue: { item: Item; t: Touch }[] = [];
for (const item of data.today) {
  if (ONLY && item.id !== ONLY) continue;
  if (item.review && !item.approved) continue; // a first message he has not approved yet stays his
  // his answer "stop" to the English decision on Today (operator approveLane writes the file): nobody new in English gets a first message.
  // Someone already messaged is not "new": their follow-ups and the platforms still owed go on
  if (MARKET === "en" && item.step === 0 && item.review && fs.existsSync(path.join(APP, "no-first-en")) && !SOLO_IDS.has(item.id)) continue;
  for (const t of item.touches) {
    if (t.done || t.closed || t.auto || t.file) continue;
    if (!CHANNELS.includes(t.ch) || !(CAPS[t.ch] > 0)) continue;
    if (!t.href || !t.body) continue;
    // follow-up 1 is his reminder again (11 Nov 2026): a finding from a stranger reads as criticism and the Mac could be wrong. Nothing to lint here.
    // the lint: a first message carries their first name and no unfilled placeholder, or it does not go
    const first = (item.name ?? "").trim().split(/\s+/)[0] ?? "";
    // a nickname in quotes counts as the first name (2 Dec 2026: Darryl "DJ" Turner's "Hey DJ" was stopped by this lint 6 times, T38 stuck)
    const nicks = [...(item.name ?? "").matchAll(/["“”']([^"“”']{2,20})["“”']/g)].map((m) => m[1].toLowerCase());
    const named = [first.toLowerCase(), ...nicks].some((n) => n && t.body.toLowerCase().includes(n));
    if (/\{[a-z_]+\}/i.test(t.body) || (item.step === 0 && first && !named)) { log({ id: item.id, name: item.name, ch: t.ch, result: "lint: name or placeholder", body: t.body.slice(0, 80) }); continue; }
    queue.push({ item, t });
  }
}
console.log(`${queue.length} touches due on ${CHANNELS.join(", ")} (${MARKET}); sending ${SEND ? "for real" : "nothing (dry run)"}, max ${MAX}`);
if (!queue.length) process.exit(0);

await loadPersons(queue.map((q) => q.item));
// who goes first in a run: scripts/sender/queue-order.mts (the people after the Loom, a first message still owed, the follow-ups; a platform that
// missed for someone goes last, except that two places a run belong to those who have waited longest since a miss)
{ const ordered = orderQueue(queue, nobox); queue.length = 0; queue.push(...ordered); }
// --order: the run's order on screen and nothing else (no tab is opened, nothing is sent, no state is written)
if (process.argv.includes("--order")) {
  queue.slice(0, 40).forEach((q, i) => { const m = nobox[`${q.item.id}:${q.t.ch}`]; console.log(`${String(i + 1).padStart(2)}. ${q.t.ch.padEnd(9)} ${String(q.item.name).slice(0, 22).padEnd(22)} step ${String(q.item.step).padEnd(4)} ${m?.n ? `missed ${m.n}×, last ${m.last.slice(5, 16)}` : ""}`); });
  process.exit(0);
}
// covered elsewhere, for the WHOLE queue before anything is opened (19 Nov 2026): the rule in the loop below only met the touches a run reached
// before its 4 sends, and every real lane stopped long before the covered ones, so 39 of the 49 "held" messages and most of the "late follow-ups"
// on health were steps that had already gone by email. Same rule, no browser, no model call: the step is recorded as skipped on this platform.
if (SEND) {
  const isCovered = (item: Item, t: Touch) => !(item as Item & { custom?: Custom }).custom && item.step >= 1 && [...(sentSteps.get(item.id) ?? [])].some((k) => k.startsWith(`${item.step}:`) && k !== `${item.step}:${t.ch}`);
  const HELD = path.join(APP, "conversation-held.json");
  let hd: Record<string, unknown> = {}; try { hd = JSON.parse(fs.readFileSync(HELD, "utf8")); } catch { hd = {}; }
  let n = 0;
  for (const q of [...queue]) {
    if (!isCovered(q.item, q.t)) continue;
    const r = await hub<{ ok?: boolean }>("/api/send", { method: "POST", body: JSON.stringify({ id: q.item.id, step: q.item.step, ch: q.t.ch, action: "skip", by: "sender" }) }).then(() => true).catch(() => false);
    if (!r) continue; // not recorded: the loop below meets it again
    log({ id: q.item.id, name: q.item.name, ch: q.t.ch, step: q.item.step, result: "covered: this follow-up already went on another platform" });
    delete hd[`${q.item.id}:${q.t.ch}:${q.item.step}`];
    queue.splice(queue.indexOf(q), 1);
    n++;
  }
  if (n) { fs.writeFileSync(HELD, JSON.stringify(hd, null, 1)); console.log(`${n} follow-up${n === 1 ? "" : "s"} covered elsewhere, recorded as skipped on this platform`); }
}
const created = orca("tab", "create", "--url", "about:blank");
PAGE = String((created.result as { browserPageId?: string } | undefined)?.browserPageId ?? "");
if (!PAGE) { console.error("could not open an Orca tab", created.error); process.exit(1); }

let done = 0;
let attempts = 0;
const boxSeen = new Set<string>(); const noBoxNow: { item: Item; t: Touch; why: string }[] = [];
let noBoxInARow = 0;
const counts: Record<string, number> = {};
for (const { item, t } of queue) {
  if (done >= MAX) break;
  if (SEND && fs.existsSync(STOP)) { console.log("STOP file present, stopping"); log({ result: "stopped by kill switch" }); break; }
  // the caps are for cold messages. The breakdown, an answer or a call reminder goes to someone who asked for it: Grant Yates's breakdown sat behind
  // the 25 cold emails on 12 Nov 2026 until Adam's hand press marked it sent without it going out. Twice the cap is still a ceiling.
  const asked = !!(item as Item & { custom?: Custom }).custom;
  { const k = capKey(item, t, asked); if ((state.sent[k] ?? 0) >= CAPS[k] * (asked ? 2 : 1)) { counts[`${k} at cap`] = (counts[`${k} at cap`] ?? 0) + 1; continue; } }
  // a follow-up step that already reached them on another platform is covered here: the same words a day later on a second platform are a
  // repeat, and the check held 43 of them in one lane on 19 Nov 2026 (one model call each, re-held every 3 days, counted as late for ever).
  // The first message still goes on every platform ([[feedback_message_on_all_platforms]]); follow-ups go once, wherever they land first.
  if (!(item as Item & { custom?: Custom }).custom && item.step >= 1 && [...(sentSteps.get(item.id) ?? [])].some((k) => k.startsWith(`${item.step}:`) && k !== `${item.step}:${t.ch}`)) {
    if (SEND) await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "skip", by: "sender" }) }).catch(() => null);
    log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "covered: this follow-up already went on another platform" });
    counts["covered elsewhere"] = (counts["covered elsewhere"] ?? 0) + 1;
    if (SEND) { const HELD = path.join(APP, "conversation-held.json"); try { const hd = JSON.parse(fs.readFileSync(HELD, "utf8")); if (hd[`${item.id}:${t.ch}:${item.step}`]) { delete hd[`${item.id}:${t.ch}:${item.step}`]; fs.writeFileSync(HELD, JSON.stringify(hd, null, 1)); } } catch { /* no held file */ } }
    continue;
  }
  // held by the conversation check in the last 3 days for this same step and platform: the check's own advice is "give it a few days", so it is
  // not read again every lane (19 Nov 2026: ten follow-ups held at 08:06–08:38 Bali were re-checked each run and used up the attempt cap)
  {
    let heldBefore: Record<string, { at?: string }> = {};
    try { heldBefore = JSON.parse(fs.readFileSync(path.join(APP, "conversation-held.json"), "utf8")); } catch { heldBefore = {}; }
    // an answer is held as that one message: the next answer to the same person is a new message, and what he pressed "Send it" on is never
    // skipped (23 Nov 2026: every answer shared one key per person and platform, so a new or approved answer sat as "held earlier" for 72 h)
    const cu = (item as Item & { custom?: Custom }).custom;
    const h = cu?.approved ? undefined : heldBefore[cu?.message_id ? `${item.id}:${t.ch}:${item.step}:${cu.message_id}` : `${item.id}:${t.ch}:${item.step}`];
    if (h?.at && Date.now() - Date.parse(h.at) < 72 * 3600_000) { counts["held earlier"] = (counts["held earlier"] ?? 0) + 1; continue; }
  }
  // a person does not open 100 profiles in a day for 15 messages (11 Nov): at most twice the sends in attempts
  if (++attempts > MAX * 2) { console.log(`attempt cap (${MAX * 2}) reached, stopping this run`); log({ result: "attempt cap", attempts }); break; }
  // the whole conversation is read before a follow-up or an answer goes (Adam, 18 Nov 2026: "take everything into consideration … before it
  // goes out"; lib/conversation-check.ts). A first message to someone new has no conversation to read; the breakdown and a call reminder are
  // what they asked for. Anything the check does not pass waits, and the loop reads conversation-held.json. No answer from the check = it
  // goes as before, and the log says so.
  const ck = (item as Item & { custom?: Custom }).custom;
  // his press on "Send it" is the look: what he approved goes as he approved it (operator approvedEntries)
  if ((SEND || process.env.CHECK_IN_DRY) && (ck ? ck.kind === "answer" && !ck.approved : item.step >= 1) && t.body) {
    try {
      const { checkBeforeSend } = await import("/Users/you/outreach-machine/lib/conversation-check.ts");
      // a step of the first-message sequence (1–99) is judged only on what THEY said or did (21 Nov 2026: the personal rules held nearly every one)
      const kindOf = ck ? "an answer to what they wrote" : `${item.label} (the machine's follow-up, in Adam's words)`;
      // a weekly follow-up after the Loom (past his written steps) is rewritten into something new each time (26 Nov 2026, lib/conversation-check FRESH_RULES)
      const fresh = !ck && item.step >= 100 && /weekly follow-up/.test(String(item.label ?? ""));
      let k = await checkBeforeSend({ contactId: item.id, channel: t.ch, body: t.body, kind: kindOf, sequence: !ck && item.step >= 1 && item.step < 100, fresh });
      // After the Loom a soft "hold" is not an end (30 Nov 2026: Arvid Nash's follow-up 4 held four times since 23 Nov for "Adam already gave
      // him a way to say no", against Adam's 25 Nov rule "they tell me no or book a call, those are the two options"). A held follow-up after
      // the Loom gets one more look under the weekly rules: it goes, or is rewritten into one new thing, and is held only for a no, an open
      // question, a reason or date to wait for, or a redirect.
      if (k && k.verdict === "hold" && !ck && item.step >= 100 && !fresh) {
        const again = await checkBeforeSend({ contactId: item.id, channel: t.ch, body: t.body, kind: kindOf, sequence: false, fresh: true }).catch(() => null);
        if (again) { log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: `after-Loom hold looked at again: ${again.verdict}`, problems: k.problems }); k = again; }
      }
      // The check's better words go out by themselves (24 Nov 2026). Since 22 Nov a rewritten follow-up after the Loom went to Today "for your
      // press" and stayed there: Arvid Nash 103 h, Cole Lowe 94 h, Ross Ahl 70 h, Grant Yates 44 h, against Adam's 14 Nov rule that
      // the sequence after the Loom never depends on him pressing something. Now: the rewrite is read once more as its own message, and when
      // that look passes it and the words are short, in their language, with at most one link and no price, they are what is sent.
      if (k && k.verdict === "rewrite" && (k.words ?? "").trim() && (ck || item.step >= 100)) {
        const sv = /[åäö]/i.test(t.body) || /[åäö]/i.test(String(k.words)) || (item as Item & { lang?: string }).lang === "sv" || ck?.lang === "sv";
        const { bannedWords } = await import("/Users/you/outreach-machine/lib/words-gate.ts");
        const unfitOf = (words: string) => bannedWords(words) || words.length > (t.ch === "email" ? 1200 : 700) ? "too long" : (words.match(/https?:\/\//g) ?? []).length > 1 ? "more than one link"
          : /\b\d[\d .]*\s?(kr|kronor|sek|usd|eur|dollars?)\b|[$€£]\s?\d/i.test(words) ? "a price" : /\u2014|\u2013/.test(words) ? "a dash" : /\{[a-z_]+\}/i.test(words) ? "an unfilled field"
          : (words.match(/https?:\/\/\S+/g) ?? []).some((u) => !t.body!.includes(u.replace(/[.,!?)]+$/, "")) && !/cal\.com\/bjoornventures|app\.bjoornventures\.com/.test(u)) ? "a link that was not in the message"
          : !sv && /[åäö]/i.test(words) ? "the wrong language" : "";
        // Two rounds at most (24 Nov 2026: the second look answered Axel Moss's rewrite with another rewrite, "it asks two things", and
        // the message was parked again). The second look's own words are taken and read once more; what passes is sent. What still does not
        // pass after that is marked stuck, and the hourly check asks the writer for a fresh message instead of replaying the same chain.
        let words = String(k.words).trim(), sent = false, why = "";
        for (let round = 0; round < 2; round++) {
          const unfit = unfitOf(words);
          if (unfit) { why = `The rewrite could not go by itself: ${unfit}.`; break; }
          const again = await checkBeforeSend({ contactId: item.id, channel: t.ch, body: words, kind: kindOf, sequence: false, fresh }).catch(() => null);
          if (!again) { why = "Second look on the rewrite gave no answer (check down)."; break; }
          if (again.verdict === "send") { sent = true; break; }
          // After the Loom, a second-look HOLD on the check's own rewrite is not an end (4 Dec 2026: Arvid Nash's follow-up 4 was rewritten,
          // then held on the second look for "only 8 days passed" / "his 24 Nov question is still open", three runs, 203 h late, against
          // Adam's 25 Nov rule: no or booked are the only two endings, "he does not care who gets annoyed"). The rewrite goes, unless the
          // second look names a real reason: a no, a redirect, their own open question, or a date they gave to wait for.
          if (again.verdict === "hold" && !ck && item.step >= 100 && !/\b(said no|a no\b|nej|not interested|inte intresserad|stop|sluta|unsubscribe|redirect|another person|colleague|kollega|asked (us|adam|him) to wait|wait until|återkom(mer)? (i|efter|om)|after (the )?(holiday|new year|jul|nyår)|their (own )?question|his (own )?question|her question|booked)\b/i.test((again.problems ?? []).join(" "))) {
            log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "after-Loom rewrite held on the second look with no reason to wait: goes", problems: again.problems });
            sent = true; break;
          }
          why = `Second look on the rewrite: ${again.verdict}${again.problems?.[0] ? `, ${again.problems[0]}` : ""}`;
          if (again.verdict === "rewrite" && (again.words ?? "").trim() && round === 0) { words = String(again.words).trim(); continue; }
          break;
        }
        if (sent) {
          log({ id: item.id, name: item.name, ch: t.ch, step: item.step, result: "rewritten by the conversation check, goes as rewritten", was: t.body, words, problems: k.problems });
          console.log(`rewrite ${t.ch.padEnd(9)} ${item.name} (${item.label}): ${k.problems[0] ?? ""}`);
          (t as { body: string }).body = words;
          if (ck) ck.body = words;
          if (ck?.message_id) { try { const { db } = await import("/Users/you/outreach-machine/lib/db.ts"); await db.from("messages").update({ body: words }).eq("id", ck.message_id).eq("status", "draft"); } catch { /* the sent report carries the words too */ } }
          k = { ...k, verdict: "send" };
        } else k = { ...k, words, problems: [...k.problems, why], ...(/check down/.test(why) ? {} : { stuck: true }) } as typeof k;
      }
      if (k && k.verdict !== "send") {
        log({ id: item.id, name: item.name, ch: t.ch, result: `held by the conversation check (${k.verdict})`, problems: k.problems, words: k.words, next: k.next_step });
        const HELD = path.join(APP, "conversation-held.json");
        let held: Record<string, unknown> = {};
        try { held = JSON.parse(fs.readFileSync(HELD, "utf8")); } catch { held = {}; }
        held[ck?.message_id ? `${item.id}:${t.ch}:${item.step}:${ck.message_id}` : `${item.id}:${t.ch}:${item.step}`] = { name: item.name, ch: t.ch, label: item.label, body: t.body, ...k };
        fs.writeFileSync(HELD, JSON.stringify(held, null, 1));
        // an answer the machine may not send is his at once, not after the 12 hours the machine's lane is given (23 Nov 2026: Patrik Pike
        // Lundgren's "Vad är det du säljer?" was held here and would have stayed "the machine answers it" until the next morning)
        if (ck?.kind === "answer" && ck.message_id) {
          try { const { db } = await import("/Users/you/outreach-machine/lib/db.ts"); await db.from("messages").update({ source: "worker" }).eq("id", ck.message_id).in("source", ["auto", "auto-warm"]); } catch { /* the yours lane hands it over after the grace */ }
        }
        counts["held by the check"] = (counts["held by the check"] ?? 0) + 1;
        attempts--; // nothing was opened: a held message is no attempt on a profile
        console.log(`held    ${t.ch.padEnd(9)} ${item.name} (${item.label}): ${k.problems[0] ?? k.verdict}`);
        continue;
      }
      if (!k) throw new Error("gave no answer");
    } catch (e) {
      // no check (24 Nov 2026: the Claude usage limit hit 22:00 Bali and six follow-ups went unread): a cold step to someone who never wrote
      // goes as before; an answer, or anything to a person who has written on any platform, waits for the next run with a working check
      const why = String((e as Error).message).slice(0, 120);
      let wrote = !!ck;
      if (!wrote) { try { const { conversationRecord } = await import("/Users/you/outreach-machine/lib/conversation-check.ts"); const rec = await conversationRecord(item.id); wrote = !rec || rec.platforms.wrote.length > 0; } catch { wrote = true; } }
      if (wrote) {
        log({ id: item.id, name: item.name, ch: t.ch, result: `held: conversation check unavailable and they have written (${why})` });
        counts["held, no check"] = (counts["held, no check"] ?? 0) + 1;
        attempts--;
        console.log(`held    ${t.ch.padEnd(9)} ${item.name} (${item.label}): no conversation check (${why})`);
        continue;
      }
      log({ id: item.id, name: item.name, ch: t.ch, result: `conversation check failed, sent as before (they never wrote): ${why}` });
    }
  }
  lastBoxFound = false;
  let r = await sendOne(item, t);
  // Gmail's login page: this email and the rest of the run's go through the Gmail API (3 Dec 2026)
  if (r === "nobrowser" && lastFault === "login page" && t.ch === "email" && !gmailViaApi) {
    gmailViaApi = true;
    log({ ch: t.ch, result: "Gmail shows the login page in the machine's browser: emails go through the Gmail API this run" });
    r = await sendOne(item, t, true);
  }
  counts[r] = (counts[r] ?? 0) + 1;
  if (r === "nobox" || r === "unverified") noBoxNow.push({ item, t, why: r === "nobox" ? "no chat box" : lastWhy });
  if (r !== "nobox" && lastBoxFound) boxSeen.add(t.ch);
  if (r === "sent" || r === "dry") { delete nobox[`${item.id}:${t.ch}`]; if (r === "sent") machineMoveDone(`nobox-${item.id}`); } // it worked once: earlier misses were the platform, not them
  console.log(`${r.padEnd(7)} ${t.ch.padEnd(9)} ${item.name} (${item.label})`);
  if (r === "sent" || r === "dry") done++;
  // three chat boxes missing in a row is the platform, not the people: stop, the next lane run tries again
  // a person whose box was already missing in an earlier run says nothing about the platform: their miss is not counted (24 Nov 2026: the
  // starved queue put Isak Nyberg, Isak Ljung and Neil Nyberg, each missed twice before, first in the Facebook lane; three known misses
  // stopped the run at 09:08 and 10:18 and nobody behind them got a first message)
  const knownMiss = r === "nobox" && (nobox[`${item.id}:${t.ch}`]?.n ?? 0) >= 1;
  noBoxInARow = (r === "nobox" && !knownMiss) || r === "nobrowser" ? noBoxInARow + 1 : r === "failed" || knownMiss ? noBoxInARow : 0;
  // logged out: nobody else on this platform fares better in this run, and nobody is counted as missed
  if (r === "nobrowser" && lastFault === "login page") { console.log(`${t.ch}: the browser shows the login page, stopping this run`); log({ ch: t.ch, result: "stopped: logged out in the machine's browser" }); break; }
  if (noBoxInARow >= 3) { console.log(`${t.ch}: no chat box three times in a row, stopping this run`); log({ ch: t.ch, result: "stopped: no box three times in a row" }); break; }
  if (r === "nobox" || r === "nobrowser" || r === "failed") await sleep(15_000 + Math.random() * 25_000); // a person would pause after a miss too
  if (r === "sent" && done < MAX) {
    const gap = (GAP_MIN + Math.random() * (GAP_MAX - GAP_MIN)) * 60_000;
    console.log(`  next in ${Math.round(gap / 60_000)} min`);
    await sleep(gap);
  }
}
orca("tab", "close", "--page", PAGE);
// a missing box counts against the person only when the platform worked for someone else: in this run, or in the last day (13 Nov 2026: a
// Swedish run often holds one person, so "worked in this run" was never true and Marcus Nash' Facebook and Rhys Webb's
// Instagram were opened again every run, all day, without ever being closed or handed to Adam)
for (const ch of boxSeen) nobox[`__seen:${ch}`] = { n: 0, last: new Date().toISOString() };
const workedLately = (ch: string) => boxSeen.has(ch) || Date.now() - Date.parse(nobox[`__seen:${ch}`]?.last ?? "") < 24 * 3600_000;
for (const { item, t, why } of noBoxNow) {
  if (!workedLately(t.ch) && why === "no chat box") continue;
  const k = `${item.id}:${t.ch}`;
  nobox[k] = { n: (nobox[k]?.n ?? 0) + 1, last: new Date().toISOString() };
  if (SEND && (nobox[k].n >= 3 || closeNow.has(k))) {
    await hub("/api/send", { method: "POST", body: JSON.stringify({ id: item.id, step: item.step, ch: t.ch, action: "cant" }) }).catch(() => null);
    const once = closeNow.has(k);
    await note(item.id, `${CH_NAME[t.ch]}: ${once ? why : `their conversation could not be confirmed as theirs in three runs (last: ${why})`}. Nothing was sent there; ${CH_NAME[t.ch]} is off their channels until the link on the card is fixed.`);
    log({ id: item.id, name: item.name, ch: t.ch, result: `${once ? "closed at once" : "closed after three runs"}: ${why}` });
    // never silent: a first message that reached nobody is Adam's to see (the moves list, the yours lane pushes it once). "Nobody" is read off
    // the record, not off this run: a lane holds one platform's touches, so every platform that closed looked like the only one (16 Nov 2026:
    // 18 people who already had their first message on Instagram or email went on Today as "no chat on Facebook", each with a push to his phone)
    let elsewhere = item.touches.some((x) => x.ch !== t.ch && x.done);
    if (!elsewhere) {
      try {
        const { db } = await import("/Users/you/outreach-machine/lib/db.ts");
        const { count } = await db.from("messages").select("id", { count: "exact", head: true }).eq("contact_id", item.id).eq("direction", "outbound").eq("status", "sent").neq("channel", t.ch === "email" ? "email" : `${t.ch}_dm`);
        elsewhere = (count ?? 0) > 0;
      } catch { /* the record could not be read: said, rather than silent */ }
    }
    if (item.step === 0 && !elsewhere) machineMove(`nobox-${item.id}`, `${item.name}: no chat on ${CH_NAME[t.ch]}`, `${item.name}'s first message could not go out on ${CH_NAME[t.ch]} (${why}). Check the link on their card, or send it yourself.`);
    delete nobox[k];
  }
}
fs.writeFileSync(NOBOX, JSON.stringify(nobox));
console.log("done:", JSON.stringify(counts), "today so far:", JSON.stringify(state.sent));
