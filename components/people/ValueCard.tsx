"use client";

// Everything Adam does for one Dream 100 person, on the person, in one panel (27 Oct 2026):
// "I just want to go on to my Dream 100, click on Robin Pryce, and then I have everything there."
//
//   left   THEIR PAGE: the short headline, the Loom link, the video he made (upload or link), the
//          page link. Each save republishes at once; the first save creates the page.
//   right  THE ASK and where it stands (approve, sent, yes, booked), then the edit brief: the moment
//          from their own video to cut in Resolve, and the Loom outline.
//   top    the three pointers, one line.
//   28 Oct the leak audit (what Adam found, the measured facts), the bio from his 08 prompt with all
//          its variations, and the pinned reel from his 12 prompt, all on the page they get.

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, ExternalLink, Upload, Sparkles, RefreshCw } from "lucide-react";
import { Button, Chip, Input, Textarea } from "@/components/hub";
import { POINTERS, VALUE_STATUS_LABEL, nextStep, pointersFailed, type Pointers, type ValuePlan } from "@/lib/value-plan";
import { VIDEO_ASPECTS, averageScore } from "@/lib/video-audit";
import { isV2Page } from "@/lib/loom-version";
import { isCurrentNotes } from "@/lib/loom-notes";
import { Messages } from "@/components/people/PersonDrawer";

type State = { plan: ValuePlan; pointers: Pointers; page_url: string | null };

export function statusTone(s: ValuePlan["status"]): "hot" | "up" | "flat" | "down" {
  if (s === "ready" || s === "loom_owed" || s === "yes") return "hot";
  if (s === "approved" || s === "page_live" || s === "booked") return "up";
  if (s === "failed" || s === "no") return "down";
  return "flat";
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const chipTone = (s: ValuePlan["status"]) => (statusTone(s) === "hot" ? "gold" : statusTone(s) === "up" ? "good" : statusTone(s) === "down" ? "bad" : "dim");

/** version: the person's updated_at. When it moves (the Conversation box, the Mac), the card reads the plan again, so the status is never old;
 *  a box he is typing in keeps his words. */
export function ValueCard({ personId, firstName, onChange, version }: { personId: string; firstName?: string | null; onChange?: () => void; version?: string | null }) {
  const [st, setSt] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "info" | "bad"; text: string } | null>(null);
  const [headline, setHeadline] = useState("");
  const [loom, setLoom] = useState("");
  const [video, setVideo] = useState("");
  const [note, setNote] = useState("");
  const [prof, setProf] = useState<{ name: string; bio: string; link: string }>({ name: "", bio: "", link: "" });
  const [copied, setCopied] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const stRef = useRef<State | null>(null);

  const load = useCallback(async (soft = false) => {
    const res = await fetch(`/api/people/${personId}/value`);
    const d = await res.json();
    if (!res.ok) return;
    const was = soft ? stRef.current : null;
    stRef.current = d;
    setSt(d);
    // soft: a box he changed and didn't save yet keeps what he typed
    const keep = <T,>(next: T, old: T) => (cur: T) => (was && cur !== old ? cur : next);
    const loomOf = (p?: ValuePlan | null) => (p?.loom_id ? `https://www.loom.com/share/${p.loom_id}` : "");
    const profOf = (p?: ValuePlan | null) => ({ name: p?.profile_copy?.name ?? "", bio: p?.profile_copy?.bio ?? "", link: p?.profile_copy?.link ?? "" });
    setHeadline(keep(d.plan?.headline ?? "", was?.plan.headline ?? ""));
    setLoom(keep(loomOf(d.plan), loomOf(was?.plan)));
    setVideo(keep(d.plan?.asset_url ?? "", was?.plan.asset_url ?? ""));
    setNote(keep(d.pointers?.note ?? "", was?.pointers.note ?? ""));
    setProf((cur) => {
      const old = profOf(was?.plan);
      return was && (cur.name !== old.name || cur.bio !== old.bio || cur.link !== old.link) ? cur : profOf(d.plan);
    });
  }, [personId]);
  useEffect(() => { void load(stRef.current !== null); }, [load, version]);

  async function patch(body: Record<string, unknown>, tag: string, done?: string) {
    setBusy(tag); setMsg(null);
    try {
      const res = await fetch(`/api/people/${personId}/value`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not save");
      await load(); onChange?.();
      if (done) setMsg({ tone: "info", text: done });
      return d;
    } catch (e) { setMsg({ tone: "bad", text: e instanceof Error ? e.message : "Could not save" }); }
    finally { setBusy(null); }
  }
  const savePage = (fields: { headline?: string; loom?: string; video_url?: string; profile?: { name: string; bio: string; link: string } }, tag: string) => patch({ page: fields }, tag, "Saved. The page is live.");

  async function uploadVideo(file: File) {
    setBusy("upload"); setMsg({ tone: "info", text: `Uploading ${file.name}…` });
    try {
      const res = await fetch(`/api/people/${personId}/value/upload`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName: file.name, size: file.size, type: file.type }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not start the upload");
      const put = await fetch(d.signedUrl, { method: "PUT", body: file, headers: { "content-type": file.type || "video/mp4", "x-upsert": "true" } });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);
      setVideo(d.publicUrl);
      await savePage({ video_url: d.publicUrl }, "upload");
    } catch (e) { setMsg({ tone: "bad", text: e instanceof Error ? e.message : "Upload failed" }); setBusy(null); }
  }
  async function prepare(force = false) {
    setBusy("prepare"); setMsg(null);
    try {
      const res = await fetch(`/api/people/${personId}/value`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not queue");
      setMsg({ tone: "info", text: d.started ? "Preparing on the Mac now. The brief and the message land here in a few minutes." : "Queued for the Mac worker." });
      await load();
    } catch (e) { setMsg({ tone: "bad", text: e instanceof Error ? e.message : "Could not queue" }); }
    finally { setBusy(null); }
  }
  // a no is undone where it was made (/api/send): their old status comes back and the block on their email comes off
  async function undoNo() {
    setBusy("undo"); setMsg(null);
    try {
      const res = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: personId, action: "no_undo" }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((d as { error?: string }).error ?? "Could not put them back");
      await load(); onChange?.();
      setMsg({ tone: "info", text: "Back where they were." });
    } catch (e) { setMsg({ tone: "bad", text: e instanceof Error ? e.message : "Could not put them back" }); }
    finally { setBusy(null); }
  }
  async function copy(key: string, text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(null), 1500); } catch {}
  }

  if (!st) return <section className="panel"><div className="panel-pad dim">Loading…</div></section>;
  const { plan, pointers, page_url } = st;
  const failed = pointersFailed(pointers);
  const s = plan.status;
  const placeholder = `${firstName || "Namn"}, det här är till dig.`;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Dream 100</h2>
        <div className="panel-right"><Chip tone={chipTone(s)} on>{VALUE_STATUS_LABEL[s]}</Chip></div>
      </div>
      <div className="panel-pad" style={{ paddingTop: 10 }}>
        <p style={{ margin: "0 0 10px", fontWeight: 600 }}>{nextStep(plan, pointers)}</p>
        {msg && <div className={`banner ${msg.tone}`} style={{ marginBottom: 10 }}>{msg.text}</div>}

        {/* the scan, one line */}
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", alignItems: "center", marginBottom: 6 }}>
          {POINTERS.map((p) => (
            <span key={p.key} title={p.hint} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
              {p.label}
              <span className="fit-toggle" role="group" aria-label={p.label}>
                <button type="button" className={`t yes${pointers[p.key] === "yes" ? " on" : ""}`} onClick={() => void patch({ pointers: { [p.key]: pointers[p.key] === "yes" ? null : "yes" } }, "p")}>Yes</button>
                <button type="button" className={`t no${pointers[p.key] === "no" ? " on" : ""}`} onClick={() => void patch({ pointers: { [p.key]: pointers[p.key] === "no" ? null : "no" } }, "p")}>No</button>
              </span>
            </span>
          ))}
        </div>
        <Input value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => { if (note !== (pointers.note ?? "")) void patch({ pointers: { note } }, "note"); }} placeholder="What you saw: the face, the buyer, the sign of money." />
        {failed && <div className="banner bad" style={{ marginTop: 8 }}>A pointer is a no. Skip them, whatever else looks exciting.</div>}

        <div className="grid g-2" style={{ gap: 20, marginTop: 16, alignItems: "start" }}>
          {/* ── THEIR PAGE ─────────────────────────────────────────────── */}
          <div className="stack" style={{ gap: 10 }}>
            <div className="label-sm">Their page</div>
            <label className="dim" style={{ fontSize: 12 }}>Headline (short)</label>
            <div style={{ display: "flex", gap: 8 }}>
              <Input value={headline} onChange={(e) => setHeadline(e.target.value)} placeholder={placeholder} style={{ flex: 1 }} />
              {headline !== (plan.headline ?? "") && <Button small onClick={() => void savePage({ headline }, "h")} disabled={!!busy}>Save</Button>}
            </div>

            <label className="dim" style={{ fontSize: 12 }}>Loom link</label>
            <div style={{ display: "flex", gap: 8 }}>
              <Input value={loom} onChange={(e) => setLoom(e.target.value)} onPaste={(e) => { const v = e.clipboardData.getData("text"); if (/loom\.com\//.test(v)) setTimeout(() => void savePage({ loom: v }, "loom"), 0); }} placeholder="Paste the Loom share link" style={{ flex: 1 }} />
              {loom !== (plan.loom_id ? `https://www.loom.com/share/${plan.loom_id}` : "") && <Button small onClick={() => void savePage({ loom }, "loom")} disabled={!!busy}>Save</Button>}
            </div>

            <label className="dim" style={{ fontSize: 12 }}>Your video for them</label>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Input value={video} onChange={(e) => setVideo(e.target.value)} placeholder="Upload, or paste a Drive / YouTube link" style={{ flex: 1, minWidth: 200 }} />
              {video !== (plan.asset_url ?? "") && <Button small onClick={() => void savePage({ video_url: video }, "video")} disabled={!!busy}>Save</Button>}
              <Button small onClick={() => fileRef.current?.click()} disabled={!!busy}><Upload /> {busy === "upload" ? "Uploading…" : "Upload"}</Button>
              <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadVideo(f); e.target.value = ""; }} />
            </div>
            {plan.asset_url && /\.(mp4|mov|webm|m4v)(\?|$)/i.test(plan.asset_url) && (
              <video controls playsInline preload="metadata" src={plan.asset_url} style={{ width: 150, aspectRatio: "9 / 16", background: "#000", borderRadius: 8, border: "1px solid var(--line)" }} />
            )}

            <label className="dim" style={{ fontSize: 12 }}>{isV2Page(plan.loom_version) ? "Their new bio (its own box near the top of the page, with Copy buttons)" : "Their bio (on the page, on their Instagram's card, when that account has 1,000+ followers)"}</label>
            <Input value={prof.name} onChange={(e) => setProf({ ...prof, name: e.target.value })} placeholder="Name field: Name | what they do" />
            <Textarea value={prof.bio} onChange={(e) => setProf({ ...prof, bio: e.target.value })} placeholder="Bio, 3 to 4 short lines" style={{ minHeight: 84 }} />
            {plan.profile_copy?.short && <span className="dim" style={{ fontSize: 12, whiteSpace: "pre-wrap" }}>Shorter version: {plan.profile_copy.short}</span>}
            {plan.profile_copy?.variations && (
              <details>
                <summary style={{ cursor: "pointer", fontSize: 12 }} className="dim">Every variation from your 08 Instagram Profile prompt (paste one above to swap)</summary>
                <div style={{ whiteSpace: "pre-wrap", fontSize: 12, marginTop: 6, maxHeight: 320, overflow: "auto", border: "1px solid var(--line)", borderRadius: 8, padding: 10 }}>{plan.profile_copy.variations}</div>
              </details>
            )}
            <div style={{ display: "flex", gap: 8 }}>
              <Input value={prof.link} onChange={(e) => setProf({ ...prof, link: e.target.value })} placeholder="Link" style={{ flex: 1 }} />
              {(prof.name !== (plan.profile_copy?.name ?? "") || prof.bio !== (plan.profile_copy?.bio ?? "") || prof.link !== (plan.profile_copy?.link ?? "")) && <Button small onClick={() => void savePage({ profile: prof }, "prof")} disabled={!!busy}>Save</Button>}
            </div>

            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
              {page_url ? (
                <>
                  <a className="btn primary" href={`${page_url}?preview=1`} target="_blank" rel="noreferrer" title="Opens with a placeholder where the Loom goes; the link you copy has none"><ExternalLink /> Open their page</a>
                  <Button onClick={() => void copy("u", page_url)}>{copied === "u" ? <><Check /> Copied</> : <><Copy /> Copy link</>}</Button>
                </>
              ) : (
                <Button onClick={() => void savePage({}, "create")} disabled={!!busy}>Create the page</Button>
              )}
            </div>
            {page_url && !plan.loom_id && <span className="dim" style={{ fontSize: 12 }}>No Loom yet. The page you open shows a placeholder box; the link you send shows nothing there until you paste one.</span>}
          </div>

          {/* ── THE ASK + THE BRIEF ────────────────────────────────────── */}
          <div className="stack" style={{ gap: 10 }}>
            <div className="label-sm">The ask{plan.message ? ` · ${plan.message.channel.replace("_dm", "").replace("_", " ")}` : ""}</div>
            {plan.message ? (
              <>
                {plan.message.subject && <b style={{ fontSize: 13 }}>{plan.message.subject}</b>}
                <div style={{ whiteSpace: "pre-wrap", fontSize: 14, border: "1px solid var(--line)", borderRadius: 10, padding: 12, background: "var(--panel-2)" }}>{plan.message.body}</div>
                {/* sending lives on Send today, and what they answered (yes, no, booked) in the Conversation box above: no buttons for those here */}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Button small onClick={() => void copy("m", plan.message!.body)}>{copied === "m" ? <><Check /> Copied</> : <><Copy /> Copy</>}</Button>
                </div>
                {plan.after_yes && ["sent", "yes", "loom_owed"].includes(s) && (
                  <div style={{ fontSize: 13 }}>
                    <span className="dim">After the yes: </span>{plan.after_yes.body}{" "}
                    <button type="button" className="chip" onClick={() => void copy("a", plan.after_yes!.body)}>{copied === "a" ? "Copied" : "Copy"}</button>
                  </div>
                )}
              </>
            ) : (
              <p className="dim" style={{ margin: 0 }}>No message yet.</p>
            )}

            {plan.audit && (
              <details open={s === "ready"}>
                <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>What you found · {plan.audit.leaks.length} leaks{plan.audit.scraped_at ? ` · scraped ${plan.audit.scraped_at.slice(0, 10)}` : ""}</summary>
                <div className="stack" style={{ gap: 8, marginTop: 8, fontSize: 13 }}>
                  {plan.audit.works && <span><span className="dim">Works: </span>{plan.audit.works}</span>}
                  {plan.audit.leaks.map((l, i) => (
                    <div key={i} style={{ borderLeft: "2px solid var(--line-2, var(--line))", paddingLeft: 10 }}>
                      <b>{i + 1}. {l.title}</b>
                      <div className="dim">{l.saw}</div>
                      {l.fix && <div>→ {l.fix}</div>}
                    </div>
                  ))}
                  {!!plan.audit.facts?.length && <ul className="dim" style={{ margin: "2px 0 0 18px", padding: 0, fontSize: 12 }}>{plan.audit.facts.map((f, i) => <li key={i}>{f}</li>)}</ul>}
                  {plan.audit.buyer && <span className="dim" style={{ fontSize: 12 }}>Their buyer: {plan.audit.buyer}</span>}
                </div>
              </details>
            )}
            {/* Gemini watched their latest videos (9 Nov 2026): the fix first, each video one click away. Open on the card while the Loom is owed. */}
            {plan.video_audit && (
              <details open={s === "yes" || s === "loom_owed"}>
                <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>Their videos · {plan.video_audit.videos.length} watched by Gemini · {averageScore(plan.video_audit)}/10</summary>
                <div className="stack" style={{ gap: 6, marginTop: 8, fontSize: 13 }}>
                  <div style={{ borderLeft: "2px solid var(--line-2, var(--line))", paddingLeft: 10 }}>
                    {plan.video_audit.verdict.map((l, i) => <div key={i} style={i === 0 ? { fontWeight: 600 } : undefined}>{l}</div>)}
                  </div>
                  {plan.video_audit.videos.map((v, i) => (
                    <details key={i}>
                      <summary className="dim" style={{ cursor: "pointer", fontSize: 12 }}><b>{v.score}/10</b> · {v.date ? v.date.slice(0, 10) : v.platform === "youtube" ? "YouTube" : "Reel"}{v.title ? ` · ${v.title.slice(0, 50)}` : ""}</summary>
                      <div className="stack" style={{ gap: 2, margin: "4px 0 0 12px", fontSize: 12 }}>
                        {VIDEO_ASPECTS.map(([k, label]) => <span key={k}><span className="dim">{label}: </span>{v[k]}</span>)}
                        <a href={v.url} target="_blank" rel="noreferrer"><ExternalLink size={12} /> Open the video</a>
                      </div>
                    </details>
                  ))}
                </div>
              </details>
            )}
            {plan.pinned && (
              <details>
                <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>Their pinned reel · {plan.pinned.title}</summary>
                <div style={{ whiteSpace: "pre-wrap", fontSize: 13, marginTop: 8 }}>{plan.pinned.script}</div>
              </details>
            )}
            {plan.brief && (
              <details open={s === "ready" && !plan.asset_url && !plan.audit}>
                <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>The moment to cut · {fmt(plan.brief.start)}–{fmt(plan.brief.end)}</summary>
                <div className="stack" style={{ gap: 6, marginTop: 8, fontSize: 13 }}>
                  <a href={plan.brief.source_url} target="_blank" rel="noreferrer"><ExternalLink size={12} /> {plan.brief.title} at {fmt(plan.brief.start)}</a>
                  {plan.hook && <b>{plan.hook}</b>}
                  <span className="dim" style={{ whiteSpace: "pre-wrap" }}>{plan.brief.text}</span>
                  {plan.brief.why && <span className="dim">Why: {plan.brief.why}</span>}
                </div>
              </details>
            )}
            {/* only notes in his script as it is today: a card from before a yes can hold an older one, which is written again at the yes */}
            {(plan.loom_id ? !!plan.loom_outline?.length : isCurrentNotes(plan.loom_outline)) && (
              <details>
                <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600 }}>What to say in the Loom</summary>
                <ul style={{ margin: "8px 0 0 18px", padding: 0, fontSize: 13 }}>{(plan.loom_outline ?? []).map((l, i) => <li key={i} style={{ marginBottom: 4 }}>{l}</li>)}</ul>
              </details>
            )}
          </div>
        </div>

        {/* the rounds: what went out, on which platform, when */}
        {!!plan.cadence?.steps?.length && <div style={{ marginTop: 16, borderTop: "1px solid var(--line)", paddingTop: 12 }}><Messages v={plan} title="What went out, where and when" /></div>}

        <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap", borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          {(s === "queued" || s === "failed") && <Button small variant="primary" onClick={() => void prepare(false)} disabled={!!busy}><Sparkles /> Prepare value</Button>}
          {s === "preparing" && <Button small onClick={() => void load()}><RefreshCw /> Preparing… reload</Button>}
          {/* only before anything went out: after that, redoing or skipping would undo work already sent */}
          {(s === "ready" || s === "approved") && <Button small variant="ghost" onClick={() => void prepare(true)} disabled={!!busy} title="Scrape again, redo the leaks, the bio, the pinned reel, the moment and the message">Redo everything</Button>}
          {plan.error && <span className="dim" style={{ fontSize: 12 }}>{plan.error}</span>}
          <span style={{ flex: 1 }} />
          {["queued", "ready", "approved", "failed"].includes(s) && <Button small variant="ghost" onClick={() => void patch({ action: "skipped" }, "skip")} disabled={!!busy}>Skip for now</Button>}
          {s === "skipped" && <Button small variant="ghost" onClick={() => void patch({ action: "requeue" }, "requeue")} disabled={!!busy}>Back in the queue</Button>}
          {s === "no" && <Button small variant="ghost" onClick={() => void undoNo()} disabled={!!busy}>They didn&apos;t say no: put them back</Button>}
        </div>
      </div>
    </section>
  );
}
