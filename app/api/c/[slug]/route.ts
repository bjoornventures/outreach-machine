import { NextResponse } from "next/server";
import { isVia } from "@/lib/press-flow";
import { contactIdForSlug, recordPress, recordSeen } from "@/lib/press";
import { visitorGate } from "@/lib/visitor-gate";

export const runtime = "nodejs";

/**
 * POST /api/c/<slug> { event: "seen" | "press", via, button }. PUBLIC, like the page it belongs to: the slug is the key, and all it can do is say that this
 * person opened their own page or pressed its button. A press counts once.
 */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const b = (await req.json().catch(() => null)) as { event?: string; via?: unknown; button?: string; human?: unknown } | null;
  if (b?.event !== "seen" && b?.event !== "press") return NextResponse.json({ error: "bad event" }, { status: 400 });
  try {
    const id = await contactIdForSlug(slug);
    if (!id) return NextResponse.json({ error: "not found" }, { status: 404 });
    const via = isVia(b.via) ? b.via : null;
    // Adam, anyone in Bali, link previews and crawlers never count (lib/visitor-gate); his own test presses are not a yes
    const who = await visitorGate(req);
    if (!who.ok) return NextResponse.json({ ok: true, recorded: false, why: who.why });
    if (b.event === "seen") { await recordSeen(id, via); return NextResponse.json({ ok: true }); }
    const { first } = await recordPress(id, via, b.button === "how" ? "how" : "breakdown", typeof b.human === "boolean" ? b.human : null);
    return NextResponse.json({ ok: true, first });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500 });
  }
}
