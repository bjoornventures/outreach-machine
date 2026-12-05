// The CRM's sections and warmth (29 Oct 2026). Pure, so the CRM page and the person page agree.
//
// Adam: "people I've met in person. Then it would be Emil, Clientone, Mantum and then just ordinary
// outreach people I've had calls with … so I know how warm they are and basically how long ago we
// last had our last interaction." A person sits in one section: the one set by hand (crm_group),
// else the one their history points to.

export type CrmGroup = "looms" | "later" | "in_person" | "warm" | "outreach";

export const CRM_GROUPS: { key: CrmGroup; label: string; hint: string }[] = [
  { key: "looms", label: "Looms", hint: "Said yes: the Loom, the page, then follow-ups until they book or say no" },
  { key: "later", label: "Later", hint: "Interested, not now: give them value until the date they gave, then get back in touch" },
  { key: "in_person", label: "Met in person", hint: "People you know off-screen" },
  { key: "warm", label: "Warm leads", hint: "Booked a call, proposals and conversations you started yourself" },
  { key: "outreach", label: "Outreach calls", hint: "Booked through the outreach machine" },
];

/** Dream 100 statuses that mean they answered: from here on they live in the CRM. */
export const REPLIED = ["yes", "loom_owed", "page_live", "booked"];
/** Adam, 5 Nov 2026: "have them in the CRM as well in a separate Loom tab where they are in there first, of course, and if they book a call, then they get into that warm leads."
 *  Before the yes a Dream 100 name stays on the Pipeline, it isn't someone he knows. */
export const IN_CRM = REPLIED;

export function groupOf(p: { crm_group?: string | null; met_where?: string | null; dream100?: boolean; account_source?: string | null; status?: string | null; later?: string | null }): CrmGroup {
  // Looms set by hand ends at the booking: a booked call is a warm lead, wherever he once put them
  const handSet = (p.crm_group === "looms" || p.crm_group === "later") && p.status === "booked" ? null : p.crm_group;
  if (handSet && CRM_GROUPS.some((g) => g.key === handSet)) return handSet as CrmGroup;
  // they said "later, not now" (11 Nov 2026): Later until they book or say no, whoever they are
  if (p.later && p.status !== "booked" && p.status !== "no") return "later";
  if (p.met_where) return "in_person";
  if (p.dream100) return p.status === "booked" ? "warm" : "looms";
  if (p.account_source === "outreach") return "outreach";
  return "warm";
}

/** The section a person would land in by themselves: picking it by hand saves nothing (the pick would stick even after their history moves on). */
export const autoGroupOf = (p: Parameters<typeof groupOf>[0]): CrmGroup => groupOf({ ...p, crm_group: null });

export type Warmth = "hot" | "warm" | "cooling" | "cold";
export const WARMTH_LABEL: Record<Warmth, string> = { hot: "Hot", warm: "Warm", cooling: "Cooling", cold: "Cold" };

/** By the days since the last interaction (a message either way, a meeting, a logged touch). */
export function warmthOf(lastAt: string | null, now: number): { warmth: Warmth; days: number | null } {
  if (!lastAt) return { warmth: "cold", days: null };
  const days = Math.max(0, Math.floor((now - new Date(lastAt).getTime()) / 864e5));
  return { warmth: days <= 7 ? "hot" : days <= 30 ? "warm" : days <= 90 ? "cooling" : "cold", days };
}

/** The Later row's next step: when to get back in touch, and the gift still to send (11 Nov 2026). */
export function laterStep(l: { until: string; gifts?: { what: string; sent_at?: string | null }[] }, now: number): string {
  const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
  const when = l.until <= today ? "Get back in touch today" : `Back in touch ${new Date(`${l.until}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
  const gift = (l.gifts ?? []).find((g) => !g.sent_at);
  return gift ? `${when} · gift to send: ${gift.what}` : when;
}
