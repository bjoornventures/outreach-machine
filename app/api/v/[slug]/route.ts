import { NextResponse } from "next/server";
import { isVia } from "@/lib/press-flow";
import { visitorGate } from "@/lib/visitor-gate";
import { VALUE_EVENTS, recordValueEvent, type ValueEvent } from "@/lib/press";

export const runtime = "nodejs";

/**
 * POST /api/v/<slug> { event: "open" | "play" | "watched" | "cal", via, pct }. PUBLIC, like the value page it belongs to: the slug is the key, and all it can
 * do is say how far this person got on their own page (lib/press.ts recordValueEvent). Adam's own visits (the hub's login cookie) are never counted.
 */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const b = (await req.json().catch(() => null)) as { event?: string; via?: unknown; pct?: unknown } | null;
  if (!b || !VALUE_EVENTS.includes(b.event as ValueEvent)) return NextResponse.json({ error: "bad event" }, { status: 400 });
  try {
    // Adam, anyone in Bali, link previews and crawlers never count (lib/visitor-gate)
    const who = await visitorGate(req);
    if (!who.ok) return NextResponse.json({ ok: true, recorded: false, why: who.why });
    const pct = typeof b.pct === "number" && Number.isFinite(b.pct) ? Math.max(0, Math.min(100, b.pct)) : undefined;
    const r = await recordValueEvent(slug, b.event as ValueEvent, isVia(b.via) ? b.via : null, pct);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
