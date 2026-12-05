"use client";

// ⌘K: jump to any client, prospect, person or screen.
//
// WHY: the sidebar's client list was the only way to reach an account, which meant the sidebar had
// to keep growing with the business. It doesn't scale and it never did: at twenty clients the list
// is a scroll, at fifty it is useless. Search is the thing that scales, and it is how anyone with
// more than a handful of clients actually navigates — Alessandro's own footer hint reads
// "⌘K ZUM KUNDEN SPRINGEN".
//
// Accounts and screens are already in memory (DashContext holds every account). People are not: the Dream 100 and the
// CRM live in `contacts`, so a typed name (2+ letters) asks /api/people once typing stops for 200 ms, cancelling the
// previous ask (7 Nov 2026: ⌘K could not find a single Dream 100 person).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search, Users, Target, LayoutDashboard, User } from "lucide-react";
import { useDash } from "@/components/DashContext";

interface Entry {
  id: string;
  label: string;
  /** Shown to the right: the client's status, the person's list, or the section a screen belongs to. */
  hint: string;
  href: string;
  kind: "client" | "prospect" | "person" | "screen";
}

// The rail's screens, in the rail's order (7 Nov 2026: this listed the stopped outreach machine's tabs).
const SCREENS: { label: string; hint: string; href: string }[] = [
  { label: "Today",          hint: "today",    href: "/today" },
  { label: "Swedish send",   hint: "outreach", href: "/people/send" },
  { label: "English send",   hint: "outreach", href: "/english/send" },
  { label: "Prepare",        hint: "outreach", href: "/people/prepare" },
  { label: "Pipeline",       hint: "outreach", href: "/people/pipeline" },
  { label: "Dream 100",      hint: "outreach", href: "/people/dream100" },
  { label: "Looms",          hint: "outreach", href: "/looms" },
  { label: "Loom follow-ups", hint: "outreach", href: "/looms/follow-up" },
  { label: "The map",        hint: "every stage, who is in it", href: "/map" },
  { label: "Conversations",  hint: "outreach", href: "/conversations" },
  { label: "CRM",            hint: "outreach", href: "/crm" },
  { label: "Clients",        hint: "clients",  href: "/accounts" },
  { label: "Content",        hint: "clients",  href: "/content" },
  { label: "Meetings",       hint: "clients",  href: "/meetings" },
  { label: "Mailboxes",      hint: "setup",    href: "/email/domains" },
  { label: "Processes",      hint: "setup",    href: "/processes" },
  { label: "Settings",       hint: "setup",    href: "/settings" },
];

/** A row from /api/people; with lite=1 it may carry only these, without it a full PersonRow (same fields, more). */
interface PersonHit { id: string; full_name?: string | null; company?: string | null; relationship?: string | null; dream100?: boolean | null }

/** Subsequence match — "acn" finds "Clientco", the way every palette worth using behaves. */
function matches(needle: string, hay: string): boolean {
  if (!needle) return true;
  const n = needle.toLowerCase();
  const h = hay.toLowerCase();
  if (h.includes(n)) return true;
  let i = 0;
  for (const ch of h) {
    if (ch === n[i]) i++;
    if (i === n.length) return true;
  }
  return false;
}

export default function CommandPalette() {
  const router = useRouter();
  const { accounts, setActiveClient, paletteOpen: open, setPaletteOpen: setOpen, paletteMode, openPalette } = useDash();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  // People found for `q` (the query is kept with them, so a slow answer never shows under a newer query).
  const [found, setFound] = useState<{ q: string; rows: PersonHit[] } | null>(null);
  const [searching, setSearching] = useState(false);

  // ⌘K / Ctrl+K anywhere. Capture phase, because the pages below have their own key handlers and
  // a focused text input would otherwise swallow it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        openPalette("all");
      } else if (e.key === "Escape") {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [setOpen, openPalette]);

  useEffect(() => {
    if (open) { setQ(""); setSel(0); setTimeout(() => inputRef.current?.focus(), 0); }
  }, [open]);

  const clientsOnly = paletteMode === "clients";

  // People search: 200 ms after typing stops, 2+ letters, the previous ask cancelled.
  useEffect(() => {
    const term = q.trim();
    if (!open || clientsOnly || term.length < 2) { setFound(null); setSearching(false); return; }
    const ctrl = new AbortController();
    setSearching(true);
    const t = setTimeout(() => {
      const qs = new URLSearchParams({ relationship: "all", limit: "8", lite: "1", q: term });
      fetch(`/api/people?${qs}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? r.json() : { rows: [] }))
        .then((d: { rows?: PersonHit[] }) => { setFound({ q: term, rows: (d.rows ?? []).slice(0, 8) }); setSearching(false); })
        .catch(() => { if (!ctrl.signal.aborted) { setFound({ q: term, rows: [] }); setSearching(false); } });
    }, 200);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [q, open, clientsOnly]);

  const entries = useMemo<Entry[]>(() => {
    // Accounts first: the palette exists to jump to a person, and a screen you can also reach
    // from the sidebar should never outrank one.
    //
    // ⚠ TWO DIFFERENT FILTERS, AND THE `internal` ONE FLIPS BETWEEN THEM.
    //
    // In "all" mode `internal` is hidden, because Adam's own brand is not someone he jumps to when
    // looking for a person to work on. In the CLIENT SWITCHER it is the opposite: his own brand is
    // a client workspace with content, meetings and a portal, and it is currently the only one —
    // so hiding it left the switcher completely empty of clients while listing thirteen prospects.
    const people: Entry[] = accounts
      .filter((a) => (clientsOnly ? a.kind === "client" : a.status !== "internal"))
      .map((a) => ({
        id: a.id,
        label: a.name,
        hint: a.company ? `${a.company} · ${a.status}` : a.status,
        href: a.kind === "client" ? `/accounts/${a.id}` : `/prospects/${a.id}`,
        kind: a.kind === "client" ? ("client" as const) : ("prospect" as const),
      }));
    // A switcher offers clients, not destinations. Screens would be noise in a list whose whole
    // question is "which client".
    if (clientsOnly) return people;
    const screens: Entry[] = SCREENS.map((s) => ({ id: s.href, ...s, kind: "screen" as const }));
    return [...people, ...screens];
  }, [accounts, clientsOnly]);

  // The people the search found, minus anyone already listed as an account (their account row is the door).
  const personEntries = useMemo<Entry[]>(() => {
    if (!found || found.q !== q.trim()) return [];
    const onAccounts = new Set(accounts.map((a) => (a as { contact_id?: string | null }).contact_id).filter(Boolean));
    return found.rows
      .filter((p) => p.id && !onAccounts.has(p.id))
      .map((p) => ({
        id: p.id,
        label: p.full_name || p.company || "Someone",
        hint: p.dream100 ? "Dream 100" : p.relationship ?? "",
        href: `/people/${p.id}`,
        kind: "person" as const,
      }));
  }, [found, q, accounts]);

  const results = useMemo(() => {
    const local = entries.filter((e) => matches(q, e.label) || matches(q, e.hint));
    const accts = local.filter((e) => e.kind !== "screen");
    const screens = local.filter((e) => e.kind === "screen");
    return [...accts.slice(0, 12), ...personEntries, ...screens].slice(0, 20);
  }, [entries, q, personEntries]);

  const go = useCallback((e: Entry) => {
    // Jumping to a client also SETS SCOPE, so the sidebar's client block follows you there. A
    // palette that navigates without moving scope leaves the two disagreeing about where you are.
    // A person is not an account, so scope stays where it is.
    if (e.kind === "client" || e.kind === "prospect") setActiveClient(e.id);
    setOpen(false);
    router.push(e.href);
  }, [router, setActiveClient, setOpen]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 pt-[15vh]"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-[14px] border border-[var(--line)] bg-[#111] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-[var(--panel-2)] px-4 py-3">
          <Search size={15} className="shrink-0 text-[var(--faint)]" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => { setQ(e.target.value); setSel(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              else if (e.key === "Enter" && results[sel]) { e.preventDefault(); go(results[sel]); }
            }}
            placeholder={clientsOnly ? "Switch client…" : "Find a person, a client or a page…"}
            className="w-full bg-transparent text-sm text-[var(--text)] outline-none placeholder:text-[var(--faint)]"
          />
          <kbd className="shrink-0 rounded bg-[var(--panel-2)] px-1.5 py-0.5 text-[10px] text-[var(--faint)]">esc</kbd>
        </div>

        <div className="max-h-[50vh] overflow-y-auto py-1">
          {results.length === 0 ? (
            <div className="px-4 py-6 text-center">
              {/* An empty CLIENT switcher and an empty search are different facts. "Nothing matches"
                  over a blank query would tell Adam his clients had vanished, when the truth is he
                  has not signed one yet — and the useful next step is the prospect list. */}
              {clientsOnly && !q ? (
                <>
                  <p className="text-xs text-[var(--dim)]">No clients yet.</p>
                  <button
                    onClick={() => { setOpen(false); router.push("/prospects"); }}
                    className="mt-1.5 text-xs text-[var(--ember)] hover:underline cursor-pointer"
                  >
                    Open Prospects →
                  </button>
                </>
              ) : searching ? (
                <p className="text-xs text-[var(--dim)]">Looking…</p>
              ) : (
                <p className="text-xs text-[var(--dim)]">Nothing matches “{q}”.</p>
              )}
            </div>
          ) : (
            results.map((e, i) => {
              const Icon = e.kind === "client" ? Users : e.kind === "prospect" ? Target : e.kind === "person" ? User : LayoutDashboard;
              return (
                <button
                  key={`${e.kind}:${e.id}`}
                  onClick={() => go(e)}
                  onMouseEnter={() => setSel(i)}
                  className={`flex w-full items-center gap-3 px-4 py-2 text-left cursor-pointer ${
                    i === sel ? "bg-[var(--blue)]/12" : "hover:bg-[var(--panel-2)]"
                  }`}
                >
                  <Icon size={14} className={`shrink-0 ${i === sel ? "text-[var(--ember)]" : "text-[var(--faint)]"}`} />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-[var(--text)]">{e.label}</span>
                  <span className="shrink-0 truncate text-[11px] text-[var(--faint)]">{e.hint}</span>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
