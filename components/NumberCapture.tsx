"use client";

/**
 * Dropping in a number someone just sent.
 *
 * Small on purpose — it lives on a row, and the gesture is: they replied with a number, paste it,
 * done. Everything after that (the page, the first message, the weekly check-in) is driven from
 * the WhatsApp lane on /outreach/followups.
 *
 * Shared between the LinkedIn board and the follow-ups screen: a number can arrive in either
 * place, and two copies of this input would drift on the one thing that matters — what counts as
 * a number (7 digits, `+` kept, everything else stripped).
 */

import { useState } from "react";
import { Button } from "@/components/ui";

export default function NumberCapture({
  busy, onSave, label = "Got number",
}: { busy: boolean; onSave: (n: string) => void; label?: string }) {
  const [n, setN] = useState("");
  const clean = n.replace(/[^\d+]/g, "");
  return (
    <div className="flex items-center gap-1">
      <input
        value={n}
        onChange={(e) => setN(e.target.value)}
        placeholder="+46…"
        spellCheck={false}
        onKeyDown={(e) => { if (e.key === "Enter" && clean.length >= 7) onSave(clean); }}
        className="w-28 rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-1 font-mono text-[11px] text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none"
      />
      <Button size="sm" busy={busy} disabled={clean.length < 7} onClick={() => onSave(clean)}>
        {label}
      </Button>
    </div>
  );
}
