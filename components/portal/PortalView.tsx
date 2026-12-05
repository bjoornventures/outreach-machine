"use client";

// What the client sees. Modelled on the portal Alessandro screen-shared: a meeting list where each
// entry is date, recording link, the AI summary behind a "show more", and the next steps under it.
//
// This is the only screen in the app designed for someone who did not build it, which changes the
// rules. No jargon, no internal vocabulary ("prospect", "account", "touch", "lane"), no counts of
// things they cannot act on. Every section either tells them what happened or what they owe.

import { useState } from "react";
import { BarChart3, CalendarDays, CheckCircle2, Circle, ExternalLink, FileText, Map as MapIcon } from "lucide-react";
import type { Portal, PortalCopy, PortalMeeting, PortalMetric, PortalRoadmapItem } from "@/lib/portal";
import OnboardingSteps from "@/components/portal/OnboardingSteps";

export default function PortalView({ portal, copy }: { portal: Portal; copy: PortalCopy }) {
  const { account, meetings, roadmap, metrics, openForClient } = portal;
  // The portal's language decides the date format too. A Swedish page with US dates reads wrong.
  const locale = account.language === "sv" ? "sv-SE" : "en-GB";

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <header className="border-b border-[var(--panel-2)] px-6 py-5">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/bv-mark.svg" alt="Bjoorn Ventures" className="h-7 w-7" />
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold tracking-tight">{account.name}</div>
            {account.company && <div className="truncate text-[11px] text-[var(--faint)]">{account.company}</div>}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-10 px-6 py-8">
        {/* From "yes" to the first weekly call. First on the page until it is done, then one line. */}
        {portal.onboarding && <OnboardingSteps initial={portal.onboarding} token={portal.token} />}

        {/* Waiting on you — first, because it is the only part they can act on. Always rendered:
            a section that disappears when it is empty reads as "not loaded", where the one line
            "nothing is waiting on you" is genuinely useful news. */}
        <section>
          <SectionTitle icon={<Circle size={14} />}>{copy.yourItems}</SectionTitle>
          {openForClient.length === 0 ? (
            <p className="mt-3 text-[13px] text-[var(--faint)]">{copy.nothingOpen}</p>
          ) : (
            <div className="mt-3 space-y-1.5">
              {openForClient.map((t) => (
                <div key={t.id} className="flex items-start gap-3 rounded-lg border border-[#F59E0B]/25 bg-[#F59E0B]/[0.04] px-4 py-3">
                  <Circle size={13} className="mt-0.5 shrink-0 text-[#F59E0B]" />
                  <span className="min-w-0 flex-1 text-[13px] text-[var(--muted)]">{t.text}</span>
                  {t.dueOn && (
                    <span className="shrink-0 text-[11px] tabular-nums text-[var(--dim)]">
                      {new Date(t.dueOn + "T00:00:00").toLocaleDateString(locale, { day: "numeric", month: "short" })}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Your brand: the one document a client asks for again and again. */}
        {portal.blueprintUrl && (
          <section>
            <SectionTitle icon={<FileText size={14} />}>{copy.yourBrand}</SectionTitle>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--line)] bg-[var(--panel-2)] px-4 py-3">
              <p className="min-w-0 flex-1 text-[13px] text-[var(--muted)]">{copy.brandIntro}</p>
              <a href={portal.blueprintUrl} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] hover:border-[var(--ember)]">
                {copy.openBlueprint} <ExternalLink size={12} />
              </a>
            </div>
          </section>
        )}

        {/* Roadmap */}
        <section>
          <SectionTitle icon={<MapIcon size={14} />}>{copy.roadmap}</SectionTitle>
          {roadmap.length === 0 ? (
            <p className="mt-3 text-[13px] text-[var(--faint)]">{copy.noRoadmap}</p>
          ) : (
            <div className="mt-3 space-y-1.5">
              {roadmap.map((r) => <RoadmapRow key={r.id} r={r} copy={copy} locale={locale} />)}
            </div>
          )}
        </section>

        {/* Performance — only when there is something connected. An empty chart frame reads as
            "your results are zero", which is not what "we have not wired this up yet" means. */}
        {metrics.length > 0 && (
          <section>
            <SectionTitle icon={<BarChart3 size={14} />}>{copy.performance}</SectionTitle>
            <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
              {metrics.map((m) => <MetricCard key={m.metric} m={m} locale={locale} />)}
            </div>
          </section>
        )}

        {/* Meetings */}
        <section>
          <SectionTitle icon={<CalendarDays size={14} />}>{copy.meetings}</SectionTitle>
          {meetings.length === 0 ? (
            <p className="mt-3 text-[13px] text-[var(--faint)]">{copy.noMeetings}</p>
          ) : (
            <div className="mt-3 space-y-3">
              {meetings.map((m) => <MeetingCard key={m.id} m={m} copy={copy} locale={locale} />)}
            </div>
          )}
        </section>
      </main>

      <footer className="border-t border-[var(--panel-2)] px-6 py-6 text-center text-[11px] text-[var(--faint)]">
        Bjoorn Ventures
      </footer>
    </div>
  );
}

/**
 * A sparkline plus the latest value and the change across the window.
 *
 * Deliberately not a charting library: this page must stay a single server-rendered document with
 * no CDN dependency, and a client reading four numbers does not need pan, zoom or a tooltip.
 */
function MetricCard({ m, locale }: { m: PortalMetric; locale: string }) {
  const pts = m.points;
  const latest = pts[pts.length - 1]?.value ?? 0;
  const first = pts[0]?.value ?? 0;
  const delta = latest - first;

  const max = Math.max(...pts.map((p) => p.value), 1);
  const min = Math.min(...pts.map((p) => p.value), 0);
  const span = max - min || 1;
  const path = pts
    .map((p, i) => {
      const x = pts.length === 1 ? 100 : (i / (pts.length - 1)) * 100;
      const y = 30 - ((p.value - min) / span) * 28;
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <div className="rounded-[14px] border border-[#1A1A1A] bg-[var(--panel-2)] px-4 py-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[11px] uppercase tracking-wider text-[var(--dim)]">
          {m.metric.replace(/_/g, " ")}
        </span>
        {delta !== 0 && (
          <span className={`shrink-0 text-[11px] tabular-nums ${delta > 0 ? "text-[#34D399]" : "text-[#F59E0B]"}`}>
            {delta > 0 ? "+" : ""}{delta.toLocaleString(locale)}
          </span>
        )}
      </div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">
        {latest.toLocaleString(locale)}
      </div>
      {pts.length > 1 && (
        <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="mt-2 h-8 w-full" aria-hidden>
          <path d={path} fill="none" stroke="var(--ember)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
      )}
    </div>
  );
}

function SectionTitle({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <h2 className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wider text-[var(--dim)]">
      <span className="text-[var(--faint)]">{icon}</span>
      {children}
    </h2>
  );
}

const ROADMAP_TONE: Record<PortalRoadmapItem["status"], { dot: string; text: string }> = {
  planned:     { dot: "bg-[var(--faint)]",    text: "text-[var(--dim)]" },
  in_progress: { dot: "bg-[var(--blue)]", text: "text-[var(--ember)]" },
  done:        { dot: "bg-[#34D399]", text: "text-[#34D399]" },
  blocked:     { dot: "bg-[#F59E0B]", text: "text-[#F59E0B]" },
};

function RoadmapRow({ r, copy, locale }: { r: PortalRoadmapItem; copy: PortalCopy; locale: string }) {
  const tone = ROADMAP_TONE[r.status];
  return (
    <div className="flex items-start gap-3 rounded-lg border border-[#1A1A1A] bg-[var(--panel-2)] px-4 py-3">
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${tone.dot}`} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-2">
          <span className={`text-[13px] ${r.status === "done" ? "text-[var(--dim)] line-through" : "text-[var(--text)]"}`}>
            {r.title}
          </span>
          {r.phase && <span className="rounded bg-[#1A1A1A] px-1.5 py-px text-[10px] text-[var(--dim)]">{r.phase}</span>}
          {/* Colour is never the only signal — the status word is always printed next to the dot. */}
          <span className={`text-[10px] ${tone.text}`}>{copy.status[r.status]}</span>
        </div>
        {r.detail && <p className="mt-1 text-[12px] leading-relaxed text-[var(--dim)]">{r.detail}</p>}
      </div>
      {r.targetDate && (
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--faint)]">
          {new Date(r.targetDate + "T00:00:00").toLocaleDateString(locale, { day: "numeric", month: "short" })}
        </span>
      )}
    </div>
  );
}

/** Roughly the first paragraph. Long enough to be useful collapsed, short enough to stay a teaser. */
const SUMMARY_CLAMP = 320;

function MeetingCard({ m, copy, locale }: { m: PortalMeeting; copy: PortalCopy; locale: string }) {
  const [expanded, setExpanded] = useState(false);
  const summary = m.summary ?? "";
  const long = summary.length > SUMMARY_CLAMP;
  const shown = expanded || !long ? summary : summary.slice(0, SUMMARY_CLAMP).trimEnd() + "…";

  return (
    <article className="rounded-[14px] border border-[#1A1A1A] bg-[var(--panel-2)] px-5 py-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 truncate text-[14px] font-medium text-[var(--text)]">{m.title ?? "—"}</h3>
        {m.date && (
          <time className="shrink-0 text-[11px] tabular-nums text-[var(--faint)]">
            {new Date(m.date).toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" })}
          </time>
        )}
      </div>

      {m.recordingUrl && (
        <a
          href={m.recordingUrl}
          target="_blank"
          rel="noreferrer"
          className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] text-[var(--ember)] hover:underline"
        >
          <ExternalLink size={12} /> {copy.watchRecording}
        </a>
      )}

      {summary && (
        <>
          <p className="mt-3 whitespace-pre-line text-[13px] leading-relaxed text-[var(--muted)]">{shown}</p>
          {long && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="mt-1.5 text-[11px] text-[var(--dim)] hover:text-[var(--text)] cursor-pointer"
            >
              {expanded ? copy.showLess : copy.showMore}
            </button>
          )}
        </>
      )}

      {m.nextSteps.length > 0 && (
        <div className="mt-4 border-t border-[#1A1A1A] pt-3">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--faint)]">{copy.nextSteps}</div>
          <ul className="mt-2 space-y-1.5">
            {m.nextSteps.map((s) => (
              <li key={s.id} className="flex items-start gap-2.5">
                {s.done
                  ? <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-[#34D399]" />
                  : <Circle size={13} className="mt-0.5 shrink-0 text-[var(--faint)]" />}
                <span className={`min-w-0 flex-1 text-[12.5px] leading-relaxed ${s.done ? "text-[var(--faint)] line-through" : "text-[var(--muted)]"}`}>
                  {s.text}
                </span>
                {s.dueOn && (
                  <span className="shrink-0 text-[10px] tabular-nums text-[var(--faint)]">
                    {new Date(s.dueOn + "T00:00:00").toLocaleDateString(locale, { day: "numeric", month: "short" })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </article>
  );
}
