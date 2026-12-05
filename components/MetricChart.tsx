"use client";

import { useMemo, useRef, useState } from "react";

export interface SeriesPoint {
  date: string; // YYYY-MM-DD
  value: number;
}

/** Fixed metric→color assignment (color follows the entity, never rank). */
export const METRIC_COLORS: Record<string, string> = {
  mrr: "#059669",
  collected_this_month: "#059669",
  stripe_collected_this_month: "#059669",
  stripe_mrr: "#059669",
  followers: "#3B82F6",
  avg_views_recent: "#3B82F6",
  members: "#3B82F6",
  calls_booked_30d: "#3B82F6",
  calls_upcoming: "#3B82F6",
  stripe_active_subs: "#3B82F6",
  avg_engagement_pct: "#D97706",
};

export const METRIC_LABELS: Record<string, string> = {
  mrr: "MRR",
  collected_this_month: "Collected this month",
  stripe_collected_this_month: "Stripe — collected this month",
  stripe_mrr: "Stripe MRR (active subs)",
  stripe_active_subs: "Active subscriptions",
  followers: "IG followers",
  avg_views_recent: "Avg views (recent posts)",
  members: "Telegram members",
  calls_booked_30d: "Calls booked (30d)",
  calls_upcoming: "Calls upcoming",
  avg_engagement_pct: "Engagement %",
};

const W = 560;
const H = 160;
const PAD = { top: 12, right: 12, bottom: 22, left: 46 };

function fmt(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${Math.round(n / 1000)}k`;
  if (Math.abs(n) >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Single-series line chart (SVG): 2px line, recessive grid, crosshair + tooltip
 * on hover. Single series → the title carries identity, no legend box.
 */
export function MetricChart({ metric, points }: { metric: string; points: SeriesPoint[] }) {
  const color = METRIC_COLORS[metric] ?? "#3B82F6";
  const label = METRIC_LABELS[metric] ?? metric;
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  const { path, area, xs, ys, yTicks, minY, maxY } = useMemo(() => {
    const vals = points.map((p) => p.value);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (lo === hi) { lo = lo * 0.9 - 1; hi = hi * 1.1 + 1; }
    const span = hi - lo;
    lo -= span * 0.08;
    hi += span * 0.08;

    const iw = W - PAD.left - PAD.right;
    const ih = H - PAD.top - PAD.bottom;
    const xs = points.map((_, i) => PAD.left + (points.length === 1 ? iw / 2 : (i / (points.length - 1)) * iw));
    const ys = points.map((p) => PAD.top + ih - ((p.value - lo) / (hi - lo)) * ih);

    const path = xs.map((x, i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(" ");
    const area = `${path} L${xs[xs.length - 1].toFixed(1)},${PAD.top + ih} L${xs[0].toFixed(1)},${PAD.top + ih} Z`;

    const yTicks = [lo + (hi - lo) * 0.15, lo + (hi - lo) * 0.55, lo + (hi - lo) * 0.95];
    return { path, area, xs, ys, yTicks, minY: lo, maxY: hi };
  }, [points]);

  if (!points.length) return null;
  const ih = H - PAD.top - PAD.bottom;

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    let bestDist = Infinity;
    xs.forEach((x, i) => {
      const d = Math.abs(x - px);
      if (d < bestDist) { bestDist = d; best = i; }
    });
    setHover(best);
  }

  const h = hover;

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-medium text-[var(--muted)]">{label}</span>
        <span className="text-sm font-semibold tabular-nums text-[var(--text)]">
          {fmt(points[points.length - 1].value)}
        </span>
      </div>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="mt-2 w-full cursor-crosshair"
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        role="img"
        aria-label={`${label} over time, latest ${fmt(points[points.length - 1].value)}`}
      >
        {/* recessive grid */}
        {yTicks.map((t, i) => {
          const y = PAD.top + ih - ((t - minY) / (maxY - minY)) * ih;
          return (
            <g key={i}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="var(--panel-2)" strokeWidth={1} />
              <text x={PAD.left - 6} y={y + 3} textAnchor="end" fontSize={9} fill="var(--faint)">{fmt(t)}</text>
            </g>
          );
        })}
        {/* x labels: first + last */}
        <text x={xs[0]} y={H - 6} textAnchor="start" fontSize={9} fill="var(--faint)">{points[0].date.slice(5)}</text>
        {points.length > 1 && (
          <text x={xs[xs.length - 1]} y={H - 6} textAnchor="end" fontSize={9} fill="var(--faint)">
            {points[points.length - 1].date.slice(5)}
          </text>
        )}
        <path d={area} fill={color} opacity={0.08} />
        <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {points.length === 1 && <circle cx={xs[0]} cy={ys[0]} r={4} fill={color} />}
        {/* crosshair + tooltip */}
        {h != null && (
          <g>
            <line x1={xs[h]} x2={xs[h]} y1={PAD.top} y2={PAD.top + ih} stroke="var(--faint)" strokeWidth={1} strokeDasharray="3 3" />
            <circle cx={xs[h]} cy={ys[h]} r={4.5} fill={color} stroke="var(--panel-2)" strokeWidth={2} />
            {(() => {
              const boxW = 96;
              const bx = Math.min(Math.max(xs[h] - boxW / 2, PAD.left), W - PAD.right - boxW);
              const by = ys[h] - 34 < PAD.top ? ys[h] + 10 : ys[h] - 34;
              return (
                <g>
                  <rect x={bx} y={by} width={boxW} height={26} rx={5} fill="var(--panel-2)" stroke="var(--line)" />
                  <text x={bx + boxW / 2} y={by + 11} textAnchor="middle" fontSize={9} fill="var(--dim)">{points[h].date}</text>
                  <text x={bx + boxW / 2} y={by + 21} textAnchor="middle" fontSize={10} fontWeight={600} fill="#fff">
                    {fmt(points[h].value)}
                  </text>
                </g>
              );
            })()}
          </g>
        )}
      </svg>
    </div>
  );
}
