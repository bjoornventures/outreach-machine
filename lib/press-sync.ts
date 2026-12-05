// The 5-minute tick's part of the button (lib/press.ts): an email to Adam when someone presses, and Cal.com bookings onto the Dream 100 cards, so the
// follow-ups stop by themselves the moment they book. Worker only: the mailbox password and the Cal.com key live on the Mac.

import { db } from "@/lib/db";
import { addNote, updateValuePlan } from "@/lib/people";
import { getStep } from "@/lib/playbook";
import { sendEmail, mailboxCapacities } from "@/lib/email-send";
import { calBookings, hasCalcomKey } from "@/lib/email-calcom";
import { BUTTON_LABEL, CH_OF } from "@/lib/press-flow";
import { CH_LABEL } from "@/lib/cadence";
import { sanitizePlan } from "@/lib/value-plan";
import { getContact } from "@/lib/contacts";
import { ensureAccountForContact } from "@/lib/contact-accounts";

const ADAM = "you@yourbrand.example";
const SITE = (process.env.NEXT_PUBLIC_SITE_URL || "https://hub.yourbrand.example").replace(/\/+$/, "");

export async function sendPressAlerts(): Promise<string[]> {
  const { data, error } = await db.from("contacts").select("id,full_name,market,value_plan").eq("dream100", true).not("value_plan->>pressed", "is", null).is("value_plan->>press_alert_at", null).limit(20);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as { id: string; full_name: string | null; market: string | null; value_plan: unknown }[];
  if (!rows.length) return [];
  const send = await getStep("send");
  const warm = new Set((send.numbers?.mailboxes ?? []).map((m) => m.toLowerCase()));
  const box = (await mailboxCapacities()).find((c) => warm.has(c.mailbox.email.toLowerCase()))?.mailbox;
  if (!box) return [];
  const out: string[] = [];
  for (const r of rows) {
    const v = sanitizePlan(r.value_plan);
    if (!v.pressed) continue;
    const lang = r.market === "en" ? "en" : "sv";
    const on = v.pressed.via ? CH_LABEL[CH_OF[v.pressed.via]] : "a platform we can't tell (an old link)";
    const res = await sendEmail(box, {
      to: ADAM, signature: false,
      subject: `${r.full_name ?? "Someone"} pressed the button`,
      body: `${r.full_name ?? "Someone"} pressed "${BUTTON_LABEL[lang][v.pressed.button]}", opened from ${on}.\n\nRecord the Loom: ${SITE}/looms`,
    });
    if (!res.ok) continue;
    await updateValuePlan(r.id, { press_alert_at: new Date().toISOString() });
    out.push(String(r.full_name));
  }
  return out;
}

/** Booked on Cal.com: by the page they booked from, else their email, else their exact name. Only people past the yes. */
export async function syncDream100Bookings(): Promise<string[]> {
  if (!hasCalcomKey()) return [];
  const { data, error } = await db.from("contacts").select("id,full_name,email,emails,value_plan").eq("dream100", true).in("value_plan->>status", ["yes", "loom_owed", "page_live"]);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as { id: string; full_name: string | null; email: string | null; emails: string[] | null; value_plan: unknown }[];
  if (!rows.length) return [];
  const bySlug = new Map<string, string>(), byMail = new Map<string, string>(), byName = new Map<string, string>();
  for (const r of rows) {
    const v = sanitizePlan(r.value_plan);
    if (v.page_slug) bySlug.set(v.page_slug, r.id);
    for (const m of [r.email, ...(r.emails ?? [])]) if (m) byMail.set(m.trim().toLowerCase(), r.id);
    if (r.full_name) byName.set(r.full_name.trim().toLowerCase(), r.id);
  }
  // A booking counts once (25 Nov 2026). The list holds three weeks of past bookings, so a card that left "booked" (the call was missed or
  // called off outside Cal.com) was booked again by the same old booking at the next run: Brandco missed Mon 23 Nov, asked for next week,
  // Adam cleared the call, and 28 seconds later the card said "booked" for 23 Nov again, with a prep order and two reels made for nothing.
  // The account remembers which booking it was made from; only another booking books them again.
  const { data: accs } = await db.from("accounts").select("contact_id,calcom_booking_uid").in("contact_id", rows.map((r) => r.id));
  const counted = new Map<string, string>();
  for (const a of (accs ?? []) as { contact_id: string | null; calcom_booking_uid: string | null }[]) if (a.contact_id && a.calcom_booking_uid) counted.set(a.contact_id, a.calcom_booking_uid);
  const out: string[] = [];
  const done = new Set<string>();
  for (const b of await calBookings()) {
    if (b.status === "cancelled" || b.status === "rejected") continue;
    const slug = typeof b.metadata?.slug === "string" ? b.metadata.slug : null;
    const id = (slug && bySlug.get(slug))
      ?? (b.attendees ?? []).map((a) => byMail.get((a.email ?? "").trim().toLowerCase()) ?? byName.get((a.name ?? "").trim().toLowerCase())).find(Boolean);
    if (!id || done.has(id)) continue;
    if (counted.get(id) === b.uid) continue;
    done.add(id);
    const row = rows.find((r) => r.id === id)!;
    await updateValuePlan(id, { status: "booked", booked_at: new Date().toISOString() });
    await addNote(id, `Booked a call on Cal.com: ${b.start}`);
    // A booking earns the account, with the call time on it: Today, the CRM and their card all read it from there, and the discovery prep
    // is written on the worker before he dials (11 Nov 2026: Tage Vik booked and the dashboard showed nothing).
    const accountId = await promoteBooking(id, b.start, row.full_name).catch((e) => { console.error(`[press-sync] account for ${row.full_name} failed:`, e); return null; });
    if (accountId) await db.from("accounts").update({ calcom_booking_uid: b.uid }).eq("id", accountId);
    // the two extra reels are for the call now, made at the booking (9 Nov 2026)
    const { afterBooked } = await import("@/lib/value-actions");
    await afterBooked(id);
    out.push(String(row.full_name));
  }
  return out;
}

/** The prospect account for a Dream 100 booking, then the call prep queued on the worker (lib/worker/person-jobs.ts "Prep the call for"). */
export async function promoteBooking(contactId: string, callAt: string | null, name: string | null): Promise<string | null> {
  const contact = await getContact(contactId);
  if (!contact) return null;
  const { accountId } = await ensureAccountForContact({ ...contact, status: "booked" }, { callAt });
  if (!accountId) return null;
  const { data: open } = await db.from("work_orders").select("id").eq("account_id", accountId).ilike("title", "Prep the call for %").eq("status", "running").limit(1);
  if (!open?.length) {
    const { error } = await db.from("work_orders").insert({
      contact_id: contactId, account_id: accountId, title: `Prep the call for ${name ?? "this person"}`,
      steps: [{ label: "Question bank, call plan and discovery sheet", done: false }], status: "running", needs: "worker",
    });
    if (error) throw new Error(error.message);
  }
  return accountId;
}
