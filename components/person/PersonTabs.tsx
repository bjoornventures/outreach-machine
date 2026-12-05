"use client";

// The tab row on a person's page. URL-driven (?tab=) so a link can land on a tab and a reload keeps
// it. One row, on the page, under the header: the rail never changes shape.
//
// 11 Nov 2026, Adam: "I had to scroll all the way down, and then when I clicked call prep, I was thrown back into the top
// again". A tab click is a navigation, and Next scrolls a navigation to the top. Now it never scrolls by itself: `sticky`
// keeps the row pinned while he reads, and a click made while it is pinned puts the new tab's start right under it.

import { useRef } from "react";
import Link from "next/link";

export interface PersonTab { key: string | null; label: string; count?: number }

export default function PersonTabs({ base, tabs, current, sticky = false }: { base: string; tabs: PersonTab[]; current: string | null; sticky?: boolean }) {
  const mark = useRef<HTMLDivElement>(null);
  const keepPlace = () => {
    const m = mark.current;
    if (!sticky || !m) return;
    const top = m.getBoundingClientRect().top;
    if (top < 0) window.scrollTo({ top: window.scrollY + top, behavior: "instant" });
  };
  return (
    <>
      <div ref={mark} aria-hidden />
      <div className={`tabs${sticky ? " sticky" : " mt-6"}`} role="tablist">
        {tabs.map((t) => {
          const active = (t.key ?? null) === current;
          const href = t.key ? `${base}?tab=${encodeURIComponent(t.key)}` : base;
          return (
            <Link key={t.label} href={href} scroll={false} onClick={keepPlace} role="tab" aria-selected={active} aria-current={active ? "page" : undefined}
              className={active ? "tab active" : "tab"}>
              {t.label}{t.count ? <span className="n">{t.count}</span> : null}
            </Link>
          );
        })}
      </div>
    </>
  );
}
