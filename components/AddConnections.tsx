"use client";

/**
 * Drop screenshots of your new connections → they get imported → they appear below, ready to send.
 *
 * ⚠ THE FIRST VERSION OF THIS WAS A TEXTAREA and it was worthless: it asked Adam to read every
 * screenshot and type the names out, which is the entire job. The screenshots are the input.
 *
 * The motion this serves, unchanged since before the dashboard: his connections list is
 * newest-first, so he screenshots from the top down to the marker below, drops the images here in
 * that order, and the first name in the first image becomes the next marker.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Upload, X, Loader2 } from "lucide-react";
import { Button, Card, SectionTitle } from "@/components/ui";
import { jget } from "@/lib/clientapi";

interface Marker { marker: string | null; at: string | null }
interface AcceptMatch { name: string; ambiguous: string[] }
interface AcceptResult {
  parsed: number; accepted: number; alreadyAccepted: number;
  unknown: string[]; ambiguous: AcceptMatch[]; marker: string | null;
}

/** `since`: the oldest open invite (Send today). A marker older than that is from another era (the old outreach machine's
 * 4 Sep marker): screenshot down to that invite's day instead. */
export default function AddConnections({ onDone, since }: { onDone: () => Promise<void>; since?: string | null }) {
  const [marker, setMarker] = useState<Marker>({ marker: null, at: null });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<AcceptResult | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const loadMarker = useCallback(async () => {
    try { setMarker(await jget<Marker>("/api/linkedin/connections")); } catch { /* non-fatal */ }
  }, []);
  useEffect(() => { void loadMarker(); }, [loadMarker]);

  const addFiles = useCallback((incoming: FileList | null) => {
    if (!incoming) return;
    const imgs = Array.from(incoming).filter((f) => f.type.startsWith("image/"));
    if (imgs.length) setFiles((f) => [...f, ...imgs]);
    setResult(null);
    setErr(null);
  }, []);

  // Paste works too — ⌘⇧4 to clipboard, then ⌘V here, which is faster than saving files first.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const imgs = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
      if (imgs.length) { e.preventDefault(); setFiles((f) => [...f, ...imgs]); }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  async function run(dryRun: boolean) {
    if (!files.length) return;
    setBusy(true); setErr(null);
    try {
      const body = new FormData();
      // Appended in array order; the route writes them zero-padded so drop order survives to the
      // model. The first name in the first image becomes the marker.
      for (const f of files) body.append("images", f);
      if (dryRun) body.append("dryRun", "true");

      const r = await fetch("/api/linkedin/screenshots", { method: "POST", body });
      const d = (await r.json().catch(() => ({}))) as
        { ok?: boolean; names?: string[]; result?: AcceptResult; error?: string };
      // the hosted hub has no Mac to read images with (proxy answers 202)
      if (r.status === 202) { setErr("Screenshots are read on the Mac: open the hub on your Mac (127.0.0.1:3007)."); return; }
      if (!r.ok || !d.result) { setErr(d.error ?? `HTTP ${r.status}`); return; }

      setNames(d.names ?? []);
      setResult(d.result);
      if (!dryRun) {
        setFiles([]);
        await loadMarker();
        await onDone();
      }
    } catch {
      setErr("Couldn't reach the server.");
    } finally { setBusy(false); }
  }

  return (
    <Card className="p-4">
      <SectionTitle right={<span className="text-[11px] text-[var(--faint)]">reads the images — never touches LinkedIn</span>}>
        Who accepted?
      </SectionTitle>

      {/* The marker is an instruction, not a field. */}
      <p className="text-xs text-[var(--dim)]">
        {since && (!marker.marker || !marker.at || marker.at < since) ? (
          <>
            Screenshot your connections list from the top down to the people connected{" "}
            <span className="font-medium text-[var(--text)]">{((n) => (n === 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`))(Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 86_400_000)))}</span>
            {" "}(your oldest open invite), then drop the images here in that order.
          </>
        ) : marker.marker ? (
          <>
            Screenshot your connections list from the top down to{" "}
            <span className="font-medium text-[var(--text)]">{marker.marker}</span>
            {marker.at && <span className="text-[var(--faint)]"> · added {marker.at.slice(0, 10)}</span>}
            , then drop the images here in that order.
          </>
        ) : (
          <>Drop screenshots of your connections list, newest first. The top name becomes the marker for next time.</>
        )}{" "}
        <a href="https://www.linkedin.com/mynetwork/invite-connect/connections/" target="_blank" rel="noreferrer" className="text-[var(--ember)] underline">Open my connections</a>
      </p>

      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files); }}
        onClick={() => inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inputRef.current?.click(); } }}
        className={`mt-3 cursor-pointer rounded-lg border border-dashed p-6 text-center transition-colors duration-200 focus:outline-none focus:ring-1 focus:ring-[var(--ember)] ${
          over ? "border-[var(--ember)] bg-[var(--blue)]/[0.06]" : "border-[var(--line)] bg-[var(--bg)] hover:border-[var(--line)]"
        }`}
      >
        <Upload size={18} className="mx-auto text-[var(--faint)]" />
        <p className="mt-2 text-xs text-[var(--dim)]">Drop screenshots here, paste them, or click to choose</p>
        <p className="mt-1 text-[10px] text-[var(--faint)]">in order, newest first · up to 20 at a time</p>
        <input
          ref={inputRef} type="file" accept="image/*" multiple hidden
          onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }}
        />
      </div>

      {files.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`}
              className="flex items-center gap-1.5 rounded-md border border-[var(--panel-2)] bg-[var(--bg)] px-2 py-1 text-[10px] text-[var(--dim)]">
              <span className="text-[var(--faint)]">{i + 1}.</span> {f.name || "screenshot"}
              <button
                onClick={(e) => { e.stopPropagation(); setFiles((fs) => fs.filter((_, j) => j !== i)); }}
                className="cursor-pointer text-[var(--faint)] transition-colors hover:text-[var(--text)]" aria-label={`Remove screenshot ${i + 1}`}>
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="mt-3 flex items-center gap-2">
        <Button size="sm" variant="ghost" disabled={busy || !files.length} onClick={() => void run(true)}>
          Check
        </Button>
        <Button size="sm" disabled={busy || !files.length} onClick={() => void run(false)}>
          {busy ? <><Loader2 size={12} className="animate-spin" /> Reading…</> : "Mark accepted"}
        </Button>
        {err && <span className="text-xs text-[#E5484D]">{err}</span>}
      </div>

      {result && (
        <div className="mt-3 space-y-2 rounded-lg border border-[var(--panel-2)] bg-[var(--bg)] p-3 text-xs">
          <p className="text-[var(--dim)]">
            <span className="font-medium text-[var(--text)]">{result.accepted}</span> marked accepted ·{" "}
            {result.alreadyAccepted} already connected · {result.parsed} names read
          </p>

          {names.length > 0 && (
            <p className="text-[10px] leading-relaxed text-[var(--faint)]">Read: {names.join(" · ")}</p>
          )}

          {/* Ambiguity is reported, never guessed — two people with one name is exactly the case
              where picking wrong sends a banner built for one company to someone at another. */}
          {result.ambiguous.length > 0 && (
            <div>
              <p className="text-[#E5C07B]">More than one contact answers to these — fix by hand:</p>
              <ul className="mt-1 space-y-0.5 text-[var(--dim)]">
                {result.ambiguous.map((a) => <li key={a.name}>{a.name} → {a.ambiguous.join(" / ")}</li>)}
              </ul>
            </div>
          )}

          {result.unknown.length > 0 && (
            <div>
              <p className="text-[var(--faint)]">
                Accepted but never sourced here ({result.unknown.length}), so there is nothing to send them:
              </p>
              <p className="mt-1 leading-relaxed text-[var(--dim)]">{result.unknown.join(" · ")}</p>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
