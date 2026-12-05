"use client";

// /people/dream100 — the Dream 100 LIST (29 Oct 2026): everyone we find, with every way to reach
// them, before any value is made. Adam: "For the Dream 100 list, I just want to put all of the
// people in there, all of the ones we find, add all of their links, like everything possible:
// Facebook, YouTube, LinkedIn, Instagram. Multiple emails, WhatsApp if I have, so that we make sure
// that we have all of those before creating value for them."
//
// One table. Click a row and the person opens in a drawer on top of the list: every link, the three
// pointers, the value; ↓ or Next goes to the next row without closing anything. The board of what
// has been made and where it went is /people/pipeline; deals are the CRM.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Plus, Search } from "lucide-react";
import { PageHead, Button, Empty, Textarea, Chip, Table, Input } from "@/components/hub";
import { Drawer } from "@/components/hub/Drawer";
import { QuickAddDrawer } from "@/components/people/QuickAddDrawer";
import { ChannelIcons } from "@/components/people/channels";
import { PersonDrawer, sendable } from "@/components/people/PersonDrawer";
import { timeAgo } from "@/components/tracking-ui";
import type { PersonRow } from "@/lib/people";
import { VALUE_STATUS_LABEL, pointersFailed, type Pointers } from "@/lib/value-plan";

/** The five links Adam wants on everyone before value is made. */
const KEY_LINKS: { label: string; has: (r: PersonRow) => boolean }[] = [
  { label: "email", has: (r) => !!r.email || r.emails.length > 0 },
  { label: "Instagram", has: (r) => !!r.instagram_handle },
  { label: "LinkedIn", has: (r) => !!r.linkedin_url },
  { label: "Facebook", has: (r) => !!r.facebook_url },
  { label: "YouTube", has: (r) => !!r.youtube_url },
];
const missing = (r: PersonRow) => KEY_LINKS.filter((k) => !k.has(r)).map((k) => k.label);
const unscanned = (p: Pointers) => !p.face || !p.buyer || !p.money;
/** Found by the nightly sourcer (scripts/dream100/source.mts), not yet said yes to. */
export const isCandidate = (r: PersonRow) => !r.dream100 && r.tags.includes("candidate");
const madeValue = (r: PersonRow) => r.value_plan.status !== "queued" || Object.keys(r.value_plan.sent_on ?? {}).length > 0;

type Filter = "all" | "new" | "in" | "unscanned" | "links" | "made" | "skip";
const FILTERS: { key: Filter; label: string; test: (r: PersonRow) => boolean }[] = [
  { key: "new", label: "New to review", test: isCandidate },
  { key: "in", label: "In the Dream 100", test: (r) => r.dream100 },
  { key: "unscanned", label: "Not scanned", test: (r) => !isCandidate(r) && unscanned(r.pointers) && !pointersFailed(r.pointers) },
  { key: "links", label: "Links missing", test: (r) => !isCandidate(r) && missing(r).length > 0 && !pointersFailed(r.pointers) },
  { key: "made", label: "Value made", test: madeValue },
  { key: "skip", label: "Skipped", test: (r) => pointersFailed(r.pointers) || r.value_plan.status === "skipped" },
  { key: "all", label: "Everyone", test: () => true },
];

function Dots({ p }: { p: Pointers }) {
  const dot = (v: Pointers["face"], label: string) => (
    <span key={label} title={`${label}: ${v ?? "not checked"}`} style={{
      display: "inline-block", width: 8, height: 8, borderRadius: 8, marginRight: 3,
      background: v === "yes" ? "var(--good)" : v === "no" ? "var(--bad)" : "transparent",
      border: `1px solid ${v === "yes" ? "var(--good)" : v === "no" ? "var(--bad)" : "var(--line-2)"}`,
    }} />
  );
  return <span style={{ whiteSpace: "nowrap" }}>{dot(p.face, "Face")}{dot(p.buyer, "Buyer")}{dot(p.money, "Money")}</span>;
}

/** New from the sourcer first, then not scanned (that is the work), then the rest newest first, the skipped last. */
const rank = (r: PersonRow) => (isCandidate(r) ? -1 : pointersFailed(r.pointers) ? 2 : unscanned(r.pointers) ? 0 : 1);

export default function Dream100View({ market = "sv" }: { market?: "sv" | "en" }) {
  const sp = useSearchParams();
  const [rows, setRows] = useState<PersonRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<Filter | null>((sp.get("f") as Filter) || null);
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  // The order the drawer walks is frozen when it opens: answering a pointer or adding the last link
  // can move a person out of the filter, and the drawer must not close under Adam's hands.
  const [walk, setWalk] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    // The Dream 100 itself, plus what the sourcer found overnight (dream100 false, tag "candidate"):
    // Adam wants "all of the ones we find" on this one list, to say yes or no to.
    const [a, b] = await Promise.all([
      fetch(`/api/people?relationship=all&dream100=1&market=${market}&limit=500`).then((r) => (r.ok ? r.json() : { rows: [] })),
      fetch(`/api/people?relationship=all&tag=candidate&market=${market}&limit=500`).then((r) => (r.ok ? r.json() : { rows: [] })),
    ]);
    setRows([...(a.rows as PersonRow[]), ...(b.rows as PersonRow[]).filter(isCandidate)]);
    setLoading(false);
  }, [market]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  async function submitBulk() {
    setBusy(true); setResult(null);
    try {
      const res = await fetch("/api/people/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, dream100: true, relationship: "prospect", market }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not add");
      setResult(`${d.created.length} added${d.skipped.length ? `, ${d.skipped.length} skipped (already here or no name)` : ""}.`);
      setText(""); void load();
    } catch (e) { setResult(e instanceof Error ? e.message : "Could not add"); }
    finally { setBusy(false); }
  }

  // Opens on the new names when there are any (the morning's job), else on the Dream 100 itself.
  const shownFilter: Filter = filter ?? (rows.some(isCandidate) ? "new" : "in");
  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.key, rows.filter(f.test).length])) as Record<Filter, number>, [rows]);
  const shown = useMemo(() => {
    const test = FILTERS.find((f) => f.key === shownFilter)!.test;
    const needle = q.trim().toLowerCase();
    return rows.filter(test)
      .filter((r) => !needle || [r.full_name, r.company, r.headline, r.pointers.note, r.instagram_handle, r.email, ...r.emails].some((x) => (x ?? "").toLowerCase().includes(needle)))
      .sort((a, b) => rank(a) - rank(b) || b.created_at.localeCompare(a.created_at));
  }, [rows, shownFilter, q]);

  const close = useCallback(() => setOpen(null), []);
  const walkRows = useMemo(() => walk.map((id) => rows.find((r) => r.id === id)).filter((r): r is PersonRow => !!r), [walk, rows]);
  const onRow = useCallback((r: PersonRow) => setRows((rs) => rs.map((x) => (x.id === r.id ? r : x))), []);

  return (
    <>
      <PageHead title={market === "en" ? "Dream 100 · English" : "Dream 100"}
        subtitle={loading ? "Loading…" : `${counts.new} new to review · ${counts.in} in the Dream 100 · ${counts.links} with links missing. Accepted names go to the Pipeline.`}
        actions={<>
          <Link className="btn" href={market === "en" ? "/english/pipeline" : "/people/pipeline"}>Open the Pipeline</Link>
          <Button onClick={() => setBulk(true)}>Add names / URLs</Button>
          <Button variant="primary" onClick={() => setAdding(true)}><Plus /> New person</Button>
        </>} />

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 16 }}>
        <div style={{ position: "relative", minWidth: 260, flex: "0 1 320px" }}>
          <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: "var(--faint)" }} />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, email, notes…" style={{ paddingLeft: 30 }} />
        </div>
        {FILTERS.map((f) => (
          <button key={f.key} type="button" className={`chip${shownFilter === f.key ? " on" : ""}`} onClick={() => setFilter(f.key)}>
            {f.label} <span className="dim" style={{ marginLeft: 4 }}>{counts[f.key]}</span>
          </button>
        ))}
      </div>

      {!loading && !rows.length ? (
        <Empty title="No Dream 100 yet" action={<Button variant="primary" onClick={() => setBulk(true)}>Paste the first names</Button>}>
          Paste names or LinkedIn / Instagram / YouTube links, one per line. Open each one, add every link, scan the three pointers, then prepare the value.
        </Empty>
      ) : (
        <div className="table-wrap">
          <Table>
            <thead><tr><th>Person</th><th>Links</th><th>Missing</th><th>Pointers</th><th>Value</th><th>Added</th></tr></thead>
            <tbody>
              {shown.map((r) => {
                const miss = missing(r);
                const sent = sendable(r).filter((c) => r.value_plan.sent_on?.[c.key]);
                return (
                  <tr key={r.id} className="row" onClick={() => { setWalk(shown.map((x) => x.id)); setOpen(r.id); }} style={{ cursor: "pointer", background: open === r.id ? "var(--panel-2, var(--bg))" : undefined }}>
                    <td>
                      <div className="person-cell">
                        <div className="name"><b>{r.full_name}</b>{isCandidate(r) && <Chip tone="good" className="ml-2">new</Chip>}</div>
                        <div className="sub dim clamp2" style={{ maxWidth: 260 }}>{r.company || r.pointers.note || r.headline || ""}</div>
                      </div>
                    </td>
                    <td><ChannelIcons person={r} /></td>
                    <td className="dim" style={{ fontSize: 12, maxWidth: 200 }}>{miss.length ? miss.join(", ") : <span style={{ color: "var(--good)" }}>all five</span>}</td>
                    <td><Dots p={r.pointers} /></td>
                    <td style={{ fontSize: 12 }}>
                      {madeValue(r) ? <Chip tone="dim">{VALUE_STATUS_LABEL[r.value_plan.status]}</Chip> : <span className="dim">Not yet</span>}
                      {sent.length > 0 && <div style={{ color: "var(--good)", marginTop: 3 }}>sent: {sent.map((c) => c.label).join(" · ")}</div>}
                    </td>
                    <td className="dim" style={{ fontSize: 12, whiteSpace: "nowrap" }}>{timeAgo(r.created_at)}</td>
                  </tr>
                );
              })}
              {!shown.length && <tr><td colSpan={6} className="dim">Nobody matches.</td></tr>}
            </tbody>
          </Table>
        </div>
      )}

      <PersonDrawer rows={walkRows} id={open} mode="list" onClose={close} onPick={setOpen} onRow={onRow} />
      <QuickAddDrawer open={adding} onClose={() => setAdding(false)} onCreated={() => void load()} defaults={{ dream100: true, relationship: "prospect", ...(market === "en" ? { market: "en", language: "en" } : {}) }} />
      <Drawer open={bulk} onClose={() => setBulk(false)} title="Add to the Dream 100"
        footer={<><Button onClick={() => setBulk(false)}>Close</Button><Button variant="primary" onClick={() => void submitBulk()} disabled={busy || !text.trim()}>{busy ? "Adding…" : "Add them"}</Button></>}>
        <p className="muted" style={{ margin: 0 }}>One person per line. A name, or <code>Name | Company</code>, or a LinkedIn / Instagram / YouTube link. Anyone already in the hub is just flagged, not duplicated.</p>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={"Jane Doe | Doe Coaching\nhttps://www.youtube.com/@someone\n@instagramhandle"} style={{ minHeight: 220 }} />
        {result && <div className="banner info" style={{ margin: 0 }}>{result}</div>}
      </Drawer>
    </>
  );
}
