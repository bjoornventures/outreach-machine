"use client";

import { useSearchParams, useRouter, usePathname } from "next/navigation";
import ContentProviders from "@/components/content/ContentProviders";
import PipelineView from "@/components/content/PipelineView";
import EditingView from "@/components/content/EditingView";
import BrollReviewView from "@/components/content/BrollReviewView";
import YoutubeView from "@/components/content/YoutubeView";
import ContentPlanner from "@/components/planner/ContentPlanner";

// The Content tab of a client workspace: four of content-dashboard's five top-level screens,
// folded into one tab of the account they were always about.
//
// They were four sidebar entries in the old app because the old app had nothing else to be — the
// whole product was the content operation, so its stages could afford a nav slot each. In the hub
// they are four stages of ONE thing (make the video), which is one tab of one client, next to that
// client's meetings, to-dos and roadmap. Keeping them as four hub-level destinations would have
// re-created the twelve-flat-items problem M2 just finished removing.
//
// The sub-tab is in the URL (`?view=`) rather than in state so a link into "Editing for Clientco" is
// a real link, and so a reload does not dump you back on Pipeline.

// Planner (30 Oct 2026) is the content plan for this brand and the default; the four older studio views stay behind it.
const VIEWS = ["Planner", "Pipeline", "Editing", "B-roll", "YouTube"] as const;
type View = (typeof VIEWS)[number];

export default function ContentTab({ accountId }: { accountId: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();

  const raw = params.get("view");
  const view: View = (VIEWS as readonly string[]).includes(raw ?? "") ? (raw as View) : "Planner";

  function go(v: View) {
    const next = new URLSearchParams(Array.from(params.entries()));
    next.set("view", v);
    router.replace(`${path}?${next.toString()}`, { scroll: false });
  }

  const tabRow = (
    <div className="mb-4 flex flex-shrink-0 items-center gap-1">
      {VIEWS.map((v) => (
        <button
          key={v}
          onClick={() => go(v)}
          className={[
            "cursor-pointer rounded-md px-2.5 py-1 text-[12px] transition-colors",
            v === view
              ? "bg-[var(--blue)]/12 font-medium text-[var(--ember)]"
              : "text-[#8a8a8a] hover:bg-[var(--panel-2)] hover:text-[var(--text)]",
          ].join(" ")}
        >
          {v}
        </button>
      ))}
    </div>
  );

  // The planner is its own screen (no studio providers, no activity column), so it gets the full width. The old
  // studio views moved to one quiet line under it (31 Oct 2026): the client page already has a row of sub-tabs, and a
  // second row on top of it was one too many.
  if (view === "Planner") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <ContentPlanner accountId={accountId} />
        <div className="mt-6 flex flex-wrap items-center gap-1 text-[12px] text-[var(--faint)]">
          <span className="mr-1">More views:</span>
          {VIEWS.filter((v) => v !== "Planner").map((v) => (
            <button key={v} onClick={() => go(v)} className="cursor-pointer rounded px-1.5 py-0.5 hover:bg-[var(--panel-2)] hover:text-[var(--text)]">{v}</button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <ContentProviders accountId={accountId}>
      <div className="flex min-h-0 flex-1 flex-col">
        {tabRow}
        {view === "Pipeline" && <PipelineView />}
        {view === "Editing" && <EditingView />}
        {view === "B-roll" && <BrollReviewView />}
        {view === "YouTube" && <YoutubeView />}
      </div>
    </ContentProviders>
  );
}
