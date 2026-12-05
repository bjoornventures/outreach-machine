"use client";

// The rows inside the client block of the sidebar. Separate from Shell because it reads the query
// string (?tab=), which forces a Suspense boundary; keeping it here keeps the rest of the rail static.

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { LucideIcon } from "lucide-react";

export type RailTab = { tab: string | null; icon: LucideIcon; label: string };

export function ClientRailLinks({ tabs, base, onPage }: {
  tabs: RailTab[];
  base: string;
  /** True when the browser is on the account page itself; a sub-route lights nothing. */
  onPage: boolean;
}) {
  const params = useSearchParams();
  const current = params.get("tab");
  return (
    <>
      {tabs.map(({ tab, icon: Icon, label }) => {
        const href = tab ? `${base}?tab=${encodeURIComponent(tab)}` : base;
        const active = onPage && (tab === null ? !current : current === tab);
        return (
          <Link key={label} href={href} title={label} aria-current={active ? "page" : undefined}
            className={active ? "nav-item active" : "nav-item"}>
            <Icon strokeWidth={1.8} />
            <span className="label">{label}</span>
          </Link>
        );
      })}
    </>
  );
}
