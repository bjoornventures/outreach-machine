"use client";

// One line at the top of Today: what outreach needs from Adam this morning. Today itself stays the client lane
// (Adam, 24 Oct 2026). Each number is its own link to the page it counts (7 Nov 2026: the whole strip was one link,
// so "3 Looms owed" opened the Pipeline). The numbers are the rail's: /api/people/summary is head counts only, where
// the old strip pulled 500 + 500 full rows to work out six numbers.

import { useEffect, useState } from "react";
import Link from "next/link";
import { Star } from "lucide-react";

interface Counts { newCandidates?: number; readyToSend?: number; readyToSendEn?: number; looms?: number }

export function MorningStrip() {
  const [c, setC] = useState<Counts | null>(null);
  useEffect(() => {
    let alive = true;
    fetch("/api/people/summary")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Counts | null) => { if (alive && d) setC(d); })
      .catch(() => { /* the strip is optional */ });
    return () => { alive = false; };
  }, []);
  if (!c) return null;

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts: { href: string; text: string }[] = [
    c.newCandidates ? { href: "/people/dream100", text: plural(c.newCandidates, "new name to review", "new names to review") } : null,
    c.readyToSend ? { href: "/people/send", text: `${c.readyToSend} Swedish ready to send` } : null,
    c.readyToSendEn ? { href: "/english/send", text: `${c.readyToSendEn} English ready to send` } : null,
    c.looms ? { href: "/looms", text: plural(c.looms, "Loom to do", "Looms to do") } : null,
  ].filter((p): p is { href: string; text: string } => !!p);

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[14px] border border-[var(--line)] bg-[var(--panel)] px-4 py-3 text-sm">
      <Star size={14} className="text-[var(--gold)]" />
      <b>Outreach this morning</b>
      {parts.length === 0 ? (
        <span className="text-[var(--dim)]">Nothing waiting on you.</span>
      ) : (
        parts.map((p, i) => (
          <span key={p.href} className="flex items-center gap-2">
            {i > 0 && <span className="text-[var(--faint)]">·</span>}
            <Link href={p.href} className="text-[var(--dim)] underline decoration-[var(--faint)] underline-offset-2 hover:text-[var(--ember)]">
              {p.text}
            </Link>
          </span>
        ))
      )}
    </div>
  );
}
