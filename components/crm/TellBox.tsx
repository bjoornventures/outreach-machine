"use client";

// "Tell me what happened" (31 Oct 2026), at the top of the CRM and on a person's page. Adam: "If I have any
// meetings in person … I can just tell it to you here in the CRM, getting as much information about the client
// in theirs as possible." Who (pick someone or type a new name) + what happened (dictate it, any language).
// The note is on their page at once; the Mac fills the gaps, the facts and the next step (lib/worker/note-jobs).

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Check, Loader2, MessageSquarePlus, UserPlus, X } from "lucide-react";
import { Button, Textarea } from "@/components/hub";

interface Pick { id: string; name: string; company: string | null }
interface Saved { person_id: string; name: string; created: boolean; order_id: string | null }

export default function TellBox({ known = [], person, onSaved }: {
  /** people already on screen, for "is this about Henrik?" while typing */
  known?: Pick[];
  /** fixed person (the person page): no Who field */
  person?: Pick;
  onSaved?: () => void;
}) {
  const [who, setWho] = useState("");
  const [picked, setPicked] = useState<Pick | null>(person ?? null);
  const [hits, setHits] = useState<Pick[]>([]);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [confirmNew, setConfirmNew] = useState<string | null>(null);
  const [filed, setFiled] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSavedRef = useRef(onSaved);
  useEffect(() => { onSavedRef.current = onSaved; }, [onSaved]);

  // search everyone in the hub as he types a name
  useEffect(() => {
    if (person || picked) return;
    const q = who.trim();
    if (timer.current) clearTimeout(timer.current);
    if (q.length < 2) { setHits([]); return; }
    timer.current = setTimeout(async () => {
      const res = await fetch(`/api/people?relationship=all&limit=6&q=${encodeURIComponent(q)}`).catch(() => null);
      if (!res?.ok) return;
      const rows = ((await res.json()) as { rows: { id: string; full_name: string | null; company: string | null }[] }).rows ?? [];
      setHits(rows.map((r) => ({ id: r.id, name: r.full_name ?? "Unnamed", company: r.company })));
    }, 200);
  }, [who, person, picked]);

  // "is this about …?" from the names already on the page, when Who is still empty
  const guess = useMemo(() => {
    if (person || picked || who.trim() || text.trim().length < 6) return null;
    const t = text.toLowerCase();
    const words = new Set(t.split(/[^\p{L}]+/u).filter(Boolean));
    return known.find((k) => {
      const full = k.name.toLowerCase();
      const first = full.split(/\s+/)[0];
      return t.includes(full) || (first.length >= 3 && words.has(first));
    }) ?? null;
  }, [known, text, who, person, picked]);

  // poll until the Mac has filed it (hosted: up to the 5-minute tick)
  useEffect(() => {
    if (!saved?.order_id || filed) return;
    let n = 0;
    const iv = setInterval(async () => {
      n++;
      const res = await fetch(`/api/crm/log?order=${saved.order_id}`).catch(() => null);
      if (res?.ok) {
        const j = (await res.json()) as { status: string; line: string | null };
        if (j.status !== "running") { setFiled(j.status === "done" ? (j.line || "Filed.") : `The Mac could not file it: ${j.line ?? "unknown error"}`); clearInterval(iv); onSavedRef.current?.(); }
      }
      if (n > 120) clearInterval(iv);
    }, 3000);
    return () => clearInterval(iv);
  }, [saved, filed]);

  async function save() {
    if (!text.trim()) { setErr("Say what happened."); return; }
    // never a silent guess (31 Oct 2026 review): a typed name that is already in the hub IS that person; a new name
    // is created only after a second press; with Who empty the "About X?" link has to be clicked
    let target = picked;
    const name = who.trim();
    if (!target && !name) { setErr(guess ? `Who was it? Click ${guess.name} above, or type a name.` : "Who was it? Type a name."); return; }
    setBusy(true); setErr(null); setFiled(null);
    try {
      if (!target) {
        const res = await fetch(`/api/people?relationship=all&limit=8&q=${encodeURIComponent(name)}`).catch(() => null);
        const rows = res?.ok ? (((await res.json()) as { rows: { id: string; full_name: string | null; company: string | null }[] }).rows ?? []) : [];
        const same = rows.find((r) => (r.full_name ?? "").trim().toLowerCase() === name.toLowerCase());
        if (same) target = { id: same.id, name: same.full_name ?? name, company: same.company };
        else if (confirmNew !== name) {
          setConfirmNew(name);
          setErr(rows.length
            ? `${name} is not in the hub yet (close: ${rows.slice(0, 3).map((r) => r.full_name).join(", ")}). Pick one above, or press Save again to add ${name} as a new person.`
            : `${name} is not in the hub yet. Press Save again to add them as a new person.`);
          return;
        }
      }
      const res = await fetch("/api/crm/log", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(target ? { person_id: target.id, text } : { name: who.trim(), text }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? "Could not save it");
      setSaved(j as Saved);
      setText(""); setConfirmNew(null); if (!person) { setWho(""); setPicked(null); setHits([]); }
      onSaved?.();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save it");
    } finally { setBusy(false); }
  }

  const exact = hits.find((h) => h.name.toLowerCase() === who.trim().toLowerCase());

  return (
    <div className="panel mt-6 p-5">
      <div className="flex items-center gap-2">
        <MessageSquarePlus size={15} className="text-[var(--ember)]" />
        <h3 className="text-[14px] font-semibold text-[var(--text)]">Tell me what happened</h3>
        <span className="text-[12px] text-[var(--dim)]">· a meeting, a call, a coffee. Say it like you'd tell a friend; the Mac fills in their page.</span>
      </div>

      {!person && (
        <div className="relative mt-3 max-w-md">
          {picked ? (
            <div className="flex items-center gap-2 rounded-md border border-[var(--ember)] bg-[var(--panel-2)] px-3 py-2 text-[13px]">
              <span className="font-medium text-[var(--text)]">{picked.name}</span>
              {picked.company && <span className="text-[var(--dim)]">{picked.company}</span>}
              <button onClick={() => { setPicked(null); setWho(""); }} className="ml-auto cursor-pointer text-[var(--faint)] hover:text-[var(--text)]" title="Someone else"><X size={14} /></button>
            </div>
          ) : (
            <input value={who} onChange={(e) => { setWho(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
              placeholder="Who? Type a name…" className="input w-full" />
          )}
          {open && !picked && who.trim().length >= 2 && (
            <div className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border border-[var(--line)] bg-[var(--panel)] shadow-xl">
              {hits.map((h) => (
                <button key={h.id} onMouseDown={() => { setPicked(h); setOpen(false); }} className="block w-full cursor-pointer px-3 py-2 text-left text-[13px] hover:bg-[var(--panel-2)]">
                  <span className="text-[var(--text)]">{h.name}</span>{h.company && <span className="ml-2 text-[var(--dim)]">{h.company}</span>}
                </button>
              ))}
              {!exact && (
                <button onMouseDown={() => setOpen(false)} className="flex w-full cursor-pointer items-center gap-2 border-t border-[var(--line)] px-3 py-2 text-left text-[13px] text-[var(--ember)] hover:bg-[var(--panel-2)]">
                  <UserPlus size={13} /> New person: {who.trim()}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} className="mt-3 w-full"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void save(); }}
        placeholder={person ? `What happened with ${person.name.split(" ")[0]}? What did you learn, what's next?` : "Met Henrik at the café in Canggu. He runs a fitness coaching business, around 3 MSEK, wants to start YouTube. Send him the case study on Tuesday."} />

      {guess && (
        <div className="mt-2 text-[12.5px] text-[var(--muted)]">
          About <button onClick={() => setPicked(guess)} className="cursor-pointer font-medium text-[var(--ember)] underline">{guess.name}</button>?
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Check />} Save
        </Button>
        {!person && !picked && who.trim() && !exact && <span className="text-[12px] text-[var(--dim)]">New person: {who.trim()}</span>}
        {err && <span className="text-[12.5px] text-[var(--bad)]">{err}</span>}
        {saved && (
          <span className="text-[12.5px] text-[var(--muted)]">
            Saved on <Link href={`/people/${saved.person_id}`} className="text-[var(--ember)] underline">{saved.name}</Link>&apos;s page{saved.created ? " (new person)" : ""}.{" "}
            {filed ?? <span className="pulse-soft">The Mac is filling in the details…</span>}
          </span>
        )}
      </div>
    </div>
  );
}
