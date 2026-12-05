"use client";

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

export function Button({
  children, onClick, disabled, busy, variant = "primary", size = "md", title, className = "",
}: {
  children: ReactNode; onClick?: () => void; disabled?: boolean; busy?: boolean;
  variant?: "primary" | "ghost" | "danger" | "send"; size?: "sm" | "md"; title?: string; className?: string;
}) {
  const base = "inline-flex items-center justify-center gap-1.5 rounded-md font-medium transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50";
  const sizes = { sm: "px-2.5 py-1 text-xs", md: "px-3 py-2 text-sm" };
  const variants = {
    primary: "bg-[var(--blue)] text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:bg-[var(--panel-2)] disabled:text-[var(--faint)]",
    // dark blue — distinct from the light-blue primary so Send DM reads as the final action
    send: "bg-[#1D4ED8] text-[var(--text)] hover:bg-[#1E40AF] disabled:bg-[var(--panel-2)] disabled:text-[var(--faint)]",
    ghost: "border border-[var(--line)] text-[var(--muted)] hover:border-[var(--ember)] hover:text-[var(--text)]",
    danger: "border border-[#EF4444]/50 text-[#EF4444] hover:bg-[#EF4444]/10",
  };
  return (
    <button title={title} onClick={onClick} disabled={disabled || busy}
      className={`${base} ${sizes[size]} ${variants[variant]} ${className}`}>
      {busy && <Loader2 size={14} className="animate-spin" />}
      {children}
    </button>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] ${className}`}>{children}</div>;
}

export function Stat({ label, value, accent }: { label: string; value: ReactNode; accent?: boolean }) {
  return (
    <Card className="px-4 py-3">
      <div className="text-[11px] uppercase tracking-wide text-[var(--dim)]">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${accent ? "text-[var(--ember)]" : "text-[var(--text)]"}`}>{value}</div>
    </Card>
  );
}

const TIER_COLORS: Record<string, string> = {
  A: "bg-[#22C55E]/15 text-[#22C55E]",
  B: "bg-[#F59E0B]/15 text-[#F59E0B]",
  C: "bg-[var(--dim)]/15 text-[var(--dim)]",
};
const STATUS_COLORS: Record<string, string> = {
  sourced: "bg-[#3B82F6]/15 text-[#3B82F6]",
  connect_queued: "bg-[#F59E0B]/15 text-[#F59E0B]",
  connect_sent: "bg-[#A855F7]/15 text-[#A855F7]",
  accepted: "bg-[var(--blue)]/15 text-[var(--ember)]",
  scored: "bg-[#22C55E]/15 text-[#22C55E]",
  message_queued: "bg-[#A855F7]/15 text-[#A855F7]",
  message_sent: "bg-[#22C55E]/15 text-[#22C55E]",
  replied: "bg-[var(--blue)]/20 text-[var(--ember)]",
  call_booked: "bg-[#22C55E]/20 text-[#22C55E]",
  discovery_done: "bg-[var(--blue)]/20 text-[var(--ember)]",
  closed: "bg-[#22C55E]/25 text-[#22C55E]",
  disqualified: "bg-[#EF4444]/15 text-[#EF4444]",
};

export function Badge({ kind, value }: { kind: "status" | "tier"; value: string }) {
  const map = kind === "tier" ? TIER_COLORS : STATUS_COLORS;
  const cls = map[value] ?? "bg-[var(--panel-2)] text-[#aaa]";
  return <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-medium ${cls}`}>{value.replace(/_/g, " ")}</span>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="rounded-[14px] border border-dashed border-[var(--line)] bg-[var(--panel-2)] p-8 text-center text-sm text-[var(--dim)]">{children}</div>;
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-sm font-semibold text-[var(--text)]">{children}</h2>
      {right}
    </div>
  );
}
