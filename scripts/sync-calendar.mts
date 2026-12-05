// Run the Google Calendar sync by hand and show what it changed.
// The hourly cron runs the same function; this is for testing it and for a nudge after a reschedule.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { syncGoogleCalendar } = await import("../lib/google-calendar");

const r = await syncGoogleCalendar();
if (r.error) { console.error("error:", r.error); process.exit(1); }
console.log(`${r.events} upcoming events · ${r.updated.length} prospect(s) updated · ${r.unmatched} not a prospect`);
for (const u of r.updated) console.log("  " + u);
if (!r.updated.length) console.log("  (nothing changed — the board already matches the calendar)");
