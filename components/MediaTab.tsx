"use client";
// The client's media brain, as a tab on the account (Adam, 27 Oct 2026, modelled on Alessandro's "Medien" page):
// every photo, B-roll clip, brand-kit graphic and audio file in one searchable grid — filter by type, source, format,
// place, category, shoot and length, search names / tags / descriptions, open one to preview it from Drive.
// Data: /api/accounts/:id/media (client_media + client_photos). Read-only; the libraries are built by
// scripts/broll/ (B-roll), scripts/brand-kit/engine/library.py (photos) and synced by scripts/media-library.mts.
// Thumbnails and previews come from Drive, so the viewer must be signed in to a Google account that can open them.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Copy, Search, Film, Image as ImageIcon, Shapes, Music, X, LayoutGrid } from "lucide-react";
import { Panel, Chip, Empty, Banner, Button, Input, Select } from "@/components/hub";
import type { MediaItem } from "@/app/api/accounts/[id]/media/route";

type Payload = { items: MediaItem[]; folders: Record<string, string> };
type Facet = "kind" | "source" | "orientation" | "place" | "category" | "shoot" | "length";
type Filters = Record<Facet, string[]>;

const EMPTY: Filters = { kind: [], source: [], orientation: [], place: [], category: [], shoot: [], length: [] };
const LABEL: Record<string, string> = {
  video: "Video", photo: "Photo", graphic: "Graphic", audio: "Audio",
  broll: "B-roll", raw: "Raw footage", brand: "Brand kit", clip: "Finished videos", other: "Other",
  landscape: "Landscape", portrait: "Portrait", square: "Square",
  short: "Under 5 s", mid: "5–10 s", long: "Over 10 s",
};
const FACETS: { key: Facet; title: string }[] = [
  { key: "kind", title: "Type" }, { key: "source", title: "Source" }, { key: "orientation", title: "Format" },
  { key: "place", title: "Place" }, { key: "category", title: "Category" }, { key: "shoot", title: "Shoot" }, { key: "length", title: "Length" },
];
const SIZES = { S: 120, M: 170, L: 250 } as const;
const BARE: React.CSSProperties = { background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit", color: "inherit", textAlign: "left" };
const ROW: React.CSSProperties = { display: "flex", alignItems: "center" };

function lengthOf(m: MediaItem): string | null {
  if (m.duration == null) return null;
  return m.duration < 5 ? "short" : m.duration <= 10 ? "mid" : "long";
}
function facetValue(m: MediaItem, f: Facet): string | null {
  if (f === "length") return lengthOf(m);
  return (m[f] as string | null) ?? null;
}
function fmtDur(s: number | null) {
  if (s == null) return "";
  const m = Math.floor(s / 60), r = Math.round(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}
function KindIcon({ kind, size = 12 }: { kind: MediaItem["kind"]; size?: number }) {
  if (kind === "video") return <Film size={size} />;
  if (kind === "photo") return <ImageIcon size={size} />;
  if (kind === "audio") return <Music size={size} />;
  return <Shapes size={size} />;
}

function load<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
function save(key: string, v: unknown) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private window */ } }

export default function MediaTab({ accountId }: { accountId: string }) {
  const pref = `media:${accountId}`;
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [usedOnly, setUsedOnly] = useState(false);
  const [goodOnly, setGoodOnly] = useState(false);
  const [sort, setSort] = useState<"newest" | "quality" | "longest" | "name">("newest");
  const [group, setGroup] = useState<"none" | "place" | "category" | "shoot" | "kind">("none");
  const [size, setSize] = useState<keyof typeof SIZES>("M");
  const [open, setOpen] = useState<MediaItem | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {   // per-viewer conveniences only
    const p = load(pref, { filters: EMPTY, sort: "newest", group: "none", size: "M" as keyof typeof SIZES });
    setFilters({ ...EMPTY, ...p.filters }); setSort(p.sort as typeof sort); setGroup(p.group as typeof group); setSize(p.size);
  }, [pref]);
  useEffect(() => { save(pref, { filters, sort, group, size }); }, [pref, filters, sort, group, size]);

  const fetchAll = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/media`);
    if (!res.ok) { setErr("Could not load the media library."); return; }
    setData((await res.json()) as Payload);
  }, [accountId]);
  useEffect(() => { void fetchAll(); }, [fetchAll]);

  const searched = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return (data?.items ?? []).filter((m) => {
      if (usedOnly && !m.used_in) return false;
      if (goodOnly && (m.quality ?? 0) < 7) return false;
      if (!words.length) return true;
      const hay = [m.name, m.description, m.place, m.category, m.shoot, m.used_in, ...m.tags].join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [data, q, usedOnly, goodOnly]);

  // counts per facet value, each facet counted with every OTHER facet applied (so the numbers say what a click gives)
  const passes = useCallback((m: MediaItem, skip?: Facet) =>
    FACETS.every(({ key }) => key === skip || !filters[key].length || filters[key].includes(facetValue(m, key) ?? "")), [filters]);
  const counts = useMemo(() => {
    const out = {} as Record<Facet, [string, number][]>;
    for (const { key } of FACETS) {
      const c = new Map<string, number>();
      for (const m of searched) {
        if (!passes(m, key)) continue;
        const v = facetValue(m, key);
        if (v) c.set(v, (c.get(v) ?? 0) + 1);
      }
      for (const v of filters[key]) if (!c.has(v)) c.set(v, 0);
      out[key] = [...c.entries()].sort((a, b) => key === "length" ? ["short", "mid", "long"].indexOf(a[0]) - ["short", "mid", "long"].indexOf(b[0]) : b[1] - a[1]);
    }
    return out;
  }, [searched, passes, filters]);

  const shown = useMemo(() => {
    const list = searched.filter((m) => passes(m));
    const by = {
      newest: (a: MediaItem, b: MediaItem) => (b.taken_at ?? "").localeCompare(a.taken_at ?? ""),
      quality: (a: MediaItem, b: MediaItem) => (b.quality ?? 0) - (a.quality ?? 0),
      longest: (a: MediaItem, b: MediaItem) => (b.duration ?? 0) - (a.duration ?? 0),
      name: (a: MediaItem, b: MediaItem) => a.name.localeCompare(b.name),
    }[sort];
    return list.sort(by);
  }, [searched, passes, sort]);

  const groups = useMemo(() => {
    if (group === "none") return [["", shown]] as [string, MediaItem[]][];
    const g = new Map<string, MediaItem[]>();
    for (const m of shown) {
      const k = (group === "kind" ? LABEL[m.kind] : (m[group] as string | null)) ?? "—";
      g.set(k, [...(g.get(k) ?? []), m]);
    }
    return [...g.entries()].sort((a, b) => b[1].length - a[1].length);
  }, [shown, group]);

  function toggle(f: Facet, v: string) {
    setFilters((cur) => ({ ...cur, [f]: cur[f].includes(v) ? cur[f].filter((x) => x !== v) : [...cur[f], v] }));
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(text); setTimeout(() => setCopied(null), 1200); } catch { /* clipboard blocked */ }
  }
  const active = FACETS.reduce((n, { key }) => n + filters[key].length, 0) + (usedOnly ? 1 : 0) + (goodOnly ? 1 : 0);

  if (err) return <Banner tone="bad">{err}</Banner>;
  if (!data) return <div className="muted" style={{ padding: 24 }}>Loading the media library…</div>;
  if (!data.items.length) {
    return (
      <Empty title="Nothing in the media library yet" className="mt-4">
        Build the B-roll library with <code>scripts/broll/</code>, then run <code>npx tsx scripts/media-library.mts --account &lt;name&gt; --broll</code>.
        Photos come from the photo library sync.
      </Empty>
    );
  }

  const px = SIZES[size];
  return (
    <div style={{ display: "grid", gridTemplateColumns: "220px 1fr", gap: 18, marginTop: 12, alignItems: "start" }}>
      {/* ── filters ─────────────────────────────────────────────── */}
      <aside style={{ position: "sticky", top: 12, maxHeight: "calc(100vh - 24px)", overflowY: "auto", fontSize: 13 }}>
        <div className="muted" style={{ ...ROW, justifyContent: "space-between", marginBottom: 10 }}>
          <span>{shown.length} of {data.items.length} files</span>
          {active > 0 && <button type="button" style={{ ...BARE, textDecoration: "underline" }} onClick={() => { setFilters(EMPTY); setUsedOnly(false); setGoodOnly(false); }}>clear {active}</button>}
        </div>
        <label style={{ ...ROW, gap: 8, marginBottom: 4, cursor: "pointer" }}><input type="checkbox" checked={usedOnly} onChange={(e) => setUsedOnly(e.target.checked)} /> Used in a YouTube video</label>
        <label style={{ ...ROW, gap: 8, marginBottom: 12, cursor: "pointer" }}><input type="checkbox" checked={goodOnly} onChange={(e) => setGoodOnly(e.target.checked)} /> Quality 7+</label>
        {FACETS.map(({ key, title }) => counts[key].length > 0 && (
          <div key={key} style={{ marginBottom: 14 }}>
            <div className="muted" style={{ fontSize: 11, letterSpacing: ".08em", textTransform: "uppercase", marginBottom: 6 }}>{title}</div>
            {counts[key].slice(0, key === "category" || key === "shoot" ? 30 : 12).map(([v, n]) => (
              <label key={v} style={{ ...ROW, gap: 8, padding: "2px 0", cursor: "pointer", opacity: n || filters[key].includes(v) ? 1 : 0.45 }}>
                <input type="checkbox" checked={filters[key].includes(v)} onChange={() => toggle(key, v)} />
                <span style={{ flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{LABEL[v] ?? v}</span>
                <span className="muted" style={{ fontVariantNumeric: "tabular-nums" }}>{n}</span>
              </label>
            ))}
          </div>
        ))}
        <div className="muted" style={{ fontSize: 11, letterSpacing: ".08em", textTransform: "uppercase", margin: "6px 0" }}>Drive</div>
        {Object.entries(data.folders).map(([name, url]) => (
          <a key={name} href={url} target="_blank" rel="noreferrer" style={{ ...ROW, gap: 6, padding: "2px 0", fontSize: 12 }}>{name.split("/").pop()} <ExternalLink size={11} /></a>
        ))}
      </aside>

      {/* ── grid ────────────────────────────────────────────────── */}
      <div className="stack" style={{ gap: 14, minWidth: 0 }}>
        <Panel pad>
          <div style={{ ...ROW, gap: 10, flexWrap: "wrap" }}>
            <div style={{ ...ROW, gap: 8, flex: "1 1 280px", position: "relative" }}>
              <Search size={15} style={{ position: "absolute", left: 10, opacity: .6 }} />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, tag, place, shoot… (e.g. laptop night, waterfall, scooter)" style={{ paddingLeft: 32, width: "100%" }} />
            </div>
            <div style={{ ...ROW, gap: 2 }}>
              {(Object.keys(SIZES) as (keyof typeof SIZES)[]).map((k) => <Button key={k} small variant={size === k ? "primary" : "ghost"} onClick={() => setSize(k)}>{k}</Button>)}
            </div>
            <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="newest">Newest first</option><option value="quality">Best quality</option>
              <option value="longest">Longest first</option><option value="name">Name</option>
            </Select>
            <Select value={group} onChange={(e) => setGroup(e.target.value as typeof group)}>
              <option value="none">Group: none</option><option value="place">Group: place</option><option value="category">Group: category</option>
              <option value="shoot">Group: shoot</option><option value="kind">Group: type</option>
            </Select>
          </div>
        </Panel>

        {!shown.length && <div className="muted" style={{ padding: 24 }}>Nothing matches. Clear a filter or search for something else.</div>}
        {groups.map(([title, list]) => (
          <section key={title || "all"}>
            {title && <div style={{ ...ROW, gap: 8, margin: "4px 0 8px", fontSize: 13 }}><LayoutGrid size={13} /> <b>{title}</b> <span className="muted">{list.length}</span></div>}
            <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${px}px, 1fr))`, gap: 10 }}>
              {list.map((m) => (
                <button key={m.kind + m.id} type="button" onClick={() => setOpen(m)} title={m.description ?? m.name}
                  style={{ ...BARE, width: "100%", borderRadius: 8, overflow: "hidden", background: "var(--panel-2, #15140f)", border: `1px solid ${open?.id === m.id ? "var(--gold, #c9a227)" : "var(--line-2, #2a2823)"}` }}>
                  <div style={{ aspectRatio: "1 / 1", background: "#0e0d0b", position: "relative" }}>
                    {m.thumb
                      ? <img src={m.thumb} alt={m.description ?? m.name} loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                      : <div className="muted" style={{ ...ROW, justifyContent: "center", height: "100%", fontSize: 11, flexDirection: "column", gap: 6 }}><KindIcon kind={m.kind} size={22} />not on Drive yet</div>}
                    <span style={{ position: "absolute", left: 6, bottom: 6, ...ROW, gap: 4, background: "rgba(0,0,0,.65)", color: "#fff", borderRadius: 4, padding: "1px 5px", fontSize: 10.5 }}>
                      <KindIcon kind={m.kind} size={10} />{m.duration != null ? fmtDur(m.duration) : LABEL[m.source] ?? m.source}
                    </span>
                    {m.used_in && <span title={`used in ${m.used_in}`} style={{ position: "absolute", right: 6, top: 6, background: "rgba(0,0,0,.65)", color: "#e9c46a", borderRadius: 4, padding: "0 5px", fontSize: 10 }}>YT</span>}
                  </div>
                  {size !== "S" && (
                    <div style={{ padding: "5px 7px", fontSize: 11, lineHeight: 1.35 }}>
                      <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.description ?? m.name}</div>
                      <div className="muted" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{[m.place, m.category].filter(Boolean).join(" · ") || LABEL[m.source]}</div>
                    </div>
                  )}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>

      {/* ── detail drawer ───────────────────────────────────────── */}
      {open && (
        <div style={{ position: "fixed", top: 0, right: 0, bottom: 0, width: "min(460px, 100vw)", background: "var(--panel, #11100c)", borderLeft: "1px solid var(--line-2, #2a2823)", zIndex: 50, overflowY: "auto", padding: 16, boxShadow: "-12px 0 32px rgba(0,0,0,.4)" }}>
          <div style={{ ...ROW, justifyContent: "space-between", marginBottom: 10, gap: 8 }}>
            <span style={{ ...ROW, gap: 6, fontSize: 13 }}><KindIcon kind={open.kind} /> {LABEL[open.source] ?? open.source}{open.place ? ` · ${open.place}` : ""}{open.category ? ` · ${open.category}` : ""}</span>
            <Button small variant="ghost" onClick={() => setOpen(null)}><X size={14} /></Button>
          </div>
          {open.preview
            ? <iframe key={open.id} src={open.preview} allow="autoplay" style={{ width: "100%", aspectRatio: open.orientation === "portrait" ? "9 / 16" : "16 / 9", maxHeight: "60vh", border: 0, borderRadius: 6, background: "#000" }} />
            : open.thumb && <img src={open.thumb.replace("w480", "w1000")} alt="" style={{ width: "100%", borderRadius: 6 }} />}
          <div style={{ fontSize: 14, margin: "12px 0 8px", lineHeight: 1.45 }}>{open.description ?? open.name}</div>
          <div style={{ ...ROW, flexWrap: "wrap", gap: 5, marginBottom: 12 }}>
            {open.tags.map((t) => <button key={t} type="button" style={BARE} onClick={() => setQ(t)}><Chip tone="dim">{t}</Chip></button>)}
          </div>
          <div style={{ fontSize: 12.5, lineHeight: 1.6 }}>
            <Row k="file" v={open.name} />
            <Row k="length" v={open.duration != null ? `${open.duration.toFixed(1)} s` : ""} />
            <Row k="size" v={open.width && open.height ? `${open.width}×${open.height} · ${open.orientation ?? ""}` : open.orientation ?? ""} />
            <Row k="quality" v={open.quality != null ? `${open.quality} / 10` : ""} />
            <Row k="used in" v={open.used_in ?? ""} />
            <Row k="shot" v={["shot", "motion", "lighting", "subject"].map((k) => open.meta[k]).filter((v) => typeof v === "string" && v).join(" · ")} />
            <Row k="notes" v={typeof open.meta.notes === "string" ? open.meta.notes : ""} />
            <Row k="cut from" v={open.source_path ? `${open.source_path.split("/").slice(-3).join("/")}  ${open.source_in?.toFixed(1)}–${open.source_out?.toFixed(1)} s` : ""} />
            <Row k="on disk" v={open.library_path ?? ""} />
          </div>
          <div style={{ ...ROW, gap: 6, flexWrap: "wrap", marginTop: 14 }}>
            {open.drive_url && <a className="btn small" href={open.drive_url} target="_blank" rel="noreferrer">Open in Drive <ExternalLink size={13} /></a>}
            {open.library_path && <Button small onClick={() => void copy(open.library_path!)}><Copy size={13} /> {copied === open.library_path ? "copied" : "copy path"}</Button>}
            <Button small onClick={() => void copy(open.id)}><Copy size={13} /> {copied === open.id ? "copied" : "copy id"}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  if (!v) return null;
  return <div style={{ display: "flex", gap: 10 }}><span className="muted" style={{ width: 64, flex: "none" }}>{k}</span><span style={{ wordBreak: "break-word" }}>{v}</span></div>;
}
