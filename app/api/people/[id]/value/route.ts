import { route, ok, fail } from "@/lib/api";
import { db } from "@/lib/db";
import { isHosted } from "@/lib/runtime";
import { getPerson, savePointers, updateValuePlan } from "@/lib/people";
import { publishValuePageFor, queueSteps } from "@/lib/value-publish";
import { pageUrl } from "@/lib/value-page";
import { markSentOn, queueValue, afterYes, afterBooked, queueMoreReels } from "@/lib/value-actions";
import { isSentKey, type ValuePlan } from "@/lib/value-plan";

export const runtime = "nodejs";
export const maxDuration = 60;

const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;

/** GET /api/people/:id/value → { plan, pointers, assets, page_url } */
export const GET = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const person = await getPerson(id);
  if (!person) return fail("not found", 404);
  const { data: assets } = await db.from("value_assets").select("id,kind,title,source_url,public_url,meta,status,feedback,created_at").eq("contact_id", id).order("created_at", { ascending: false });
  return ok({ plan: person.value_plan, pointers: person.pointers, assets: assets ?? [], page_url: person.value_plan.page_slug ? pageUrl(person.value_plan.page_slug) : null });
});

/**
 * PATCH /api/people/:id/value
 *   { pointers: { face, buyer, money, note } }          the three-pointer scan
 *   { plan: { kind, source_url, feedback, message } }     plain edits
 *   { action: "approve" | "sent" | "yes" | "loom" | "booked" | "no" | "skipped" | "requeue", loom_id?, feedback? }
 */
export const PATCH = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = (await req.json().catch(() => null)) as { pointers?: unknown; plan?: Partial<ValuePlan>; action?: string; loom_id?: string; feedback?: string; asset_id?: string; channel?: string; on?: boolean; page?: { headline?: string | null; loom?: string | null; video_url?: string | null; profile?: { name?: string | null; bio?: string | null; link?: string | null } | null } } | null;
  if (!b) return fail("expected a JSON body", 400);
  const now = new Date().toISOString();
  let pointers = null, plan = null, page_url: string | null = null;

  if (b.pointers !== undefined) pointers = await savePointers(id, b.pointers);

  if (b.plan && typeof b.plan === "object") {
    const allowed: (keyof ValuePlan)[] = ["kind", "source_url", "feedback", "message", "after_yes", "loom_outline", "hook"];
    const patch: Partial<ValuePlan> = {};
    for (const k of allowed) if (k in b.plan) (patch as Record<string, unknown>)[k] = (b.plan as Record<string, unknown>)[k];
    plan = await updateValuePlan(id, patch);
  }

  if (b.feedback != null && b.asset_id) {
    await db.from("value_assets").update({ feedback: b.feedback, updated_at: now }).eq("id", b.asset_id).eq("contact_id", id);
  }

  // THE PAGE, edited in place from the person (27 Oct 2026): headline, Loom, video. Any of the three
  // saves and republishes at once; the first save creates the page. No separate pages screen.
  if (b.page && typeof b.page === "object") {
    const pg = b.page;
    if (pg.video_url && !/^https?:\/\//i.test(pg.video_url.trim())) return fail("The video needs an https link.", 400);
    const r = await publishValuePageFor(id, {
      ...(pg.headline !== undefined ? { headline: pg.headline } : {}),
      ...(pg.loom !== undefined ? { loomId: pg.loom ?? "" } : {}),
      ...(pg.video_url !== undefined ? { videoUrl: pg.video_url } : {}),
      ...(pg.profile !== undefined ? { profile: pg.profile } : {}),
    });
    plan = r.plan; page_url = r.url;
  }

  switch (b.action) {
    // One channel ticked or unticked on the pipeline. The first tick of an unsent opener IS the send:
    // the card moves to Conversation, the draft message is marked sent, last contact is stamped.
    case "sent_on": {
      if (!b.channel || !isSentKey(b.channel)) return fail("unknown channel", 400);
      const r = await markSentOn(id, b.channel, b.on !== false, now);
      if (!r) return fail("not found", 404);
      plan = r;
      break;
    }
    case "approve": {
      // never backwards (2 Dec 2026, Kent Rowe): the operator's approve lane re-approved a card 1.5 h after he pressed yes, which put
      // him back to "approved" (off Adam's Loom list) and queued the first message again on email. A yes or anything after it stays where it is.
      const cur = await getPerson(id);
      const past = cur?.value_plan.yes_at || ["yes", "loom_owed", "page_live", "booked", "no"].includes(cur?.value_plan.status ?? "");
      if (past && cur) { plan = cur.value_plan; break; }
      plan = await updateValuePlan(id, { status: "approved", approved_at: now, feedback: b.feedback ?? undefined });
      if (b.asset_id) await db.from("value_assets").update({ status: "approved", updated_at: now }).eq("id", b.asset_id);
      break;
    }
    case "sent": {
      const cur = await getPerson(id);
      if (cur?.value_plan.message_id) await db.from("messages").update({ status: "sent", occurred_at: now }).eq("id", cur.value_plan.message_id).eq("status", "draft");
      await db.from("contacts").update({ last_outbound_at: now, updated_at: now }).eq("id", id);
      if (b.asset_id) await db.from("value_assets").update({ status: "sent", updated_at: now }).eq("id", b.asset_id);
      plan = await updateValuePlan(id, { status: "sent", sent_at: now });
      break;
    }
    case "yes":
      await db.from("contacts").update({ last_inbound_at: now, updated_at: now }).eq("id", id);
      plan = await updateValuePlan(id, { status: "loom_owed", yes_at: now });
      await afterYes(id);
      break;
    case "loom": {
      if (!b.loom_id?.trim()) return fail("Paste the Loom link or id.", 400);
      const r = await publishValuePageFor(id, { loomId: b.loom_id });
      plan = r.plan; page_url = r.url;
      break;
    }
    case "page": {
      const r = await publishValuePageFor(id, {});
      plan = r.plan; page_url = r.url;
      break;
    }
    case "more_reels": {
      // Looms: Only 1 of 3 videos, Try again
      const who = await getPerson(id);
      if (!who) return fail("not found", 404);
      await queueMoreReels(id, who.full_name);
      plan = who.value_plan;
      break;
    }
    case "steps": {
      // redo the steps from the Loom: their accounts read again, and whatever is in his notes on them
      const who = await getPerson(id);
      if (!who?.value_plan.loom_id) return fail("There is no Loom on this page yet.", 400);
      await queueSteps(id, who.full_name, { force: true });
      plan = await updateValuePlan(id, { steps_status: "writing", steps_error: null });
      break;
    }
    case "booked":  plan = await updateValuePlan(id, { status: "booked", booked_at: now }); await afterBooked(id); break;
    case "no":      plan = await updateValuePlan(id, { status: "no" }); break;
    case "skipped": plan = await updateValuePlan(id, { status: "skipped" }); break;
    case "requeue": plan = await updateValuePlan(id, { status: "queued", error: null }); break;
    case undefined: break;
    default: return fail(`unknown action ${b.action}`, 400);
  }

  const person = await getPerson(id);
  return ok({ plan: plan ?? person?.value_plan, pointers: pointers ?? person?.pointers, page_url: page_url ?? (person?.value_plan.page_slug ? pageUrl(person.value_plan.page_slug) : null) });
});

/** POST /api/people/:id/value — queue "Prepare value" for the Mac worker. On the Mac it starts right away. */
export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const person = await getPerson(id);
  if (!person) return fail("not found", 404);
  const b = (await req.json().catch(() => ({}))) as { force?: boolean };
  const q = await queueValue(id, { force: b.force });
  if (q.already) return ok(q);
  if (!isHosted()) {
    // The Mac: start now, do not wait for the 5-minute tick. Fire and forget; the plan carries the state.
    import("@/lib/worker/person-jobs").then((m) => m.drainPersonWorkOrders(1)).catch(() => {});
  }
  return ok({ ...q, started: !isHosted() });
});
