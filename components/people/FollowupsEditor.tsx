"use client";

// Every follow-up in one place (5 Nov 2026, Adam: "give me all the follow-ups in a document or something so that I can just add more or change them"). A page and not a doc: what he
// saves here is what goes out, there is nothing to copy over. Two kinds, like on Send today: no reply to the first message, and after the Loom.

import { useCallback, useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { PageHead, Button } from "@/components/hub";
import { LINK_AGAIN } from "@/lib/press-flow";

type Row = { day: number; channel: string; what: string; sv?: string; en?: string };

// what each section fills in (lib/outreach-templates render for no reply yet, lib/press-flow followupWords and introWords after the Loom)
const FIRST_WORDS = ["{name}", "{link}", "{video}", "{cta}", "{cta_short}"];
const LOOM_WORDS = ["{name}", "{url}", "{bring}", "{cal}"];
const INTRO_WORDS = ["{name}", "{url}", "{where}"];

/** The words in {} that work in one section, under its title. */
const Fills = ({ text }: { text: React.ReactNode }) => <div className="dim" style={{ fontSize: 12, marginBottom: 12 }}>{text}</div>;

const lines = (s?: string) => Math.max(3, (s ?? "").split("\n").length + Math.floor((s ?? "").length / 60));

function Words({ row, set, wrote }: { row: Row; set: (r: Row) => void; wrote: boolean }) {
  const hint = wrote ? "The Mac writes this one for each person. Type here to use your own words instead." : undefined;
  return (
    <>
      <textarea className="input" rows={lines(row.sv)} style={{ fontSize: 13, resize: "vertical", width: "100%" }} placeholder={hint ?? "Swedish"} value={row.sv ?? ""} onChange={(e) => set({ ...row, sv: e.target.value })} />
      <textarea className="input" rows={lines(row.en)} style={{ fontSize: 13, resize: "vertical", width: "100%" }} placeholder={hint ?? "English"} value={row.en ?? ""} onChange={(e) => set({ ...row, en: e.target.value })} />
    </>
  );
}

function Numbered({ rows, set, channel, wrote }: { rows: Row[]; set: (r: Row[]) => void; channel: string; wrote?: (r: Row) => boolean }) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="dim" style={{ display: "grid", gridTemplateColumns: "64px 1fr 1fr 30px", gap: 8, fontSize: 12 }}><span>Day</span><span>Swedish</span><span>English</span><span /></div>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "64px 1fr 1fr 30px", gap: 8, alignItems: "start" }}>
          <input className="input" type="number" min={1} style={{ fontSize: 14, width: "100%" }} value={r.day} onChange={(e) => set(rows.map((x, j) => (j === i ? { ...x, day: Number(e.target.value) } : x)))} />
          <Words row={r} wrote={!!wrote?.(r)} set={(n) => set(rows.map((x, j) => (j === i ? n : x)))} />
          <Button small variant="ghost" title="Remove" onClick={() => set(rows.filter((_, j) => j !== i))}><Trash2 size={14} /></Button>
        </div>
      ))}
      <div><Button small onClick={() => set([...rows, { day: (rows.at(-1)?.day ?? 0) + 3, channel, what: "" }])}><Plus size={13} /> Add a follow-up</Button></div>
    </div>
  );
}

export default function FollowupsEditor() {
  const [first, setFirst] = useState<Row[] | null>(null);
  const [after, setAfter] = useState<Row[]>([]);
  const [weekly, setWeekly] = useState<Row[]>([]);
  // after the Loom, on a platform he has never written to them on (6 Nov 2026, Axel Moss on WhatsApp)
  const [intro, setIntro] = useState<Row>({ day: 0, channel: "New platform", what: "intro" });
  const [was, setWas] = useState({ first: "", loom: "", intro: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const r = await fetch("/api/followup-words");
    if (!r.ok) { setNote({ bad: true, text: "Could not load the follow-ups. Reload the page." }); return; }
    const j = (await r.json()) as { first: Row[]; afterLoom: Row[]; intro: { sv: string; en: string } };
    const a = j.afterLoom.filter((x) => x.what !== "weekly"), w = j.afterLoom.filter((x) => x.what === "weekly");
    const i = { day: 0, channel: "New platform", what: "intro", sv: j.intro.sv, en: j.intro.en };
    setFirst(j.first); setAfter(a); setWeekly(w); setIntro(i);
    setWas({ first: JSON.stringify(j.first), loom: JSON.stringify([...a, ...w]), intro: JSON.stringify(i) });
  }, []);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  const changed = useMemo(() => ({ first: JSON.stringify(first) !== was.first, loom: JSON.stringify([...after, ...weekly]) !== was.loom, intro: JSON.stringify(intro) !== was.intro }), [first, after, weekly, intro, was]);
  const anyChange = changed.first || changed.loom || changed.intro;

  /** A word in {} that this section doesn't fill would go out as it is (7 Nov 2026: {link} in a follow-up after the Loom). */
  const unknown = (rows: Row[], ok: string[], name: string): string | null => {
    for (const r of rows) for (const t of [r.sv ?? "", r.en ?? ""]) {
      const bad = (t.match(/\{[a-z_]+\}/g) ?? []).find((w) => !ok.includes(w));
      if (bad) return `${name}: ${bad} doesn't work here. Use ${ok.join(" or ")}.`;
    }
    return null;
  };

  /** What's wrong, in plain words, before anything is saved. */
  const problem = (rows: Row[], name: string): string | null => {
    const days = rows.map((r) => Number(r.day));
    if (days.some((d) => !(d >= 1))) return `${name}: every follow-up needs a day.`;
    if (new Set(days).size !== days.length) return `${name}: two follow-ups are on the same day.`;
    const empty = rows.findIndex((r) => !r.what.trim() && (!r.sv?.trim() || !r.en?.trim()));
    return empty >= 0 ? `${name}: the follow-up on day ${rows[empty].day} needs words in both languages.` : null;
  };

  async function save() {
    if (!first) return;
    const bad = problem(first, "No reply yet") ?? problem(after, "After the Loom") ?? (weekly.some((w) => !w.sv?.trim() || !w.en?.trim()) ? "Every week after that: each line needs both languages." : null)
      ?? unknown(first, FIRST_WORDS, "No reply yet") ?? unknown([...after, ...weekly], LOOM_WORDS, "After the Loom") ?? unknown([intro], INTRO_WORDS, "On a platform you haven't written on yet")
      ?? (!intro.sv?.trim() || !intro.en?.trim() ? "On a platform you haven't written on yet: it needs both languages." : null)
      ?? (!intro.sv!.includes("{url}") || !intro.en!.includes("{url}") ? "On a platform you haven't written on yet: keep {url} in it, it's the only place they get the link." : null);
    if (bad) { setNote({ bad: true, text: bad }); return; }
    setNote(null);
    const byDay = (rows: Row[]) => [...rows].sort((a, b) => a.day - b.day);
    const send = async (key: string, sequence: Row[]) => {
      const r = await fetch("/api/playbook", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, sequence }) });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "That did not save. Try again.");
    };
    try {
      if (changed.loom) { setBusy("Saving…"); await send("reply", [...byDay(after), ...weekly.map((w) => ({ ...w, day: 7, what: "weekly" }))]); }
      if (changed.intro) {
        setBusy("Saving…");
        const r = await fetch("/api/playbook", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "reply", templates: { sv: intro.sv, en: intro.en } }) });
        if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? "That did not save. Try again.");
      }
      if (changed.first) { setBusy("Saving and updating your cards, about a minute…"); await send("followups", byDay(first)); }
      await load();
      setNote({ bad: false, text: "Saved. These words are live now. Messages that already went out stay as they were." });
    } catch (e) {
      setNote({ bad: true, text: e instanceof Error ? e.message : "That did not save. Try again." });
    } finally { setBusy(null); }
  }

  const section: React.CSSProperties = { padding: 16, maxWidth: 980, marginBottom: 16 };
  return (
    <>
      <PageHead title="Follow-ups" subtitle="Every follow-up in one place, for both lists. What you save here is what goes out." />
      {note && <div className={`banner ${note.bad ? "error" : "info"}`} style={{ maxWidth: 980, marginBottom: 12 }}>{note.text}</div>}
      {!first ? <div className="dim">Loading…</div> : (
        <>
          <div className="card" style={section}>
            <b style={{ fontSize: 16 }}>No reply yet</b>
            <div className="dim" style={{ fontSize: 13, margin: "2px 0 4px" }}>After the first message, on every platform you messaged them on. Days count from the first message. They stop when someone replies.</div>
            <Fills text={<>{"{name}"} is their first name, {"{link}"} is the link to their video.</>} />
            <Numbered rows={first} set={setFirst} channel="Any" wrote={(r) => !r.sv?.trim() && !r.en?.trim() && !!r.what.trim()} />
          </div>
          <div className="card" style={section}>
            <b style={{ fontSize: 16 }}>After the Loom</b>
            <div className="dim" style={{ fontSize: 13, margin: "2px 0 4px" }}>On the platform the page went to, plus WhatsApp if there&apos;s a number. Days count from when the page went out. They stop when someone books or you press Not interested.</div>
            <Fills text={<>{"{name}"} is their first name, {"{url}"} is their page with the Loom, {"{cal}"} is your calendar (cal.com 20-min intro), {"{bring}"} is the one thing you&apos;ll bring to the call, about them: the Mac writes it from the end of their Loom. {"{link}"} doesn&apos;t work here.</>} />
            <div className="dim" style={{ fontSize: 13, marginBottom: 10 }}>The first one is the booking one: it tells them to book and says what you&apos;ll bring. The Looms with the old ending get it once, as their next follow-up, with the sentence you wrote for each of them.</div>
            <Numbered rows={after} set={setAfter} channel="Same platform" />
            <div style={{ fontSize: 14, fontWeight: 600, margin: "16px 0 2px" }}>Every week after that</div>
            <div className="dim" style={{ fontSize: 13, marginBottom: 8 }}>Add more than one and they take turns, so nobody gets the same line every week.</div>
            <div className="stack" style={{ gap: 8 }}>
              {weekly.map((w, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 30px", gap: 8, alignItems: "start" }}>
                  <Words row={w} wrote={false} set={(n) => setWeekly(weekly.map((x, j) => (j === i ? n : x)))} />
                  <Button small variant="ghost" title="Remove" disabled={weekly.length === 1} onClick={() => setWeekly(weekly.filter((_, j) => j !== i))}><Trash2 size={14} /></Button>
                </div>
              ))}
              <div><Button small onClick={() => setWeekly([...weekly, { day: 7, channel: "Same platform", what: "weekly" }])}><Plus size={13} /> Add a weekly line</Button></div>
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, margin: "16px 0 2px" }}>On a platform you haven&apos;t written on yet</div>
            <div className="dim" style={{ fontSize: 13, marginBottom: 4 }}>Say WhatsApp, when the page went by email. This goes there instead of the follow-up of the day, once. After that the platform gets the follow-ups above.</div>
            <Fills text={<>{"{name}"} is their first name, {"{url}"} is their page, {"{where}"} is where the page went (&quot;på mejlen&quot;, &quot;by email&quot;).</>} />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 30px", gap: 8, alignItems: "start" }}>
              <Words row={intro} wrote={false} set={setIntro} />
            </div>
            <div style={{ fontSize: 14, fontWeight: 600, margin: "16px 0 2px" }}>On a platform you wrote on, where the page never went</div>
            <div className="dim" style={{ fontSize: 13 }}>Say the page went by email and your first message also went on WhatsApp. WhatsApp gets the link and where the page is, once, instead of the follow-up of the day: &quot;{LINK_AGAIN.sv.known.replace("{where}", "i din mejl")}&quot;. On the booking follow-up the booking words come right after it, in the same message. After that the platform gets the follow-ups above.</div>
          </div>
          <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
            <Button variant="primary" disabled={!!busy || !anyChange} onClick={() => void save()}>{busy ?? "Save"}</Button>
            {!anyChange && !busy && <span className="dim" style={{ fontSize: 13 }}>Nothing changed yet.</span>}
          </div>
        </>
      )}
    </>
  );
}
