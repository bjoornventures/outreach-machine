"use client";

import { useEffect, useState } from "react";
import { useClient } from "@/components/content/ClientContext";
import { fetchArray } from "@/lib/content/fetch-json";
import { Activity, Loader2 } from "lucide-react";

interface AgentRun {
  id: string;
  skill: string;
  account_id: string | null;
  args: Record<string, unknown> | null;
  status: "running" | "done" | "error";
  output: string | null;
  error: string | null;
  progress: { phase?: string; pct?: number } | null;
  started_at: string;
  completed_at: string | null;
}

const SKILL_CONFIG: Record<string, { color: string; label: string }> = {
  script:               { color: "bg-[var(--blue)]",    label: "Script"     },
  caption:              { color: "bg-[var(--blue)]",    label: "Caption"    },
  "youtube-description":{ color: "bg-[#FF0000]",    label: "YT Desc"    },
  research:             { color: "bg-[#F59E0B]",    label: "Research"   },
  scrape:               { color: "bg-[#F59E0B]",    label: "Research"   },
  repurpose:            { color: "bg-[#FF0000]",    label: "Repurpose"  },
  "onboarding-assets":  { color: "bg-[#A855F7]",    label: "Onboarding" },
  ingest:               { color: "bg-[#A855F7]",    label: "Ingest"     },
};

function dot(skill: string, status: AgentRun["status"]) {
  if (status === "error") return "bg-[#EF4444]";
  if (status === "running") return "bg-[var(--blue)]";
  return SKILL_CONFIG[skill]?.color ?? "bg-[var(--faint)]";
}

// A run still "running" after this long has almost certainly stalled (browser tab
// suspended, upload froze, etc.) — surface it instead of showing "Running…" forever.
// Upload/transcription-heavy skills (large raw video → Zernio + Whisper) legitimately
// run far longer, so they get a much higher ceiling before we call them stalled.
const STALL_MS = 15 * 60 * 1000;
const LONG_STALL_MS = 90 * 60 * 1000;
const LONG_SKILLS = new Set(["youtube-publish", "youtube-repurpose", "repurpose", "scrape", "onboarding-assets"]);
function isStalled(r: AgentRun) {
  const limit = LONG_SKILLS.has(r.skill) ? LONG_STALL_MS : STALL_MS;
  return r.status === "running" && Date.now() - new Date(r.started_at).getTime() > limit;
}

function label(run: AgentRun): string {
  const cfg = SKILL_CONFIG[run.skill];
  const base = cfg?.label ?? run.skill;
  if (run.skill === "script" && run.args?.format) return `Script · ${run.args.format}`;
  if (run.skill === "script" && run.args?.clientName) return `Script · ${run.args.clientName}`;
  return base;
}

function reltime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  if (diff < 60_000) return "just now";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}h ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export default function ActivityFeed() {
  const { client } = useClient();
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    if (!client) return;
    setLoading(true);
    try {
      setRuns(await fetchArray<AgentRun>(`/api/content/agent-runs?account_id=${client.id}&limit=30`));
    } catch {} finally { setLoading(false); }
  }

  useEffect(() => { load(); }, [client?.id]);

  // Poll every 10s so running tasks update
  useEffect(() => {
    const id = setInterval(load, 10_000);
    return () => clearInterval(id);
  }, [client?.id]);

  const hasRunning = runs.some(r => r.status === "running");

  return (
    <aside className="flex w-[220px] flex-shrink-0 flex-col border-l border-[var(--panel-2)] bg-[var(--bg)]">
      <div className="flex h-12 flex-shrink-0 items-center justify-between border-b border-[var(--panel-2)] px-4">
        <div className="flex items-center gap-2">
          <Activity size={13} className="text-[var(--faint)]" />
          <span className="text-[11px] font-medium text-[var(--faint)] uppercase tracking-wider">Activity</span>
        </div>
        {hasRunning && <Loader2 size={11} className="animate-spin text-[var(--ember)]" />}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {!client ? (
          <p className="text-[11px] text-[var(--faint)] text-center mt-6">Select a client</p>
        ) : loading && runs.length === 0 ? (
          <div className="flex justify-center mt-6"><Loader2 size={14} className="animate-spin text-[var(--faint)]" /></div>
        ) : runs.length === 0 ? (
          <p className="text-[11px] text-[var(--faint)] text-center mt-6">No activity yet</p>
        ) : (
          runs.map(run => {
            const stalled = isStalled(run);
            return (
            <div key={run.id} className="flex gap-2.5">
              <div className="mt-1.5 flex-shrink-0">
                <div className={`h-1.5 w-1.5 rounded-full ${stalled ? "bg-[#F59E0B]" : dot(run.skill, run.status)} ${run.status === "running" && !stalled ? "live-dot" : ""}`} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-medium text-[var(--muted)] leading-tight truncate">{label(run)}</p>
                <p className="text-[10px] text-[var(--faint)] mt-0.5 flex items-center gap-1">
                  {run.status === "running" && (stalled
                    ? <span className="text-[#F59E0B]">Stalled — likely interrupted</span>
                    : <span className="text-[var(--ember)] truncate max-w-[130px]">{run.progress?.phase || "Running…"}</span>)}
                  {run.status === "done" && <span className="text-[#22C55E]">Done</span>}
                  {run.status === "error" && <span className="text-[#EF4444]">Error</span>}
                  <span>·</span>
                  <span>{reltime(run.started_at)}</span>
                </p>
              </div>
            </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
