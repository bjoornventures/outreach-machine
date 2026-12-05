"use client";

// Meant to be mounted on the Today page (app/(dash)/today/page.tsx) — another workstream owns that
// file, so this component is self-contained and mounts anywhere: <ExecuteButton />.

// WHAT THIS BUTTON DOES, AND WHAT IT DELIBERATELY DOES NOT
//
// It runs the execute loop (POST /api/execute): every open to-do of Adam's is sorted into "I can
// do this", "I need to ask something first" and "this is yours", the first bucket becomes a work
// order an agent drafts, the second becomes a BLOCKED work order carrying the question. Both land
// in the "In progress" band on Today, which reads work_orders already — so this button needs to
// render no results of its own, only progress.
//
// It never sends anything. The loop drafts and Adam approves; that gate is the reason the copy
// under the button says so out loud rather than leaving it to be assumed.
//
// Progress goes through useDurableJob for one reason: a real run is several minutes of `claude -p`
// calls, and a spinner inside a button is lost the moment Adam navigates. The job rehydrates from
// its tracking_runs row on the way back.

import { useState } from "react";
import { Play } from "lucide-react";
import { Button } from "@/components/ui";
import { JobProgress } from "@/components/job-progress";
import { useDurableJob } from "@/lib/jobs/useDurableJob";

export function ExecuteButton({ className = "" }: { className?: string }) {
  const [note, setNote] = useState<string | null>(null);

  const { jobs, start, retry, dismiss } = useDurableJob<{ dry: boolean }>({
    skill: "execute",
    endpoint: "/api/execute",
    buildBody: (o) => ({ dry: o.dry }),
    labelOf: () => "Drafting your to-dos",
    // Reload survival: an in-flight row for this skill re-attaches to a card with the same label.
    rehydrate: () => ({ label: "Drafting your to-dos" }),
  });

  const job = jobs[0] ?? null;
  const running = job?.state === "running";

  function run() {
    if (running) return;   // the server refuses a second run with 409 — don't ask it to
    setNote(null);
    start({ dry: false });
  }

  return (
    <div className={className}>
      <div className="flex items-center gap-2">
        <Button onClick={run} busy={running} size="sm">
          <Play size={13} /> Draft my to-dos
        </Button>
        <span className="text-xs text-[var(--faint)]">
          Goes through your open to-dos. Drafts what it can and asks about the rest.
          Nothing is sent. Everything comes back as a draft.
        </span>
      </div>

      {job && (
        <div className="mt-2">
          <JobProgress
            job={job}
            note="A few minutes. You can leave this page. It keeps going and the drafts show up below."
            onRetry={() => retry(job.id)}
            onDismiss={() => dismiss(job.id)}
          />
          {/* A 409 (a loop already in flight) surfaces through the hook as a connection failure,
              because the stream never opens. Name the likely cause rather than leaving "failed".
              Not under the hosted hub's "runs on your Mac" answer, which already says why. */}
          {job.state === "error" && !/mac/i.test(job.error ?? "") && (
            <p className="mt-1 text-xs text-[var(--faint)]">
              If this failed right away, one is probably already running. Only one runs at a time.
            </p>
          )}
        </div>
      )}
      {note && <p className="mt-1 text-xs text-[var(--faint)]">{note}</p>}
    </div>
  );
}
