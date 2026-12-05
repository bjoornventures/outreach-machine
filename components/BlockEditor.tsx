"use client";

/**
 * The built asset, edited.
 *
 * WHY THIS EXISTS. The standard value page is four things and the builder is four fields. For a
 * hand-picked person Adam does real work before the link is ever sent — a mockup of the site they
 * should have, a teardown of their ads, three of their posts rewritten — and until now that work
 * had nowhere to go: it lived inside the Loom, spoken over, or in a separate one-off build that
 * cost a day. This is where it goes on the page.
 *
 * ⚠ THE RULES OF THE PAGE APPLY IN HERE TOO, and this component is the one place they can be
 * broken by accident, because it is the one free-text surface on an outreach asset. A block is
 * value ABOUT THEM. It is not a how-I-work section, not proof, not a personal brand, not a price
 * — all four were deliberately cut from this page (feedback_outreach_asset_minimal). And nothing
 * in a block asks them to do anything: the only action on the page is still booking.
 *
 * Six kinds, deliberately dumb ones. The point is that Adam picks whatever that person needs
 * rather than filling in a form someone designed for a different prospect.
 */

import { useRef, useState } from "react";
import {
  Plus, Trash2, ChevronUp, ChevronDown, Loader2, Upload,
  FileText, Image as ImageIcon, LayoutGrid, MonitorPlay,
  type LucideIcon,
} from "lucide-react";
import type { ValueBlock } from "@/lib/value-page";

const KINDS: { kind: ValueBlock["kind"]; label: string; icon: LucideIcon; hint: string }[] = [
  { kind: "text", label: "Write-up", icon: FileText, hint: "The audit, the teardown, what you'd change." },
  { kind: "image", label: "Image", icon: ImageIcon, hint: "One screenshot or mockup, full width." },
  { kind: "gallery", label: "Gallery", icon: LayoutGrid, hint: "Before/after, or a set of content examples." },
  { kind: "embed", label: "Live site", icon: MonitorPlay, hint: "A site you built for them, running in the page." },
  { kind: "video", label: "Clip", icon: MonitorPlay, hint: "The vertical clip cut from their own video, played in place." },
];
// ⚠ No second-Loom kind and no links-out kind, on purpose. Adam, 2026-09-08: the page carries ONE
// Loom — the walkthrough below this section — and a second video competes with it for the only
// play he wants them to press. Links out send them away from the page they are meant to book on.

/** A fresh block of each kind. Everything optional starts absent, not as an empty string. */
function blank(kind: ValueBlock["kind"]): ValueBlock {
  switch (kind) {
    case "text": return { kind: "text", body: "" };
    case "image": return { kind: "image", url: "" };
    case "gallery": return { kind: "gallery", items: [{ url: "" }] };
    case "embed": return { kind: "embed", url: "" };
    case "video": return { kind: "video", url: "" };
    case "copy": return { kind: "copy", items: [{ label: "Bio", text: "" }] };
    case "findings": return { kind: "findings", items: [{ title: "", saw: "", fix: "" }] };
    case "actions": return { kind: "actions", accounts: [] };
  }
}

const field =
  "w-full rounded border border-[#242424] bg-[var(--panel-2)] px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:border-[var(--ember)]";

/** Upload a file to Storage and hand back its public URL. Shared by the image and gallery kinds. */
function UploadButton({ slug, onUrl, onError, label = "Upload" }: {
  slug: string | null;
  onUrl: (url: string) => void;
  onError: (msg: string) => void;
  label?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const pick = async (file: File) => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      // Files are grouped by slug so a page's assets stay findable. An unsaved page has no slug
      // yet and the route files those under _unfiled rather than refusing the upload.
      if (slug) fd.append("slug", slug);
      const r = await fetch("/api/value-page/upload", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { onError(d.error ?? `HTTP ${r.status}`); return; }
      onUrl(d.url as string);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      if (ref.current) ref.current.value = "";
    }
  };

  return (
    <>
      <input ref={ref} type="file" className="hidden"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,application/pdf"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); }} />
      <button type="button" disabled={busy} onClick={() => ref.current?.click()}
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-[#242424] px-2 py-1.5 text-[11px] text-[var(--dim)] hover:border-[var(--ember)] hover:text-[var(--ember)] disabled:opacity-50">
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Upload className="h-3 w-3" />}
        {busy ? "Uploading…" : label}
      </button>
    </>
  );
}

export default function BlockEditor({ blocks, onChange, slug, onError }: {
  blocks: ValueBlock[];
  onChange: (next: ValueBlock[]) => void;
  /** The page's slug once it has one — used to group uploads. Null before the first save. */
  slug: string | null;
  onError: (msg: string) => void;
}) {
  const [adding, setAdding] = useState(false);

  const put = (i: number, b: ValueBlock) => onChange(blocks.map((x, j) => (j === i ? b : x)));
  const remove = (i: number) => onChange(blocks.filter((_, j) => j !== i));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= blocks.length) return;
    const next = [...blocks];
    [next[i], next[j]] = [next[j], next[i]];
    onChange(next);
  };
  const add = (kind: ValueBlock["kind"]) => { onChange([...blocks, blank(kind)]); setAdding(false); };

  return (
    <div className="space-y-2 rounded border border-[#A78BFA]/25 bg-[#0B0B0B] p-2.5">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-medium text-[#A78BFA]">The built asset</span>
        <span className="text-[10px] text-[var(--faint)]">
          renders between the three problems and the Loom
        </span>
      </div>

      {blocks.length === 0 && (
        <p className="text-[10px] leading-relaxed text-[var(--faint)]">
          What you made for them — the mockup, the audit, the rewrite. It lands on the page before
          you say a word, so the Loom underneath can break down something they can already see.
        </p>
      )}

      {blocks.map((b, i) => {
        const meta = KINDS.find((k) => k.kind === b.kind) ?? { label: b.kind, icon: FileText };   // copy, findings and actions are written by the Mac and have no form here
        const Icon = meta.icon;
        return (
          <div key={i} className="rounded border border-[#242424] bg-[#111] p-2.5">
            <div className="mb-1.5 flex items-center gap-2">
              <Icon className="h-3 w-3 text-[#A78BFA]" />
              <span className="text-[11px] text-[var(--dim)]">{meta.label}</span>
              <span className="font-mono text-[10px] text-[var(--line)]">{String(i + 1).padStart(2, "0")}</span>
              <div className="ml-auto flex items-center gap-0.5">
                <button type="button" title="Move up" disabled={i === 0} onClick={() => move(i, -1)}
                  className="cursor-pointer p-1 text-[var(--faint)] hover:text-[var(--text)] disabled:opacity-25">
                  <ChevronUp className="h-3 w-3" />
                </button>
                <button type="button" title="Move down" disabled={i === blocks.length - 1} onClick={() => move(i, 1)}
                  className="cursor-pointer p-1 text-[var(--faint)] hover:text-[var(--text)] disabled:opacity-25">
                  <ChevronDown className="h-3 w-3" />
                </button>
                <button type="button" title="Remove this block" onClick={() => remove(i)}
                  className="cursor-pointer p-1 text-[var(--faint)] hover:text-[#EF4444]">
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* Every kind gets the same optional heading, so the section reads as one thing. */}
            <input className={field} placeholder="Heading (optional) — *stars* accent a phrase"
              value={b.title ?? ""}
              onChange={(e) => put(i, { ...b, title: e.target.value } as ValueBlock)} />

            <div className="mt-1.5 space-y-1.5">
              {b.kind === "text" && (
                <>
                  <textarea className={field} rows={5} value={b.body}
                    placeholder="What you found and what you'd do about it. Blank line = new paragraph; lines starting with - become bullets."
                    onChange={(e) => put(i, { ...b, body: e.target.value })} />
                  <p className="text-[10px] text-[var(--faint)]">
                    About them, not about you. No how-I-work, no proof, no price — and never a
                    number you have not checked.
                  </p>
                </>
              )}

              {b.kind === "image" && (
                <>
                  <div className="flex gap-1.5">
                    <input className={field} placeholder="https://… or upload" value={b.url}
                      onChange={(e) => put(i, { ...b, url: e.target.value })} />
                    <UploadButton slug={slug} onError={onError} onUrl={(url) => put(i, { ...b, url })} />
                  </div>
                  {b.url && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={b.url} alt="" className="max-h-40 rounded border border-[#242424]" />
                  )}
                  <input className={field} placeholder="Caption (optional)" value={b.caption ?? ""}
                    onChange={(e) => put(i, { ...b, caption: e.target.value })} />
                </>
              )}

              {b.kind === "gallery" && (
                <>
                  {b.items.map((it, k) => (
                    <div key={k} className="flex gap-1.5">
                      <input className={field} placeholder={`Image ${k + 1} URL`} value={it.url}
                        onChange={(e) => put(i, { ...b, items: b.items.map((x, m) => (m === k ? { ...x, url: e.target.value } : x)) })} />
                      <input className={`${field} max-w-[9rem]`} placeholder="Caption" value={it.caption ?? ""}
                        onChange={(e) => put(i, { ...b, items: b.items.map((x, m) => (m === k ? { ...x, caption: e.target.value } : x)) })} />
                      <UploadButton slug={slug} onError={onError} label=""
                        onUrl={(url) => put(i, { ...b, items: b.items.map((x, m) => (m === k ? { ...x, url } : x)) })} />
                      <button type="button" title="Remove" onClick={() => put(i, { ...b, items: b.items.filter((_, m) => m !== k) })}
                        className="cursor-pointer px-1 text-[var(--line)] hover:text-[#EF4444]">
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                  <button type="button" onClick={() => put(i, { ...b, items: [...b.items, { url: "" }] })}
                    className="cursor-pointer text-[11px] text-[var(--faint)] hover:text-[var(--ember)]">+ another image</button>
                </>
              )}

              {b.kind === "embed" && (
                <>
                  <input className={field} placeholder="https://… the page you built for them" value={b.url}
                    onChange={(e) => put(i, { ...b, url: e.target.value })} />
                  <div className="flex gap-1.5">
                    <input className={field} placeholder="Caption (optional)" value={b.caption ?? ""}
                      onChange={(e) => put(i, { ...b, caption: e.target.value })} />
                    <input className={`${field} max-w-[7rem]`} type="number" placeholder="height 720"
                      value={b.height ?? ""}
                      onChange={(e) => put(i, { ...b, height: e.target.value ? Number(e.target.value) : undefined })} />
                  </div>
                  <p className="text-[10px] text-[var(--faint)]">
                    Some sites refuse to be framed and render blank. The page always prints a real
                    link underneath, so check the live page before you send it.
                  </p>
                </>
              )}
              {b.kind === "video" && (
                <>
                  <input className={field} placeholder="https://… the clip (mp4). The worker fills this in for a Dream 100 person." value={b.url}
                    onChange={(e) => put(i, { ...b, url: e.target.value })} />
                  <div className="flex gap-1.5">
                    <input className={field} placeholder="Caption: what the clip is about" value={b.caption ?? ""}
                      onChange={(e) => put(i, { ...b, caption: e.target.value })} />
                    <input className={field} placeholder="Poster image URL (optional)" value={b.poster ?? ""}
                      onChange={(e) => put(i, { ...b, poster: e.target.value || undefined })} />
                  </div>
                </>
              )}

            </div>
          </div>
        );
      })}

      {adding ? (
        <div className="grid grid-cols-2 gap-1.5 rounded border border-[#242424] bg-[#111] p-2 sm:grid-cols-4">
          {KINDS.map((k) => {
            const Icon = k.icon;
            return (
              <button key={k.kind} type="button" onClick={() => add(k.kind)}
                className="cursor-pointer rounded border border-[#242424] p-2 text-left hover:border-[#A78BFA]">
                <span className="flex items-center gap-1.5 text-[11px] text-[var(--text)]">
                  <Icon className="h-3 w-3 text-[#A78BFA]" /> {k.label}
                </span>
                <span className="mt-0.5 block text-[10px] leading-snug text-[var(--faint)]">{k.hint}</span>
              </button>
            );
          })}
          <button type="button" onClick={() => setAdding(false)}
            className="cursor-pointer text-[11px] text-[var(--faint)] hover:text-[var(--text)]">cancel</button>
        </div>
      ) : (
        <button type="button" onClick={() => setAdding(true)}
          className="inline-flex cursor-pointer items-center gap-1 rounded border border-dashed border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--dim)] hover:border-[#A78BFA] hover:text-[#A78BFA]">
          <Plus className="h-3 w-3" /> Add a block
        </button>
      )}
    </div>
  );
}
