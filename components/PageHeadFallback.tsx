"use client";

// A 44px title for the screens that never had one of their own (they relied on the old topbar).
// Screens that render their own <h1 className="page-title"> are not in this list.

import { usePathname } from "next/navigation";
import { PageHead } from "@/components/hub";

const TITLES: Record<string, { title: string; subtitle?: string }> = {
  "/kb":                 { title: "Knowledge base" },
  "/settings":           { title: "Settings" },
  "/outreach/companies": { title: "Companies", subtitle: "Registry-verified businesses behind the people in the pipeline." },
  "/outreach/pages":     { title: "Pages", subtitle: "The value pages a cold conversation converts into." },
  "/outreach/replies":   { title: "Replies", subtitle: "Every inbound answer, newest first." },
};

export default function PageHeadFallback() {
  const path = usePathname();
  const entry = TITLES[path];
  if (!entry) return null;
  return <PageHead title={entry.title} subtitle={entry.subtitle} />;
}
