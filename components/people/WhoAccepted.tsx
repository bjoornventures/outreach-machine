"use client";

// Who accepted, on Send today (3 Nov 2026). Adam: "I need to know the last person we added so I know where to screenshot/stop, and screenshots
// doesn't even work." The old box posted to the hosted hub, which has no Claude to read images with. This one asks the Mac directly, the same reader as
// Who replied on /go (lib/who-replied.ts), and says whose name to stop at. It only reads what he pastes: nothing here ever opens LinkedIn.

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, Upload } from "lucide-react";
import { Button } from "@/components/hub";
import { openIn } from "@/components/people/SendView";

type Person = { id: string; name: string };
const CONNECTIONS = "https://www.linkedin.com/mynetwork/invite-connect/connections/";
const day = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

/** Whose name to stop at: the newest one we have, or how far back to go when nobody has been marked since the oldest invite. */
export function stopAt(last: { name: string; at: string } | null | undefined, oldestInvite: string | null | undefined, now = Date.now()): { name: string | null; text: string } {
  if (last && (!oldestInvite || last.at >= oldestInvite)) return { name: last.name, text: `the last one we have, marked ${day(last.at)}` };
  const days = oldestInvite ? Math.max(0, Math.floor((now - new Date(oldestInvite).getTime()) / 86_400_000)) : 0;
  return { name: null, text: days === 0 ? "people connected today" : days === 1 ? "people connected yesterday" : `people connected ${days} days ago` };
}

export default function WhoAccepted({ last, oldestInvite, profile, onDone }: { last?: { name: string; at: string } | null; oldestInvite?: string | null; profile?: string; onDone: () => Promise<void> }) {
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [found, setFound] = useState<Person[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const add = useCallback((list: FileList | File[] | null | undefined) => {
    const imgs = Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
    if (imgs.length) { setFiles((f) => [...f, ...imgs]); setFound(null); setNote(null); }
  }, []);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => add(e.clipboardData?.files);
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [add]);
  const read = async () => {
    setBusy(true); setNote(null);
    try {
      const body = new FormData();
      for (const f of files) body.append("images", f);
      const r = await fetch("http://127.0.0.1:3007/api/local/replies", { method: "POST", body });
      const j = (await r.json().catch(() => ({}))) as { accepted?: Person[]; error?: string };
      if (!r.ok) { setNote(j.error ?? "Could not read them. Try again."); return; }
      setFound(j.accepted ?? []);
    } catch { setNote("Screenshots are read on your Mac, and it isn't answering. Is the worker running?"); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setNote(null);
    try {
      // the top of the list last, so the newest name is the one to stop at next time
      for (const p of [...(found ?? [])].reverse()) {
        const r = await fetch("/api/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: p.id, action: "accepted" }) });
        if (!r.ok) throw new Error(`Could not save ${p.name}. Try again.`);
      }
      setNote(`${found?.length ?? 0} marked as accepted. They're under "Accepted" above now.`);
      setFiles([]); setFound(null);
      await onDone();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not save. Try again."); }
    finally { setBusy(false); }
  };
  const stop = stopAt(last, oldestInvite);
  return (
    <div className="card stack" style={{ padding: 14, gap: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
        <b>Who accepted?</b>
        <span className="dim" style={{ fontSize: 13 }}>Only reads your screenshots, never touches LinkedIn</span>
      </div>
      <div style={{ fontSize: 15 }}>
        Screenshot your connections from the top and stop at {stop.name ? <b>{stop.name}</b> : <b>{stop.text}</b>}{stop.name ? ` (${stop.text})` : ""}.{" "}
        <button type="button" className="chip" onClick={() => void openIn(CONNECTIONS, profile)}>Open my connections <ArrowUpRight size={11} /></button>
      </div>
      <div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); add(e.dataTransfer.files); }} onClick={() => input.current?.click()} role="button" tabIndex={0}
        style={{ padding: "22px 12px", textAlign: "center", border: "1px dashed var(--line-2)", borderRadius: 12, cursor: "pointer", color: "var(--dim)", fontSize: 14 }}>
        <Upload size={16} style={{ verticalAlign: "-3px", marginRight: 6 }} />
        {files.length ? `${files.length} screenshot${files.length > 1 ? "s" : ""} here. Add more, or read them.` : "Paste (⌘V), drop or click to add screenshots"}
        <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => add(e.target.files)} />
      </div>
      {found === null && (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Button variant="primary" disabled={busy || !files.length} onClick={() => void read()}>{busy ? "Reading them, about a minute…" : "Read them"}</Button>
          {files.length > 0 && !busy && <Button variant="ghost" onClick={() => setFiles([])}>Clear</Button>}
        </div>
      )}
      {found !== null && (
        <div className="stack" style={{ gap: 8 }}>
          {found.length
            ? <div style={{ fontSize: 14 }}><Check size={13} style={{ color: "var(--good)", verticalAlign: "-2px" }} /> Accepted: <b>{found.map((p) => p.name).join(", ")}</b></div>
            : <div style={{ fontSize: 14 }}>Nobody from your invite list in those screenshots.</div>}
          <div style={{ display: "flex", gap: 8 }}>
            {found.length > 0 && <Button variant="primary" disabled={busy} onClick={() => void save()}>Mark {found.length} accepted</Button>}
            <Button variant="ghost" disabled={busy} onClick={() => { setFound(null); setFiles([]); }}>Start over</Button>
          </div>
        </div>
      )}
      {note && <div style={{ fontSize: 13 }}>{note}</div>}
    </div>
  );
}
