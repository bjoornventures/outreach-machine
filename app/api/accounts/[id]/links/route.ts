// Research links on one prospect: list, add (fetched on the way in), refetch, remove.
//
// Add-prospect takes links at creation time; this is how they get added afterwards — which is the
// normal case, because the website and the podcast episode usually turn up after the call is booked.

import { NextResponse } from "next/server";
import { isAuthed } from "@/lib/auth";
import { fetchLink, getLinks, normalizeUrl, saveLinks, type ResearchLink } from "@/lib/research-links";

export const runtime = "nodejs";
// A slow site plus a refetch of everything already stored can outlast the default budget.
export const maxDuration = 120;

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  return NextResponse.json(await getLinks(id));
}

/** POST { url, label? } adds one. POST { refetch: true } re-reads everything already stored. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { url?: string; label?: string; refetch?: boolean };

  const existing = await getLinks(id);

  if (body.refetch) {
    const refreshed: ResearchLink[] = [];
    for (const l of existing) refreshed.push(await fetchLink(l.url, l.label));
    await saveLinks(id, refreshed);
    return NextResponse.json(refreshed);
  }

  const url = normalizeUrl(String(body.url ?? ""));
  if (!url) return NextResponse.json({ error: "That doesn’t look like a URL." }, { status: 400 });

  const link = await fetchLink(url, body.label ?? null);
  // Re-adding a link Adam already has is a refetch, not a duplicate — duplicates would be sent to
  // the model twice and weight that page's language in the prep for no reason.
  const next = [...existing.filter((l) => l.url !== url), link];
  await saveLinks(id, next);
  return NextResponse.json(next);
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const url = new URL(req.url).searchParams.get("url");
  if (!url) return NextResponse.json({ error: "url is required" }, { status: 400 });
  const next = (await getLinks(id)).filter((l) => l.url !== url);
  await saveLinks(id, next);
  return NextResponse.json(next);
}
