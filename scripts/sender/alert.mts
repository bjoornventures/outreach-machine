// Adam hears it the moment something needs him: a reply, a yes, a Loom owed too long, a call about to start (11 Nov 2026, after Robin
// Pryce's question waited two days: "Get a notification … so that we don't miss things like this").
//   - a macOS notification on this Mac, always
//   - a phone push through ntfy (free app, ntfy.sh) when NTFY_TOPIC is set in .env.local: only the name, the platform and a link to the
//     card go out; what they wrote stays behind the hub's login
//
// THE GATE (25 Nov 2026). Every push from every job passes here, and the gate keeps its own memory in its own file, so no caller's lost
// state, restart or bug can make his phone say the same thing twice. Adam, 24 Nov: "the notifications are going crazy on things I don't care
// about so I never check them" (seven "Record X's Loom" at once). The caller was fixed that day and the seven came again the next morning:
// the operator forgets its own list at midnight. A rule that lives in each caller breaks one caller at a time; this one cannot.
//   1. The same thing is said once. Same title and words (how long it has waited left out, so "waiting 247 h" and "waiting 253 h" are one thing) inside
//      `again` hours (20 by default) is stopped. `once: true` = never again (90 days): a Loom owed.
//   2. What the machine says on its own clock (`routine: true`: a reminder, a list, a report, a machine note) has a budget of 6 a day.
//      What a person did (they wrote, said yes, booked) and a call about to start are never counted and never stopped by the budget.
//   3. Everything is written to alerts.jsonl, sent or stopped. A stopped one is a bug upstream: health.mts reports it to the machine, not to him.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const APP = path.join(os.homedir(), "Library", "Application Support", "outreach");
const SAID = path.join(APP, "alerts-said.json");
export const ALERT_LOG = path.join(APP, "alerts.jsonl");
const BUDGET = 6;
type Said = { keys: Record<string, string>; day: string; count: number };
export type AlertOpts = { url?: string; priority?: "default" | "high" | "urgent"; phoneBody?: string; key?: string; once?: boolean; again?: number; routine?: boolean };

const baliDay = (d = new Date()) => new Date(d.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
/** One thing, however long it has waited: "waiting 247 h" and "(5 h ago)" are left out. Nothing else is: "Call in 1 hour" and "Call in 5 min"
 *  are two things, and a call moved to another hour is another call. */
export const alertKey = (title: string, body = "") => `${title}|${body.slice(0, 80)}`.toLowerCase().replace(/\(\s*\d+\s*h ago\s*\)/g, "").replace(/\bwaiting \d+\s*(h|d|min)\b/g, "waiting").replace(/\s+/g, " ").trim();

/** May this reach him now? Pure, so it can be tested: the memory goes in and comes out. */
export function gate(said: Said, title: string, body: string, opts: AlertOpts, now = new Date()): { go: boolean; why: "sent" | "repeat" | "budget"; key: string; said: Said } {
  const day = baliDay(now);
  const keys = Object.fromEntries(Object.entries(said.keys ?? {}).filter(([, at]) => now.getTime() - Date.parse(at) < 90 * 86_400_000));
  const next: Said = { keys, day, count: said.day === day ? said.count ?? 0 : 0 };
  const key = opts.key ?? alertKey(title, body);
  const last = Date.parse(keys[key] ?? "") || 0;
  const hours = opts.once ? 90 * 24 : opts.again ?? 20;
  if (last && now.getTime() - last < hours * 3600_000) return { go: false, why: "repeat", key, said: next };
  if (opts.routine && next.count >= BUDGET) return { go: false, why: "budget", key, said: next };
  next.keys[key] = now.toISOString();
  if (opts.routine) next.count += 1;
  return { go: true, why: "sent", key, said: next };
}

export async function alert(title: string, body: string, opts: AlertOpts = {}): Promise<void> {
  let verdict: ReturnType<typeof gate> | null = null;
  try {
    let said: Said = { keys: {}, day: "", count: 0 };
    try { said = JSON.parse(fs.readFileSync(SAID, "utf8")) as Said; } catch { /* first run, or an unreadable file: start clean */ }
    verdict = gate(said, title, body, opts);
    fs.mkdirSync(APP, { recursive: true });
    fs.writeFileSync(SAID, JSON.stringify(verdict.said));
    fs.appendFileSync(ALERT_LOG, `${JSON.stringify({ at: new Date().toISOString(), result: verdict.why, title: title.slice(0, 120), key: verdict.key.slice(0, 160), from: path.basename(process.argv[1] ?? "") })}\n`);
  } catch { /* the gate must never be the reason he does not hear something: on any error here, it goes */ }
  if (verdict && !verdict.go) return;
  try { execFileSync("osascript", ["-e", `display notification ${JSON.stringify(body.replace(/\s+/g, " ").slice(0, 200))} with title ${JSON.stringify(title.slice(0, 80))} sound name "Glass"`]); } catch { /* no notification centre */ }
  const topic = process.env.NTFY_TOPIC;
  if (!topic) return;
  try {
    // JSON publishing keeps å, ä and ö intact (a header can't carry them)
    await fetch("https://ntfy.sh/", {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ topic, title: title.slice(0, 120), message: (opts.phoneBody ?? "").slice(0, 200) || "Open the card",
        priority: opts.priority === "urgent" ? 5 : opts.priority === "default" ? 3 : 4, tags: ["speech_balloon"], ...(opts.url ? { click: opts.url } : {}) }),
    });
  } catch { /* the Mac notification still went */ }
}
export const cardUrl = (id: string) => `https://hub.yourbrand.example/people/${id}#talk`;
