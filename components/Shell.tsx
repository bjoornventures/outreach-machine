"use client";

// The sidebar. Flat and the same on every page: you are never "inside" anyone here.
//
//   (31 Oct 2026, Adam: "divide the menu into acquisition and fulfillment") Today and ⌘K on top, then
//   ACQUISITION  Swedish · English · CRM: everything that gets a client. Swedish and English are the same row with the same two tabs,
//                Send today and Pipeline (4 Nov 2026, Adam: "we have one English and one Swedish, so they look the exact same, but are still separate").
//   FULFILLMENT  Clients · Content · Meetings: everything for the ones who pay.
//   Before that it was one AGENCY block: Today · Dream 100 · Pipeline · CRM · Clients · Meetings. Dream 100 is everyone we find, with
//            every link; Pipeline is who value was made for and where it went (29 Oct 2026, Adam: "the
//            outreach pipeline is one thing, the Dream 100 list is one thing, and the CRM is one
//            thing"). CRM is everyone you are talking to who is not a
//            client yet; Clients is everyone who pays. One book each, one row per person, and the
//            person's own page carries everything about them (tabs on the page, not in the rail).
//   MORE     collapsed: mailboxes, processes, settings. Questionnaires and the knowledge base left the rail (a
//            questionnaire link is made on the person's page now; the knowledge lives in the processes). The old
//            LinkedIn and email outreach machine left it on 7 Nov 2026: it was stopped (LinkedIn in July, the email
//            cron on 4 Nov) and the Dream 100 flow under Swedish and English replaced it. Its pages still open by URL.
//
// The old client block ("Clientb · Dashboard · Content · … · Leave client") is gone on purpose:
// a rail that changes shape when you click a name is the thing Adam called "too complicated".
// The footer carries the quick to-do and sign-out. The worker's sync line is gone (Adam: "remove that worker quiet today").

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LayoutDashboard, Users, CalendarClock, Server, Search, ChevronRight,
  Settings, Plus, LogOut, Bell, Contact, Workflow, Clapperboard, type LucideIcon, Globe, Video, MessageSquare, Route } from "lucide-react";
import { useDash } from "@/components/DashContext";

type NavItem = { href: string; icon: LucideIcon; label: string; prefixes?: string[]; exact?: boolean; match?: (path: string) => boolean;
  /** A small word after the label, so a row says what it is ("Swedish" alone could be anything). */
  hint?: string };

// 14 Nov 2026 (Adam: "I always have to think about where I need to go … it's way too complicated"): two rows carry the outreach. Today is everything
// that is his to do, done on the page; The map is where everyone stands and what the machine does next. The machine's own screens (the send lists,
// Looms, Conversations) moved under More: they are for looking in, not for his day.
const TOP: NavItem[] = [
  { href: "/today",    icon: LayoutDashboard, label: "Today",    prefixes: ["/today", "/"], exact: true },
  { href: "/map",      icon: Route,           label: "The map",  prefixes: ["/map"] },
];

// Every Swedish outreach screen lights the Swedish row, Dream 100 and the process page included (7 Nov 2026).
const SWEDISH_PATHS = ["/people/send", "/people/prepare", "/people/pipeline", "/people/followups", "/people/dream100", "/people/process"];
const underAny = (p: string, prefixes: string[]) => prefixes.some((x) => p === x || p.startsWith(x + "/"));

const PEOPLE: NavItem[] = [
  // CRM owns the people pages, the prospect pages and the board. Dream 100 is a tab under Swedish and English, so those
  // paths light the Swedish row, not this one.
  { href: "/crm",      icon: Contact,         label: "People",   hint: "CRM", match: (p) => p === "/crm" || p.startsWith("/crm/") || p.startsWith("/prospects") || (p.startsWith("/people") && !underAny(p, SWEDISH_PATHS)) },
  { href: "/accounts", icon: Users,           label: "Clients",  prefixes: ["/accounts"] },
];

const FULFILLMENT: NavItem[] = [
  // Every brand's content: what to record, edit, package and post, and by when (30 Oct 2026)
  { href: "/content",  icon: Clapperboard,    label: "Content",  prefixes: ["/content"] },
  { href: "/meetings", icon: CalendarClock,   label: "Meetings" },
];

const MORE: NavItem[] = [
  { href: "/people/send",  icon: Globe, label: "Swedish", hint: "the machine's list", prefixes: SWEDISH_PATHS },
  { href: "/english/send", icon: Globe, label: "English", hint: "the machine's list", prefixes: ["/english"] },
  // everyone who pressed the button or said yes: every Loom he has recorded, the pages that went out
  { href: "/looms",        icon: Video, label: "Looms",   prefixes: ["/looms"] },
  // someone wrote: find them, paste it, get what to answer (6 Nov 2026)
  { href: "/conversations", icon: MessageSquare, label: "Conversations", prefixes: ["/conversations"] },
  { href: "/email/domains",   icon: Server,        label: "Mailboxes",        prefixes: ["/email"] },
  // The whole business as processes: steps, rules, review steps, the knowledge behind each (30 Oct 2026)
  { href: "/processes",       icon: Workflow,      label: "Processes",        prefixes: ["/processes"] },
  { href: "/settings",        icon: Settings,      label: "Settings" },
];

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { clients, activeClientId, setActiveClient, openPalette, openQuickTodo } = useDash();

  // ⌘K and the quick to-do still like to know which account the URL is on. The URL always wins.
  const urlAccountId = useMemo(() => path.match(/^\/(?:accounts|prospects)\/([0-9a-f-]{36})/i)?.[1] ?? null, [path]);
  useEffect(() => {
    if (urlAccountId && urlAccountId !== activeClientId) setActiveClient(urlAccountId);
  }, [urlAccountId, activeClientId, setActiveClient]);

  // A client's own person page lights Clients, not CRM (31 Oct 2026: Clientb's page lit CRM).
  const clientPerson = useMemo(() => {
    const id = path.match(/^\/people\/([0-9a-f-]{36})/i)?.[1];
    return !!id && clients.some((a) => (a as { contact_id?: string | null }).contact_id === id);
  }, [path, clients]);
  const isActive = useCallback((item: NavItem) => {
    if (clientPerson) return item.href === "/accounts";
    if (item.match) return item.match(path);
    const prefixes = item.prefixes ?? [item.href];
    if (item.exact) return prefixes.some((p) => path === p);
    return prefixes.some((p) => path === p || path.startsWith(p + "/"));
  }, [path, clientPerson]);

  // Counts on the rows that have a meaningful number.
  const openTodos = useMemo(() => clients.reduce((n, a) => n + (a.open_todos ?? 0), 0), [clients]);
  const [summary, setSummary] = useState<{ dueToday: number; dream100: number; prospects?: number; newCandidates?: number; readyToSend?: number; readyToSendEn?: number; looms?: number; answered?: { id: string; name: string; kind: string }[] } | null>(null);
  const [mine, setMine] = useState<number | null>(null);
  const counts: Record<string, number | undefined> = {
    // what is his to do right now (Looms, answers, calls: lib/moves), plus the clients' open to-dos
    "/today": ((mine ?? 0) + openTodos) || undefined,
    // what waits on Adam, not a size: follow-ups due today (31 Oct 2026: it showed the prospect count, 18, over a
    // CRM page that listed 15), new names to review, value ready to send
    "/crm": summary?.dueToday || undefined,
    "/people/dream100": summary?.newCandidates || undefined,
    "/people/send": summary?.readyToSend || undefined,
    "/english/send": summary?.readyToSendEn || undefined,
    "/looms": summary?.looms || undefined,
    "/accounts": clients.length || undefined,
  };

  // Fresh on every page change and whenever the tab comes back into view (7 Nov 2026: the numbers stayed stale for up
  // to five minutes after sending someone), plus the 5-minute timer for a page left open.
  const loadSummary = useCallback(async () => {
    try {
      const sm = await fetch("/api/people/summary");
      if (sm.ok) setSummary(await sm.json());
    } catch { /* no counts this time */ }
    try {
      const mv = await fetch("/api/moves");
      if (mv.ok) setMine(((await mv.json()) as { counts?: { total?: number } }).counts?.total ?? 0);
    } catch { /* no number this time */ }
  }, []);
  useEffect(() => { void loadSummary(); }, [path, loadSummary]);
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) void loadSummary(); }, 5 * 60 * 1000);
    const onVisible = () => { if (!document.hidden) void loadSummary(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [loadSummary]);

  const signOut = useCallback(async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    window.location.href = "/login";
  }, []);

  const item = (it: NavItem) => {
    const active = isActive(it);
    const Icon = it.icon;
    const count = counts[it.href];
    return (
      <Link key={it.href} href={it.href} title={it.label} aria-current={active ? "page" : undefined}
        className={cx("nav-item", active && "active")}>
        <Icon strokeWidth={active ? 2.2 : 1.8} />
        <span className="label">{it.label}{it.hint && <small style={{ marginLeft: 6, fontSize: 10, opacity: 0.55, fontWeight: 400 }}>{it.hint}</small>}</span>
        {count !== undefined && <span className="count">{count}</span>}
      </Link>
    );
  };

  const inMore = MORE.some(isActive);

  return (
    <div className="shell">
      <nav className="side" aria-label="Main">
        <div className="brand">
          <Link href="/today" className="mark" title="Bjoorn Hub">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/bv-mark.svg" alt="" style={{ borderRadius: 0 }} />
            <span><b>BJRN—VNTRS™</b><small>Hub</small></span>
          </Link>
        </div>

        <button type="button" className="nav-item side-search" onClick={() => openPalette("all")}>
          <Search /><span className="label">Search…</span><kbd>⌘K</kbd>
        </button>
        {/* A questionnaire came in: say so on every page until the brand assets are generated. */}
        {summary?.answered?.map((a) => (
          <Link key={a.id} href={`/${a.kind === "client" ? "accounts" : "prospects"}/${a.id}`} className="side-alert"
            title="Their questionnaire is in. Open them and press Generate brand assets.">
            <Bell /><span><b>{a.name}</b> answered the questionnaire<small>Generate brand assets</small></span>
          </Link>
        ))}
        {TOP.map(item)}

        <div className="nav-label">People</div>
        {PEOPLE.map(item)}

        <div className="nav-label">Work</div>
        {FULFILLMENT.map(item)}

        <details className="nav-more" open={inMore}>
          <summary className="nav-label"><ChevronRight /> More</summary>
          {MORE.map(item)}
        </details>

        <div className="side-foot">
          {/* Preset only from the account in the URL: a client remembered from an old visit put new to-dos on the wrong person. */}
          <button type="button" className="nav-item" onClick={() => openQuickTodo(urlAccountId)}>
            <Plus /><span className="label">To-do</span>
          </button>
          <button type="button" className="nav-item quiet" onClick={signOut}>
            <LogOut /><span className="label">Sign out</span>
          </button>
        </div>
      </nav>

      <div style={{ minWidth: 0 }}>{children}</div>
    </div>
  );
}
