// The audit: the machine checks its own day (Adam, 11 Nov 2026, after messages went into the wrong chats: "You should be able to
// look at what you're doing, give feedback to yourself, make sure that everything works properly and gets us to our goal").
// Hourly from the operator (lane "audit"), or by hand:
//   npx tsx scripts/sender/audit.mts                     # today, Bali day
//   npx tsx scripts/sender/audit.mts --day 2026-11-11 --no-browser
//
// 1. Every chat message the sender sent is opened again: it must sit in THEIR conversation (thread-gate checkAfter).
//    One in the wrong conversation → the STOP file (every lane idles), a macOS notification and a note on the card.
// 2. The day's sends against the cards: a follow-up with no first message on that platform, a message from the sequence sent
//    after they wrote, words not in their language, two messages on one platform within 20 hours. Each finding → one note on
//    the card (once) and a line in the log; any finding → a notification.
// Prints one summary line (the operator log shows it). State: ~/Library/Application Support/outreach/audit-state.json
import { createHmac } from "node:crypto";
import { browser } from "./browser.mts";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { paneJs, checkAfter, langOfText, browserFault, type Person, type Pane } from "./thread-gate.mts";

const { loadEnv } = await import("/Users/you/outreach-machine/scripts/_env.mjs");
loadEnv("/Users/you/outreach-machine");
const { db } = await import("/Users/you/outreach-machine/lib/db.ts");

const args = process.argv.slice(2);
const opt = (k: string, d: string) => { const i = args.indexOf(`--${k}`); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const baliDay = (d = new Date()) => d.toLocaleDateString("sv-SE", { timeZone: "Asia/Makassar" });
const DAY = opt("day", baliDay());
const BROWSER = !args.includes("--no-browser");
const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const STOP = path.join(APP, "sender.STOP");
const STATE = path.join(APP, "audit-state.json");
const LOG = path.join(os.homedir(), "Library", "Logs", "outreach", "sender.jsonl");
const ORCA = process.env.ORCA_CLI_COMMAND ?? "/Applications/Orca.app/Contents/Resources/bin/orca";
const HUB = process.env.SENDER_HUB ?? "http://127.0.0.1:3007";
const secret = process.env.SESSION_SECRET || process.env.APP_PASSWORD;
const cookie = `outreach_session=ok.${createHmac("sha256", secret ?? "").update("ok").digest("hex")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const note = (id: string, body: string) => fetch(`${HUB}/api/people/${id}/notes`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ body }) }).catch(() => null);
const notify = (title: string, text: string) => { try { execFileSync("osascript", ["-e", `display notification ${JSON.stringify(text.slice(0, 200))} with title ${JSON.stringify(title)}`]); } catch { /* no notification centre */ } };
type State = { audited: Record<string, string>; noted: Record<string, string> };
const state: State = (() => { try { return { audited: {}, noted: {}, ...JSON.parse(fs.readFileSync(STATE, "utf8")) }; } catch { return { audited: {}, noted: {} }; } })();
const save = () => fs.writeFileSync(STATE, JSON.stringify(state));
const CH: Record<string, string> = { email: "Email", instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn" };
const SEL: Record<string, string> = { instagram: 'div[role="textbox"][contenteditable="true"], textarea[placeholder]', facebook: 'div[role="textbox"][contenteditable="true"]',
  linkedin: 'div.msg-form__contenteditable[contenteditable="true"], div[role="textbox"][contenteditable="true"]' };

// ── the cards ─────────────────────────────────────────────────────────────────────────────────────────────────────
const { data: rows, error } = await db.from("contacts").select("id,full_name,company,language,status,replied_at,instagram_handle,facebook_url,linkedin_url,value_plan").eq("dream100", true).not("value_plan->cadence", "is", null).limit(5000);
if (error) { console.log(`audit ${DAY}: cards unreadable (${error.message})`); process.exit(1); }
const cards = new Map((rows ?? []).map((r: any) => [r.id as string, r]));
const personOf = (r: any): Person => ({ id: r.id, name: r.full_name ?? "", company: r.company ?? null, lang: r.language === "en" ? "en" : "sv", slug: r.value_plan?.page_slug ?? null,
  ig: r.instagram_handle ?? null, fb: r.facebook_url ?? null, li: r.linkedin_url ?? null,
  // the chat names the sender accepts (value_plan.chat_names) count here too: 24 Nov 2026 Neil Moss's Facebook message sat in his
  // own Page's chat "Keys to the Shop Podcast", the sender knew that name, the audit did not and stopped every lane for 2 h
  aka: r.value_plan?.chat_names ?? null,
  ours: ((r.value_plan?.cadence?.steps ?? []) as any[]).flatMap((x) => [x?.dm, x?.email?.body]).filter(Boolean) });

const findings: string[] = [];
async function finding(id: string, key: string, line: string, cardNote: string) {
  findings.push(line);
  if (state.noted[key]) return;
  state.noted[key] = new Date().toISOString(); save();
  await note(id, `Audit: ${cardNote}`);
}

// ── 1. the chat messages, opened again ───────────────────────────────────────────────────────────────────────────
let reopened = 0, inPlace = 0, wrong = 0, unseen = 0, blind = 0;
const sent = fs.existsSync(LOG) ? fs.readFileSync(LOG, "utf8").split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((j: any) => j && j.result === "sent" && SEL[j.ch] && j.thread) : [];
// today's messages once. A look that could not read the chat (no browser, a login page, a chat that did not open) is no verdict: the message
// is kept as "unlooked:<tries>" and looked at again on later runs, up to five looks within three days, before it is called not seen
// (18 Nov 2026: Robin Pryce's and Niklas Alihodzic's Instagram messages, typed in T3's browser and not confirmed by the sender, were
// called "not seen" by a run that had no browser at all, and were never looked at again)
const K = (j: any) => `${j.at}|${j.id}|${j.ch}`;
const looks = (k: string) => { const m = /^unlooked:(\d+)$/.exec(state.audited[k] ?? ""); return m ? Number(m[1]) : -1; };
const todo = sent.filter((j: any) => (state.audited[K(j)] ? looks(K(j)) >= 0 && Date.now() - Date.parse(j.at) < 72 * 3600_000 : baliDay(new Date(j.at)) === DAY));
if (BROWSER && todo.length) {
  const created = browser("tab", "create", "--url", "about:blank") as { result?: { browserPageId?: string } };
  const PAGE = String(created?.result?.browserPageId ?? "");
  // no tab = no browser: nothing is looked at and nothing is said about any message
  if (!PAGE) { blind = todo.length; for (const j of todo) state.audited[K(j)] ??= "unlooked:0"; save(); }
  // every browser step goes through the machine's browser door (browser.mts)
  const orca = (...a: string[]): any => browser(...a, "--page", PAGE);
  if (PAGE) try {
    for (const j of todo) {
      const r = cards.get(j.id); if (!r) continue;
      const k = K(j);
      orca("goto", "--url", j.thread); orca("wait", "--load", "load"); await sleep(6000 + Math.random() * 3000);
      // sent through a profile page (Instagram's fallback, LinkedIn always): the chat is a window opened by their Message button, the
      // way the sender opened it (12 Nov 2026: five Instagram follow-ups read "not seen" because only the profile was opened)
      const refs = () => ((orca("snapshot", "--interactive", "--compact")?.result?.refs ?? {}) as Record<string, { role?: string; name?: string }>);
      const press = (role: string, re: RegExp) => { const hit = Object.entries(refs()).find(([, x]) => x.role === role && re.test(x.name ?? "")); return !!hit && !!orca("click", "--element", `@${hit[0]}`)?.ok; };
      if (j.ch === "instagram" && /instagram\.com\/(?!direct\/)[^/?#]+\/?$/i.test(j.thread)) { if (press("button", /^(Message|Meddelande|Skicka meddelande)$/i)) await sleep(5000); }
      if (j.ch === "linkedin") {
        for (let i = 0; i < 6 && press("button", /^Close your (draft )?conversation/i); i++) await sleep(700);
        const first = String(r.full_name ?? "").trim().split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const own = new RegExp(`^(Message|Meddelande)( ${first}\\b|$)`, "i");
        if (press("button", own) || press("link", own)) await sleep(5000);
      }
      let pane: Pane; try { pane = JSON.parse(String(orca("eval", "--expression", paneJs(SEL[j.ch]))?.result?.result ?? "")); } catch { pane = { url: "", head: "", text: "", hrefs: [], err: "unreadable" }; }
      // a page that could not be read gives no verdict: looked at again on the next run
      if (pane.err || !pane.url || browserFault(pane.url, pane.text.slice(0, 200))) {
        blind++;
        const tries = Math.max(0, looks(k)) + 1;
        if (tries >= 5) { state.audited[k] = "unseen"; unseen++; findings.push(`${r.full_name} (${CH[j.ch]}): the chat could not be opened in five looks, so the message is not confirmed`); }
        else state.audited[k] = `unlooked:${tries}`;
        save(); continue;
      }
      reopened++;
      const v = checkAfter(personOf(r), j.ch, String(j.first ?? ""), pane);
      if (v.wrongThread) {
        wrong++;
        fs.writeFileSync(STOP, `${new Date().toISOString()} audit: ${r.full_name}'s ${CH[j.ch]} message ${v.why}\n`);
        await finding(j.id, `wrong|${j.at}|${j.ch}`, `${r.full_name} (${CH[j.ch]}): ${v.why}`, `the ${CH[j.ch]} message sent ${j.at.slice(0, 16)} ${v.why}. Every lane stopped.`);
      } else if (!v.ok) { unseen++; findings.push(`${r.full_name} (${CH[j.ch]}): ${v.why}`); }
      else inPlace++;
      state.audited[k] = v.wrongThread ? "wrong" : v.ok ? "ok" : "unseen"; save();
    }
  } finally { orca("tab", "close"); }
}

// ── 2. the day's sends against the cards ─────────────────────────────────────────────────────────────────────────
let sends = 0;
for (const r of cards.values()) {
  const v = r.value_plan ?? {}; const done = (v.cadence?.done ?? {}) as Record<string, { at?: string; skipped?: boolean }>;
  const steps = (v.cadence?.steps ?? []) as any[];
  const today = Object.entries(done).filter(([k, d]) => /^\d+:/.test(k) && d?.at && !d.skipped && baliDay(new Date(d.at)) === DAY);
  if (!today.length) continue;
  const lang = r.language === "en" ? "en" : "sv";
  const wroteAt = [r.replied_at, v.reply?.at, v.yes_at].filter(Boolean).sort()[0] as string | undefined;
  for (const [k, d] of today) {
    sends++;
    const [stepS, ch] = k.split(":"); const step = Number(stepS);
    // a first message ticked by hand counts (sent_on, the same as the rounds count it): 12 Nov 2026, Arvid Vik's first email went from Gmail
    if (step >= 1 && !(done[`0:${ch}`]?.at && !done[`0:${ch}`]?.skipped) && !(ch !== "linkedin" && v.sent_on?.[ch]))
      await finding(r.id, `nofirst|${k}`, `${r.full_name}: follow-up ${step} on ${CH[ch] ?? ch} without a first message there`, `follow-up ${step} went out on ${CH[ch] ?? ch} with no first message on ${CH[ch] ?? ch}.`);
    if (wroteAt && d.at! > wroteAt)
      await finding(r.id, `after|${k}`, `${r.full_name}: ${step === 0 ? "first message" : `follow-up ${step}`} on ${CH[ch] ?? ch} after they wrote (${wroteAt.slice(0, 16)})`, `${step === 0 ? "a first message" : `follow-up ${step}`} went out on ${CH[ch] ?? ch} at ${d.at!.slice(11, 16)} UTC after they had written (${wroteAt.slice(0, 16)}).`);
    const words = ch === "email" ? steps[step]?.email?.body ?? steps[step]?.dm : steps[step]?.dm;
    const said = words ? langOfText(words) : null;
    if (said && said !== lang)
      await finding(r.id, `lang|${k}`, `${r.full_name}: ${CH[ch] ?? ch} step ${step} is ${said === "sv" ? "Swedish" : "English"}, the card says ${lang === "sv" ? "Swedish" : "English"}`, `the ${CH[ch] ?? ch} message (step ${step}) is in ${said === "sv" ? "Swedish" : "English"}, the card says ${lang === "sv" ? "Swedish" : "English"}.`);
    const close = Object.entries(done).filter(([k2, d2]) => k2 !== k && k2.endsWith(`:${ch}`) && /^\d+:/.test(k2) && d2?.at && !d2.skipped && Math.abs(Date.parse(d2.at) - Date.parse(d.at!)) < 20 * 3600_000);
    if (close.length && Number(close[0][0].split(":")[0]) < step)
      await finding(r.id, `close|${k}`, `${r.full_name}: two messages on ${CH[ch] ?? ch} within 20 hours (${close[0][0]} and ${k})`, `two messages went out on ${CH[ch] ?? ch} within 20 hours (${close[0][0]}, ${k}).`);
  }
}

// the goal side of the loop: what the day's messages got back (a reply or a yes on this Bali day)
let replies = 0, yeses = 0;
const byStep: Record<string, number> = {};
for (const r of cards.values()) {
  const v = r.value_plan ?? {};
  for (const [k, d] of Object.entries((v.cadence?.done ?? {}) as Record<string, { at?: string; skipped?: boolean }>)) {
    if (!/^\d+:/.test(k) || !d?.at || d.skipped || baliDay(new Date(d.at)) !== DAY) continue;
    const st = k.startsWith("0:") ? "first" : `fu${k.split(":")[0]}`; byStep[st] = (byStep[st] ?? 0) + 1;
  }
  if (v.yes_at && baliDay(new Date(v.yes_at)) === DAY) yeses++;
  else if (v.reply?.at && baliDay(new Date(v.reply.at)) === DAY) replies++;
}
const day = `sent ${Object.entries(byStep).map(([k, n]) => `${n} ${k}`).join(", ") || "nothing"}; back: ${yeses} yes, ${replies} other replies`;
const head = `audit ${DAY} (${day}): ${sends} sends checked against the cards${reopened ? `, ${reopened} chat messages opened again (${inPlace} in the right conversation${wrong ? `, ${wrong} WRONG` : ""}${unseen ? `, ${unseen} not seen` : ""})` : ""}${blind ? `, ${blind} could not be looked at yet (no browser, or the chat did not open)` : ""}`;
const summary = findings.length ? `${head}; ${findings.length} finding(s): ${findings.slice(0, 6).join(" · ")}` : `${head}; nothing wrong`;
if (wrong) notify("Outreach stopped itself", `${wrong} message(s) in the wrong conversation. See the card notes.`);
// findings that are not a wrong conversation are the machine's to fix: they are in the audit file and the health list, not on his phone (24 Nov 2026)
console.log(summary);
