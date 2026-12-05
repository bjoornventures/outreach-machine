"use client";

// One Knowledge base tab, two sources inside it: Adam's own sales framework and Alessandro's
// distilled coaching. They were two sidebar entries under a two-item group heading — three lines of
// chrome for two pages that get opened before a call and never otherwise.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BookOpen, GraduationCap } from "lucide-react";

const TABS = [
  { href: "/kb/sales-book", label: "Sales book", icon: BookOpen,      hint: "your framework, live from the vault" },
  { href: "/kb/alessandro", label: "Alessandro", icon: GraduationCap, hint: "call transcripts + distilled KB" },
];

export default function KbLayout({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  return (
    <div>
      <div className="mb-5 flex items-center gap-1 border-b border-[var(--panel-2)]">
        {TABS.map((t) => {
          const active = path === t.href || path.startsWith(t.href + "/");
          const Icon = t.icon;
          return (
            <Link key={t.href} href={t.href} title={t.hint}
              className={[
                "flex items-center gap-2 rounded-t-lg border-b-2 px-3 py-2 text-[13px] transition-colors",
                active
                  ? "border-[var(--ember)] text-[var(--text)]"
                  : "border-transparent text-[var(--dim)] hover:text-[var(--text)]",
              ].join(" ")}>
              <Icon size={14} /> {t.label}
            </Link>
          );
        })}
      </div>
      {children}
    </div>
  );
}
