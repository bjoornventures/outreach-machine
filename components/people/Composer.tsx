"use client";

// Two ways to put something on the record: what happened (a note the Mac then files into their page:
// empty fields, facts, next step, 31 Oct 2026), or a pasted conversation.

import { useEffect, useState } from "react";
import { Button, Select, Textarea } from "@/components/hub";
import type { PasteChannel } from "@/lib/paste-parse";

export function Composer({ personId, onDone }: { personId: string; onDone: () => void }) {
  const [mode, setMode] = useState<"note" | "paste">("note");
  const [text, setText] = useState("");
  const [channel, setChannel] = useState<PasteChannel>("whatsapp");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [order, setOrder] = useState<string | null>(null);

  // the note is on the timeline at once; show what the Mac filed when it is done
  useEffect(() => {
    if (!order) return;
    let n = 0;
    const iv = setInterval(async () => {
      n++;
      const res = await fetch(`/api/crm/log?order=${order}`).catch(() => null);
      if (res?.ok) {
        const j = (await res.json()) as { status: string; line: string | null };
        if (j.status !== "running") { setMsg(j.status === "done" ? `Filed: ${j.line ?? "done"}` : `The Mac could not file it: ${j.line ?? "unknown error"}`); setOrder(null); onDone(); }
      }
      if (n > 120) { clearInterval(iv); setOrder(null); }
    }, 3000);
    return () => clearInterval(iv);
  }, [order, onDone]);

  async function submit() {
    setBusy(true); setMsg(null);
    try {
      const url = mode === "note" ? "/api/crm/log" : `/api/people/${personId}/paste`;
      const body = mode === "note" ? { person_id: personId, text } : { channel, text };
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not save");
      if (mode === "paste") {
        setMsg(`${d.inserted} message${d.inserted === 1 ? "" : "s"} added${d.skipped ? `, ${d.skipped} already there` : ""}${d.unparsed ? `, ${d.unparsed} line${d.unparsed === 1 ? "" : "s"} not understood` : ""}${d.workOrderId ? ". The Mac worker will clean up the rest." : "."}`);
      } else {
        setMsg("Saved. The Mac is filling in their page…");
        setOrder(d.order_id ?? null);
      }
      setText("");
      onDone();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel composer">
      <div className="tabs" style={{ margin: 0, padding: "0 20px" }}>
        <button type="button" className={`tab${mode === "note" ? " active" : ""}`} onClick={() => setMode("note")}>What happened</button>
        <button type="button" className={`tab${mode === "paste" ? " active" : ""}`} onClick={() => setMode("paste")}>Paste conversation</button>
        {mode === "paste" && (
          <div className="tabs-right">
            <Select value={channel} onChange={(e) => setChannel(e.target.value as PasteChannel)} style={{ width: 150, padding: "4px 10px" }}>
              <option value="whatsapp">WhatsApp</option>
              <option value="linkedin_dm">LinkedIn</option>
              <option value="instagram_dm">Instagram</option>
            </Select>
          </div>
        )}
      </div>
      <div className="panel-pad" style={{ paddingTop: 14 }}>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} style={{ minHeight: mode === "note" ? 84 : 160 }}
          placeholder={mode === "note" ? "What happened, what they said, what you promised. Say it like you'd tell a friend; the Mac fills in their page (company, phone, facts, next step)." : channel === "whatsapp" ? "Export the chat from WhatsApp (without media) and paste it here." : "Select the whole conversation in the browser, copy, paste."}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim()) void submit(); }} />
        <div className="composer-foot">
          <span className="dim">{msg ?? (mode === "note" ? "⌘↵ to save" : "Pasting the same thread twice adds nothing.")}</span>
          <Button variant="primary" small onClick={() => void submit()} disabled={busy || !text.trim()}>{busy ? "Saving…" : mode === "note" ? "Save" : "Add to timeline"}</Button>
        </div>
      </div>
    </section>
  );
}
