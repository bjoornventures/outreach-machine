import { route, ok } from "@/lib/api";
import { dueTouches } from "@/lib/touches";
import { queueGroup, type QueueGroup } from "@/lib/sequence-plan";
import { renderTemplate } from "@/lib/copy/index";
import { db } from "@/lib/db";
import type { DueTouch } from "@/lib/types";

export const runtime = "nodejs";

// GET /api/outreach/queue[?group=linkedin]
//
// The Do-now queue: every MANUAL touch that is due. Grouped by CHANNEL rather than by cadence
// stage, because that is how the work actually gets done — open LinkedIn once, clear every
// LinkedIn touch, close it. Grouping by stage means bouncing between four apps all morning.
//
// includeBlocked is deliberately on. A touch waiting on its dependency (a DM before the
// connect came back accepted) renders greyed with its reason, so "waiting" reads as waiting
// rather than as a step that silently vanished from the sequence.
export const GET = route(async (req) => {
  const group = new URL(req.url).searchParams.get("group") as QueueGroup | null;
  const touches = await dueTouches({ auto: false, limit: 300, includeBlocked: true });
  const filtered = group ? touches.filter((t) => queueGroup(t.channel) === group) : touches;

  const grouped: Record<string, DueTouch[]> = {};
  for (const t of filtered) (grouped[queueGroup(t.channel)] ??= []).push(t);

  // Copy is resolved here and handed down, so pressing "Copy message" is instant and the
  // card stays a pure presentation component with no database reach.
  // The FULL context, not a subset.
  //
  // This used to pass only name/company/language/website. `li_dm_high_value` needs `asset_url` —
  // the audit or concept page built for that prospect — and falls back to a no-link variant
  // without it, silently. So the one message whose entire point is "I made you this" went to the
  // clipboard with the link missing, and nothing said so.
  const ids = [...new Set(filtered.map((t) => t.contact_id))];
  const extra = new Map<string, { first_name: string | null; loom_url: string | null; generated: Record<string, unknown> | null; prep: Record<string, unknown> | null }>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from("contacts")
      .select("id, first_name, loom_url, generated, prep").in("id", ids.slice(i, i + 100));
    for (const c of data ?? []) {
      extra.set((c as { id: string }).id, c as never);
    }
  }

  const copy: Record<string, { subject: string | null; body: string }> = {};
  for (const t of filtered) {
    if (!t.template_key) continue;
    const c = extra.get(t.contact_id);
    const gen = (c?.generated ?? {}) as Record<string, unknown>;
    const prep = (c?.prep ?? {}) as Record<string, unknown>;
    const r = renderTemplate(t.template_key, {
      full_name: t.full_name,
      first_name: c?.first_name ?? null,
      company: t.company,
      language: (t.language ?? "en") as "sv" | "en",
      website: t.website,
      loom_url: c?.loom_url ?? null,
      value_snippet: typeof gen.value_snippet === "string" ? gen.value_snippet : null,
      asset_url: typeof prep.asset_url === "string" ? prep.asset_url : null,
    });
    if (r.body.trim()) copy[t.id] = { subject: r.subject, body: r.body };
  }

  return ok({
    ok: true,
    touches: filtered,
    grouped,
    copy,
    counts: Object.fromEntries(
      Object.entries(grouped).map(([k, v]) => [k, v.filter((t) => !t.blocked_reason).length])
    ),
  });
});
