"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { RefreshCw, EyeOff, Link2, Sparkles, DownloadCloud } from "lucide-react";
import { HappinessDots, FathomLink } from "@/components/tracking-ui";
import { isAlessandroPath, fmtMeetingDate } from "@/lib/tracking-types";
import type { Account, Meeting } from "@/lib/tracking-types";

// Sentinel for the attach dropdown — Alessandro isn't an account, he's a vault folder.
const ALESSANDRO = "__alessandro__";

export default function MeetingsPage() {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [processing, setProcessing] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [mRes, aRes] = await Promise.all([fetch("/api/meetings"), fetch("/api/accounts")]);
      if (mRes.ok) setMeetings((await mRes.json()) as Meeting[]);
      if (aRes.ok) setAccounts((await aRes.json()) as Account[]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function scan() {
    setScanning(true);
    setNotice(null);
    try {
      const res = await fetch("/api/meetings/scan", { method: "POST" });
      const d = await res.json();
      setNotice(
        res.status === 202 ? "Scanning the vault runs on your Mac. Open the hub there for this." :
        res.ok
          ? `Scanned ${d.found} files · ${d.added} new · ${d.matched} auto-matched${d.repaired ? ` · ${d.repaired} dates corrected` : ""}.`
          : "Scan failed",
      );
      await load();
    } finally {
      setScanning(false);
    }
  }

  // Pull straight from the Fathom API instead of waiting for the hourly cron — for calls
  // that just ended and aren't in the vault yet.
  async function pull() {
    setPulling(true);
    setNotice(null);
    try {
      const res = await fetch("/api/meetings/pull", { method: "POST" });
      const d = await res.json();
      setNotice(
        res.status === 202 ? "Pulling from Fathom runs on your Mac. The hourly worker does it on its own." :
        res.ok
          ? `Pulled ${d.pulled} new call${d.pulled === 1 ? "" : "s"} from Fathom · ${d.added} added · ${d.matched} auto-matched${d.repaired ? ` · ${d.repaired} dates corrected` : ""}.`
          : `Couldn't load from Fathom — ${d.error ?? "unknown error"}`,
      );
      await load();
    } catch {
      setNotice("Couldn't load from Fathom — the request failed.");
    } finally {
      setPulling(false);
    }
  }

  // Fire the durable processing job for a meeting. The work runs server-side to
  // completion even if you navigate away; we poll the meeting's status so the UI
  // reflects the result on return (no held stream required).
  const process = useCallback(async (meetingId: string) => {
    setProcessing((p) => new Set(p).add(meetingId));
    try {
      const start = await fetch(`/api/meetings/${meetingId}/process`, { method: "POST" });
      // The hosted hub answers 202: processing needs the Mac. Nothing will change here, so don't poll.
      if (start.status === 202) { setNotice("This runs on your Mac. The hourly worker processes attached meetings."); return; }
      if (!start.ok) { setNotice(`Couldn't start processing (${start.status}). Try again.`); return; }
      await start.body?.getReader().read();
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const res = await fetch("/api/meetings");
        if (res.ok) {
          const rows = (await res.json()) as Meeting[];
          setMeetings(rows);
          if (rows.find((m) => m.id === meetingId)?.status === "processed") break;
        }
      }
    } finally {
      setProcessing((p) => { const n = new Set(p); n.delete(meetingId); return n; });
    }
  }, []);

  // Attaching to Alessandro moves the transcript into his vault folder so the /alessandro-kb
  // skill can find it. No AI runs here — that's the Process button on the Alessandro tab.
  async function attachAlessandro(meetingId: string) {
    setNotice(null);
    const res = await fetch(`/api/meetings/${meetingId}/alessandro`, { method: "POST" });
    // 202 = the hosted hub: the transcript lives in the vault on the Mac, so nothing moved.
    if (res.status === 202) {
      setNotice("Moving a call to Alessandro runs on your Mac. Open the hub on the Mac to do it.");
      return;
    }
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setNotice(`Couldn't attach to Alessandro — ${d.error ?? "unknown error"}`);
      return;
    }
    setNotice("Moved to Alessandro — process it into the KB from the Alessandro tab.");
    await load();
  }

  // Attaching an inbox meeting to a client auto-kicks processing — one click, done.
  async function attach(meetingId: string, accountId: string) {
    setNotice(null);
    const res = await fetch(`/api/meetings/${meetingId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ account_id: accountId || null }),
    });
    // Only proceed if the attach actually stuck — otherwise we'd kick processing on a still-unattached
    // meeting (which errors "meeting has no account") and leave the UI implying it worked.
    if (!res.ok) { setNotice("Couldn't attach that meeting — try again."); return; }
    await load();
    if (accountId) void process(meetingId);
  }

  async function ignore(meetingId: string) {
    await fetch(`/api/meetings/${meetingId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "ignored" }),
    });
    await load();
  }

  // Alessandro's calls have their own tab — keep them out of the client-facing lists.
  const mine = meetings.filter((m) => !isAlessandroPath(m.vault_path));
  const inbox = mine.filter((m) => m.status === "unmatched");
  const rest = mine.filter((m) => m.status !== "unmatched" && m.status !== "ignored");
  const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? "—";

  return (
    <div className="fade-in">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="page-title">Meetings</h1>
          <p className="mt-0.5 text-xs text-[var(--dim)]">Fathom calls from the vault — attach to a client and they auto-process (summary, happiness, to-dos).</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={scan}
            disabled={scanning || pulling}
            title="Re-read the vault without calling Fathom"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] hover:border-[#34D399] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw size={13} className={scanning ? "animate-spin" : ""} />
            {scanning ? "Scanning…" : "Scan vault"}
          </button>
          <button
            onClick={pull}
            disabled={pulling || scanning}
            title="Fetch the latest calls straight from Fathom"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#34D399] bg-[#34D399]/10 px-3 py-2 text-xs text-[#34D399] hover:bg-[#34D399]/20 disabled:opacity-50 cursor-pointer"
          >
            <DownloadCloud size={13} className={pulling ? "animate-pulse" : ""} />
            {pulling ? "Loading…" : "Load new calls"}
          </button>
        </div>
      </div>

      {notice && (
        <div className="mt-4 rounded border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--muted)]">{notice}</div>
      )}

      {loading ? (
        <div className="mt-12 text-center text-sm text-[var(--faint)] pulse-soft">Loading…</div>
      ) : (
        <>
          {/* Inbox: unmatched */}
          <section className="mt-8">
            <h2 className="text-sm font-semibold text-[var(--text)]">
              Inbox <span className="ml-1 text-[var(--dim)]">({inbox.length} unmatched)</span>
            </h2>
            {inbox.length === 0 ? (
              <p className="mt-3 text-xs text-[var(--faint)]">Nothing waiting — every meeting has a home.</p>
            ) : (
              <div className="mt-3 space-y-2">
                {inbox.map((m) => (
                  <div key={m.id} className="flex flex-wrap items-center gap-3 rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <FathomLink meeting={m} />
                      <div className="mt-0.5 text-[11px] text-[var(--dim)]">
                        {fmtMeetingDate(m.meeting_date)}
                        {(m.participants ?? []).length > 0 && <> · {(m.participants ?? []).join(", ")}</>}
                      </div>
                    </div>
                    <select
                      defaultValue=""
                      onChange={(e) => {
                        const v = e.target.value;
                        if (!v) return;
                        if (v === ALESSANDRO) void attachAlessandro(m.id);
                        else void attach(m.id, v);
                      }}
                      className="rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1.5 text-xs text-[var(--text)] cursor-pointer focus:border-[#34D399] focus:outline-none"
                    >
                      <option value="" disabled>Attach to…</option>
                      {accounts.map((a) => (
                        <option key={a.id} value={a.id}>{a.name}</option>
                      ))}
                      <option value={ALESSANDRO}>Alessandro (Knowledge Base)</option>
                    </select>
                    <button onClick={() => void ignore(m.id)} title="Ignore (not a client/prospect call)" className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer">
                      <EyeOff size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Matched + processed history */}
          <section className="mt-10">
            <h2 className="text-sm font-semibold text-[var(--text)]">All matched</h2>
            <div className="mt-3 overflow-hidden rounded-[14px] border border-[var(--line)]">
              <table className="w-full text-left text-sm">
                <thead className="bg-[var(--panel-2)] text-[11px] uppercase tracking-wider text-[var(--dim)]">
                  <tr>
                    <th className="px-4 py-3 font-medium">Meeting</th>
                    <th className="px-4 py-3 font-medium">Client</th>
                    <th className="px-4 py-3 font-medium">Happiness</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {rest.map((m) => (
                    <tr key={m.id} className="border-t border-[var(--panel-2)]">
                      <td className="px-4 py-3">
                        <FathomLink meeting={m} />
                        <div className="text-[11px] text-[var(--dim)]">{fmtMeetingDate(m.meeting_date)}</div>
                      </td>
                      <td className="px-4 py-3 text-xs">
                        {m.account_id ? (
                          <Link href={`/accounts/${m.account_id}`} className="inline-flex items-center gap-1 text-[#34D399] hover:underline">
                            <Link2 size={11} /> {accountName(m.account_id)}
                          </Link>
                        ) : "—"}
                      </td>
                      <td className="px-4 py-3"><HappinessDots value={m.happiness} /></td>
                      <td className="px-4 py-3 text-xs text-[var(--dim)]">{m.status}</td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-3">
                          {m.account_id && (
                            <button
                              onClick={() => void process(m.id)}
                              disabled={processing.has(m.id)}
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer"
                            >
                              <Sparkles size={10} className={processing.has(m.id) ? "animate-pulse" : ""} />
                              {processing.has(m.id) ? "Processing…" : m.status === "processed" ? "Re-process" : "Process"}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {rest.length === 0 && (
                    <tr><td colSpan={5} className="px-4 py-8 text-center text-xs text-[var(--faint)]">No matched meetings yet — hit &ldquo;Scan vault now&rdquo;.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
