// What the machine does to the outside world right after an intro call (Adam, 18 Nov 2026). The /concept skill's
// "After Call 1" steps call these; nothing here decides anything, it only does what the run decided from the transcript.
//
//   npx tsx scripts/concept/after-call.mts status --account "<name>"
//        prints the account's language, email(s), status and every call with them in Google Calendar (next 180 days), as JSON
//   npx tsx scripts/concept/after-call.mts invite --account "<name>" --start 2027-01-18T11:00 [--tz Europe/Stockholm] [--minutes 45]
//        sends the Call 2 invite: "Koncept: <namn> x Adam Bjöörn" (EN "Concept: …"), Meet link, the prospect as guest,
//        Google emails them. Refuses when a Koncept/Concept call with them is already in Google Calendar.
//   npx tsx scripts/concept/after-call.mts draft --account "<name>" --subject "<subject>" --file <body.txt>
//        the follow-up questions as a Gmail DRAFT (never sent) to the prospect, signature appended, and a phone push to Adam
//   npx tsx scripts/concept/after-call.mts tell --title "<title>" --body "<body>"
//        a phone push to Adam: ONLY for something he has to do (alerts rule, 12 Nov 2026)
//
// The write scopes are new (18 Nov 2026). Until `npx tsx scripts/google-auth.mts` has been re-run, invite/draft print
// NEEDS_REAUTH, push Adam what to do by hand, and exit 3.
const { loadEnv } = await import("../_env.mjs");
loadEnv();
const fs = await import("node:fs");
const { supabaseAdmin: db } = await import("../../lib/supabase");
const { createCallInvite, createGmailDraft, upcomingCallsWith, NeedsReauth } = await import("../../lib/google-write");
const { alert, cardUrl } = await import("../sender/alert.mts");

const [cmd] = process.argv.slice(2);
const opt = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : undefined; };

const SIGNATURE = "\n\n-- \nAdam Bjöörn founder | Bjoorn Ventures\n\nEmail: you@yourbrand.example\nWebsite: yourbrand.example";

type Acc = { id: string; name: string; email: string | null; emails: string[] | null; status: string; language?: string | null; next_call_at: string | null; next_call_kind: string | null };

async function account(): Promise<Acc> {
  const who = opt("account");
  if (!who) { console.error("--account is required"); process.exit(1); }
  const isId = /^[0-9a-f-]{36}$/i.test(who);
  const q = db.from("accounts").select("*");
  const { data } = isId ? await q.eq("id", who) : await q.eq("kind", "prospect").ilike("name", `%${who}%`);
  if (!data?.length) { console.error(`no prospect account matches "${who}"`); process.exit(1); }
  if (data.length > 1) { console.error(`"${who}" matches ${data.length} accounts: ${data.map((r: Acc) => r.name).join(", ")}`); process.exit(1); }
  return data[0] as Acc;
}

const english = (a: Acc) => (a.language ?? "").toLowerCase().startsWith("en");
const addresses = (a: Acc) => [...new Set([a.email, ...(a.emails ?? [])].filter((e): e is string => !!e && e.includes("@")).map((e) => e.trim()))];

async function reauth(what: string, a: Acc, byHand: string): Promise<never> {
  console.log(`NEEDS_REAUTH: ${what}`);
  await alert(`${a.name}: ${what} by hand`, `${byHand}\n\nThe machine can't write to Google yet: run npx tsx scripts/google-auth.mts once.`, { url: cardUrl(a.id), priority: "high" });
  process.exit(3);
}

if (cmd === "status") {
  const a = await account();
  const upcoming = [];
  for (const e of addresses(a)) upcoming.push(...(await upcomingCallsWith(e)));
  console.log(JSON.stringify({ id: a.id, name: a.name, language: english(a) ? "en" : "sv", emails: addresses(a), status: a.status, upcoming_calls_in_google_calendar: upcoming }, null, 2));
} else if (cmd === "invite") {
  const a = await account();
  const start = opt("start");
  if (!start || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start)) { console.error("--start YYYY-MM-DDTHH:MM (their local time) is required"); process.exit(1); }
  const to = addresses(a);
  for (const e of to) {
    const booked = (await upcomingCallsWith(e)).find((x) => /koncept|concept/i.test(x.summary));
    if (booked) { console.log(`ALREADY_BOOKED: ${booked.summary} ${booked.start}`); process.exit(0); }
  }
  if (!to.length) {
    await alert(`${a.name}: send the Call 2 invite`, `No email on the card. The time agreed on the call: ${start}.`, { url: cardUrl(a.id), priority: "high" });
    console.log("NO_EMAIL"); process.exit(2);
  }
  const en = english(a);
  const summary = `${en ? "Concept" : "Koncept"}: ${a.name} x Adam Bjöörn`;
  try {
    const ev = await createCallInvite({
      summary, start, minutes: Number(opt("minutes") ?? 45), timeZone: opt("tz") ?? "Europe/Stockholm", guests: [to[0]],
      description: en ? "Going through the concept and next steps." : "Genomgång av konceptet och nästa steg.",
    });
    console.log(`INVITED: ${ev.link} ${ev.meet ?? ""}`);
  } catch (e) {
    if (e instanceof NeedsReauth) await reauth("send the Call 2 invite", a, `"${summary}", ${start} (${opt("tz") ?? "Europe/Stockholm"}), 45 min, Meet, to ${to[0]}.`);
    throw e;
  }
} else if (cmd === "draft") {
  const a = await account();
  const subject = opt("subject"); const file = opt("file");
  if (!subject || !file) { console.error("--subject and --file are required"); process.exit(1); }
  const to = addresses(a);
  if (!to.length) { console.log("NO_EMAIL"); process.exit(2); }
  const body = fs.readFileSync(file, "utf8").trim() + SIGNATURE;
  try {
    const d = await createGmailDraft({ to: [to[0]], subject, body });
    console.log(`DRAFTED: ${d.id}`);
    await alert(`${a.name}: questions ready to send`, `They said yes to the questions on the call. The draft "${subject}" is in Gmail: read it and send.`, { url: "https://mail.google.com/mail/u/0/#drafts" });
  } catch (e) {
    if (e instanceof NeedsReauth) await reauth("send the questions", a, `The questions are in ${file}. Copy them into an email to ${to[0]}.`);
    throw e;
  }
} else if (cmd === "tell") {
  const title = opt("title"); const body = opt("body");
  if (!title || !body) { console.error("--title and --body are required"); process.exit(1); }
  await alert(title, body);
  console.log("TOLD");
} else {
  console.error("usage: after-call.mts status|invite|draft|tell (see the top of this file)");
  process.exit(1);
}
