import { NextResponse } from "next/server";
import { normalizeContactPatch, channelsFromLinks } from "@/lib/contact-fields";
import { ensureContactForAccount } from "@/lib/account-contact";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { listAccounts, slugify, uniqueSlug } from "@/lib/accounts";
import { ensureProspectFolders, writeIndexNote } from "@/lib/prospect-vault";
import { reconcileBookedProspects } from "@/lib/import-outreach";
import { enrichLead } from "@/lib/enrich";
import { fetchSite } from "@/lib/email-callprep";
import { fetchLinks, type ResearchLink } from "@/lib/research-links";
import { languageFromLocation } from "@/lib/copy";
import { isTrackedProspect, type Account } from "@/lib/tracking-types";

export const runtime = "nodejs";
// Enrichment hits Apify and the prospect's website — well past the default budget.
export const maxDuration = 300;

/** GET /api/prospects — everyone in the sales half of the pipeline, best-scoring first. */
export async function GET() {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  // Self-healing: any lead marked "call booked" that has no account yet gets one now. The Booked
  // button already does this on click, so this only catches history and failed inserts — but it
  // means "I booked them, where are they?" can never happen. Two narrow selects, usually a no-op.
  let healed: string[] = [];
  try {
    healed = (await reconcileBookedProspects()).created;
    if (healed.length) console.log(`[prospects] added from booked leads: ${healed.join(", ")}`);
  } catch (e) {
    // Never let the sweep take down the list — the existing prospects still render.
    console.error("[prospects] reconcile failed:", e);
  }

  // Booked-a-call and beyond, plus anyone added by hand. Filtered here rather than only in the UI
  // so the payload itself stays small — an unfiltered board was shipping 500 rows of cold leads.
  const accounts = (await listAccounts("prospect")).filter(isTrackedProspect);

  // One query each for the counts the list shows, rather than N+1 per card.
  const ids = accounts.map((a) => a.id);
  const [{ data: meetingRows }, { data: todoRows }] = await Promise.all([
    db.from("meetings").select("account_id, meeting_date").in("account_id", ids),
    db.from("todos").select("account_id").eq("done", false).in("account_id", ids),
  ]);

  const meetings = new Map<string, { count: number; last: string | null }>();
  for (const m of (meetingRows ?? []) as { account_id: string; meeting_date: string | null }[]) {
    const cur = meetings.get(m.account_id) ?? { count: 0, last: null };
    cur.count++;
    if (m.meeting_date && (!cur.last || m.meeting_date > cur.last)) cur.last = m.meeting_date;
    meetings.set(m.account_id, cur);
  }
  const todos = new Map<string, number>();
  for (const t of (todoRows ?? []) as { account_id: string }[]) {
    todos.set(t.account_id, (todos.get(t.account_id) ?? 0) + 1);
  }

  return NextResponse.json(
    accounts.map((a) => ({
      // has_profile / has_call_prep already arrive as booleans — listAccounts never selects the
      // bundles themselves. (The egress cap has been blown twice by shipping fat rows to lists.)
      ...a,
      meeting_count: meetings.get(a.id)?.count ?? 0,
      last_meeting: meetings.get(a.id)?.last ?? null,
      open_todos: todos.get(a.id) ?? 0,
    }))
  );
}

/**
 * POST /api/prospects — add a prospect by hand.
 *
 * The LinkedIn funnel creates its own prospects when a call gets booked. This is for everyone else:
 * referrals, inbound, people met at events, and anyone Adam decided to pursue directly. Without it
 * they'd have to be faked as leads first.
 *
 * With `enrich: true` and a LinkedIn URL or website, it pulls the same profile data the qualifier
 * would have — so a manually-added prospect gets call prep and a concept of the same quality as one
 * that came up through outreach.
 */
export async function POST(req: Request) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  Object.assign(body, normalizeContactPatch(body as Record<string, unknown>));

  const name = String(body.name ?? "").trim();
  if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });

  const linkedin_url = String(body.linkedin_url ?? "").trim() || null;
  const website = String(body.website ?? "").trim() || null;

  let profile_snapshot: Record<string, unknown> | null = null;
  let language = body.language === "sv" ? "sv" : body.language === "en" ? "en" : null;
  let enrichError: string | null = null;

  if (body.enrich && (linkedin_url || website)) {
    try {
      if (linkedin_url) {
        const enriched = await enrichLead(linkedin_url, (body.company as string) || null);
        profile_snapshot = enriched as unknown as Record<string, unknown>;
        // LOCATION decides, and only location: Sweden → Swedish, anywhere else → English. Same rule
        // as the outreach messages. Post language governs the banner only and must not leak in here.
        language = language ?? languageFromLocation(enriched) ?? null;
      }
      // The site is read whether or not there's a LinkedIn — this used to be an `else if`, so a
      // prospect with both got the scrape and their homepage was simply never read at add time.
      // Existing scrape keys win; the site only fills what LinkedIn didn't have.
      if (website) {
        const { text, accent } = await fetchSite(website);
        profile_snapshot = {
          ...(profile_snapshot ?? {}),
          companyDescription: (profile_snapshot?.companyDescription as string) || text,
          accent_color: (profile_snapshot?.accent_color as string) || accent,
          enriched_at: new Date().toISOString(),
        };
      }
    } catch (e) {
      // Enrichment is a bonus, never a gate — the prospect still gets created and Adam can retry.
      enrichError = e instanceof Error ? e.message : "enrichment failed";
    }
  }

  // Everything else Adam already has on them — a second site, a podcast episode, a press piece.
  // Fetched now so the call prep can be generated the moment the prospect exists.
  let research_links: ResearchLink[] = [];
  if (Array.isArray(body.links) && body.links.length) {
    try {
      research_links = await fetchLinks(body.links as { url: string; label?: string | null }[]);
    } catch (e) {
      console.error("[prospects] research links failed:", e);
    }
  }

  // A profile link pasted under "other links" fills its own field when that field is empty.
  const fromLinks = channelsFromLinks(
    (Array.isArray(body.links) ? (body.links as { url: string }[]) : []),
    body as unknown as Parameters<typeof channelsFromLinks>[1],
  );
  Object.assign(body, fromLinks);

  const slug = await uniqueSlug(slugify(name));
  const { data, error } = await db
    .from("accounts")
    .insert({
      kind: "prospect",
      name,
      slug,
      company: body.company || null,
      email: body.email || null,
      linkedin_url,
      website,
      instagram_handle: body.instagram_handle || null,
      whatsapp: body.whatsapp || null,
      phone: body.phone || null,
      facebook_url: body.facebook_url || null,
      youtube_handle: body.youtube_handle || null,
      tiktok_handle: body.tiktok_handle || null,
      telegram_channel: body.telegram_channel || null,
      notes: body.notes || null,
      source: "manual",
      status: body.status || "new",
      language,
      profile_snapshot,
      research_links,
      last_touch_at: new Date().toISOString(),
    })
    .select("*")
    .single();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  // The conversation log lives on a contacts row; give every new person one. Best effort.
  try { await ensureContactForAccount(data as Parameters<typeof ensureContactForAccount>[0]); } catch (e) { console.error("[prospects] contact:", (e as Error).message); }
  const account = data as Account;

  // The Obsidian folder exists from the first second — see lib/prospect-vault.ts.
  try {
    const folder = ensureProspectFolders(account);
    await db.from("accounts").update({ vault_folder: folder }).eq("id", account.id);
    writeIndexNote({ ...account, vault_folder: folder });
    account.vault_folder = folder;
  } catch (e) {
    console.error(`[prospects] vault folder for ${name} failed:`, e);
  }

  return NextResponse.json({ ...account, enrichError });
}
