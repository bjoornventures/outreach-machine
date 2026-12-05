"use client";

import type { Meeting } from "@/lib/tracking-types";

/** Small shared UI atoms — keep the pages lean and the look consistent. */

/**
 * A meeting's title, linking straight to the recording in Fathom.
 * Fathom is where you actually watch the call, so the title is the link — no interstitial.
 * Falls back to plain text for the rare row with no fathom_url (hand-written vault notes).
 */
export function FathomLink({ meeting }: { meeting: Meeting }) {
  const label = meeting.title ?? meeting.vault_path;
  if (!meeting.fathom_url) {
    return <div className="truncate text-sm text-[var(--text)]" title={label}>{label}</div>;
  }
  return (
    <a
      href={meeting.fathom_url}
      target="_blank"
      rel="noreferrer"
      title="Open the recording in Fathom"
      className="block truncate text-sm text-[var(--text)] hover:text-[#34D399] hover:underline"
    >
      {label}
    </a>
  );
}

export function TierBadge({ tier, score }: { tier: string | null; score: number | null }) {
  if (!tier && score == null) return <span className="text-xs text-[var(--faint)]">—</span>;
  const color =
    tier === "A" ? "text-[#34D399] border-[#34D399]/40 bg-[#34D399]/10"
    : tier === "B" ? "text-[#F59E0B] border-[#F59E0B]/40 bg-[#F59E0B]/10"
    : "text-[var(--dim)] border-[var(--line)] bg-[var(--panel-2)]";
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium ${color}`}>
      {tier ?? "·"}
      {score != null && <span className="tabular-nums">{score}</span>}
    </span>
  );
}

export function KindBadge({ kind }: { kind: "prospect" | "client" }) {
  return kind === "client" ? (
    <span className="inline-flex rounded border border-[#34D399]/40 bg-[#34D399]/10 px-1.5 py-0.5 text-[11px] font-medium text-[#34D399]">
      Client
    </span>
  ) : (
    <span className="inline-flex rounded border border-[#3B82F6]/40 bg-[#3B82F6]/10 px-1.5 py-0.5 text-[11px] font-medium text-[#3B82F6]">
      Prospect
    </span>
  );
}

const STATUS_LABELS: Record<string, string> = {
  new: "New",
  value_given: "Value given",
  call_booked: "Discovery booked",
  discovery_done: "Discovery done",
  sales_call_booked: "Sales call booked",
  no_show: "No-show",
  proposal: "Proposal",
  won: "Won",
  lost: "Lost",
  not_a_fit: "Not a fit",
  partner: "Partner",
  on_hold: "On hold",
  active: "Active",
  paused: "Paused",
  churned: "Churned",
  internal: "Internal",
};

export function statusLabel(s: string): string {
  return STATUS_LABELS[s] ?? s;
}

export function StatusPill({ status }: { status: string }) {
  const good = ["won", "active", "call_booked", "sales_call_booked"].includes(status);
  const bad = ["lost", "churned", "not_a_fit", "no_show"].includes(status);
  const muted = ["partner", "internal", "on_hold", "paused"].includes(status);
  const color = good
    ? "text-[#34D399] border-[#34D399]/30"
    : bad
      ? "text-[#EF4444] border-[#EF4444]/30"
      : muted
        ? "text-[var(--dim)] border-[#232323]"
        : "text-[var(--muted)] border-[var(--line)]";
  return (
    <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${color}`}>
      {statusLabel(status)}
    </span>
  );
}

export function StatTile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-4">
      <div className="text-[11px] uppercase tracking-wider text-[var(--dim)]">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">{value}</div>
      {hint && <div className="mt-0.5 text-[11px] text-[var(--faint)]">{hint}</div>}
    </div>
  );
}

export function HappinessDots({ value }: { value: number | null }) {
  if (value == null) return <span className="text-xs text-[var(--faint)]">—</span>;
  const color = value >= 7 ? "#34D399" : value >= 4 ? "#F59E0B" : "#EF4444";
  return (
    <span className="inline-flex items-center gap-1" title={`${value}/10`}>
      <span className="flex gap-[2px]">
        {Array.from({ length: 10 }, (_, i) => (
          <span
            key={i}
            className="h-2 w-[3px] rounded-sm"
            style={{ background: i < value ? color : "var(--line)" }}
          />
        ))}
      </span>
      <span className="text-[11px] tabular-nums" style={{ color }}>{value}</span>
    </span>
  );
}

export function timeAgo(iso: string | null): string {
  if (!iso) return "never";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}
