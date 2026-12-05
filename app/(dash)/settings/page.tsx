"use client";

// Settings, cut down to what is live (7 Nov 2026). The LinkedIn caps, "Log in to LinkedIn" and the scoring weights
// belonged to the old outreach machine, which was stopped (LinkedIn in July, the email cron on 4 Nov). Its kill switch
// only ever stopped that machine (lib/outreach-send, lib/email-pipeline): the Dream 100 email sender (lib/value-send)
// never read it, so a switch labelled "halts ALL" was a promise it did not keep. The switch that really decides
// whether emails go out by themselves is the Send step's auto_email, the same one Send today has.

import { useCallback, useEffect, useState } from "react";
import { Card, SectionTitle } from "@/components/ui";

interface PlaybookRowLite { key?: string; numbers?: { auto_email?: boolean } | null }

/** GET /api/playbook gives rows keyed by step; an array is read the same way, just in case. */
function sendRow(rows: unknown): PlaybookRowLite | undefined {
  if (Array.isArray(rows)) return (rows as PlaybookRowLite[]).find((r) => r?.key === "send");
  if (rows && typeof rows === "object") return (rows as Record<string, PlaybookRowLite>).send;
  return undefined;
}

export default function SettingsPage() {
  const [autoEmail, setAutoEmail] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/playbook");
      const d = (await res.json().catch(() => ({}))) as { rows?: unknown; error?: string };
      if (!res.ok) throw new Error(d.error ?? `HTTP ${res.status}`);
      setAutoEmail(!!sendRow(d.rows)?.numbers?.auto_email);
    } catch (e) {
      setMsg({ text: `Couldn't load: ${e instanceof Error ? e.message : "connection error"}`, bad: true });
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function toggle() {
    if (autoEmail === null || saving) return;
    const on = !autoEmail;
    setSaving(true); setMsg(null);
    setAutoEmail(on);
    try {
      const res = await fetch("/api/send", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "auto_email", on }),
      });
      if (!res.ok) throw new Error();
      setMsg({ text: on ? "Saved. Emails now go out by themselves." : "Saved. No email goes out by itself now." });
    } catch {
      setAutoEmail(!on);
      setMsg({ text: "Couldn't save that. Try again.", bad: true });
    } finally { setSaving(false); }
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 fade-in">
      <Card className="p-5">
        <SectionTitle>Emails</SectionTitle>
        <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--line)] bg-[var(--bg)] p-3">
          <div>
            <div className="text-sm font-medium text-[var(--text)]">Send emails by themselves</div>
            <div className="text-[11px] text-[var(--dim)]">
              When on, the emails for people you said Looks good to go out on their own, on weekdays from 9 to 17 their time.
              Instagram, LinkedIn and the rest are always sent by you.
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!!autoEmail}
            onClick={() => void toggle()}
            disabled={autoEmail === null || saving}
            className={`shrink-0 rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50 cursor-pointer ${
              autoEmail ? "bg-[#34D399]/15 text-[#34D399]" : "border border-[var(--line)] text-[var(--dim)]"}`}
          >
            {autoEmail === null ? "…" : saving ? "Saving…" : autoEmail ? "On" : "Off"}
          </button>
        </div>
        {msg && <p className={`mt-2 text-xs ${msg.bad ? "text-[#EF4444]" : "text-[var(--dim)]"}`}>{msg.text}</p>}
      </Card>

      <Card className="p-5">
        <SectionTitle>Old outreach machine: stopped</SectionTitle>
        <p className="text-[11px] text-[var(--dim)]">
          The old LinkedIn and email machine was stopped on 4 Nov. Outreach now runs from Swedish and English.
        </p>
      </Card>
    </div>
  );
}
