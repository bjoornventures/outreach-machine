import { notFound, redirect } from "next/navigation";
import { isAuthed } from "@/lib/auth";
import { getPerson } from "@/lib/people";
import { db } from "@/lib/db";
import { isCurrentNotes, isHeadLine, isSpecificLine, notesText, scenarioOf } from "@/lib/loom-notes";
import CopyNotes from "@/components/people/CopyNotes";
import "./loom.css";

// The Loom card (4 Nov 2026). Adam: "I can have speaker notes as well, so I don't even need to have my phone in there." One person: the notes to copy into Loom's
// speaker notes, the tabs to open. The words are lib/loom-notes.ts: his fixed structure, and the → lines that are about this person, marked so he can check them first.
export const dynamic = "force-dynamic";
export const metadata = { title: "Loom card · Bjoorn Hub", robots: { index: false } };

// in the order the Loom walks: traffic, then trust, then the website for sales
const TAB_ORDER = ["instagram", "x", "linkedin", "facebook", "tiktok", "youtube"];
const PLATFORM: Record<string, string> = { instagram: "Instagram", x: "X", linkedin: "LinkedIn", facebook: "Facebook", tiktok: "TikTok", youtube: "YouTube" };
const short = (n: number | null) => (n == null ? "" : n >= 10_000 ? ` · ${Math.round(n / 1000)}k` : n >= 1000 ? ` · ${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : ` · ${n}`);

export default async function LoomCard({ params }: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) redirect("/login");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const p = await getPerson(id);
  if (!p) notFound();
  const v = p.value_plan;
  // Only notes in his script as it is today are shown (14 Nov 2026: Brandco's page showed the 30 Oct script for the 13 minutes the rewrite at his yes took,
  // as if it were ready, and Adam read it as "you changed the entire loom script"). While the Mac writes them, or while the card still holds an older
  // script, the page says so and loads itself again every 15 seconds.
  const { data: open } = await db.from("work_orders").select("id").eq("contact_id", id).ilike("title", "Rewrite words for %").eq("status", "running").limit(1);
  // once his Loom is recorded the notes are the record of what he said, whatever script that was: shown as they are
  const current = v.loom_id ? !!v.loom_outline?.length : isCurrentNotes(v.loom_outline) && !open?.length;
  const lines = current ? v.loom_outline ?? [] : [];
  const yes = !v.loom_id && ["yes", "loom_owed"].includes(String(v.status));
  const site = p.website ? { label: "Website", href: /^https?:/.test(p.website) ? p.website : `https://${p.website}` } : null;
  const accounts = [...(v.loom_accounts ?? [])]
    .filter((a) => TAB_ORDER.includes(a.platform))
    .sort((a, b) => TAB_ORDER.indexOf(a.platform) - TAB_ORDER.indexOf(b.platform) || (b.followers ?? -1) - (a.followers ?? -1))
    .map((a) => ({ label: `${PLATFORM[a.platform]} ${a.label}${short(a.followers)}`, href: a.url }));
  const tabs = [
    ...(accounts.length ? accounts : [
      p.instagram_handle ? { label: "Instagram", href: `https://www.instagram.com/${p.instagram_handle}/` } : null,
      p.youtube_url ? { label: "YouTube", href: p.youtube_url } : null,
    ]),
    site,
  ].filter((t): t is { label: string; href: string } => !!t);
  return (
    <main className="lc">
      <div className="lc-wrap">
        <h1>{p.full_name}</h1>
        <p className="lc-sub">{[p.company, v.channels?.sells].filter(Boolean).join(" · ")}</p>
        {lines.length ? (
          <>
            <CopyNotes className="lc-copy" text={notesText(lines)} />
            <p className="lc-how">{scenarioOf(lines) === "beginner" ? "Beginner: the simple why and the story lines. " : scenarioOf(lines) === "posting" ? "Already posting. " : ""}Paste it into Speaker notes in the Loom desktop app, open the tabs, record. About 4 minutes, room before Loom stops at 5.</p>
            <div className="lc-tabs">{tabs.map((t) => <a key={t.href} href={t.href} target="_blank" rel="noreferrer">{t.label}</a>)}</div>
            <div className="lc-notes">
              {lines.map((l, i) => (l ? <p key={i} className={isHeadLine(l) ? "h" : isSpecificLine(l) ? "s" : "f"}>{l}</p> : <div key={i} className="gap" />))}
            </div>
            <p className="lc-foot">The blue lines are about them. Check those against the screen, the rest is the same every time.</p>
          </>
        ) : yes || open?.length ? (
          <>
            <meta httpEquiv="refresh" content="15" />
            <p className="lc-empty">Your notes are being written, in your own script. It takes a few minutes. This page loads them by itself, leave it open.</p>
          </>
        ) : <p className="lc-empty">The notes are written the moment they say yes.</p>}
      </div>
    </main>
  );
}
