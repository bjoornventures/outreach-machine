"use client";

import { useCallback, useEffect, useState } from "react";
import { Sparkles, BookOpen, Undo2 } from "lucide-react";
import { FathomLink } from "@/components/tracking-ui";
import { fmtMeetingDate } from "@/lib/tracking-types";
import type { Meeting } from "@/lib/tracking-types";

interface KbFile {
  name: string;
  size: number;
  updated_at: string;
}

export default function AlessandroPage() {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [kbFiles, setKbFiles] = useState<KbFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const [openDoc, setOpenDoc] = useState<{ name: string; content: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/alessandro");
      const d = (await res.json().catch(() => ({}))) as { meetings?: Meeting[]; kb_files?: KbFile[]; reason?: string };
      // the hosted hub answers 202 "runs on the Mac worker" (the KB files live in the vault): no lists, no crash (30 Oct)
      if (d.reason === "worker") setNotice("Alessandro's knowledge base lives in the vault on your Mac. Open it on the Mac hub (localhost:3007/kb/alessandro).");
      setMeetings(Array.isArray(d.meetings) ? d.meetings : []);
      setKbFiles(Array.isArray(d.kb_files) ? d.kb_files : []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // The KB run edits vault files and takes minutes. It's durable server-side, so we kick it
  // and poll the row rather than holding the stream open.
  const process = useCallback(async (id: string) => {
    setProcessing((p) => new Set(p).add(id));
    setNotice(null);
    try {
      await fetch(`/api/alessandro/${id}/process`, { method: "POST" }).then((r) => r.body?.getReader().read());
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const res = await fetch("/api/alessandro");
        if (!res.ok) continue;
        const d = (await res.json()) as { meetings?: Meeting[]; kb_files?: KbFile[] };
        if (!Array.isArray(d.meetings)) break;
        setMeetings(d.meetings);
        setKbFiles(Array.isArray(d.kb_files) ? d.kb_files : []);
        if (d.meetings.find((m) => m.id === id)?.status === "processed") {
          setNotice("Knowledge Base updated — open the call to read what was added.");
          break;
        }
      }
    } finally {
      setProcessing((p) => { const n = new Set(p); n.delete(id); return n; });
    }
  }, []);

  async function detach(id: string) {
    const res = await fetch(`/api/meetings/${id}/alessandro`, { method: "DELETE" });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setNotice(`Couldn't move it back — ${d.error ?? "unknown error"}`);
      return;
    }
    await load();
  }

  async function openKb(name: string) {
    const res = await fetch(`/api/alessandro?file=${encodeURIComponent(name)}`);
    const doc = (await res.json().catch(() => null)) as { name?: string; content?: string } | null;
    if (res.ok && typeof doc?.content === "string") setOpenDoc({ name: doc.name ?? name, content: doc.content });
  }

  return (
    <div className="fade-in">
      <div>
        <h1 className="page-title">Alessandro</h1>
        <p className="mt-0.5 text-xs text-[var(--dim)]">
          His community calls and your Knowledge Base. Attach a call from Meetings, then process it to fold it into the KB topic files.
        </p>
      </div>

      {notice && (
        <div className="mt-4 rounded border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--muted)]">{notice}</div>
      )}

      {loading ? (
        <div className="mt-12 text-center text-sm text-[var(--faint)] pulse-soft">Loading…</div>
      ) : (
        <div className="mt-8 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
          {/* Calls */}
          <section>
            <h2 className="text-sm font-semibold text-[var(--text)]">
              Calls <span className="ml-1 text-[var(--dim)]">({meetings.length})</span>
            </h2>
            {meetings.length === 0 ? (
              <p className="mt-3 text-xs text-[var(--faint)]">
                No calls attached yet — go to Meetings and attach one to Alessandro.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {meetings.map((m) => (
                  <div key={m.id} className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <FathomLink meeting={m} />
                        <div className="mt-0.5 text-[11px] text-[var(--dim)]">
                          {fmtMeetingDate(m.meeting_date)} · {m.status}
                        </div>
                      </div>
                      <button
                        onClick={() => void process(m.id)}
                        disabled={processing.has(m.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2 py-1 text-[11px] text-[var(--muted)] hover:border-[#34D399] hover:text-[var(--text)] disabled:opacity-50 cursor-pointer"
                      >
                        <Sparkles size={10} className={processing.has(m.id) ? "animate-pulse" : ""} />
                        {processing.has(m.id) ? "Processing…" : m.status === "processed" ? "Re-process" : "Process into KB"}
                      </button>
                      <button
                        onClick={() => void detach(m.id)}
                        title="Move back to the Meetings inbox"
                        className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer"
                      >
                        <Undo2 size={14} />
                      </button>
                    </div>
                    {m.summary && (
                      <p className="mt-2 border-t border-[var(--panel-2)] pt-2 text-[11px] leading-relaxed text-[var(--dim)] line-clamp-3">
                        {m.summary}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* KB topic files */}
          <section>
            <h2 className="text-sm font-semibold text-[var(--text)]">Knowledge Base</h2>
            <p className="mt-1 text-[11px] text-[var(--faint)]">Brain/Alessandro/Knowledge Base</p>
            <div className="mt-3 space-y-1.5">
              {kbFiles.length === 0 && <p className="text-xs text-[var(--faint)]">No topic files found.</p>}
              {kbFiles.map((f) => (
                <button
                  key={f.name}
                  onClick={() => void openKb(f.name)}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)] px-3 py-2 text-left hover:border-[#34D399] cursor-pointer"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <BookOpen size={12} className="flex-shrink-0 text-[var(--faint)]" />
                    <span className="truncate text-xs text-[var(--muted)]">{f.name.replace(/\.md$/, "").replace(/_/g, " ")}</span>
                  </span>
                  <span className="flex-shrink-0 text-[10px] tabular-nums text-[var(--faint)]">
                    {f.updated_at.slice(0, 10)}
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>
      )}

      {openDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6" onClick={() => setOpenDoc(null)}>
          <div
            className="flex h-[85vh] w-full max-w-3xl flex-col rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] fade-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--panel-2)] px-5 py-3">
              <span className="text-sm font-medium text-[var(--text)]">{openDoc.name}</span>
              <button
                onClick={() => setOpenDoc(null)}
                className="rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--dim)] hover:text-[var(--text)] cursor-pointer"
              >
                Close
              </button>
            </div>
            <pre className="flex-1 overflow-y-auto whitespace-pre-wrap break-words p-5 font-sans text-xs leading-relaxed text-[var(--muted)]">
              {openDoc.content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
