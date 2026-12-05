// Write what a conversation learned back into the dashboard.
//
// WHY THIS EXISTS
//
// A lot of what changes a prospect's state never touches the dashboard: a reschedule agreed over
// email, a follow-up sent from a phone, a call that happened, a "yes" in an inbox. The Cal.com sync
// covers Cal.com bookings and nothing else — invites Adam sends from Google Calendar are invisible
// to it — so the board quietly drifts from reality. Clientco sat on "next call 21 Aug" for five days
// after that call had already happened, while the real one moved to the 31st.
//
// This is the write path for everything the automatic syncs can't see. It is deliberately a CLI with
// named flags rather than ad-hoc SQL: /end-session calls it, it prints exactly what it changed, and
// there is one place to look when a number is wrong.
//
// USAGE
//   npx tsx scripts/update-prospect.mts --who "Clientco" \
//     --next-call "2026-08-31 10:00" --tz Europe/Stockholm --kind sales --confirmed \
//     --status sales_call_booked --note "Erik flyttade från torsdag; bekräftat via mail."
//
//   npx tsx scripts/update-prospect.mts --who "Cole" --status discovery_done \
//     --call-held "2026-08-26 11:30" --tz Europe/Stockholm --outbound now --clear-next-call
//
//   ...--dry to see the diff without writing.
//
// FLAGS
//   --who <text>          fuzzy match on name or company; refuses on 0 or >1 match
//   --status <s>          any AccountStatus
//   --next-call <when>    ISO, or "YYYY-MM-DD HH:MM" with --tz
//   --tz <zone>           IANA zone for bare local times (default Europe/Stockholm)
//   --kind discovery|sales
//   --confirmed | --unconfirmed   did THEY accept the invite
//   --clear-next-call     the call happened or was cancelled
//   --call-held <when>    check whether that call has synced from Fathom (never writes a meeting)
//   --outbound <when|now> you contacted them
//   --inbound <when|now>  they contacted you
//   --note <text>         appended to notes with a date stamp
//   --todo <text>         open to-do on the account
//   --due <when>          due date for --todo
//   --dry                 print, don't write

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");

const argv = process.argv.slice(2);
function flag(name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : "";
}
const has = (name: string) => argv.includes(`--${name}`);

const DRY = has("dry");
const TZ = flag("tz") || "Europe/Stockholm";

/** How far `tz` is from UTC at that instant — DST included, no library. */
function tzOffsetMs(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const p = Object.fromEntries(parts.filter((x) => x.type !== "literal").map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
  return asUtc - at.getTime();
}

/**
 * "now", an ISO string, or a bare local "YYYY-MM-DD HH:MM" read in `--tz`.
 *
 * Bare local times are the point: Adam says "Monday at 10 CEST", and forcing a UTC conversion by
 * hand at the call site is how a call ends up two hours out. The second pass handles a time that
 * lands on a DST switch.
 */
function when(input: string | undefined): string | null {
  if (!input) return null;
  if (input === "now") return new Date().toISOString();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(input)) return new Date(input).toISOString();
  const m = input.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/);
  if (m) {
    const guess = new Date(`${m[1]}T${m[2]}:${m[3]}:00Z`);
    let ts = guess.getTime() - tzOffsetMs(guess, TZ);
    ts = guess.getTime() - tzOffsetMs(new Date(ts), TZ);
    return new Date(ts).toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return `${input}T00:00:00.000Z`;
  throw new Error(`Can't read a time from "${input}" — use ISO, or "YYYY-MM-DD HH:MM" with --tz.`);
}

const who = flag("who");
if (!who) {
  console.error("--who is required. See the header of this file for the full flag list.");
  process.exit(1);
}

const like = `%${who.replace(/[%_,]/g, " ")}%`;
const { data: matches, error: findErr } = await db
  .from("accounts")
  .select("id, name, company, kind, status, next_call_at, next_call_kind, next_call_confirmed, last_outbound_at, last_inbound_at, notes")
  .or(`name.ilike.${like},company.ilike.${like}`);
if (findErr) { console.error("lookup failed:", findErr.message); process.exit(1); }

type Row = {
  id: string; name: string; company: string | null; kind: string; status: string;
  next_call_at: string | null; next_call_kind: string | null; next_call_confirmed: boolean;
  last_outbound_at: string | null; last_inbound_at: string | null; notes: string | null;
};
const rows = (matches ?? []) as Row[];
if (!rows.length) { console.error(`No account matching "${who}".`); process.exit(1); }
if (rows.length > 1) {
  // Never guess. Writing a reschedule onto the wrong prospect is worse than not writing it.
  console.error(`"${who}" matches ${rows.length} accounts — be more specific:`);
  for (const r of rows) console.error(`  · ${r.name}${r.company ? ` (${r.company})` : ""} — ${r.status}`);
  process.exit(1);
}
const acc = rows[0];

const patch: Record<string, unknown> = {};
if (flag("status")) patch.status = flag("status");
if (flag("next-call")) patch.next_call_at = when(flag("next-call"));
if (has("clear-next-call")) { patch.next_call_at = null; patch.next_call_kind = null; patch.next_call_confirmed = false; }
if (flag("kind")) patch.next_call_kind = flag("kind");
if (has("confirmed")) patch.next_call_confirmed = true;
if (has("unconfirmed")) patch.next_call_confirmed = false;
if (flag("outbound")) { patch.last_outbound_at = when(flag("outbound")); patch.last_touch_at = patch.last_outbound_at; }
// An inbound is a touch too. Recording Erik's reschedule left last_touch_at on the 21st, so the
// board still read "5d ago" on the day he wrote — the one number that says "this is live".
if (flag("inbound")) {
  patch.last_inbound_at = when(flag("inbound"));
  if (!patch.last_touch_at || (patch.last_touch_at as string) < (patch.last_inbound_at as string)) {
    patch.last_touch_at = patch.last_inbound_at;
  }
}
if (flag("note")) {
  // PREPENDED, not appended. The board shows one line of notes, so appending buried every update
  // under whatever was written first — the Clientco card kept showing "booked Fri 21 Aug" hours after
  // the call had moved to the 31st.
  const stamp = new Date().toLocaleDateString("sv-SE");
  patch.notes = `${stamp}: ${flag("note")}${acc.notes ? `\n${acc.notes}` : ""}`;
}

const callHeld = flag("call-held") ? when(flag("call-held")) : null;
const todo = flag("todo");

console.log(`${acc.name}${acc.company ? ` — ${acc.company}` : ""} (${acc.kind}, ${acc.status})`);
for (const [k, v] of Object.entries(patch)) {
  const before = (acc as unknown as Record<string, unknown>)[k];
  console.log(`  ${k}: ${JSON.stringify(before ?? null)} → ${JSON.stringify(v)}`);
}
if (callHeld) console.log(`  ? meeting check: ${callHeld}`);
if (todo) console.log(`  + todo: ${todo}${flag("due") ? ` (due ${when(flag("due"))?.slice(0, 10)})` : ""}`);
if (!Object.keys(patch).length && !callHeld && !todo) { console.log("  nothing to change."); process.exit(0); }
if (DRY) { console.log("\n--dry: nothing written."); process.exit(0); }

if (Object.keys(patch).length) {
  const { error } = await db.from("accounts").update(patch).eq("id", acc.id);
  if (error) { console.error("update failed:", error.message); process.exit(1); }
}
if (callHeld) {
  // Meetings are NOT written here. `meetings.vault_path` is NOT NULL UNIQUE — a row is the database's
  // handle on a Fathom note in the vault, and inventing a synthetic path would either collide with
  // the real note when the sync lands or leave a second, transcript-less copy of the same call on the
  // prospect's timeline. So this reports instead of writing: the Fathom cron owns that table.
  const day = callHeld.slice(0, 10);
  const { data: existing } = await db
    .from("meetings").select("id, title")
    .eq("account_id", acc.id)
    .gte("meeting_date", `${day}T00:00:00Z`)
    .lte("meeting_date", `${day}T23:59:59Z`);
  console.log(existing?.length
    ? `  meeting on ${day} already synced: "${(existing[0] as { title: string }).title}"`
    : `  no meeting row for ${day} yet — run: python3 ~/Documents/Claude/scripts/fathom_sync.py --limit 5`);
}

if (todo) {
  const { error } = await db.from("todos").insert({
    account_id: acc.id, text: todo, done: false,
    due_on: flag("due") ? when(flag("due"))!.slice(0, 10) : null,
  });
  if (error) console.error("todo insert failed:", error.message);
}
console.log("\nWritten.");
