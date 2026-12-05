"use client";

// One Dream 100 person in a side drawer, without leaving the list (29 Oct 2026). Adam: "right now I
// need to go to the Dream 100, scroll down, click on one, open that card. Then I go to the CRM to add
// more links … then I have to go back to the Dream 100." Now: click a row, fill every link, tick the
// pointers, see the value and where it went, press ↓ (or Next) for the next person.
//
//   mode "list"      links first: the Dream 100 list, where people are collected and completed
//   mode "pipeline"  value first: what was made for them and the channels it went out on

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronDown, ChevronUp, Copy, Check, Sparkles } from "lucide-react";
import { Button, Chip } from "@/components/hub";
import { Drawer } from "@/components/hub/Drawer";
import { LinksEditor } from "@/components/people/LinksEditor";
import { SendPanel } from "@/components/people/SendPanel";
import type { PersonRow } from "@/lib/people";
import { SENT_CHANNELS, VALUE_STATUS_LABEL, pointersFailed, type Pointers, type ValuePlan } from "@/lib/value-plan";
import { CH_LABEL, stepLabel, type Ch } from "@/lib/cadence";

const has: Record<(typeof SENT_CHANNELS)[number]["key"], (r: PersonRow) => boolean> = {
  whatsapp: (r) => !!r.whatsapp, email: (r) => !!r.email || r.emails.length > 0, instagram: (r) => !!r.instagram_handle,
  linkedin: (r) => !!r.linkedin_url, facebook: (r) => !!r.facebook_url, youtube: (r) => !!r.youtube_url, tiktok: (r) => !!r.tiktok_handle,
};

/** The channels to tick: every one they have a link for, plus any already ticked. */
export function sendable(r: PersonRow): { key: string; label: string }[] {
  const sent = r.value_plan.sent_on ?? {};
  return [
    ...SENT_CHANNELS.filter((c) => has[c.key](r) || sent[c.key]).map((c) => ({ key: c.key as string, label: c.label })),
    ...r.links.map((l) => ({ key: `link:${l.url}`, label: l.label })),
  ];
}

export function PersonDrawer({ rows, id, mode, onClose, onPick, onRow }: {
  rows: PersonRow[]; id: string | null; mode: "list" | "pipeline";
  onClose: () => void; onPick: (id: string) => void; onRow: (r: PersonRow) => void;
}) {
  const i = rows.findIndex((r) => r.id === id);
  const r = i >= 0 ? rows[i] : null;
  const prev = i > 0 ? rows[i - 1] : null;
  const next = i >= 0 && i < rows.length - 1 ? rows[i + 1] : null;

  // ↑ / ↓ walk the list while nothing is being typed.
  useEffect(() => {
    if (!r) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowDown" && next) { e.preventDefault(); onPick(next.id); }
      if (e.key === "ArrowUp" && prev) { e.preventDefault(); onPick(prev.id); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [r, next, prev, onPick]);

  if (!r) return null;

  async function patch(b: Record<string, unknown>) {
    const res = await fetch(`/api/people/${r!.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    const d = await res.json();
    if (!res.ok) throw new Error(d.error ?? "Could not save");
    onRow({ ...r!, ...(d as PersonRow), account: r!.account, stage: r!.stage });
  }
  async function value(b: Record<string, unknown>) {
    const res = await fetch(`/api/people/${r!.id}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    const d = (await res.json()) as { plan?: ValuePlan; pointers?: Pointers; error?: string };
    if (!res.ok) throw new Error(d.error ?? "Could not save");
    onRow({ ...r!, value_plan: d.plan ?? r!.value_plan, pointers: d.pointers ?? r!.pointers });
  }

  const value_ = <ValueSection key={`v${r.id}`} r={r} value={value} patch={patch} />;
  const links = (
    <section>
      <div className="label-sm" style={{ marginBottom: 8 }}>Ways to reach them</div>
      <PasteBox key={`p${r.id}`} id={r.id} refreshed={(person) => onRow({ ...r, ...person, account: r.account, stage: r.stage })} />
      <LinksEditor person={r} patch={patch} />
    </section>
  );

  return (
    <Drawer open onClose={onClose} width={620}
      title={<span>{r.full_name ?? "Unnamed"}<span className="dim" style={{ fontSize: 13, fontWeight: 400, marginLeft: 8 }}>{i + 1} of {rows.length}</span></span>}
      footer={<>
        <Link className="btn" href={`/people/${r.id}`}>Full page <ArrowUpRight /></Link>
        <span style={{ flex: 1 }} />
        <Button onClick={() => prev && onPick(prev.id)} disabled={!prev} title="Previous (↑)"><ChevronUp /> Prev</Button>
        <Button variant="primary" onClick={() => next && onPick(next.id)} disabled={!next} title="Next (↓)">Next <ChevronDown /></Button>
      </>}>
      <div className="stack" style={{ gap: 18 }}>
        <div>
          <NameRow key={`n${r.id}`} r={r} patch={patch} />
          <PointerRow r={r} value={value} />
        </div>
        {!r.dream100 && r.tags.includes("candidate") && <CandidateBar r={r} patch={patch} />}
        {mode === "pipeline" ? <>{value_}{links}</> : <>{links}{value_}</>}
        <Messages key={`m${r.id}`} v={r.value_plan} />
      </div>
    </Drawer>
  );
}

/** Anything he found about them, in one box, sorted into the right fields (3 Nov 2026, Adam: "went into the person and added all the information there"). */
function PasteBox({ id, refreshed }: { id: string; refreshed: (p: PersonRow) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setNote(null);
    try {
      const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, action: "fill", text }) });
      const j = (await r.json().catch(() => ({}))) as { saved?: string[]; error?: string };
      if (!r.ok) { setNote(j.error ?? "Could not save. Try again."); return; }
      if (!j.saved?.length) { setNote("Nothing new in that. Paste an email, a number or a full link."); return; }
      setText("");
      setNote(`Saved ${j.saved.length === 1 ? "1 thing" : `${j.saved.length} things`} to the card.`);
      const d = await fetch(`/api/people/${id}`).then((x) => x.json()).catch(() => null) as { person?: PersonRow } | null;
      if (d?.person) refreshed(d.person);
    } finally { setBusy(false); }
  };
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ display: "flex", gap: 6, alignItems: "flex-start" }}>
        <textarea className="input" rows={2} style={{ flex: 1, fontSize: 13 }} placeholder="Found something? Paste it here: email, number, Instagram, Facebook or any link" value={text} onChange={(e) => setText(e.target.value)} />
        <Button small variant="primary" disabled={busy || !text.trim()} onClick={() => void save()}>Save</Button>
      </div>
      {note && <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{note}</div>}
    </div>
  );
}

/** Every message in their sequence: what went out, where and when, and what is still to come. Also on the person's card (ValueCard). */
export function Messages({ v, title = "Messages" }: { v: ValuePlan; title?: string }) {
  const c = v.cadence;
  if (!c?.steps?.length) return null;
  const day = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return (
    <section>
      <div className="label-sm" style={{ marginBottom: 8 }}>{title}</div>
      <div className="stack" style={{ gap: 8 }}>
        {c.steps.map((s, n) => {
          const out = Object.entries(c.done ?? {}).filter(([k, x]) => k.startsWith(`${n}:`) && !x.skipped).map(([k, x]) => `${CH_LABEL[k.split(":")[1] as Ch] ?? k.split(":")[1]} ${day(x.at)}`);
          return (
            <details key={n} open={n === 0 || out.length > 0} style={{ fontSize: 13 }}>
              <summary style={{ cursor: "pointer" }}><b>{stepLabel(n, c.steps.length)}</b> <span className="dim">{out.length ? `sent: ${out.join(", ")}` : "not sent yet"}</span></summary>
              <div style={{ whiteSpace: "pre-wrap", background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 10px", marginTop: 6 }}>{s.dm ?? s.email?.body ?? "No words for this step yet."}</div>
            </details>
          );
        })}
      </div>
    </section>
  );
}

/** Found overnight by the sourcer: one tap to take them onto the Dream 100, or to let them go. */
function CandidateBar({ r, patch }: { r: PersonRow; patch: (b: Record<string, unknown>) => Promise<void> }) {
  const rest = r.tags.filter((t) => t !== "candidate");
  return (
    <div className="banner info" style={{ margin: 0, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
      <span style={{ flex: "1 1 240px" }}>Found by the sourcer{r.pointers.note ? `: ${r.pointers.note}` : r.headline ? `: ${r.headline}` : "."}</span>
      <Button small onClick={() => void patch({ tags: [...rest, "rejected"] })}>Not a fit</Button>
      <Button small variant="primary" onClick={() => void patch({ dream100: true, tags: rest })}>Add to Dream 100</Button>
    </div>
  );
}

function NameRow({ r, patch }: { r: PersonRow; patch: (b: Record<string, unknown>) => Promise<void> }) {
  const [name, setName] = useState(r.full_name ?? "");
  const [company, setCompany] = useState(r.company ?? "");
  const box: React.CSSProperties = { border: "1px solid transparent", borderRadius: 8, background: "transparent", padding: "4px 6px", color: "var(--text)", outline: "none" };
  const save = (k: "full_name" | "company", v: string) => { if (v.trim() !== ((k === "full_name" ? r.full_name : r.company) ?? "")) void patch({ [k]: v }); };
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginLeft: -6 }}>
      <input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => save("full_name", name)} placeholder="Name" aria-label="Name"
        style={{ ...box, fontSize: 18, fontWeight: 600, flex: "1 1 220px" }} onFocus={(e) => (e.target.style.borderColor = "var(--line-2)")} />
      <input value={company} onChange={(e) => setCompany(e.target.value)} onBlur={() => save("company", company)} placeholder="Company" aria-label="Company"
        style={{ ...box, fontSize: 14, flex: "1 1 160px" }} onFocus={(e) => (e.target.style.borderColor = "var(--line-2)")} />
    </div>
  );
}

/** Face / buyer / money: the three-pointer scan, one tap each. Tapping the same answer clears it. */
function PointerRow({ r, value }: { r: PersonRow; value: (b: Record<string, unknown>) => Promise<void> }) {
  const p = r.pointers;
  const set = (k: "face" | "buyer" | "money", v: "yes" | "no") => void value({ pointers: { ...p, [k]: p[k] === v ? null : v } });
  return (
    <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 8, alignItems: "center" }}>
      {(["face", "buyer", "money"] as const).map((k) => (
        <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
          <span className="dim" style={{ fontSize: 12, textTransform: "capitalize", marginRight: 2 }}>{k}</span>
          <button type="button" className={`chip${p[k] === "yes" ? " on" : ""}`} style={p[k] === "yes" ? { borderColor: "var(--good)", color: "var(--good)" } : undefined} onClick={() => set(k, "yes")}>yes</button>
          <button type="button" className={`chip${p[k] === "no" ? " on" : ""}`} style={p[k] === "no" ? { borderColor: "var(--bad)", color: "var(--bad)" } : undefined} onClick={() => set(k, "no")}>no</button>
        </span>
      ))}
      {pointersFailed(p) && <Chip tone="bad">skip</Chip>}
    </div>
  );
}

const inl: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 3, whiteSpace: "nowrap" };

function ValueSection({ r, value, patch }: { r: PersonRow; value: (b: Record<string, unknown>) => Promise<void>; patch: (b: Record<string, unknown>) => Promise<void> }) {
  const v = r.value_plan;
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const sent = v.sent_on ?? {};
  const sells = v.channels?.sells || r.pointers.note?.match(/OFFER:\s*(.+)/)?.[1] || null;
  const reviewing = r.dream100 && ["queued", "preparing", "ready", "approved", "failed"].includes(v.status);

  async function notFit(reason: string) {
    setBusy("no");
    // say it at once: the two saves take a few seconds on the hosted hub (Adam, 30 Oct: "nothing happens when I click")
    setMsg(`Taking ${r.full_name} off the board (${reason.toLowerCase()})…`);
    try {
      // the reason stays on the card: a run of the same one means the sourcer needs fixing
      await value({ action: "no", plan: { feedback: `Not a fit: ${reason}` } });
      await patch({ tags: [...r.tags.filter((t) => t !== "candidate"), "rejected"] });
      setMsg(`${r.full_name} is off the board (${reason.toLowerCase()}).`);
    } finally { setBusy(null); }
  }

  async function prepare() {
    setBusy("prep"); setMsg(null);
    const res = await fetch(`/api/people/${r.id}/value`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    setMsg(res.ok ? "Queued for the Mac: the clip, the leaks and the message land here." : "Could not queue.");
    setBusy(null);
  }

  return (
    <section>
      <div className="label-sm" style={{ marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
        Value <Chip tone="dim">{VALUE_STATUS_LABEL[v.status]}</Chip>
      </div>
      {v.poster_url || v.asset_url || v.page_slug || v.message ? (
        <div className="stack" style={{ gap: 10 }}>
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
            {v.asset_url ? (
              // the review IS the clip (29 Oct 2026): watch it here, the person and the cut in one go
              <video key={v.asset_url} src={v.asset_url} poster={v.poster_url ?? undefined} controls playsInline preload="none"
                style={{ flex: "0 0 auto", width: 200, height: 356, objectFit: "cover", borderRadius: 12, border: "1px solid var(--line)", background: "#000" }} />
            ) : v.poster_url && (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={v.poster_url} alt="" style={{ width: 84, height: 150, objectFit: "cover", borderRadius: 10, border: "1px solid var(--line)" }} />
            )}
            <div className="stack" style={{ gap: 6, minWidth: 0, flex: 1 }}>
              {v.clip_note && <div className="banner gold" style={{ margin: 0, fontSize: 13 }}>{v.clip_note}</div>}
              {sells && <div style={{ fontSize: 13 }}><span className="dim">Sells: </span>{sells}</div>}
              {v.hook && <div style={{ fontWeight: 600 }}>{v.hook}</div>}
              <div style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 13 }}>
                {v.asset_url && <a href={v.asset_url} target="_blank" rel="noreferrer" style={inl}>Clip <ArrowUpRight size={12} /></a>}
                {v.page_slug && <a href={`/v/${v.page_slug}`} target="_blank" rel="noreferrer" style={inl}>Value page <ArrowUpRight size={12} /></a>}
                {!!v.loom_outline?.length && <a href={`/loom/${r.id}`} target="_blank" rel="noreferrer" style={inl}>Loom card <ArrowUpRight size={12} /></a>}
              </div>
              {v.message?.body && (
                <div style={{ fontSize: 13, whiteSpace: "pre-wrap", background: "var(--bg)", border: "1px solid var(--line)", borderRadius: 10, padding: "8px 10px", maxHeight: 160, overflow: "auto" }}>{v.message.body}</div>
              )}
              {v.message?.body && (
                <Button small onClick={() => { void navigator.clipboard.writeText(v.message!.body); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
                  {copied ? <><Check /> Copied</> : <><Copy /> Copy message</>}
                </Button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="dim" style={{ fontSize: 13, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          Nothing made yet.
          {!pointersFailed(r.pointers) && ["queued", "failed"].includes(v.status) && <Button small onClick={() => void prepare()} disabled={busy === "prep"}><Sparkles /> Prepare value</Button>}
        </div>
      )}
      {msg && <div className="banner info" style={{ marginTop: 8 }}>{msg}</div>}
      {reviewing && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: 10, fontSize: 12 }}>
          <span className="dim">Not a fit:</span>
          {["Sells nothing", "Too small", "Wrong niche", "A woman", "Agency / B2B", "Other"].map((why) => (
            <button key={why} type="button" className="chip" disabled={busy === "no"} style={busy === "no" ? { opacity: 0.5 } : undefined} onClick={() => void notFit(why)}>{why}</button>
          ))}
        </div>
      )}

      {v.status === "sent" && (
        <div style={{ marginTop: 10 }}>
          <Button small variant="primary" disabled={busy === "yes"} onClick={async () => { setBusy("yes"); try { await value({ action: "yes" }); setMsg("On the Looms tab now: record their Loom."); } finally { setBusy(null); } }}>
            They said yes → Looms
          </Button>
        </div>
      )}
      {["ready", "approved", "sent", "failed"].includes(v.status) || Object.keys(sent).length ? (
        <>
          <div className="label-sm" style={{ margin: "14px 0 6px" }}>Send it everywhere they look</div>
          <SendPanel r={r} tick={(key, on) => value({ action: "sent_on", channel: key, on })} />
        </>
      ) : null}
    </section>
  );
}
