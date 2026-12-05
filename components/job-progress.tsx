"use client";

// The card a long generation run gets to live in.
//
// Everything expensive in this dashboard is a `claude -p` run measured in minutes, and the old
// affordance for all of them was a 13px spinner inside the button that started it. That reads as
// "nothing happened": there's no elapsed time, no named step, and nothing at all after a reload.
// This is the opposite — a block that says which step is running, how long it's been going, and
// what is still to come, and that a durable job can rehydrate into after a reload.

import { Check, Loader2, X, AlertTriangle, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { DurableJob } from "@/lib/jobs/useDurableJob";

/** Ticks once a second so the elapsed clock actually moves — the point is proof of life. */
function useElapsed(startedAt: number, live: boolean): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);
  const secs = Math.max(0, Math.round(((live ? now : Math.max(now, startedAt)) - startedAt) / 1000));
  return secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s`;
}

export function JobProgress({ job, note, onRetry, onDismiss }: {
  job: DurableJob<unknown>;
  /** One line under the bar telling him what to expect — how long, and that he can leave. */
  note?: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const running = job.state === "running";
  const elapsed = useElapsed(job.startedAt, running);

  return (
    <div className={`rounded-lg border bg-[#0D0D0D] p-3 ${
      job.state === "error" ? "border-[#EF4444]/40" : running ? "border-[var(--ember)]/40" : "border-[#22C55E]/40"}`}>
      <div className="flex items-center gap-2">
        {running
          ? <Loader2 size={14} className="animate-spin text-[var(--ember)]" />
          : job.state === "error"
            ? <AlertTriangle size={14} className="text-[#EF4444]" />
            : <Check size={14} className="text-[#22C55E]" />}
        <span className="text-[13px] font-medium text-[var(--text)]">{job.label}</span>
        <span className="ml-auto text-[11px] tabular-nums text-[var(--faint)]">{elapsed}</span>
        {!running && onDismiss && (
          <button onClick={onDismiss} className="text-[var(--faint)] hover:text-[var(--text)]" title="Dismiss">
            <X size={13} />
          </button>
        )}
      </div>

      {/* An indeterminate-feeling bar would be a lie: these steps have known boundaries, so the
          bar moves in real jumps as each model run lands. */}
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-[#1A1A1A]">
        <div className={`h-full transition-all duration-500 ${
          job.state === "error" ? "bg-[#EF4444]" : job.state === "done" ? "bg-[#22C55E]" : "bg-[var(--blue)]"}`}
          style={{ width: `${Math.max(4, Math.min(100, job.pct))}%` }} />
      </div>

      {running && job.phase && <p className="mt-2 text-[12px] text-[var(--muted)]">{job.phase}</p>}
      {job.state === "error" && (
        <p className="mt-2 text-[12px] text-[#EF4444]">{job.error ?? "Failed."}</p>
      )}

      {job.steps.length > 0 && (
        <div className="mt-2 space-y-1">
          {job.steps.map((s) => (
            <div key={s.key} className="flex items-center gap-2 text-[12px]">
              {s.state === "done" ? <Check size={12} className="text-[#22C55E]" />
                : s.state === "running" ? <Loader2 size={12} className="animate-spin text-[var(--ember)]" />
                : s.state === "error" ? <AlertTriangle size={12} className="text-[#EF4444]" />
                : <span className="inline-block h-[12px] w-[12px] rounded-full border border-[var(--faint)]" />}
              <span className={
                s.state === "done" ? "text-[#9aa]"
                : s.state === "running" ? "text-[var(--text)]"
                : s.state === "error" ? "text-[#EF4444]" : "text-[var(--faint)]"}>{s.label}</span>
            </div>
          ))}
        </div>
      )}

      {running && note && <p className="mt-2 text-[11px] text-[var(--faint)]">{note}</p>}

      {job.state === "error" && onRetry && (
        <button onClick={onRetry}
          className="mt-2 inline-flex items-center gap-1.5 rounded border border-[var(--line)] px-2 py-1 text-[11px] text-[var(--muted)] hover:border-[var(--ember)] hover:text-[var(--text)]">
          <RotateCw size={11} /> Try again
        </button>
      )}
    </div>
  );
}
