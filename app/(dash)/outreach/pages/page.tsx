"use client";

/**
 * Every value page, and the one place to finish one.
 *
 * WHY THIS PAGE EXISTS. The builder lived only on a WhatsApp card, so a page could exist with no
 * door to it: Hugo Finch had a finished page and no phone number, and nothing in the dashboard
 * could open it to paste the Loom link in. Recording the video happens last, separately, and often
 * for someone who is not in the WhatsApp lane at all — so it needs a route that does not care where
 * they are in the funnel.
 *
 * The list is sorted by "needs a Loom" first, because that is the only unfinished state a page can
 * be in. A page without one still renders; it just has a hole where the whole argument goes.
 */

import { useCallback, useEffect, useState } from "react";
import { Video, Check, Copy, ExternalLink } from "lucide-react";
import { Button, Card, Empty, SectionTitle, Stat } from "@/components/ui";
import PageBuilder from "@/components/PageBuilder";
import { jget } from "@/lib/clientapi";

interface Row {
  slug: string; for_name: string; company: string; lang: string;
  loom_id: string; contact_id: string | null; url: string; has_loom: boolean;
  updated_at: string;
  variant: "standard" | "high_value";
  /** How many pieces of built asset are on it. Only ever non-zero on a high-value page. */
  block_count: number;
}

export default function ValuePagesPage() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setRows((await jget<{ pages: Row[] }>("/api/value-page/list")).pages); setErr(null); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const copy = async (r: Row) => {
    await navigator.clipboard.writeText(r.url);
    setCopied(r.slug);
    setTimeout(() => setCopied((c) => (c === r.slug ? null : c)), 1500);
  };

  if (!rows) return <Empty>Loading…{err ? ` ${err}` : ""}</Empty>;

  // Unfinished first. Everything else by most recently touched.
  const sorted = [...rows].sort((a, b) =>
    a.has_loom === b.has_loom ? b.updated_at.localeCompare(a.updated_at) : a.has_loom ? 1 : -1);
  const waiting = rows.filter((r) => !r.has_loom).length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Pages built" value={rows.length} accent />
        <Stat label="Waiting for a Loom" value={waiting} />
        <Stat label="Ready to send" value={rows.length - waiting} />
        <Stat label="High value" value={rows.filter((r) => r.variant === "high_value").length} />
      </div>

      <Card className="p-5">
        <SectionTitle>Value pages</SectionTitle>
        {err && <p className="mt-2 text-xs text-[#E5484D]">{err}</p>}

        {!sorted.length ? (
          <Empty>No pages yet. They are built from a person&rsquo;s card once they say yes.</Empty>
        ) : (
          <div className="mt-3 space-y-2">
            {sorted.map((r) => (
              <div key={r.slug} className="rounded-lg border border-[#242424] bg-[var(--panel-2)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-[var(--text)]">{r.for_name}</span>
                  <span className="text-xs text-[var(--dim)]">{r.company}</span>
                  {/* Violet means the high-value lane and nothing else on this dashboard — see
                      lib/ui-tokens.ts. The block count is the useful half: a high-value page with
                      nothing in it is a template chosen and not yet filled. */}
                  {r.variant === "high_value" && (
                    <span className="rounded bg-[#A78BFA]/15 px-2 py-0.5 text-[11px] text-[#A78BFA]">
                      high value · {r.block_count || "empty"}
                    </span>
                  )}
                  {r.has_loom
                    ? <span className="rounded bg-[#22C55E]/15 px-2 py-0.5 text-[11px] text-[#22C55E]">Loom in</span>
                    : <span className="rounded bg-[#F5A524]/15 px-2 py-0.5 text-[11px] text-[#F5A524]">needs a Loom</span>}
                  <div className="ml-auto flex items-center gap-2">
                    <button onClick={() => copy(r)} className="flex items-center gap-1 text-xs text-[var(--faint)] hover:text-[var(--ember)]">
                      {copied === r.slug ? <><Check size={13} /> Copied</> : <><Copy size={13} /> link</>}
                    </button>
                    <a href={r.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-[var(--faint)] hover:text-[var(--ember)]">
                      <ExternalLink size={13} /> open
                    </a>
                    <Button onClick={() => setOpen((o) => (o === r.slug ? null : r.slug))}>
                      <Video size={13} /> {open === r.slug ? "Close" : r.has_loom ? "Edit" : "Add Loom"}
                    </Button>
                  </div>
                </div>

                {open === r.slug && (
                  <PageBuilder
                    subject={{
                      id: r.contact_id ?? "",
                      slug: r.slug,
                      full_name: r.for_name,
                      company: r.company,
                      language: r.lang === "en" ? "en" : "sv",
                      page_url: r.url,
                      variant: r.variant,
                    }}
                    onDone={async () => { await refresh(); }}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
