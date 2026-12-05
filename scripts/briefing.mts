// briefing.mts — the morning briefing, printed to stdout.
//
// WHY A SCRIPT AND NOT THE API: the briefing is read in the Claude Code chat now, not on a screen,
// and a chat session cannot be asked to have a dev server running and a session cookie to hand.
// This talks to Supabase directly, so `/briefing` works whether or not :3007 is up.
//
// It is a THIRD DOOR onto the same lib/briefing.ts, not a second implementation — the cron records
// the day's copy, this one reads it out. If the five blocks ever disagree between the morning
// message and the dashboard, it will be because someone wrote a second renderer; don't.
//
//   npx tsx scripts/briefing.mts            today's recorded briefing, or a fresh one if none
//   npx tsx scripts/briefing.mts --fresh    always rebuild against the board as it stands now
//   npx tsx scripts/briefing.mts --json     the structured Briefing object, for further work

const { loadEnv } = await import("./_env.mjs");
loadEnv();

const { buildBriefing, renderBriefing, baliStartOfDayIso, baliDayKey } = await import("../lib/briefing");
const { supabaseAdmin: db } = await import("../lib/supabase");

const FRESH = process.argv.includes("--fresh");
const JSON_OUT = process.argv.includes("--json");

/** The copy the 07:00 cron already recorded today, if it ran. */
async function recorded(): Promise<{ text: string; at: string } | null> {
  const { data, error } = await db
    .from("agent_runs")
    .select("output, started_at, completed_at, status")
    .eq("kind", "briefing")
    .gte("started_at", baliStartOfDayIso())
    .order("started_at", { ascending: false })
    .limit(1);
  if (error) return null;
  const r = data?.[0] as { output: string | null; started_at: string; completed_at: string | null; status: string } | undefined;
  if (!r || r.status !== "done" || !r.output) return null;
  return { text: r.output, at: r.completed_at ?? r.started_at };
}

if (JSON_OUT) {
  console.log(JSON.stringify(await buildBriefing(), null, 2));
} else {
  // Prefer what the morning actually said. Rebuilding by default would quietly make the briefing a
  // live view of the board — which is what /today already is, and the whole reason these are two
  // different things (see the note at the top of lib/briefing.ts).
  const prior = FRESH ? null : await recorded();
  if (prior) {
    console.log(prior.text);
    console.log(`\n— recorded ${new Date(prior.at).toLocaleTimeString("en-GB", { timeZone: "Asia/Makassar", hour: "2-digit", minute: "2-digit" })} Bali. Re-run with --fresh to rebuild against the board as it stands now.`);
  } else {
    console.log(renderBriefing(await buildBriefing()));
    console.log(
      FRESH
        ? `\n— rebuilt just now against the board as it stands (${baliDayKey()}).`
        : `\n— built just now (${baliDayKey()}); the 07:00 cron had not recorded one yet.`,
    );
  }
}
