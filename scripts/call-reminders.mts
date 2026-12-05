// Call reminders by hand (lib/call-reminders.ts). The 5-minute tick runs the same runReminders(); the Mac's sender reads GET /api/reminders/due.
//   npx tsx scripts/call-reminders.mts --dry    the next 7 days: every call, Adam's pushes, the prospect's 24 h and 1 h reminders on every channel
//                                               with the full words, and what the sender gets now. Nothing is pushed, sent or written (the calls
//                                               are only read: Cal.com, the CRM accounts, their Google events, the reminder log)
//   npx tsx scripts/call-reminders.mts --live   one real tick: pushes Adam what is due now, and any reminder to the prospect that failed or never
//                                               went out. It never sends the prospect anything: the sender does that.
// No flag is a dry run.
const ROOT = "/Users/you/outreach-machine";
const { loadEnv } = await import(`${ROOT}/scripts/_env.mjs`);
loadEnv(ROOT);
const L = await import(`${ROOT}/lib/call-reminders.ts`) as typeof import("../lib/call-reminders.ts");
const { runReminders, reminderSchedule, readSentState, dueOf, clockText, baliWhen, KIND_LABEL, PROSPECT_LABEL, CH_NAME, STATE_FILE, LOG_EVENT } = L;

const LIVE = process.argv.includes("--live") && !process.argv.includes("--dry");
const now = new Date();
const lines: string[] = [];
const res = await runReminders({ dry: !LIVE, now, log: (l) => lines.push(l) });
const sent = readSentState();
const schedule = reminderSchedule(res.calls, sent, now);
const logRead = !res.notes.some((n) => n.includes("reminder log"));

const ms = (s: string) => Date.parse(s);
const hhmm = (s: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms(s));
const sameDay = (a: string, b: string) => baliWhen(ms(a)).replace(/,.*$/, "") === baliWhen(ms(b)).replace(/,.*$/, "");
const span = (a: string, b: string) => (sameDay(a, b) ? `${baliWhen(ms(a))}–${hhmm(b)}` : `${baliWhen(ms(a))} – ${baliWhen(ms(b))}`);
const pad = (s: string, n: number) => (s.length >= n ? `${s} ` : s + " ".repeat(n - s.length));
const indent = (s: string, by: string) => s.split("\n").map((l) => by + l).join("\n");
const SOURCE = { calcom: "Cal.com", calendar: "Google Calendar (CRM account)", account: "the CRM's next call" } as const;

console.log(LIVE ? "Call reminders, LIVE tick: Adam's pushes go out now." : "Call reminders, dry run: nothing is pushed, sent or written.");
console.log(`Now ${baliWhen(now.getTime())} Bali · ${res.calls.length} call(s) in the next 7 days · Adam's pushes: ${Object.keys(sent).length} recorded in ${STATE_FILE.replace(process.env.HOME ?? "", "~")} · the prospect's: outreach_events "${LOG_EVENT}"`);
for (const n of res.notes) console.log(`note: ${n}`);
for (const c of res.calls) {
  console.log(`\n${c.name} · ${c.label} · ${baliWhen(ms(c.start))} Bali = ${clockText(ms(c.start), c.tz, c.lang)} ${c.tz ?? "(their zone unknown)"} for them`);
  console.log(`  from ${SOURCE[c.source]}${c.title ? ` "${c.title}"` : ""} · card ${c.contactId ?? "none"} · ${c.accepted === false ? "NOT accepted yet" : c.accepted ? "accepted" : "acceptance unknown"}`);
  console.log(`  link ${c.meet ?? "none (the link line is left out)"} · booked ${c.bookedAt ? `${baliWhen(ms(c.bookedAt))} Bali` : "unknown"} · ${c.lang === "sv" ? "Swedish" : "English"} card`);
  const via = [c.email ? `email ${c.email}` : "no email", c.afterSalesCall && c.email ? "after the sales call: email only, the 1 h only" : c.platform ? `${CH_NAME[c.platform.ch]} ${c.platform.href ?? "(no profile on the card)"} (${c.platform.why})` : "no platform: email only"];
  console.log(`  their reminders go to: ${via.join(" · ")}${c.sentByHand?.length ? ` · the old 24 h draft went by hand on ${c.sentByHand.join(", ")}` : ""}`);
  console.log("  Adam:");
  for (const r of schedule.filter((r) => r.call.id === c.id)) {
    const when = r.state === "due" ? "DUE NOW" : r.state === "later" ? (r.opens ? span(r.opens, r.closes) : "now") : r.state;
    console.log(`    ${pad(when, 34)}${pad(KIND_LABEL[r.kind], 8)}push "${r.push.title}"${r.kind === "5min" ? ` → ${r.push.url ?? "no link"}` : ""}`);
  }
  console.log(`  ${c.first || "Them"}:`);
  const theirs = res.prospect.filter((r) => r.call.id === c.id);
  if (!theirs.length) console.log(logRead ? "    nothing: no email and no platform to remind them on" : "    unknown: the reminder log couldn't be read");
  for (const r of theirs) {
    const when = r.state === "due" ? "DUE NOW" : r.state === "later" ? span(r.opens, r.closes) : `${r.state}${r.why ? ` (${r.why})` : ""}`;
    console.log(`    ${pad(when, 34)}${pad(PROSPECT_LABEL[r.kind], 6)}${pad(CH_NAME[r.ch], 10)}${r.to ?? r.href ?? "(no address on the card)"}`);
    if (r.subject) console.log(`      Subject: ${r.subject}`);
    console.log(indent(r.body, "      | "));
  }
}
const due = dueOf(res.prospect, now);
console.log(`\nThe sender now (GET /api/reminders/due): ${logRead ? due.length : "nothing, the reminder log couldn't be read"}`);
for (const d of due) console.log(indent(JSON.stringify(d, null, 1), "  "));
console.log(`\nAdam now (${LIVE ? "done" : "what a live tick would push"}): ${lines.length}`);
for (const l of lines) console.log(`  ${l}`);
for (const e of res.errors) console.log(`  error: ${e}`);
