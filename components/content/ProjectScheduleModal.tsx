"use client";

import { useState } from "react";
import { usePrepare } from "@/components/content/PrepareContext";
import { X, Check, CalendarPlus } from "lucide-react";

type Platform = "instagram" | "tiktok" | "youtube" | "linkedin" | "facebook" | "x";
type CaptionLen = "short" | "medium" | "long";
const SCHED_PLATFORMS: { key: Platform; label: string; color: string }[] = [
  { key: "instagram", label: "Instagram", color: "text-[#E1306C]" },
  { key: "tiktok",    label: "TikTok",    color: "text-[#69C9D0]" },
  { key: "youtube",   label: "YT Shorts", color: "text-[#FF0000]" },
  { key: "linkedin",  label: "LinkedIn",  color: "text-[#0A66C2]" },
  { key: "facebook",  label: "Facebook",  color: "text-[#1877F2]" },
  { key: "x",         label: "X",         color: "text-[var(--muted)]"    },
];

export function ProjectScheduleModal({ folder, accountId, clientName, onClose, onDone }: {
  folder: { folder: string; videos: { name: string; path: string }[] };
  accountId: string; clientName: string;
  onClose: () => void; onDone: () => void;
}) {
  const { startPrepare } = usePrepare();
  // YouTube excluded by default: short-form clips use copyrighted background music that
  // YouTube Content ID blocks (not just demonetizes). Toggle YT back on per-batch only
  // once the clip uses cleared/royalty-free music. Long-form YT publishes via the YouTube tab.
  const [platforms, setPlatforms] = useState<Platform[]>(["instagram", "tiktok"]);
  const [genCaptions, setGenCaptions] = useState(true);
  const running = false;
  const progress: Record<string, string> = {};
  // Per-video caption length, plus a default applied to any not individually set
  const [defaultLen, setDefaultLen] = useState<CaptionLen>("medium");
  const [lengths, setLengths] = useState<Record<string, CaptionLen>>({});
  const lenOf = (name: string) => lengths[name] ?? defaultLen;

  function toggle(p: Platform) {
    setPlatforms(prev => prev.includes(p) ? prev.filter(x => x !== p) : [...prev, p]);
  }

  // Fire the whole batch into the app-level PrepareProvider and close immediately —
  // it transcribes + captions + queues all clips in the background (survives navigation).
  function prepare() {
    startPrepare({
      folder: folder.folder,
      videos: folder.videos.map(v => ({ name: v.name, path: v.path, length: lenOf(v.name) })),
      accountId, clientName, platforms, genCaptions,
      onDone,
    });
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/70 backdrop-blur-sm" onClick={running ? undefined : onClose}>
      <div className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] shadow-2xl fade-in" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--panel-2)] flex-shrink-0">
          <div>
            <p className="text-sm font-semibold text-[var(--text)]">Schedule project</p>
            <p className="text-[10px] text-[var(--faint)] mt-0.5">{folder.folder} · {folder.videos.length} clip{folder.videos.length > 1 ? "s" : ""} → queue</p>
          </div>
          <button onClick={onClose} disabled={running} className="text-[var(--faint)] hover:text-[var(--text)] transition-colors disabled:opacity-30"><X size={15} /></button>
        </div>

        <div className="p-5 space-y-4 flex-shrink-0">
          <div>
            <label className="block text-[10px] text-[var(--faint)] uppercase tracking-wider mb-1.5">Platforms (all clips)</label>
            <div className="flex flex-wrap gap-1.5">
              {SCHED_PLATFORMS.map(({ key, label, color }) => (
                <button key={key} onClick={() => toggle(key)} disabled={running}
                  className={["rounded-md border px-2.5 py-1 text-xs transition-colors", platforms.includes(key) ? `border-[var(--ember)] bg-[var(--blue)]/10 ${color}` : "border-[var(--line)] text-[var(--faint)] hover:text-[var(--muted)]"].join(" ")}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <div onClick={() => !running && setGenCaptions(v => !v)}
              className={`h-4 w-4 rounded border flex items-center justify-center transition-colors ${genCaptions ? "bg-[var(--blue)] border-[var(--ember)]" : "border-[var(--line)]"}`}>
              {genCaptions && <Check size={10} className="text-[var(--ink-on-blue)]" />}
            </div>
            <span className="text-xs text-[var(--muted)]">Auto-generate captions <span className="text-[var(--faint)]">(reuses transcript, or transcribes if none · ~30s/clip)</span></span>
          </label>

          {/* Default caption length applied to all clips (override per-clip below) */}
          {genCaptions && (
            <div className="flex items-center gap-2 mt-2">
              <span className="text-[10px] text-[var(--faint)] uppercase tracking-wider">Length (all)</span>
              <div className="flex items-center gap-1">
                {(["short", "medium", "long"] as const).map(l => (
                  <button key={l} onClick={() => { setDefaultLen(l); setLengths({}); }} disabled={running}
                    className={["rounded px-2 py-0.5 text-[10px] capitalize transition-colors", defaultLen === l ? "bg-[var(--blue)]/10 text-[var(--ember)]" : "text-[var(--faint)] hover:text-[var(--dim)]"].join(" ")}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Progress / clip list */}
        <div className="flex-1 overflow-y-auto px-5 pb-3 space-y-1 min-h-0">
          {folder.videos.map(v => (
            <div key={v.name} className="flex items-center gap-2 text-[11px]">
              <span className="text-[var(--faint)] truncate flex-1">{v.name}</span>
              {genCaptions && !running && (
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  {(["short", "medium", "long"] as const).map(l => (
                    <button key={l} title={l} onClick={() => setLengths(prev => ({ ...prev, [v.name]: l }))}
                      className={["rounded px-1 py-0.5 text-[9px] uppercase transition-colors", lenOf(v.name) === l ? "bg-[var(--blue)]/10 text-[var(--ember)]" : "text-[var(--faint)] hover:text-[var(--dim)]"].join(" ")}>
                      {l[0]}
                    </button>
                  ))}
                </div>
              )}
              <span className={`flex-shrink-0 ${progress[v.name]?.startsWith("✓") ? "text-[#22C55E]" : "text-[var(--ember)]"}`}>
                {progress[v.name] ?? "—"}
              </span>
            </div>
          ))}
        </div>

        <div className="flex flex-col gap-1.5 px-5 pb-5 pt-3 border-t border-[var(--panel-2)] flex-shrink-0">
          <button onClick={prepare} disabled={platforms.length === 0}
            className="flex items-center justify-center gap-2 rounded-lg bg-[var(--blue)] py-2.5 text-sm font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-40 transition-colors">
            <CalendarPlus size={14} /> Prepare {folder.videos.length} clip{folder.videos.length > 1 ? "s" : ""}
          </button>
          <p className="text-[10px] text-[var(--faint)] text-center">Runs in the background — this closes and progress shows on the project in Editing.</p>
        </div>
      </div>
    </div>
  );
}
