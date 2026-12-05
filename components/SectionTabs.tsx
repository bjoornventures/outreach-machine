"use client";

// The second level of navigation: an underline row at the top of the content, Clientb-style.
// A tab is a view of where you already are; a sidebar row is a place you go. They never share a mark.
//
// Nothing moved on disk: every href is the route it always was, so bookmarks and deep links hold.
// Account pages have no second level (the client block in the sidebar is their only door).
//
// The old outreach machine's tabs (Sourcing, Leads, Email, LinkedIn, High value, Pages, Follow-ups) and its live
// strip left on 7 Nov 2026: the machine was stopped (LinkedIn in July, the email cron on 4 Nov) and the Dream 100 flow
// under Swedish and English replaced it. Its pages still open by URL, each with a banner saying so.

import Link from "next/link";
import { usePathname } from "next/navigation";

interface Tab { href: string; label: string }

const SETUP: Tab[] = [
  { href: "/email/domains", label: "Mailboxes" },
  { href: "/processes",     label: "Processes" },
  { href: "/settings",      label: "Settings"  },
];

// SWEDISH and ENGLISH: the same screens, one list each. Dream 100 is everyone found for that market (7 Nov 2026: it
// had no door once its own rail row went). "Follow-up words" is where the follow-up messages are written, not a list
// of people to follow up (those are on Send today).
const SWEDISH: Tab[] = [
  { href: "/people/send",      label: "Send today"      },
  { href: "/people/prepare",   label: "Prepare"         },
  { href: "/people/pipeline",  label: "Pipeline"        },
  { href: "/people/dream100",  label: "Dream 100"       },
  { href: "/people/followups", label: "Follow-up words" },
];
const ENGLISH: Tab[] = [
  { href: "/english/send",      label: "Send today"      },
  { href: "/english/prepare",   label: "Prepare"         },
  { href: "/english/pipeline",  label: "Pipeline"        },
  { href: "/english/dream100",  label: "Dream 100"       },
  { href: "/english/followups", label: "Follow-up words" },
];

const SETUP_PREFIXES = ["/email", "/processes", "/settings"];

function isActive(path: string, href: string): boolean {
  return path === href || path.startsWith(href + "/");
}
const within = (path: string, prefixes: string[]) => prefixes.some((p) => path === p || path.startsWith(p + "/"));

export default function SectionTabs() {
  const path = usePathname();
  if (/^\/(accounts|prospects)\/[0-9a-f-]{36}/i.test(path)) return null;

  let tabs: Tab[] | null = null;
  if (within(path, SETUP_PREFIXES)) tabs = SETUP;
  else if (within(path, ["/english"])) tabs = ENGLISH;
  else if (within(path, SWEDISH.map((t) => t.href))) tabs = SWEDISH;
  if (!tabs) return null;

  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => {
        const active = isActive(path, t.href);
        return (
          <Link key={t.href} href={t.href} role="tab" aria-selected={active} aria-current={active ? "page" : undefined}
            className={active ? "tab active" : "tab"}>
            {t.label}
          </Link>
        );
      })}
    </div>
  );
}
