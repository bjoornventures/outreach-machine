"use client";
// The client's photo library, as a tab on the account: every photo the brand-kit engine ingested and
// AI-tagged (scripts/brand-kit/engine/library.py), mirrored into client_photos by scripts/photo-library.mts.
// Read-only here: thumbnails come from Drive, so the viewer needs to be signed in to a Google account
// that can open the client's folder. Templates pick from this library by chapter; this tab is where
// you see what the picker sees, and copy a photo id to pin one in a spec.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ExternalLink, Copy, Images } from "lucide-react";
import { Panel, PanelHead, Chip, Empty, Banner, Button } from "@/components/hub";
import type { ClientPhoto } from "@/app/api/accounts/[id]/photos/route";

type Payload = { photos: ClientPhoto[]; counts: Record<string, number>; total: number; onDrive: number; libraryFolderUrl: string | null };

const s = (v: unknown) => (typeof v === "string" ? v : "");
const ROW: React.CSSProperties = { display: "flex", alignItems: "center" };
const BARE: React.CSSProperties = { background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit", color: "inherit" };

export default function PhotosTab({ accountId }: { accountId: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [chapter, setChapter] = useState<string | null>(null);
  const [open, setOpen] = useState<ClientPhoto | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/accounts/${accountId}/photos`);
    if (!res.ok) { setErr("Could not load the photo library."); return; }
    setData((await res.json()) as Payload);
  }, [accountId]);
  useEffect(() => { void load(); }, [load]);

  const chapters = useMemo(() => Object.entries(data?.counts ?? {}).sort((a, b) => b[1] - a[1]), [data]);
  const shown = useMemo(() => (data?.photos ?? []).filter((p) => !chapter || (p.chapter ?? "untagged") === chapter), [data, chapter]);

  async function copyId(id: string) {
    try { await navigator.clipboard.writeText(id); setCopied(id); setTimeout(() => setCopied(null), 1200); } catch { /* clipboard blocked; the id is visible anyway */ }
  }

  if (err) return <Banner tone="bad">{err}</Banner>;
  if (!data) return <div className="muted" style={{ padding: 24 }}>Loading the library…</div>;
  if (!data.total) {
    return (
      <Empty title="No photos in the library yet" className="mt-4">
        Drop the client&apos;s photos in a folder and run the brand-kit library: <code>library.py pipeline --from &lt;folder&gt;</code> with their <code>BRAND_DIR</code>.
        Ingest, AI tags, Drive upload and this table happen in one go.
      </Empty>
    );
  }

  return (
    <div className="stack" style={{ gap: 16, marginTop: 12 }}>
      <Panel pad>
        <PanelHead
          title={<span style={{ ...ROW, gap: 8 }}><Images size={16} /> Photo library · {data.total} photos · {data.onDrive} on Drive</span>}
          right={data.libraryFolderUrl ? <a className="btn ghost small" href={data.libraryFolderUrl} target="_blank" rel="noreferrer">Open in Drive <ExternalLink size={13} /></a> : null}
        />
        <div style={{ ...ROW, flexWrap: "wrap", gap: 6 }}>
          <button type="button" style={BARE} onClick={() => setChapter(null)}><Chip on={!chapter}>all · {data.total}</Chip></button>
          {chapters.map(([c, n]) => (
            <button key={c} type="button" style={BARE} onClick={() => setChapter(chapter === c ? null : c)}>
              <Chip on={chapter === c} tone={c === "untagged" ? "dim" : undefined}>{c} · {n}</Chip>
            </button>
          ))}
        </div>
      </Panel>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 10 }}>
        {shown.map((p) => {
          const t = p.tags ?? {};
          return (
            <button key={p.id} type="button" onClick={() => setOpen(p)} title={s(t.subject)}
              style={{ ...BARE, textAlign: "left", background: "var(--panel-2, #15140f)", borderRadius: 8, overflow: "hidden", border: "1px solid var(--line-2, #2a2823)", width: "100%" }}>
              <div style={{ aspectRatio: "4 / 5", background: "#0e0d0b" }}>
                {p.thumb ? <img src={p.thumb} alt={s(t.subject) || p.source_name || p.photo_id} loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                         : <div className="muted" style={{ padding: 12, fontSize: 12 }}>not on Drive yet</div>}
              </div>
              <div style={{ padding: "6px 8px", fontSize: 11, lineHeight: 1.35 }}>
                <div style={{ ...ROW, justifyContent: "space-between", gap: 6 }}>
                  <span style={{ fontFamily: "ui-monospace, monospace", opacity: .8 }}>{p.photo_id}</span>
                  {typeof p.quality === "number" && <span style={{ opacity: .7 }}>q{p.quality}</span>}
                </div>
                <div className="muted" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.chapter ?? "untagged"} · {s(t.people).replace(/_/g, " ") || "?"} · {s(t.face) || "?"}</div>
              </div>
            </button>
          );
        })}
      </div>

      {open && (
        <Panel pad>
          <PanelHead
            title={<span>{s(open.tags?.subject) || open.source_name || open.photo_id}</span>}
            right={<div style={{ ...ROW, gap: 6 }}>
              <Button small onClick={() => void copyId(open.photo_id)}><Copy size={13} /> {copied === open.photo_id ? "copied" : `copy id ${open.photo_id}`}</Button>
              {open.drive_url && <a className="btn small" href={open.drive_url} target="_blank" rel="noreferrer">Open in Drive <ExternalLink size={13} /></a>}
              <Button small variant="ghost" onClick={() => setOpen(null)}>close</Button>
            </div>}
          />
          <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
            {open.thumb && <img src={open.thumb.replace("w480", "w800")} alt="" style={{ maxWidth: 320, maxHeight: 420, borderRadius: 6, objectFit: "contain" }} />}
            <div style={{ fontSize: 13, lineHeight: 1.5, minWidth: 260, flex: 1 }}>
              <div style={{ ...ROW, flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                <Chip tone="gold">{open.chapter ?? "untagged"}</Chip>
                {((open.tags?.chapter_alt as string[]) ?? []).map((c) => <Chip key={c} tone="dim">{c}</Chip>)}
                {open.use_for.map((u) => <Chip key={u}>{u}</Chip>)}
              </div>
              <Row k="setting" v={s(open.tags?.setting)} /><Row k="place" v={s(open.tags?.place)} />
              <Row k="people" v={`${s(open.tags?.people).replace(/_/g, " ")} · face ${s(open.tags?.face)}`} />
              <Row k="mood" v={`${s(open.tags?.mood)} · ${s(open.tags?.lighting)}`} />
              <Row k="layout" v={`text space ${s(open.tags?.text_space)} · subject ${s(open.tags?.focus)} · ${open.orientation ?? ""} ${open.width ?? ""}×${open.height ?? ""}`} />
              <Row k="quality" v={typeof open.quality === "number" ? `${open.quality} / 10` : "-"} />
              <Row k="taken" v={open.taken_at ? open.taken_at.slice(0, 10) : "unknown"} />
              <Row k="caption" v={s(open.tags?.caption)} />
              {s(open.tags?.notes) && <Row k="notes" v={s(open.tags?.notes)} />}
              <Row k="file" v={open.source_name ?? ""} />
            </div>
          </div>
        </Panel>
      )}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  if (!v) return null;
  return <div style={{ display: "flex", gap: 10 }}><span className="muted" style={{ width: 70, flex: "none" }}>{k}</span><span>{v}</span></div>;
}
