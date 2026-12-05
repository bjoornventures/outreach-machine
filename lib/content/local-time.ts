// A <input type="datetime-local"> value has NO timezone (e.g. "2026-06-20T20:00").
// Sending it raw makes the SERVER parse it in the Node process's timezone, not the
// user's — that's why scheduling 20:00 in Bali landed at +6h (the server runs on
// Europe/Stockholm). Convert to an absolute UTC instant HERE: the browser is in the
// user's actual zone, so new Date(local) is the correct instant. Returns null for an
// empty/invalid value (→ queue / publish-now).
//
// Shared by the Scheduler AND the YouTube tab — every schedule path must go through
// this before hitting the server.
export function localToISO(local?: string | null): string | null {
  if (!local) return null;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
