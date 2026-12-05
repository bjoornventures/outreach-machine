// The leak sweep (18 Nov 2026). Adam: "Build this leak-proof essentially so I don't have to look all the time and correct you if I didn't tell
// you that before." The rules in the sender and the ledger catch the leaks someone already named. This catches the ones nobody named yet: it
// reads each live person's WHOLE record (every message both ways, notes, opens, the card's stage) and asks what a great sales assistant would
// see is left undone. The case that started it: Next State's autoreply sent Adam to Sam Moss on 16 Nov; the machine filed it as a note,
// stopped Henrik Holmgren's follow-ups, and nobody wrote to Sam for two days.
//
// Run: `npx tsx --env-file=.env.local scripts/sender/sweep.mts [--all] [--max N]`. Writes ~/Library/Application Support/outreach/sweep.json:
// one entry per person with open findings. A person whose record has not changed since the last sweep is not read again (hash). The loop
// (/outreach-loop) acts on every finding the same run; health.mts warns when a finding is older than 12 hours.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadLedger } from "@/lib/ledger";
import { conversationRecord } from "@/lib/conversation-check";
import { runClaude, extractJson } from "@/lib/claude";
import { db } from "@/lib/db";
import { sentTo, type SentMail } from "@/lib/gmail";

const OUT = path.join(os.homedir(), "Library", "Application Support", "outreach", "sweep.json");
const args = process.argv.slice(2);
const ALL = args.includes("--all");
const MAX = Number(args[args.indexOf("--max") + 1]) || 40;
const DONE_STAGES = new Set(["no", "client", "unreachable", "making", "held"]);

export interface Finding { kind: "redirect" | "unanswered" | "promise" | "stalled" | "wrong_platform" | "booking" | "other"; owner: "machine" | "adam"; what: string; action: string; to?: string | null; words?: string | null }
type Entry = { name: string; stage: string; hash: string; at: string; findings: Finding[] };

// Adam's corrections stick: what he says is done or wrong goes in sweep-done.json ({id: ["18 Nov: the 18 Jan invite is sent and accepted", …]})
// and every later sweep of that person reads it, so the same finding never comes back (18 Nov: Anders's invite, Brandco's "unread" messages)
const DONE_FILE = path.join(path.dirname(OUT), "sweep-done.json");
const done: Record<string, string[]> = (() => { try { return JSON.parse(fs.readFileSync(DONE_FILE, "utf8")); } catch { return {}; } })();
const prev: Record<string, Entry> = (() => { try { return JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { return {}; } })();
const { rows } = await loadLedger();
// live people first: whose move it is now, then the rest of the warm ones, then quiet ones (a quiet one may have a door nobody tried)
const order = (r: (typeof rows)[number]) => (r.owner === "you" ? 0 : r.stage === "answer" || r.stage === "after" || r.stage === "later" || r.stage === "booked" || r.stage === "deal" ? 1 : r.stage === "quiet" ? 3 : 2);
const live = rows.filter((r) => !DONE_STAGES.has(r.stage) || r.stage === "no").sort((a, b) => order(a) - order(b));
let read = 0;
const out: Record<string, Entry> = {};
for (const r of live) {
  if (read >= MAX) { if (prev[r.id]) out[r.id] = prev[r.id]; continue; }
  const rec = await conversationRecord(r.id);
  if (!rec || (!rec.turns && r.stage !== "quiet" && r.stage !== "chasing")) continue;   // nothing came back from them: the cadence covers it
  if (r.stage === "no" && !/autosvar|auto|kontakta|mejla|contact|reach|write to|skriv till|@/i.test(rec.text.slice(-1500))) continue;
  const { data: card } = await db.from("contacts").select("email,emails,instagram_handle,facebook_url,linkedin_url,value_plan").eq("id", r.id).maybeSingle();
  const addrs = card ? [card.email, ...((card.emails as string[] | null) ?? [])].filter(Boolean) as string[] : [];
  const addr = addrs.join(", ");
  // Adam's own Sent folder: mail he writes by hand in Gmail never reaches the record (23 Nov 2026: he emailed Tobias Moss the concept link
  // at 19:04 Bali after Call 2, and the 21:15 sweep still told the machine to send it)
  let sent: SentMail[] = [];
  if (addrs.length) { try { sent = (await sentTo(addrs, new Date(Date.now() - 21 * 864e5).toISOString(), { cc: true })).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)); } catch { sent = []; } }
  const hash = crypto.createHash("sha1").update(rec.text + r.stage + r.next + (done[r.id] ?? []).join("|") + sent.map((m) => m.id).join(",")).digest("hex").slice(0, 16);
  if (!ALL && prev[r.id]?.hash === hash) { out[r.id] = prev[r.id]; continue; }
  read++;
  // LinkedIn is a door only once they accept the connect (lib/cadence.ts channelsOf); until then the machine cannot write there at all
  const vp = (card?.value_plan ?? {}) as { li_invited_at?: string | null; li_accepted_at?: string | null; chat_names?: Record<string, string | string[]> };
  const chatNames = Object.entries(vp.chat_names ?? {}).map(([ch, n]) => `${ch}: ${([] as string[]).concat(n).map((x) => `"${x}"`).join(", ")}`).join("; ");
  const li = !card?.linkedin_url ? "no LinkedIn on the card" : vp.li_accepted_at ? `LinkedIn connected ${vp.li_accepted_at.slice(0, 10)} (the machine's follow-ups go there by themselves)` : vp.li_invited_at ? `LinkedIn: connect request sent ${vp.li_invited_at.slice(0, 10)}, NOT accepted, so no message can be sent there; a LinkedIn line in the record before an accept is that request, not a message` : "LinkedIn on the card, no connect request yet (the machine sends one by itself)";
  const prompt = `You audit one prospect of Adam Bjöörn (Bjoorn Ventures: profitable personal brands for coaches and founders). The goal: the next step toward a signed client (a yes to his breakdown video, a 20-minute call, the proposal). Read the WHOLE record and list what is left undone that a sharp sales assistant would never let slip.

PERSON: ${rec.name} · stage on the card: ${r.stage} (${r.next}${r.problem ? `; problem: ${r.problem}` : ""}) · ${rec.stage}
ADDRESSES ON THE CARD: every email Adam sent went to all of these: ${addr || "none"}. An address listed here has already had his emails: never report it as a redirect nobody followed.
PLATFORMS: they wrote on ${rec.platforms.wrote.join(", ") || "nothing"}; Adam used ${rec.platforms.we_used.join(", ") || "nothing"}. ${li}.${chatNames ? `\nTHEIR OWN CHATS (checked by hand; a message sent in a chat with this name went to them, even if an older note says the chat was not confirmed): ${chatNames}.` : ""}

${done[r.id]?.length ? `ALREADY SETTLED (Adam told us; never report these again, in any wording):\n${done[r.id].map((d) => `- ${d}`).join("\n")}\n\n` : ""}RECORD, oldest first (THEM = they or their side wrote; ADAM = Adam or his machine; NOTE = notes):
${rec.text}
${sent.length ? `\nADAM'S GMAIL SENT FOLDER to these addresses, last 21 days (includes mail he wrote by hand, which the record above may lack; what is sent here is DONE, never report it as a promise or an unanswered message):\n${sent.map((m) => `${m.at.slice(0, 16).replace("T", " ")} UTC · to ${m.to} · ${m.subject}${m.snippet ? `: ${m.snippet.slice(0, 300)}` : ""}`).join("\n")}\n` : ""}
Look for:
- redirect: anyone (an autoreply, an assistant, a colleague, the person) pointing to another person or address ("mejla Sam på …", "talk to Folke", "my assistant handles this"), and Adam has not yet written to that person with the gift and the offer.
- unanswered: a message from them with a question, an opening or a time that got no fitting answer from Adam.
- promise: something Adam said he would do or send and the record does not show it done.
- stalled: follow-ups stopped without a no (an autoreply, an out-of-office, a bounce, a closed platform) while another door exists (another address, another platform, a person they named).
- wrong_platform: Adam keeps writing where they never answer while they answered elsewhere.
- booking: they opened the calendar, said yes to a call or named a time, and no call is booked.
Adam's standing rules (never suggest against them): the machine never sends on WhatsApp, X, SMS or contact forms (those are "adam" items, and only for warm people); LinkedIn, Instagram, Facebook and email are the machine's ("machine" items); no public comments; never an apology for the machine's own mistakes unless the person noticed; a no after the Loom is final; a polite no is final. Each follow-up step goes out on ONE platform, not all: a step that went on Instagram or LinkedIn leaves the email copy "covered", and that is not a missing email follow-up.
Do not report: a line like "2 new messages" or "Number of unread notifications" (an inbox preview the reader caught, not their words; Adam reads his own inbox); the normal next follow-up the cadence will send anyway; anything already done later in the record; a clear no (a no after the Loom is final; a polite no before it is final too). A call booked on Cal.com needs no confirmation message: Cal.com confirms the time to the booker itself and the machine emails a reminder 1 h before (18 Nov 2026, Mattias Moss's Tobias). The words in a /c/<slug>/ link are only a name: do not report a slug that differs from the person (Joe McCall's page was right). Never propose WhatsApp: the machine never sends on WhatsApp, and Adam only uses it with people who wrote to him there first (19 Nov 2026: Anders Forsberg and Marcus Thorn were proposed for a WhatsApp message); name another open door or none. Never propose a LinkedIn message to someone who has not accepted the connect (19 Nov 2026: Neil Vance, Folke Kvist, Folke Sharp, Rhys Webb were proposed while only an invite was out). Never propose re-asking on another platform a question Adam asked where they last wrote, while it is under a week old (19 Nov 2026: Rhys Ward wrote "Yep" on Facebook, was asked there on 17 Nov, and the sweep proposed asking again on Instagram). Do not report an autoreply redirect whose address is already the card's email or in its addresses: it already had the email (19 Nov 2026: Erik Rask's MFF autoreply pointed to person-65fba@example.com, which had the gift since 10 Nov). A person named in an email reply whose address is in that reply's To or Cc IS known: propose writing to that address, never asking for it (23 Nov 2026: Daniel Nash forwarded to Viktor Hedlund with person-a50a1@example.com on Cc, and the sweep proposed asking Daniel for her address). Never propose an address without checking it for a bounce ("Delivery Status Notification", "Address not found", "Adressen hittades inte" in the record): the sender closes email when its addresses bounced (19 Nov 2026: Reid Anders'tröm was proposed for person-fde70@example.com, which bounced on 9 Nov with person-ef445@example.com). Never propose an extra follow-up outside the cadence for an English name who only opened the page and never wrote: the cadence's next step carries on by itself (22 Nov 2026: Elias Pike opened from Instagram and an extra Instagram nudge was proposed). A chat named in THEIR OWN CHATS is theirs (their business Page): never report a send there as the wrong conversation, even when an earlier note blocked it before the name was confirmed (24 Nov 2026: Folke Nash's Page "Better Blueprint Investments"). Never propose a public comment, and never a new door for an English name that never wrote back (Adam, 18 Nov 2026: English goes to small solo coaches; email stays their door).

Return JSON: {"findings":[{"kind":"redirect|unanswered|promise|stalled|wrong_platform|booking|other","owner":"machine" if a message or a fix the machine can do, "adam" if it needs his voice, a Loom, a call or a price,"what":"one plain English line naming what happened and when","action":"one line: exactly what to do next","to":"the address or platform it goes to, or null","words":"for a message: the words in ${rec.lang === "sv" ? "natural Swedish" : "plain English"}, short, built from Adam's own earlier messages to them, else null"}]}. An empty list when nothing is left undone.`;
  let findings: Finding[] = [];
  try {
    const j = extractJson<{ findings?: Finding[] }>(await runClaude({ prompt, model: "sonnet", noMcp: true, timeoutMs: 180_000, label: "leak-sweep" } as Parameters<typeof runClaude>[0]));
    findings = (j?.findings ?? []).filter((f) => f && f.what && f.action).slice(0, 5);
  } catch (e) { console.error(`${rec.name}: ${String((e as Error).message).slice(0, 120)}`); continue; }
  const at = prev[r.id]?.hash === hash ? prev[r.id].at : new Date().toISOString();
  out[r.id] = { name: rec.name, stage: r.stage, hash, at, findings };
  if (findings.length) console.log(`${rec.name} (${r.stage}): ${findings.map((f) => `[${f.kind}/${f.owner}] ${f.what} → ${f.action}`).join(" | ")}`);
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
const open = Object.values(out).filter((e) => e.findings.length);
console.log(`swept ${read} changed records of ${live.length} live; ${open.length} people with something left undone (${OUT})`);
