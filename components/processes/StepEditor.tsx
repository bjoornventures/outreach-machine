"use client";

// One step of a process, edited in place (30 Oct 2026): its name, who does it, whether it is a review step for Adam,
// how it works, the rules, the examples. Steps the machine reads (a key) keep their extras: the qualify floors, the
// channel order + Chrome profiles, the message templates, the follow-ups, and "Rewrite for everyone in Ready".

import { useEffect, useState } from "react";
import { Plus, Trash2, RefreshCw } from "lucide-react";
import { Button, Input, Textarea } from "@/components/hub";
import type { Example, SeqStep } from "@/lib/playbook";
import type { ProcessStep, Who } from "@/lib/processes";
import { ALL_CHANNELS, DEFAULT_ORDER, DEFAULT_PROFILES, CH_LABEL, type Ch } from "@/lib/cadence";
import { FEEDS, DEFAULT_FLOORS } from "@/lib/process-meta";

export function StepEditor({ step: row, onSaved, onDelete }: { step: ProcessStep; onSaved: (s: ProcessStep) => void; onDelete: () => void }) {
  const s = { key: row.key, feeds: row.key ? FEEDS[row.key] ?? null : null };
  const defaults = DEFAULT_FLOORS;
  const [title, setTitle] = useState(row.title);
  const [who, setWho] = useState<Who>(row.who);
  const [review, setReview] = useState(row.review);
  const [how, setHow] = useState(row.how);
  const [text, setText] = useState(row.instructions);
  const [examples, setExamples] = useState<Example[]>(row.examples);
  const [sequence, setSequence] = useState<SeqStep[]>(row.sequence);
  const [rev, setRev] = useState(String(row.numbers?.min_revenue_sek ?? defaults?.min_revenue_sek ?? ""));
  const [aud, setAud] = useState(String(row.numbers?.min_audience ?? defaults?.min_audience ?? ""));
  const [en, setEn] = useState({
    min_revenue_usd: String(row.numbers?.min_revenue_usd ?? defaults.min_revenue_usd),
    min_audience_en: String(row.numbers?.min_audience_en ?? defaults.min_audience_en), max_audience_en: String(row.numbers?.max_audience_en ?? defaults.max_audience_en),
  });
  const [tsv, setTsv] = useState(row.templates?.sv ?? "");
  const [ten, setTen] = useState(row.templates?.en ?? "");
  const [subSv, setSubSv] = useState(row.templates?.subject_sv ?? "Din nästa video är klar att posta");
  const [subEn, setSubEn] = useState(row.templates?.subject_en ?? "Your next video is ready to post");
  const [profiles, setProfiles] = useState<Partial<Record<Ch | "instagram_old", string>>>(row.numbers?.profiles ?? DEFAULT_PROFILES);
  const [chrome, setChrome] = useState<{ dir: string; name: string; user: string }[] | null>(null);
  useEffect(() => {
    if (s.key !== "send") return;
    // the Chrome profiles live on the Mac: the worker reads them
    fetch("http://127.0.0.1:3007/api/local/chrome").then((r) => r.json()).then((j) => setChrome(j.profiles ?? [])).catch(() => setChrome([]));
  }, [s.key]);
  // channels added later (X, Community) join the saved order at the end
  const [order, setOrder] = useState<Ch[]>(row.numbers?.channel_order?.length ? [...row.numbers.channel_order, ...ALL_CHANNELS.filter((c) => !row.numbers.channel_order!.includes(c))] : DEFAULT_ORDER);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function save() {
    setBusy(true); setNote(null);
    try {
      const res = await fetch(`/api/process-steps/${row.id}`, { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, who, review, how, instructions: text, examples, sequence, ...(s.key === "qualify" ? { numbers: { min_revenue_sek: Number(rev), min_audience: Number(aud), min_revenue_usd: Number(en.min_revenue_usd), min_audience_en: Number(en.min_audience_en), max_audience_en: Number(en.max_audience_en) } } : {}), ...(s.key === "send" ? { numbers: { ...row.numbers, channel_order: order, profiles } } : {}), ...(s.key === "message" ? { templates: { sv: tsv, en: ten, subject_sv: subSv, subject_en: subEn } } : {}) }) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not save");
      onSaved(d.step as ProcessStep);
      setNote(s.feeds ? `Saved. The Mac reads this into ${s.feeds} from now on.` : "Saved. Claude follows these rules for this step.");
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not save"); }
    finally { setBusy(false); }
  }

  async function rewriteAll() {
    if (!window.confirm("Write the first message, the email and the Loom pointers again for everyone in Ready to send, with the rules on this page? Save first if you changed anything.")) return;
    setBusy(true);
    try {
      const res = await fetch("/api/playbook", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "rewrite" }) });
      const d = await res.json();
      setNote(res.ok ? `${d.queued} people queued for new words on the Mac (about a minute each, before the next clip).` : d.error ?? "Could not queue");
    } finally { setBusy(false); }
  }

  const ex = (i: number, p: Partial<Example>) => setExamples((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const sq = (i: number, p: Partial<SeqStep>) => setSequence((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));

  return (
    <div className="stack" style={{ gap: 14 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <Input value={title} onChange={(e) => setTitle(e.target.value)} style={{ flex: "1 1 240px", fontWeight: 600, fontSize: 15 }} aria-label="Step name" />
        <select className="input" value={who} onChange={(e) => setWho(e.target.value as Who)} style={{ width: 130 }} title="Who does this step">
          {(["Mac", "Mac + you", "You"] as Who[]).map((w) => <option key={w} value={w}>{w === "Mac" ? "Mac (automated)" : w}</option>)}
        </select>
        <label style={{ fontSize: 13, display: "inline-flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} /> Review step for you</label>
      </div>

      <div>
        <div className="label-sm" style={{ marginBottom: 6 }}>How it works (the steps, in plain words)</div>
        <Textarea value={how} onChange={(e) => setHow(e.target.value)} rows={5} placeholder="What happens in this step, one line each: what is done, with what tool, by whom" />
      </div>

      {s.key === "qualify" && (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
          <label style={{ fontSize: 13 }}><div className="label-sm">Revenue floor (SEK a year)</div>
            <Input type="number" value={rev} onChange={(e) => setRev(e.target.value)} style={{ width: 170 }} /></label>
          <label style={{ fontSize: 13 }}><div className="label-sm">Audience floor (biggest channel)</div>
            <Input type="number" value={aud} onChange={(e) => setAud(e.target.value)} style={{ width: 170 }} /></label>
          {([["min_revenue_usd", "English: revenue floor (USD a year)"], ["max_audience_en", "English: audience ceiling"], ["min_audience_en", "English: audience floor (only if revenue is unknown)"]] as const).map(([k, label]) => (
            <label key={k} style={{ fontSize: 13 }}><div className="label-sm">{label}</div>
              <Input type="number" value={en[k]} onChange={(e) => setEn((x) => ({ ...x, [k]: e.target.value }))} style={{ width: 170 }} /></label>
          ))}
        </div>
      )}

      <div>
        <div className="label-sm" style={{ marginBottom: 6 }}>Rules (what always / never; Claude follows these{s.feeds ? `, and the Mac reads them into ${s.feeds}` : ""})</div>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6}
          placeholder={s.feeds ? "Write it like you would tell an assistant: what to do, what never to do, the tone, the length…" : "Notes for this step (how you do it, what to remember)"} />
      </div>

      {s.key === "message" && (
        <div>
          <div className="label-sm" style={{ marginBottom: 6 }}>Exact words (used as written: {"{name}"} first name · {"{video}"} their video · {"{link}"} the clip link, its line drops where the video goes as a file · {"{cta}"} the ask, per channel)</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <Textarea value={tsv} onChange={(e) => setTsv(e.target.value)} rows={9} placeholder="Swedish" />
            <Textarea value={ten} onChange={(e) => setTen(e.target.value)} rows={9} placeholder="English" />
          </div>
          <div className="label-sm" style={{ margin: "10px 0 6px" }}>Email subject (the email is the same message, with the link)</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <Input value={subSv} onChange={(e) => setSubSv(e.target.value)} placeholder="Swedish subject" />
            <Input value={subEn} onChange={(e) => setSubEn(e.target.value)} placeholder="English subject" />
          </div>
        </div>
      )}

      {(s.key === "followups" || s.key === "reply") && (
        <div className="dim" style={{ fontSize: 13 }}>The words and the days are on the <a href="/people/followups" style={{ textDecoration: "underline" }}>Follow-ups page</a>, both kinds in one place.</div>
      )}

      {s.key === "send" && (
        <div>
          <div className="label-sm" style={{ marginBottom: 6 }}>Channel order (first goes first; a person gets only the channels they have) and the Chrome profile each one opens in</div>
          {chrome && !chrome.length && <div className="dim" style={{ fontSize: 12, marginBottom: 6 }}>The Mac worker is not reachable from here, so the profile list is empty. Links open where the hub is until it is.</div>}
          <div className="stack" style={{ gap: 4, maxWidth: 520 }}>
            {order.map((c, i) => (
              <div key={c} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <span style={{ width: 18, fontSize: 12 }} className="dim">{i + 1}.</span>
                <span style={{ flex: 1, fontSize: 14 }}>{CH_LABEL[c]}</span>
                <select className="input" style={{ width: 190, fontSize: 12, padding: "3px 6px" }} value={profiles[c] ?? ""} title="The Chrome profile this channel opens in"
                  onChange={(e) => setProfiles((p) => ({ ...p, [c]: e.target.value || undefined }))}>
                  <option value="">Open where the hub is</option>
                  {(chrome ?? []).map((p) => <option key={p.dir} value={p.dir}>{p.name}{p.user ? ` · ${p.user}` : ""}</option>)}
                  {profiles[c] && !(chrome ?? []).some((p) => p.dir === profiles[c]) && <option value={profiles[c]}>{profiles[c]}</option>}
                </select>
                <Button small variant="ghost" disabled={i === 0} onClick={() => setOrder((o) => { const n = [...o]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; return n; })}>↑</Button>
                <Button small variant="ghost" disabled={i === order.length - 1} onClick={() => setOrder((o) => { const n = [...o]; [n[i + 1], n[i]] = [n[i], n[i + 1]]; return n; })}>↓</Button>
              </div>
            ))}
            {/* people he already talked to on his old account: no message request there (2 Nov 2026) */}
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <span style={{ width: 18 }} />
              <span style={{ flex: 1, fontSize: 14 }}>Instagram, old account</span>
              <select className="input" style={{ width: 190, fontSize: 12, padding: "3px 6px" }} value={profiles.instagram_old ?? ""} title="The Chrome profile your old Instagram account is logged in on"
                onChange={(e) => setProfiles((p) => ({ ...p, instagram_old: e.target.value || undefined }))}>
                <option value="">Not set</option>
                {(chrome ?? []).map((p) => <option key={p.dir} value={p.dir}>{p.name}{p.user ? ` · ${p.user}` : ""}</option>)}
              </select>
            </div>
          </div>
        </div>
      )}

      {(
        <div>
          <div className="label-sm" style={{ marginBottom: 6 }}>Examples</div>
          <div className="stack" style={{ gap: 8 }}>
            {examples.map((x, i) => (
              <div key={i} style={{ border: `1px solid ${x.kind === "good" ? "var(--good)" : "var(--bad)"}`, borderRadius: 10, padding: 8 }} className="stack">
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <button type="button" className={`chip${x.kind === "good" ? " on" : ""}`} onClick={() => ex(i, { kind: "good" })} style={x.kind === "good" ? { borderColor: "var(--good)", color: "var(--good)" } : undefined}>Do this</button>
                  <button type="button" className={`chip${x.kind === "bad" ? " on" : ""}`} onClick={() => ex(i, { kind: "bad" })} style={x.kind === "bad" ? { borderColor: "var(--bad)", color: "var(--bad)" } : undefined}>Never this</button>
                  <span style={{ flex: 1 }} />
                  <Button small variant="ghost" onClick={() => setExamples((xs) => xs.filter((_, j) => j !== i))} title="Remove"><Trash2 size={14} /></Button>
                </div>
                <Textarea value={x.text} onChange={(e) => ex(i, { text: e.target.value })} rows={4} placeholder="Paste the example" />
                <Input value={x.note ?? ""} onChange={(e) => ex(i, { note: e.target.value })} placeholder="Why (optional)" />
              </div>
            ))}
            <div style={{ display: "flex", gap: 6 }}>
              <Button small onClick={() => setExamples((xs) => [...xs, { kind: "good", text: "", note: "" }])}><Plus size={13} /> Good example</Button>
              <Button small onClick={() => setExamples((xs) => [...xs, { kind: "bad", text: "", note: "" }])}><Plus size={13} /> Bad example</Button>
            </div>
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <Button variant="primary" onClick={() => void save()} disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
        {(s.key === "message" || s.key === "email" || s.key === "reply" || s.key === "followups") && (
          <Button onClick={() => void rewriteAll()} disabled={busy}><RefreshCw size={13} /> Rewrite for everyone in Ready</Button>
        )}
        {note && <span className="dim" style={{ fontSize: 13 }}>{note}</span>}
        <span style={{ flex: 1 }} />
        {!row.key && <Button small variant="ghost" onClick={() => { if (window.confirm(`Remove the step "${row.title}"?`)) onDelete(); }}><Trash2 size={13} /> Remove step</Button>}
      </div>
    </div>
  );
}
