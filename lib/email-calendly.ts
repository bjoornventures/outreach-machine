// Pull booked calls from Calendly and mark the matching prospect booked (stops the nurture chase).
// Needs a Calendly Personal Access Token in CALENDLY_TOKEN (calendly.com → Integrations → API).

import { supabaseAdmin } from "./supabase";
import { markBookedFromCalendly } from "./email-prospects";
import type { EmailProspect } from "./email-types";

const db = supabaseAdmin;

async function cal<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`Calendly ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

interface CalEvent { uri: string; start_time: string; status: string }
interface CalInvitee { email: string }

export interface CalendlySyncResult { events: number; booked: number; alreadyBooked: number; unmatched: number; error?: string }

/**
 * Look at recent + upcoming Calendly events, pull each event's invitee emails, and mark any prospect
 * with that email as booked. Idempotent via booked_event_uri.
 */
export async function syncBookedCalls(): Promise<CalendlySyncResult> {
  const token = process.env.CALENDLY_TOKEN;
  if (!token) return { events: 0, booked: 0, alreadyBooked: 0, unmatched: 0, error: "no CALENDLY_TOKEN set" };

  try {
    const me = await cal<{ resource: { uri: string } }>("https://api.calendly.com/users/me", token);
    const user = me.resource.uri;
    const now = new Date();
    const min = new Date(now.getTime() - 30 * 86400000).toISOString();
    const max = new Date(now.getTime() + 90 * 86400000).toISOString();
    const evResp = await cal<{ collection: CalEvent[] }>(
      `https://api.calendly.com/scheduled_events?user=${encodeURIComponent(user)}&min_start_time=${min}&max_start_time=${max}&count=100&status=active`,
      token
    );

    let booked = 0, alreadyBooked = 0, unmatched = 0;
    for (const ev of evResp.collection) {
      const uuid = ev.uri.split("/").pop();
      const inv = await cal<{ collection: CalInvitee[] }>(
        `https://api.calendly.com/scheduled_events/${uuid}/invitees?count=100`, token
      );
      for (const invitee of inv.collection) {
        const email = (invitee.email || "").trim().toLowerCase();
        if (!email) continue;
        const { data } = await db.from("email_prospects").select("id,status,booked_event_uri").eq("email", email).maybeSingle();
        const p = data as Pick<EmailProspect, "id" | "status" | "booked_event_uri"> | null;
        if (!p) { unmatched++; continue; }
        if (p.status === "booked" && p.booked_event_uri) { alreadyBooked++; continue; }
        await markBookedFromCalendly(p.id, ev.uri, ev.start_time);
        booked++;
      }
    }
    return { events: evResp.collection.length, booked, alreadyBooked, unmatched };
  } catch (e) {
    return { events: 0, booked: 0, alreadyBooked: 0, unmatched: 0, error: e instanceof Error ? e.message : String(e) };
  }
}
