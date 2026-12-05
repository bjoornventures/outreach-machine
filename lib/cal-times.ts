// Two real free times from his Cal.com calendar, said in THEIR zone and words. Server only (the Cal.com key).
// Moved out of lib/worker/talk-jobs.ts on 2 Dec 2026 so the after-Loom follow-ups can offer them too (T44, app/api/send/route.ts).

/** Their zone: Sweden → Stockholm, North America → New York, else London (the same rule the reply writer used since 13 Nov 2026). */
export const zoneOf = (swedish: boolean, country?: unknown): string =>
  swedish ? "Europe/Stockholm" : /united states|usa|canada|america|\bus\b/i.test(String(country ?? "")) ? "America/New_York" : "Europe/London";

/**
 * Two free 20-minute-intro times on two different days, a day or more ahead, on the hour, in THEIR zone and words ("torsdag kl 10", "Thursday at 2pm").
 * From Cal.com's own free slots for the page's event type (cal.com/your-handle/20-min-intro), so a time offered is a time he has. Null when Cal.com can't be asked.
 */
export async function twoFreeTimes(zone: string, swedish: boolean): Promise<[string, string] | null> {
  const key = (process.env.CALCOM_API_KEY || process.env.CAL_API_KEY || process.env.CALCOM_KEY || process.env.CAL_COM_API_KEY || process.env.CALCOM_TOKEN)?.trim();
  if (!key) return null;
  const start = new Date(Date.now() + 20 * 3600_000).toISOString(), end = new Date(Date.now() + 7 * 86400_000).toISOString();
  const res = await fetch(`https://api.cal.com/v2/slots?username=your-handle&eventTypeSlug=20-min-intro&start=${start}&end=${end}&timeZone=${encodeURIComponent(zone)}`,
    { headers: { Authorization: `Bearer ${key}`, "cal-api-version": "2024-09-04" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  const data = ((await res.json()) as { data?: Record<string, { start: string }[]> }).data ?? {};
  const hourOf = (s: string) => Number(new Date(s).toLocaleString("en-GB", { timeZone: zone, hour: "2-digit", hour12: false }));
  // on the hour and inside THEIR working day (his Swedish hours are 4-10am in New York: then no times, the link stays)
  const onHour = (s: string) => new Date(s).getUTCMinutes() === 0 && hourOf(s) >= 9 && hourOf(s) <= 17;
  const days = Object.keys(data).sort().filter((d) => { const wd = new Date(`${d}T12:00:00Z`).getUTCDay(); return wd >= 1 && wd <= 5; });
  // a morning on the first day, an afternoon on another (his own example: torsdag kl 10, fredag kl 14)
  const pick = (d: string, am: boolean) => (data[d] ?? []).map((x) => x.start).filter((s) => onHour(s) && (am ? hourOf(s) < 12 : hourOf(s) >= 13)).sort()[0]
    ?? (data[d] ?? []).map((x) => x.start).filter(onHour).sort()[0];
  const out: string[] = [];
  for (const d of days) { const s = pick(d, out.length === 0); if (s) out.push(s); if (out.length === 2) break; }
  if (out.length < 2) return null;
  const say = (s: string) => {
    const dt = new Date(s), h = hourOf(s);
    const wd = dt.toLocaleDateString(swedish ? "sv-SE" : "en-GB", { timeZone: zone, weekday: "long" });
    return swedish ? `${wd} kl ${h}` : `${wd} at ${h > 12 ? h - 12 : h}${h >= 12 ? "pm" : "am"}`;
  };
  return [say(out[0]), say(out[1])];
}
