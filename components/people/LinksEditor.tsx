"use client";

// Every way to reach a person, editable in place (29 Oct 2026). Adam: "add all of their links, like
// everything possible: Facebook, YouTube, LinkedIn, Instagram. Multiple emails, WhatsApp if I have",
// plus "Skool, a community, something like that". Each box saves on blur or Enter and is tidied on
// save (an Instagram URL becomes the handle, "00 46…" becomes "+46…"). Used by the Dream 100 drawer
// and the person page; EmailsField and OtherLinksField also sit on the CRM's ContactCard.

import { useState } from "react";
import type { VideoSource } from "@/lib/people";
import { Check, ExternalLink, Loader2, Plus, X, Mail } from "lucide-react";
import {
  allEmails, cleanEmails, linkLabel, normalizeFacebook, normalizeInstagram, normalizeLinkedIn, normalizeTikTok, normalizeX,
  normalizeWebsite, normalizeWhatsApp, type OtherLink,
} from "@/lib/contact-fields";

export interface PersonChannels {
  whatsapp: string | null; email: string | null; emails: string[]; instagram_handle: string | null; linkedin_url: string | null;
  facebook_url: string | null; youtube_url: string | null; tiktok_handle: string | null; x_handle?: string | null; website: string | null; phone: string | null;
  video_sources?: VideoSource[];
  links: OtherLink[];
}
type Key = "whatsapp" | "instagram_handle" | "linkedin_url" | "facebook_url" | "youtube_url" | "tiktok_handle" | "x_handle" | "website" | "phone";

/** People keep YouTube as a full channel URL: the clip engine lists the channel's videos from it. */
function youtubeUrl(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/youtube\.com|youtu\.be/i.test(s)) return (s.startsWith("http") ? s : `https://${s}`).split(/[?#]/)[0].replace(/\/+$/, "");
  return `https://www.youtube.com/@${s.replace(/^@/, "")}`;
}

const FIELDS: { key: Key; label: string; placeholder: string; norm: (v: string) => string; href: (v: string) => string }[] = [
  { key: "whatsapp", label: "WhatsApp", placeholder: "+46 70 123 45 67", norm: normalizeWhatsApp, href: (v) => `https://wa.me/${v.replace(/[^\d]/g, "")}` },
  { key: "instagram_handle", label: "Instagram", placeholder: "@handle or the profile link", norm: normalizeInstagram, href: (v) => `https://www.instagram.com/${v}/` },
  { key: "linkedin_url", label: "LinkedIn", placeholder: "linkedin.com/in/…", norm: normalizeLinkedIn, href: (v) => v },
  { key: "facebook_url", label: "Facebook", placeholder: "facebook.com/…", norm: normalizeFacebook, href: (v) => v },
  { key: "youtube_url", label: "YouTube", placeholder: "@channel or the channel link", norm: youtubeUrl, href: (v) => v },
  { key: "tiktok_handle", label: "TikTok", placeholder: "@handle", norm: normalizeTikTok, href: (v) => `https://www.tiktok.com/@${v}` },
  { key: "x_handle", label: "X", placeholder: "@handle or the x.com link", norm: normalizeX, href: (v) => `https://x.com/${v}` },
  { key: "website", label: "Website", placeholder: "example.com", norm: normalizeWebsite, href: (v) => (v.startsWith("http") ? v : `https://${v}`) },
  { key: "phone", label: "Phone", placeholder: "if different from WhatsApp", norm: normalizeWhatsApp, href: (v) => `tel:${v}` },
];

export function LinksEditor({ person, patch }: { person: PersonChannels; patch: (b: Record<string, unknown>) => Promise<void> }) {
  return (
    <div className="stack" style={{ gap: 14 }}>
      <EmailsField label="Emails" values={allEmails(person)} hint="the first is the main one"
        onSave={(list) => patch({ email: list[0] ?? null, emails: list.slice(1) })} />
      <div className="grid g-2e" style={{ gap: 10 }}>
        {FIELDS.map((f) => (
          <SavingInput key={f.key} label={f.label} placeholder={f.placeholder} value={person[f.key] ?? ""}
            norm={f.norm} href={person[f.key] ? f.href(person[f.key] as string) : undefined}
            onSave={(v) => patch({ [f.key]: v || null })} />
        ))}
      </div>
      <OtherLinksField values={person.links} onSave={(links) => patch({ links })} />
      <VideoSourcesField values={person.video_sources ?? []} onSave={(video_sources) => patch({ video_sources })} />
    </div>
  );
}

function Saved({ state }: { state: "idle" | "saving" | "saved" }) {
  if (state === "saving") return <Loader2 size={11} className="animate-spin" style={{ color: "var(--faint)" }} />;
  if (state === "saved") return <Check size={11} style={{ color: "var(--good)" }} />;
  return null;
}

function useSaver() {
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const run = async (fn: () => Promise<void>) => {
    setState("saving");
    try { await fn(); setState("saved"); setTimeout(() => setState("idle"), 1400); } catch { setState("idle"); }
  };
  return [state, run] as const;
}

const lbl: React.CSSProperties = { display: "flex", alignItems: "center", gap: 6, fontSize: 10.5, fontWeight: 600, letterSpacing: "0.08em", textTransform: "uppercase", color: "var(--dim)", marginBottom: 4 };
const box: React.CSSProperties = { width: "100%", borderRadius: 10, border: "1px solid var(--line-2)", background: "var(--bg)", padding: "7px 10px", fontSize: 13.5, color: "var(--text)", outline: "none" };
const openLink: React.CSSProperties = { marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 3, textTransform: "none", letterSpacing: 0, color: "var(--ember-ink)" };

function SavingInput({ label, value, placeholder, norm, href, onSave }: {
  label: string; value: string; placeholder?: string; norm: (v: string) => string; href?: string; onSave: (v: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  const [state, run] = useSaver();
  // Adjust-during-render: a new person (the drawer's next/prev) or a fresh save resets the box.
  if (synced !== value) { setSynced(value); setDraft(value); }
  async function commit() {
    const next = norm(draft);
    setDraft(next);
    if (next === (value ?? "").trim()) return;
    await run(() => onSave(next));
  }
  return (
    <label style={{ display: "block" }}>
      <span style={lbl}>{label}<Saved state={state} />
        {href && state === "idle" && <a href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer" style={openLink}>open <ExternalLink size={10} /></a>}
      </span>
      <input value={draft} placeholder={placeholder} spellCheck={false} style={box}
        onChange={(e) => setDraft(e.target.value)} onBlur={() => void commit()}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
    </label>
  );
}

/** Any number of addresses, with one "email all" link (Adam: "send to both of them"). */
export function EmailsField({ label, values, hint, onSave }: { label: string; values: string[]; hint?: string; onSave: (list: string[]) => Promise<void> }) {
  const key = values.join(",");
  const [list, setList] = useState<string[]>(values.length ? values : [""]);
  const [synced, setSynced] = useState(key);
  const [state, run] = useSaver();
  if (synced !== key) { setSynced(key); setList(values.length ? values : [""]); }
  async function commit(next: string[]) {
    const clean = cleanEmails(next);
    if (clean.join(",") === key) return;
    await run(() => onSave(clean));
  }
  const saved = values.filter(Boolean);
  return (
    <div>
      <span style={lbl}>{label}<Saved state={state} />{hint && <span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400, color: "var(--faint)" }}>{hint}</span>}
        {saved.length > 0 && state === "idle" && <a href={`mailto:${saved.join(",")}`} style={openLink}><Mail size={10} /> {saved.length > 1 ? `email all ${saved.length}` : "email"}</a>}
      </span>
      <div className="stack" style={{ gap: 6 }}>
        {list.map((v, i) => (
          <div key={i} style={{ display: "flex", gap: 6 }}>
            <input value={v} type="email" placeholder={i ? "support@… or a second address" : "name@example.com"} spellCheck={false} style={box}
              onChange={(e) => setList((l) => l.map((x, j) => (j === i ? e.target.value : x)))}
              onBlur={() => void commit(list)}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
            {(list.length > 1 || v) && (
              <button type="button" className="btn small ghost" aria-label="Remove" onClick={() => { const next = list.filter((_, j) => j !== i); setList(next.length ? next : [""]); void commit(next); }}><X /></button>
            )}
          </div>
        ))}
        <button type="button" className="btn small ghost" style={{ alignSelf: "flex-start" }} onClick={() => setList((l) => [...l, ""])}><Plus /> Add email</button>
      </div>
    </div>
  );
}

/** Skool, a community, a booking page: label + link rows. The label fills itself from the link. */
export function OtherLinksField({ values, onSave }: { values: OtherLink[]; onSave: (links: OtherLink[]) => Promise<void> }) {
  const key = JSON.stringify(values);
  const [list, setList] = useState<OtherLink[]>(values);
  const [synced, setSynced] = useState(key);
  const [state, run] = useSaver();
  if (synced !== key) { setSynced(key); setList(values); }
  async function commit(next: OtherLink[]) {
    const clean = next.filter((l) => l.url.trim()).map((l) => ({ label: l.label.trim() || linkLabel(l.url), url: l.url.trim() }));
    if (JSON.stringify(clean) === key) return;
    await run(() => onSave(clean));
  }
  const set = (i: number, k: keyof OtherLink, v: string) => setList((l) => l.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  return (
    <div>
      <span style={lbl}>Other links<Saved state={state} /><span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400, color: "var(--faint)" }}>Skool, a community, a booking page…</span></span>
      <div className="stack" style={{ gap: 6 }}>
        {list.map((l, i) => (
          <div key={i} style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input value={l.label} placeholder={l.url ? linkLabel(l.url) : "Label"} style={{ ...box, width: 120, flex: "0 0 120px" }}
              onChange={(e) => set(i, "label", e.target.value)} onBlur={() => void commit(list)} />
            <input value={l.url} placeholder="https://www.skool.com/…" spellCheck={false} style={box}
              onChange={(e) => set(i, "url", e.target.value)} onBlur={() => void commit(list)}
              onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
            {l.url && <a className="btn small ghost" href={l.url.startsWith("http") ? l.url : `https://${l.url}`} target="_blank" rel="noreferrer" aria-label="Open"><ExternalLink /></a>}
            <button type="button" className="btn small ghost" aria-label="Remove" onClick={() => { const next = list.filter((_, j) => j !== i); setList(next); void commit(next); }}><X /></button>
          </div>
        ))}
        <button type="button" className="btn small ghost" style={{ alignSelf: "flex-start" }} onClick={() => setList((l) => [...l, { label: "", url: "" }])}><Plus /> Add link</button>
      </div>
    </div>
  );
}

/**
 * Where their clip can come from (30 Oct 2026, Adam: "a TED talk or speech … save that … not as their YouTube, but as
 * the source for video"). Talks, podcast episodes, interviews: YouTube links, tried first when they have no channel of
 * their own. The finder and the Mac add what they find; paste one to add your own.
 */
export function VideoSourcesField({ values, onSave }: { values: VideoSource[]; onSave: (v: VideoSource[]) => Promise<void> }) {
  const [adding, setAdding] = useState("");
  const [state, run] = useSaver();
  const kindLabel = { talk: "Talk", podcast: "Podcast", interview: "Interview", video: "Video" } as const;
  const save = (next: VideoSource[]) => void run(() => onSave(next));
  return (
    <div>
      <span style={lbl}>Video sources<Saved state={state} /><span style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400, color: "var(--faint)" }}>talks, podcast episodes, interviews their clip can come from</span></span>
      <div className="stack" style={{ gap: 6 }}>
        {values.map((v, i) => (
          <div key={v.url} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
            <select value={v.kind ?? "video"} style={{ ...box, width: 110, flex: "0 0 110px" }}
              onChange={(e) => save(values.map((x, j) => (j === i ? { ...x, kind: e.target.value as VideoSource["kind"] } : x)))}>
              {(Object.keys(kindLabel) as (keyof typeof kindLabel)[]).map((k) => <option key={k} value={k}>{kindLabel[k]}</option>)}
            </select>
            <a href={v.url} target="_blank" rel="noreferrer" style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={v.url}>{v.title || v.url}</a>
            <span className="dim" style={{ fontSize: 11 }}>{v.added_by === "mac" ? "found by the Mac" : v.added_by === "sourcer" ? "finder" : "you"}</span>
            <button type="button" className="btn small ghost" aria-label="Remove" onClick={() => save(values.filter((_, j) => j !== i))}><X /></button>
          </div>
        ))}
        <div style={{ display: "flex", gap: 6 }}>
          <input value={adding} placeholder="Paste a YouTube link (a talk, an episode…)" spellCheck={false} style={box} onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && adding.trim()) { save([...values, { url: adding.trim(), title: "", kind: "video", added_by: "adam" }]); setAdding(""); } }} />
          <button type="button" className="btn small ghost" disabled={!adding.trim()} onClick={() => { save([...values, { url: adding.trim(), title: "", kind: "video", added_by: "adam" }]); setAdding(""); }}><Plus /> Add</button>
        </div>
      </div>
    </div>
  );
}
