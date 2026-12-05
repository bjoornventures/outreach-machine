// What the public video page reports: they opened it, and on which platform; they pressed a button. Hosted-safe: database only.
// A press is a yes. It stops the rounds on every platform, and the Mac gets their breakdown ready so the Loom card is written by the time he records.

import { db } from "@/lib/db";
import { addNote, getPerson, updatePerson, updateValuePlan } from "@/lib/people";
import { afterYes } from "@/lib/value-actions";
import { BUTTON_LABEL, CH_OF, type PressButton, type Via } from "@/lib/press-flow";
import { CH_LABEL } from "@/lib/cadence";
import { langOf } from "@/lib/outreach-templates";
import { closedAfterLoom, pressIsPerson, pressIsYes, sanitizePlan, type ValuePlan } from "@/lib/value-plan";

export const contactIdForSlug = async (slug: string): Promise<string | null> => {
  const { data, error } = await db.from("contacts").select("id").eq("value_plan->>page_slug", slug).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as { id: string } | null)?.id ?? null;
};

/** The first time they opened it from each platform. An old link without a platform counts as "unknown". */
export async function recordSeen(id: string, via: Via | null): Promise<void> {
  const p = await getPerson(id);
  if (!p) return;
  const key = via ?? "unknown";
  if (p.value_plan.page_opens?.[key]) return;
  await updateValuePlan(id, { page_opens: { ...(p.value_plan.page_opens ?? {}), [key]: new Date().toISOString() } });
}

/**
 * What their VALUE page (/v/<slug>) reports, step by step (9 Nov 2026, the Loom split test): "open" on their first touch of the page, "play" when Loom's own player
 * says it started, "watched" with how far they got (25/50/75/100), "cal" when the calendar was on their screen while they used the page. Any of them is also an
 * open: a click on the Loom happens inside Loom's frame, and the page never hears it. Only once the page has been sent: before that it's Adam looking at it.
 */
export type ValueEvent = "open" | "play" | "watched" | "cal";
export const VALUE_EVENTS: ValueEvent[] = ["open", "play", "watched", "cal"];

export async function recordValueEvent(slug: string, event: ValueEvent, via: Via | null, pct?: number): Promise<{ recorded: boolean }> {
  const { data, error } = await db.from("value_pages").select("contact_id").eq("slug", slug).maybeSingle();
  if (error) throw new Error(error.message);
  const id = (data as { contact_id: string | null } | null)?.contact_id;
  if (!id) return { recorded: false };
  const cur = await db.from("contacts").select("value_plan").eq("id", id).maybeSingle();
  if (cur.error) throw new Error(cur.error.message);
  const v = sanitizePlan((cur.data as { value_plan?: unknown } | null)?.value_plan);
  if (!v.page_sent_at) return { recorded: false };
  const at = new Date().toISOString();
  const key = via ?? "unknown";
  const patch: Partial<ValuePlan> = {};
  if (!v.value_opens?.[key] && !(key === "unknown" && Object.keys(v.value_opens ?? {}).length)) patch.value_opens = { ...(v.value_opens ?? {}), [key]: at };
  if ((event === "play" || event === "watched") && !v.loom_played_at) patch.loom_played_at = at;
  if (event === "watched") {
    const step = [25, 50, 75, 100].filter((s) => (pct ?? 0) >= s).pop() ?? 0;
    if (step > (v.loom_watched ?? 0)) patch.loom_watched = step;
  }
  if (event === "cal" && !v.cal_seen_at) patch.cal_seen_at = at;
  if (!Object.keys(patch).length) return { recorded: false };
  await updateValuePlan(id, patch);
  return { recorded: true };
}

export async function recordPress(id: string, via: Via | null, button: PressButton, human: boolean | null = null): Promise<{ first: boolean }> {
  const p = await getPerson(id);
  if (!p) return { first: false };
  const v = p.value_plan;
  if (v.pressed) return { first: false };
  const at = new Date().toISOString();
  // a platform's link robot pressed it, not them (pressIsPerson): written on the card once, nothing starts, and a real press later still counts
  if (!pressIsPerson(human, v.page_opens)) {
    const line = "A press on their video page came from a script, with nobody touching the page: a platform's link robot, not them. Not counted as a yes.";
    const seen = await db.from("messages").select("id").eq("contact_id", id).eq("body", line).limit(1);
    if (!seen.data?.length) await addNote(id, line, at);
    return { first: false };
  }
  // "Yes, send me the breakdown" is a yes, whatever the card said before (7 Nov 2026: someone off the board who presses it asked for it): only a yes
  // already under way stays where it is. The other button is a yes for someone still in the rounds; off the board, it is kept and shown, nothing starts.
  // Never for someone who said no after the breakdown (17 Nov 2026, Robin Sandberg): the press is written on the card and nothing starts.
  const closed = closedAfterLoom(v);
  const live = pressIsYes(v, button) && !p.tags.includes("not-a-fit");   // Adam removed him himself: the press is kept, nothing starts (1 Dec 2026)
  await updateValuePlan(id, { pressed: { at, via, button }, ...(live ? { status: "loom_owed" as const, yes_at: at } : {}) });
  await db.from("contacts").update({ last_inbound_at: at, updated_at: at }).eq("id", id);
  // taken off the board and they asked for it after all: back on it, like a reply (markReplied)
  if (live && p.tags.includes("rejected")) await updatePerson(id, { tags: p.tags.filter((t) => t !== "rejected") });
  const lang = langOf({ market: p.market, language: p.language, lang_locked: v.lang_locked });
  await addNote(id, `Pressed "${BUTTON_LABEL[lang][button]}" on their video page${via ? `, opened from ${CH_LABEL[CH_OF[via]]}` : ""}.${closed ? " They said no after the breakdown, so nothing was started: they stay off the list." : ""}`, at);
  if (live && !p.tags.includes("test")) await afterYes(id);
  return { first: true };
}
