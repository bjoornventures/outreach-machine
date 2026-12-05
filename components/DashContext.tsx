"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { CLOSED_PROSPECT_STATUSES, type AccountListRow } from "@/lib/tracking-types";

const CLOSED_PROSPECT = new Set<string>(CLOSED_PROSPECT_STATUSES);

export type AccountRow = AccountListRow & { mrr: number; deal_count: number; open_todos: number; overdue_todos: number };

interface DashState {
  accounts: AccountRow[];
  clients: AccountRow[];       // kind === "client"
  prospects: AccountRow[];     // kind === "prospect"
  activeClientId: string | null;
  setActiveClient: (id: string | null) => void;
  loading: boolean;
  reload: () => Promise<void>;
  quickTodoOpen: boolean;
  openQuickTodo: (presetClientId?: string | null) => void;
  closeQuickTodo: () => void;
  quickTodoPreset: string | null;
  /**
   * ⌘K palette. Held here rather than inside CommandPalette because two other components open it
   * (the Topbar button and the sidebar footer). They used to fake it by dispatching a synthetic
   * KeyboardEvent at window; that silently did nothing, so the only way in was the real shortcut —
   * which nobody discovers. One piece of state, three callers, no guessing.
   */
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  /**
   * What the palette is being used AS.
   *
   *   "all"     — ⌘K. Jump to anyone or anything: clients, prospects, screens.
   *   "clients" — the topbar pill. A CLIENT SWITCHER, so it lists clients and nothing else.
   *
   * One component, two jobs, because they share a list and a keyboard model — but they are not
   * the same question. Adam opened the switcher and got thirteen prospects and no clients, which
   * is a correct answer to "jump to anyone" and a useless one to "which client am I working on".
   */
  paletteMode: "all" | "clients";
  openPalette: (mode?: "all" | "clients") => void;
}

const Ctx = createContext<DashState | null>(null);

export function DashProvider({ children }: { children: React.ReactNode }) {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeClientId, setActiveClientId] = useState<string | null>(null);
  const [quickTodoOpen, setQuickTodoOpen] = useState(false);
  const [quickTodoPreset, setQuickTodoPreset] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteMode, setPaletteMode] = useState<"all" | "clients">("all");
  const openPalette = useCallback((mode: "all" | "clients" = "all") => {
    setPaletteMode(mode);
    setPaletteOpen(true);
  }, []);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/accounts");
      if (res.ok) setAccounts((await res.json()) as AccountRow[]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  // The active client comes from the URL only (Shell sets it from /accounts/<id> and /prospects/<id>). It used to be
  // restored from browser storage, so the quick to-do opened preset on whoever was looked at days ago (7 Nov 2026).
  const setActiveClient = useCallback((id: string | null) => {
    setActiveClientId(id);
  }, []);

  const openQuickTodo = useCallback((presetClientId?: string | null) => {
    setQuickTodoPreset(presetClientId ?? null);
    setQuickTodoOpen(true);
  }, []);
  const closeQuickTodo = useCallback(() => setQuickTodoOpen(false), []);

  const value = useMemo<DashState>(() => ({
    accounts,
    // `internal` = Adam's own brand. It's an account so meetings and content can hang off it, but
    // it never buys anything, so it is not a client and must not pad the client list or its counts.
    clients: accounts.filter((a) => a.kind === "client" && a.status !== "internal"),
    prospects: accounts.filter((a) => a.kind === "prospect" && !CLOSED_PROSPECT.has(a.status)),
    activeClientId,
    setActiveClient,
    loading,
    reload,
    quickTodoOpen,
    openQuickTodo,
    closeQuickTodo,
    quickTodoPreset,
    paletteOpen,
    setPaletteOpen,
    paletteMode,
    openPalette,
  }), [accounts, activeClientId, setActiveClient, loading, reload, quickTodoOpen, openQuickTodo, closeQuickTodo, quickTodoPreset, paletteOpen, paletteMode, openPalette]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDash(): DashState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useDash must be used within DashProvider");
  return v;
}
