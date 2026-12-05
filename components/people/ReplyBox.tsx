"use client";

// Someone wrote back without pressing the button, so nothing tells the hub (4 Nov 2026, Simon Hart on LinkedIn: he couldn't download the video). Adam: "he doesn't get
// into the Looms tab. So I need to be able to add him there manually if someone replies on there basically." Who, on which platform, what they said. Nothing goes out:
// they come up under Record the Loom, and the platform they wrote on is where the Loom and the follow-ups go.

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/hub";
import { CH_LABEL, type Ch } from "@/lib/cadence";
import { REPLY_CHS, nameMatches } from "@/lib/press-flow";

type Person = { id: string; name: string; company: string | null; lang: "sv" | "en"; test: boolean; status: string; sentOn: string[] };
export type ReplySaved = { id: string; name: string; on: string; was: unknown; no?: boolean };

const labelOf = (ch: string) => CH_LABEL[ch as Ch] ?? ch;

const whereNow = (p: Person) =>
  ["yes", "loom_owed", "page_live"].includes(p.status) ? "Already on this list. This adds what they said."
    : ["no", "skipped"].includes(p.status) ? "Off the board. This brings them back."
      : p.sentOn.length ? `You messaged them on ${p.sentOn.map(labelOf).join(", ")}`
        : "Nothing sent yet";

/** Where they wrote and what they said. Used on the Looms tab and on the Send today card. */
export function ReplyFields({ sentOn, save, no, cancel }: { sentOn: string[]; save: (ch: Ch, said: string) => Promise<void>; no: (ch: Ch | null, said: string) => Promise<void>; cancel: () => void }) {
  const [ch, setCh] = useState<Ch | null>(sentOn.length === 1 && REPLY_CHS.includes(sentOn[0] as Ch) ? sentOn[0] as Ch : null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div style={{ fontSize: 13, fontWeight: 600 }}>Where did they write?</div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {REPLY_CHS.map((c) => (
          <button key={c} type="button" className="chip" style={ch === c ? { background: "var(--ember)", color: "#fff" } : undefined} onClick={() => setCh(c)}>{CH_LABEL[c]}</button>
        ))}
      </div>
      <textarea className="input" rows={2} style={{ fontSize: 13, resize: "vertical" }} placeholder="What they said (you can leave this empty)" value={said} onChange={(e) => setSaid(e.target.value)} />
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <Button variant="primary" disabled={!ch || busy} onClick={async () => { if (!ch) return; setBusy(true); try { await save(ch, said); } finally { setBusy(false); } }}>{busy ? "Saving…" : "Put them on Looms"}</Button>
        <Button disabled={busy} title="Off every list: no more messages on any platform, and their email is blocked" onClick={async () => { setBusy(true); try { await no(ch, said); } finally { setBusy(false); } }}>They said no</Button>
        <button type="button" className="chip" onClick={cancel}>Cancel</button>
      </div>
    </div>
  );
}

export function AddReply({ close, saved }: { close: () => void; saved: (r: ReplySaved) => Promise<void> }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [typed, setTyped] = useState("");
  const [who, setWho] = useState<Person | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let on = true;
    void fetch("/api/looms?people=1").then(async (r) => {
      const j = (await r.json().catch(() => ({}))) as { people?: Person[] };
      if (!on) return;
      if (r.ok) setPeople(j.people ?? []); else setErr("Could not load the names. Reload the page.");
    }).catch(() => { if (on) setErr("Could not load the names. Reload the page."); });
    return () => { on = false; };
  }, []);

  const hits = useMemo(() => (people ?? []).filter((p) => nameMatches(typed, p.name, p.company)).slice(0, 6), [people, typed]);

  async function save(ch: Ch, said: string) {
    if (!who) return;
    setErr(null);
    const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: who.id, action: "replied", channel: ch, said }) });
    const j = (await r.json().catch(() => ({}))) as { was?: unknown; error?: string };
    if (!r.ok) { setErr(j.error ?? "That did not save. Try again."); return; }
    await saved({ id: who.id, name: who.name, on: CH_LABEL[ch], was: j.was });
  }
  async function saveNo(ch: Ch | null, said: string) {
    if (!who) return;
    setErr(null);
    const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: who.id, action: "said_no", channel: ch, said }) });
    if (!r.ok) { setErr("That did not save. Try again."); return; }
    await saved({ id: who.id, name: who.name, on: ch ? CH_LABEL[ch] : "", was: null, no: true });
  }

  return (
    <div className="card stack" style={{ padding: 14, gap: 10, maxWidth: 820, marginBottom: 14 }}>
      {!who && (
        <>
          <b style={{ fontSize: 15 }}>Who wrote back?</b>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <input className="input" autoFocus style={{ fontSize: 14 }} placeholder="Type their name" value={typed} onChange={(e) => setTyped(e.target.value)} />
          {!!typed.trim() && !!people && !hits.length && <div className="dim" style={{ fontSize: 13 }}>Nobody by that name on your lists.</div>}
          <div style={{ display: "grid", gap: 6 }}>
            {hits.map((p) => (
              <button key={p.id} type="button" onClick={() => setWho(p)} style={{ textAlign: "left", cursor: "pointer", padding: "9px 12px", background: "transparent", color: "inherit", font: "inherit", border: "1px solid var(--line)", borderRadius: 10 }}>
                <b>{p.name}</b>
                {p.company && <span className="dim"> · {p.company}</span>}
                <span className="dim"> · {p.lang === "en" ? "English" : "Swedish"}</span>
                {p.test && <span className="dim"> · Test</span>}
                <div className="dim" style={{ fontSize: 12, marginTop: 2 }}>{whereNow(p)}</div>
              </button>
            ))}
          </div>
          <div><button type="button" className="chip" onClick={close}>Cancel</button></div>
        </>
      )}
      {who && (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
            <b style={{ fontSize: 16 }}>{who.name}</b>
            {who.company && <span className="dim" style={{ fontSize: 13 }}>{who.company}</span>}
            <button type="button" className="chip" onClick={() => setWho(null)}>Someone else</button>
          </div>
          <ReplyFields sentOn={who.sentOn} save={save} no={saveNo} cancel={close} />
        </>
      )}
      {err && <div className="banner error" onClick={() => setErr(null)}>{err}</div>}
    </div>
  );
}
