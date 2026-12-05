"use client";

// The content planner (migration 0058). One screen per brand inside a client's Content tab, and the same screen
// across every brand at /content. Adam, 30 Oct 2026: "an overview of what needs to be done … what I need to do
// today … how much is already done and what needs to be posted … the YouTube video, the thumbnail, the description
// and tags from the same place." Modelled on Clientb's /planner (the one he liked): board + calendar, optimistic
// saves, a drawer per piece. Added here: every brand, YouTube packaging, files, deadlines per step, and companions
// (a video's story and intro reel are planned the moment the video is).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertTriangle, CalendarDays, Check, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, ImagePlus, Kanban,
  Link2, Loader2, Plus, Trash2, Upload, X,
} from "lucide-react";
import { Drawer } from "@/components/hub/Drawer";
import {
  FORMATS, FORMAT_COLOR, FORMAT_LABEL, GOALS, GOAL_LABEL, ROLE_LABEL, STAGES, STAGE_LABEL, STAGE_VERB,
  addDays, dayLabel, fieldsFor, isoDay, missing, nextStage, relDay, whenDue,
  type Brand, type ContentItem, type Format, type ItemPatch, type Role, type Stage,
} from "@/lib/content-plan-kinds";

type View = "board" | "calendar";
interface EditJob { order_id: string; status: "queued" | "editing" | "done" | "failed"; at: string; message: string | null }
type Save = "idle" | "saving" | "saved" | "error";
const VIEW_KEY = "content-planner-view";
const byPos = (a: ContentItem, b: ContentItem) => a.position - b.position || b.created_at.localeCompare(a.created_at);
const byDue = (a: ContentItem, b: ContentItem) => (whenDue(a) ?? "9999").localeCompare(whenDue(b) ?? "9999") || byPos(a, b);

export default function ContentPlanner({ accountId }: { accountId?: string }) {
  const [items, setItems] = useState<ContentItem[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [today, setToday] = useState<string>(isoDay(new Date()));
  const [loaded, setLoaded] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [view, setView] = useState<View>("board");
  const [brandFilter, setBrandFilter] = useState<string | null>(accountId ?? null);
  const [formatFilter, setFormatFilter] = useState<Format | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [save, setSave] = useState<Save>("idle");
  const [weekOffset, setWeekOffset] = useState(0);
  const [showAllPosted, setShowAllPosted] = useState(false);
  const [jobs, setJobs] = useState<Record<string, EditJob>>({});
  const [autoEdit, setAutoEdit] = useState<string[]>([]);
  const [onMac, setOnMac] = useState(false);
  const scoped = Boolean(accountId);

  // ---------- load ----------
  const pending = useRef(new Map<string, ItemPatch>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const prevPost = useRef(new Map<string, string | null>());
  const inflight = useRef(0);
  const retryIn = useRef(2000);
  const dragging = useRef<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/content-plan${accountId ? `?account=${accountId}` : ""}`, { cache: "no-store" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      if (pending.current.size || inflight.current || dragging.current) return;
      setItems((all) => [...(d.items as ContentItem[]), ...all.filter((i) => i.id.startsWith("tmp-"))]);
      setBrands(d.brands as Brand[]);
      setJobs((d.jobs ?? {}) as Record<string, EditJob>);
      setAutoEdit((d.autoEdit ?? []) as string[]);
      setOnMac(Boolean(d.onMac));
      setToday(d.today as string);
      setLoadErr(null);
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : "could not load");
    } finally {
      setLoaded(true);
    }
  }, [accountId]);

  useEffect(() => {
    void load();
    try { const v = localStorage.getItem(VIEW_KEY); if (v === "board" || v === "calendar") setView(v); } catch { /* private window */ }
    const id = new URLSearchParams(window.location.search).get("item");
    if (id) setOpenId(id);
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => { document.removeEventListener("visibilitychange", refresh); window.removeEventListener("focus", refresh); };
  }, [load]);

  // While the Mac is editing a reel, check back every 30 s so the card flips to done without a reload.
  const editing = Object.values(jobs).some((j) => j.status === "queued" || j.status === "editing");
  useEffect(() => {
    if (!editing) return;
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [editing, load]);

  const startEdit = useCallback(async (id: string) => {
    setJobs((all) => ({ ...all, [id]: { order_id: "", status: "queued", at: new Date().toISOString(), message: null } }));
    const r = await fetch("/api/content-plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "edit", id }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) setJobs((all) => ({ ...all, [id]: { order_id: "", status: "failed", at: new Date().toISOString(), message: d.error ?? `HTTP ${r.status}` } }));
    else { setItems((all) => all.map((i) => (i.id === id ? { ...i, stage: "edit" } : i))); void load(); }
  }, [load]);

  const pickView = (v: View) => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ } };

  // ---------- saving: optimistic, merged per item, retried until it lands ----------
  const flush = useCallback(async (id: string) => {
    const t = timers.current.get(id);
    if (t) { clearTimeout(t); timers.current.delete(id); }
    if (id.startsWith("tmp-")) return;                     // sent once the item exists
    const p = pending.current.get(id);
    if (!p) return;
    pending.current.delete(id);
    inflight.current++;
    setSave("saving");
    try {
      const r = await fetch(`/api/content-plan/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
      if (!r.ok && r.status !== 404) throw new Error(String(r.status));
      if (r.ok && "post_date" in p) {
        // The server moved the companions that went out on the video's old day; mirror exactly that here.
        const old = prevPost.current.has(id) ? prevPost.current.get(id) ?? null : undefined;
        prevPost.current.delete(id);
        if (old !== undefined) setItems((all) => all.map((i) => (i.parent_id === id && i.stage !== "posted" && (i.post_date ?? null) === old ? { ...i, post_date: p.post_date ?? null } : i)));
      }
      retryIn.current = 2000;
      inflight.current--;
      if (!inflight.current && !pending.current.size) setSave("saved");
    } catch {
      inflight.current--;
      pending.current.set(id, { ...p, ...pending.current.get(id) });
      setSave("error");
      const wait = retryIn.current;
      retryIn.current = Math.min(wait * 2, 30000);
      timers.current.set(id, setTimeout(() => void flush(id), wait));
    }
  }, []);

  const patch = useCallback((id: string, p: ItemPatch, debounce = false) => {
    setItems((all) => {
      // remember the upload day before this change: only companions that shared it move along (as on the server)
      const cur = all.find((i) => i.id === id);
      if ("post_date" in p && cur && !prevPost.current.has(id)) prevPost.current.set(id, cur.post_date ?? null);
      return all.map((i) => (i.id === id ? { ...i, ...p, posted_at: p.stage ? (p.stage === "posted" ? new Date().toISOString() : null) : i.posted_at } : i));
    });
    pending.current.set(id, { ...pending.current.get(id), ...p });
    const t = timers.current.get(id);
    if (t) clearTimeout(t);
    if (debounce) { setSave("saving"); timers.current.set(id, setTimeout(() => void flush(id), 600)); }
    else void flush(id);
  }, [flush]);

  useEffect(() => {
    const out = () => {
      for (const [id, p] of pending.current) {
        if (id.startsWith("tmp-")) continue;
        fetch(`/api/content-plan/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(p), keepalive: true }).catch(() => {});
      }
      pending.current.clear();
    };
    window.addEventListener("pagehide", out);
    return () => { window.removeEventListener("pagehide", out); out(); };
  }, []);

  // ---------- create / delete ----------
  const defaultBrand = brandFilter ?? accountId ?? brands[0]?.id ?? null;
  const create = useCallback(async (format: Format, seed: ItemPatch = {}) => {
    const account_id = seed.account_id ?? defaultBrand;
    if (!account_id) return;
    const tmp = `tmp-${Math.random().toString(36).slice(2)}`;
    const now = new Date().toISOString();
    const top = Math.min(0, ...items.map((i) => i.position)) - 1;
    const draft: ContentItem = {
      id: tmp, account_id, parent_id: null, role: null, format, stage: "idea", title: "", goal: null, owner: "adam",
      due_date: null, post_date: null, text_hook: null, verbal_hook: null, caption: null, script: null, notes: null,
      yt_title: null, yt_description: null, yt_tags: null, thumbnail_url: null, raw_files: null, edit_file: null,
      posted_url: null, posted_at: null, source: "manual", position: top, created_at: now, updated_at: now, ...seed,
    };
    setItems((all) => [draft, ...all]);
    setOpenId(tmp);
    setSave("saving");
    try {
      const r = await fetch("/api/content-plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...seed, account_id, format, position: top }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? String(r.status));
      const [made, ...companions] = d.items as ContentItem[];
      const typed = pending.current.get(tmp);
      pending.current.delete(tmp);
      setItems((all) => {
        const cur = all.find((i) => i.id === tmp);
        return [...companions, ...all.map((i) => (i.id === tmp ? { ...made, ...(cur ? pick(cur, typed) : {}) } : i))];
      });
      setOpenId((o) => (o === tmp ? made.id : o));
      if (typed) { pending.current.set(made.id, typed); void flush(made.id); }
      else setSave("saved");
      // The companions were named after an empty title; name them after the real one once it's typed.
      if (typed?.title && companions.length) renameCompanions(made.id, typed.title, companions);
    } catch {
      setItems((all) => all.filter((i) => i.id !== tmp));
      setOpenId(null);
      setSave("error");
    }
  }, [defaultBrand, items, flush]);

  function renameCompanions(_parentId: string, title: string, companions: ContentItem[]) {
    for (const c of companions) if (c.role) patch(c.id, { title: companionTitle(c.role, title) });
  }

  /** A video's companions are named after it; while they still carry that name, they follow a rename. */
  const patchOpen = (item: ContentItem, p: ItemPatch, debounce?: boolean) => {
    if (p.title !== undefined && item.format === "youtube") {
      for (const c of items) {
        if (c.parent_id === item.id && c.role && c.title === companionTitle(c.role, item.title)) patch(c.id, { title: companionTitle(c.role, p.title) }, true);
      }
    }
    patch(item.id, p, debounce);
  };

  const remove = useCallback(async (id: string) => {
    setOpenId(null);
    const gone = items.find((i) => i.id === id);
    setItems((all) => all.filter((i) => i.id !== id && !(i.parent_id === id && i.stage === "idea")));
    if (id.startsWith("tmp-") || !gone) return;
    const r = await fetch(`/api/content-plan/${id}`, { method: "DELETE" }).catch(() => null);
    if (!r?.ok) { setSave("error"); void load(); }
  }, [items, load]);

  const addCompanions = useCallback(async (parent: ContentItem, roles: Role[]) => {
    const r = await fetch("/api/content-plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "companions", id: parent.id, roles }) });
    const d = await r.json().catch(() => ({}));
    if (r.ok) {
      const made = d.items as ContentItem[];
      setItems((all) => [...all, ...made]);
      if (parent.title) renameCompanions(parent.id, parent.title, made);
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const setRules = useCallback(async (brandId: string, roles: Role[]) => {
    setBrands((all) => all.map((b) => (b.id === brandId ? { ...b, rules: roles } : b)));
    await fetch("/api/content-plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "rules", account_id: brandId, roles }) }).catch(() => null);
  }, []);

  // ---------- derived ----------
  const brandOf = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);
  const visible = useMemo(
    () => items.filter((i) => (!brandFilter || i.account_id === brandFilter) && (!formatFilter || i.format === formatFilter)),
    [items, brandFilter, formatFilter],
  );
  const open = items.find((i) => i.id === openId) ?? null;
  const weekEnd = addDays(today, 7);
  const monthKey = today.slice(0, 7);
  const live = visible.filter((i) => i.stage !== "posted");
  const mine = live.filter((i) => i.owner === "adam" && i.stage !== "idea");
  const dueToday = mine.filter((i) => { const d = whenDue(i); return d && d <= today; }).sort(byDue);
  const comingUp = mine.filter((i) => { const d = whenDue(i); return d && d > today && d <= weekEnd; }).sort(byDue);
  const theirs = live.filter((i) => i.owner === "client").sort(byDue);
  const undated = mine.filter((i) => !whenDue(i));
  const stats = {
    ideas: live.filter((i) => i.stage === "idea").length,
    making: live.filter((i) => i.stage === "record" || i.stage === "edit" || i.stage === "package").length,
    ready: live.filter((i) => i.stage === "ready").length,
    posted: visible.filter((i) => i.stage === "posted" && (i.posted_at ?? i.post_date ?? "").slice(0, 7) === monthKey).length,
    postingWeek: live.filter((i) => i.post_date && i.post_date >= today && i.post_date <= weekEnd).length,
  };
  const ruleBrand = brandFilter ? brandOf.get(brandFilter) ?? null : null;

  if (!loaded) return <p className="text-sm text-[var(--faint)] pulse-soft">Loading the planner…</p>;

  return (
    <div className="space-y-5">
      {loadErr && (
        <div className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-xs text-[#fca5a5]">
          Couldn&apos;t load the planner: {loadErr}{" "}
          <button className="underline cursor-pointer" onClick={() => void load()}>Retry</button>
        </div>
      )}

      {/* ── What to do: today, the next seven days, what the client owes ─────────────────── */}
      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr_1fr]">
        <TaskPanel title="Do today" tone="#F59E0B" empty={undated.length ? `Nothing dated for today. ${undated.length} in production without a date.` : "Nothing due today."}
          items={dueToday} today={today} brandOf={scoped ? null : brandOf} onOpen={setOpenId}
          onDone={(i) => patch(i.id, { stage: nextStage(i.stage), due_date: null })} />
        <TaskPanel title="Next 7 days" tone="#8ecdf7" empty="Nothing due this week."
          items={comingUp} today={today} brandOf={scoped ? null : brandOf} onOpen={setOpenId}
          onDone={(i) => patch(i.id, { stage: nextStage(i.stage), due_date: null })} />
        <TaskPanel title={scoped ? "Waiting on them" : "Waiting on clients"} tone="#7d8b9d" empty="Nothing waiting on anyone else."
          items={theirs} today={today} brandOf={scoped ? null : brandOf} onOpen={setOpenId} />
      </div>

      {/* ── How far along everything is: one line, so the board is on the first screen (31 Oct 2026) ── */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-xl border border-[var(--line)] bg-[var(--panel-2)] px-4 py-2.5">
        <Stat label="ideas" value={stats.ideas} />
        <Stat label="in production" value={stats.making} hint="record, edit or package" />
        <Stat label="ready to post" value={stats.ready} accent />
        <Stat label="going out this week" value={stats.postingWeek} />
        <Stat label="posted this month" value={stats.posted} good />
      </div>

      {/* ── Toolbar ─────────────────────────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-2">
        {!scoped && (
          <div className="flex flex-wrap items-center gap-1">
            <FilterChip on={!brandFilter} onClick={() => setBrandFilter(null)}>All brands</FilterChip>
            {brands.map((b) => (
              <FilterChip key={b.id} on={brandFilter === b.id} onClick={() => setBrandFilter(brandFilter === b.id ? null : b.id)}>
                <span className="inline-block h-2 w-2 rounded-full" style={{ background: b.color }} />{b.name}
              </FilterChip>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1">
          <FilterChip on={!formatFilter} onClick={() => setFormatFilter(null)}>All formats</FilterChip>
          {FORMATS.map((f) => (
            <FilterChip key={f} on={formatFilter === f} onClick={() => setFormatFilter(formatFilter === f ? null : f)}>{FORMAT_LABEL[f]}</FilterChip>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <SaveState s={save} />
          <div className="flex rounded-md border border-[var(--line)] p-0.5">
            <ViewBtn on={view === "board"} onClick={() => pickView("board")}><Kanban size={13} /> Board</ViewBtn>
            <ViewBtn on={view === "calendar"} onClick={() => pickView("calendar")}><CalendarDays size={13} /> Calendar</ViewBtn>
          </div>
          <NewMenu onPick={(f) => void create(f)} disabled={!defaultBrand} />
        </div>
      </div>

      {ruleBrand && (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--dim)]">
          <span>Every {ruleBrand.short} YouTube video comes with:</span>
          {(["announce", "intro"] as Role[]).map((r) => {
            const on = ruleBrand.rules.includes(r);
            return (
              <FilterChip key={r} on={on} onClick={() => void setRules(ruleBrand.id, on ? ruleBrand.rules.filter((x) => x !== r) : [...ruleBrand.rules, r])}>
                {on ? <Check size={11} /> : <Plus size={11} />}{ROLE_LABEL[r]}
              </FilterChip>
            );
          })}
        </div>
      )}

      {view === "board" ? (
        <Board items={visible} today={today} brandOf={scoped ? null : brandOf} showAllPosted={showAllPosted} setShowAllPosted={setShowAllPosted}
          onOpen={setOpenId} dragging={dragging} jobs={jobs} onPatch={(id, p) => patch(id, p)}
          onMove={(id, stage, position) => patch(id, { stage, position })}
          onAdd={(stage) => void create("reel", { stage })} />
      ) : (
        <Calendar items={visible} today={today} weekOffset={weekOffset} setWeekOffset={setWeekOffset} brandOf={scoped ? null : brandOf}
          onOpen={setOpenId} dragging={dragging} jobs={jobs} onPatch={(id, p) => patch(id, p)}
          onDate={(id, d) => patch(id, { post_date: d })} />
      )}

      <Drawer open={Boolean(open)} onClose={() => setOpenId(null)} width={760}
        title={open ? <span className="flex items-center gap-2"><FormatTag f={open.format} />{open.title || "Untitled"}</span> : null}
        footer={open && (
          <div className="flex w-full items-center justify-between gap-2">
            <button className="btn small danger" onClick={() => { if (confirmDelete(open)) void remove(open.id); }}><Trash2 size={13} /> Delete</button>
            <div className="flex items-center gap-2">
              <SaveState s={save} />
              {open.stage !== "posted" && (
                <button className="btn small primary" onClick={() => patch(open.id, { stage: nextStage(open.stage), due_date: null })}>
                  {open.stage === "ready" ? "Mark posted" : `Move to ${STAGE_LABEL[nextStage(open.stage)]}`}
                </button>
              )}
            </div>
          </div>
        )}>
        {open && (
          <ItemEditor key={open.id} item={open} items={items} brands={brands} scoped={scoped} today={today}
            onPatch={(p, debounce) => patchOpen(open, p, debounce)} onOpen={setOpenId}
            onAddCompanions={(roles) => void addCompanions(open, roles)}
            job={jobs[open.id] ?? null} canAutoEdit={autoEdit.includes(open.account_id)} onMac={onMac} onEdit={() => void startEdit(open.id)} />
        )}
      </Drawer>
    </div>
  );
}

const companionTitle = (role: Role, title: string) => `${{ announce: "Story", intro: "Intro reel", clip: "Clip" }[role]}: ${title || "YouTube video"}`;

function pick(cur: ContentItem, typed: ItemPatch | undefined): Partial<ContentItem> {
  if (!typed) return {};
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(typed)) out[k] = (cur as unknown as Record<string, unknown>)[k];
  return out as Partial<ContentItem>;
}

function confirmDelete(i: ContentItem): boolean {
  // The hub avoids browser dialogs for small things; deleting a piece with work in it is the exception.
  const worked = i.stage !== "idea" || i.caption || i.yt_description || i.raw_files || i.edit_file;
  return !worked || window.confirm(`Delete "${i.title || "this piece"}"? Its hooks, captions and file links go with it.`);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Pieces

function Stat({ label, value, hint, accent, good }: { label: string; value: number; hint?: string; accent?: boolean; good?: boolean }) {
  return (
    <span className="inline-flex items-baseline gap-1.5 text-[13px]" title={hint}>
      <span className="text-[17px] font-semibold tabular-nums" style={{ color: accent ? "var(--blue)" : good ? "var(--good)" : "var(--text)" }}>{value}</span>
      <span className="text-[var(--dim)]">{label}</span>
    </span>
  );
}

function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className={[
      "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors",
      on ? "border-[var(--ember)] bg-[var(--ember-soft)] text-[var(--text)]" : "border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)]",
    ].join(" ")}>{children}</button>
  );
}

function ViewBtn({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button onClick={onClick} className={[
      "inline-flex cursor-pointer items-center gap-1 rounded px-2.5 py-1 text-[12px]",
      on ? "bg-[var(--panel-2)] text-[var(--text)]" : "text-[var(--dim)] hover:text-[var(--text)]",
    ].join(" ")}>{children}</button>
  );
}

function SaveState({ s }: { s: Save }) {
  if (s === "saving") return <span className="inline-flex items-center gap-1 text-[11px] text-[var(--faint)]"><Loader2 size={11} className="animate-spin" /> Saving</span>;
  if (s === "saved") return <span className="inline-flex items-center gap-1 text-[11px] text-[var(--faint)]"><Check size={11} /> Saved</span>;
  if (s === "error") return <span className="inline-flex items-center gap-1 text-[11px] text-[#F59E0B]"><AlertTriangle size={11} /> Not saved yet, retrying</span>;
  return null;
}

function FormatTag({ f }: { f: Format }) {
  return (
    <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
      style={{ color: FORMAT_COLOR[f], background: `${FORMAT_COLOR[f]}1f` }}>{FORMAT_LABEL[f]}</span>
  );
}

function BrandTag({ b }: { b: Brand | undefined }) {
  if (!b) return null;
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--dim)]">
      <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: b.color }} />{b.short}
    </span>
  );
}

function NewMenu({ onPick, disabled }: { onPick: (f: Format) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [open]);
  return (
    <div className="relative">
      <button className="btn small primary" disabled={disabled} onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}><Plus size={13} /> New</button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-44 rounded-md border border-[var(--line)] bg-[var(--panel)] p-1 shadow-lg">
          {FORMATS.map((f) => (
            <button key={f} onClick={() => onPick(f)} className="flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-[13px] hover:bg-[var(--panel-2)]">
              <span className="inline-block h-2 w-2 rounded-full" style={{ background: FORMAT_COLOR[f] }} />{FORMAT_LABEL[f]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TaskPanel({ title, tone, items, today, brandOf, onOpen, onDone, empty }: {
  title: string; tone: string; items: ContentItem[]; today: string; brandOf: Map<string, Brand> | null;
  onOpen: (id: string) => void; onDone?: (i: ContentItem) => void; empty: string;
}) {
  return (
    <div className="panel p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: tone }}>{title}</h2>
        <span className="text-[11px] tabular-nums text-[var(--faint)]">{items.length}</span>
      </div>
      {items.length === 0 ? <p className="text-[12px] text-[var(--faint)]">{empty}</p> : (
        <ul className="space-y-1">
          {items.slice(0, 8).map((i) => {
            const d = whenDue(i);
            const late = d ? d < today : false;
            const left = missing(i);
            return (
              <li key={i.id} className="group flex items-start gap-2 rounded-md px-1.5 py-1 hover:bg-[var(--panel-2)]">
                {onDone && (
                  <button title={`Done: move to ${STAGE_LABEL[nextStage(i.stage)]}`} onClick={() => onDone(i)}
                    className="mt-0.5 h-4 w-4 flex-shrink-0 cursor-pointer rounded-full border border-[var(--line-2)] hover:border-[var(--good)] hover:bg-[var(--good-soft)]" />
                )}
                <button onClick={() => onOpen(i.id)} className="min-w-0 flex-1 cursor-pointer text-left">
                  <div className="truncate text-[13px] text-[var(--text)]">
                    <span className="text-[var(--dim)]">{STAGE_VERB[i.stage]}:</span> {i.title || "Untitled"}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--faint)]">
                    <FormatTag f={i.format} />
                    {brandOf && <BrandTag b={brandOf.get(i.account_id)} />}
                    {d && <span style={{ color: late ? "#EF4444" : undefined }}>{i.due_date ? "due" : "upload"} {relDay(d, today)}</span>}
                    {i.stage === "package" && left.length > 0 && <span>{left.length} left</span>}
                  </div>
                </button>
              </li>
            );
          })}
          {items.length > 8 && <li className="px-1.5 text-[11px] text-[var(--faint)]">+{items.length - 8} more on the board</li>}
        </ul>
      )}
    </div>
  );
}

function Card({ item, today, brand, companions, onOpen, dragging, compact, job, onPatch }: {
  item: ContentItem; today: string; brand: Brand | undefined | null; companions: number; onOpen: () => void;
  dragging: React.MutableRefObject<string | null>; compact?: boolean; job?: EditJob | null; onPatch: (p: ItemPatch) => void;
}) {
  const left = item.stage === "idea" || item.stage === "posted" ? [] : missing(item);
  const late = item.due_date && item.stage !== "posted" ? item.due_date < today : false;
  return (
    <div draggable onDragStart={(e) => { dragging.current = item.id; e.dataTransfer.setData("text/plain", item.id); e.dataTransfer.effectAllowed = "move"; }}
      onDragEnd={() => { dragging.current = null; }}
      onClick={onOpen}
      className="cursor-pointer rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2.5 transition-colors hover:border-[var(--line-2)]"
      style={{ borderTop: `2px solid ${FORMAT_COLOR[item.format]}` }}>
      {item.format === "youtube" && item.thumbnail_url && !compact && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.thumbnail_url} alt="" className="mb-2 aspect-video w-full rounded object-cover" />
      )}
      <div className="flex items-center justify-between gap-2">
        <FormatTag f={item.format} />
        {brand && <BrandTag b={brand} />}
      </div>
      <div className={`mt-1.5 text-[13px] leading-snug ${item.title ? "text-[var(--text)]" : "text-[var(--faint)]"}`}>{item.title || "Untitled"}</div>
      {!compact && item.text_hook && <div className="mt-1 line-clamp-2 text-[11px] italic text-[var(--dim)]">&ldquo;{item.text_hook}&rdquo;</div>}
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--faint)]">
        {item.owner === "client" && <span className="rounded border border-[var(--line)] px-1">Client</span>}
        {item.stage !== "posted" && (
          <DatePill label={STAGE_VERB[item.stage]} value={item.due_date} today={today} late={late && Boolean(item.due_date)} onPick={(v) => onPatch({ due_date: v })} />
        )}
        {item.stage !== "posted"
          ? <DatePill label="Upload" value={item.post_date} today={today} onPick={(v) => onPatch({ post_date: v })} />
          : item.post_date && <span className="text-[var(--good)]">Posted {dayLabel(item.post_date)}</span>}
        {job && <JobBadge job={job} />}
        {companions > 0 && <span className="inline-flex items-center gap-0.5"><Link2 size={10} />{companions}</span>}
        {item.parent_id && <span className="inline-flex items-center gap-0.5"><Link2 size={10} />{item.role === "announce" ? "story" : "from video"}</span>}
      </div>
      {left.length > 0 && (
        <div className="mt-1.5 text-[10.5px] text-[#F59E0B]" title={`Still missing: ${left.join(", ")}`}>Missing: {left.join(" · ")}</div>
      )}
    </div>
  );
}

/** Done or not, at a glance: Posted ✓ / Ready to post / the stage it is in and what it still misses. */
function Status({ item, job }: { item: ContentItem; job?: EditJob }) {
  if (item.stage === "posted") return <div className="flex items-center gap-0.5 text-[10px] font-medium text-[var(--good)]"><Check size={10} /> Posted</div>;
  if (item.stage === "ready") return <div className="text-[10px] font-medium text-[var(--blue)]">● Ready to post</div>;
  if (job?.status === "queued" || job?.status === "editing") return <div className="text-[10px] text-[var(--violet)]">● {job.status === "editing" ? "Editing on the Mac" : "Edit queued"}</div>;
  const left = item.stage === "idea" ? [] : missing(item);
  return (
    <div className="truncate text-[10px] text-[#F59E0B]" title={left.length ? `Missing: ${left.join(", ")}` : undefined}>
      ○ {STAGE_LABEL[item.stage]}{left.length ? ` · ${left.length} missing` : ""}
    </div>
  );
}

function JobBadge({ job }: { job: EditJob }) {
  const label = { queued: "Edit queued", editing: "Editing on the Mac", done: "Auto-edited", failed: "Edit failed" }[job.status];
  const color = { queued: "var(--violet)", editing: "var(--violet)", done: "var(--good)", failed: "#EF4444" }[job.status];
  return <span title={job.message ?? undefined} className="inline-flex items-center gap-1" style={{ color }}>
    {job.status === "editing" && <Loader2 size={10} className="animate-spin" />}{label}
  </span>;
}

/** A date on a card you click to change: the browser's own date picker, no typing, no opening the card. */
function DatePill({ label, value, today, late, onPick }: { label: string; value: string | null; today: string; late?: boolean; onPick: (v: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <span className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <button type="button" onClick={() => { try { input.current?.showPicker(); } catch { input.current?.focus(); } }}
        className={`inline-flex cursor-pointer items-center gap-1 rounded border px-1 hover:border-[var(--line-2)] hover:text-[var(--text)] ${value ? "border-[var(--line)]" : "border-dashed border-[var(--line)] opacity-70"}`}
        style={{ color: late ? "#EF4444" : undefined }}>
        <CalendarDays size={10} />{label}{value ? ` ${relDay(value, today)}` : ""}
      </button>
      <input ref={input} type="date" tabIndex={-1} aria-label={`${label} date`} value={value ?? ""}
        onChange={(e) => onPick(e.target.value || null)}
        className="pointer-events-none absolute bottom-0 left-0 h-0 w-0 opacity-0" />
    </span>
  );
}

function Board({ items, today, brandOf, showAllPosted, setShowAllPosted, onOpen, onMove, onAdd, dragging, jobs, onPatch }: {
  items: ContentItem[]; today: string; brandOf: Map<string, Brand> | null; showAllPosted: boolean; setShowAllPosted: (v: boolean) => void;
  onOpen: (id: string) => void; onMove: (id: string, stage: Stage, position: number) => void; onAdd: (stage: Stage) => void;
  dragging: React.MutableRefObject<string | null>; jobs: Record<string, EditJob>; onPatch: (id: string, p: ItemPatch) => void;
}) {
  const [over, setOver] = useState<Stage | null>(null);
  const kids = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) if (i.parent_id) m.set(i.parent_id, (m.get(i.parent_id) ?? 0) + 1);
    return m;
  }, [items]);
  const cutoff = addDays(today, -14);
  return (
    <div className="grid gap-3 overflow-x-auto pb-2" style={{ gridTemplateColumns: `repeat(${STAGES.length}, minmax(150px, 1fr))` }}>
      {STAGES.map((stage) => {
        let col = items.filter((i) => i.stage === stage);
        col = stage === "posted"
          ? col.sort((a, b) => (b.posted_at ?? b.post_date ?? "").localeCompare(a.posted_at ?? a.post_date ?? ""))
          : stage === "idea" ? col.sort(byPos) : col.sort(byDue);
        const hidden = stage === "posted" && !showAllPosted ? col.filter((i) => (i.posted_at ?? i.post_date ?? "9999") < cutoff).length : 0;
        if (hidden) col = col.filter((i) => (i.posted_at ?? i.post_date ?? "9999") >= cutoff);
        return (
          <div key={stage}
            onDragOver={(e) => { e.preventDefault(); setOver(stage); }}
            onDragLeave={() => setOver((o) => (o === stage ? null : o))}
            onDrop={(e) => {
              e.preventDefault(); setOver(null);
              const id = e.dataTransfer.getData("text/plain") || dragging.current;
              dragging.current = null;
              if (id) onMove(id, stage, Math.min(0, ...col.map((i) => i.position)) - 1);
            }}
            className={`flex min-h-[200px] flex-col rounded-xl border p-2 transition-colors ${over === stage ? "border-[var(--ember)] bg-[var(--ember-soft)]" : "border-[var(--line)] bg-[var(--panel-2)]"}`}>
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-[12px] font-semibold text-[var(--muted)]">{STAGE_LABEL[stage]}</span>
              <span className="text-[11px] tabular-nums text-[var(--faint)]">{col.length + hidden}</span>
            </div>
            <div className="flex flex-col gap-2">
              {col.map((i) => (
                <Card key={i.id} item={i} today={today} brand={brandOf?.get(i.account_id) ?? null} companions={kids.get(i.id) ?? 0}
                  onOpen={() => onOpen(i.id)} dragging={dragging} job={jobs[i.id]} onPatch={(p) => onPatch(i.id, p)} />
              ))}
            </div>
            {hidden > 0 && (
              <button onClick={() => setShowAllPosted(true)} className="mt-2 cursor-pointer text-[11px] text-[var(--faint)] hover:text-[var(--text)]">Show {hidden} older</button>
            )}
            {stage !== "posted" && (
              <button onClick={() => onAdd(stage)} className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded px-1 py-1 text-[12px] text-[var(--faint)] hover:text-[var(--text)]">
                <Plus size={12} /> Add
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

function Calendar({ items, today, weekOffset, setWeekOffset, brandOf, onOpen, onDate, dragging, jobs, onPatch }: {
  items: ContentItem[]; today: string; weekOffset: number; setWeekOffset: (n: number) => void; brandOf: Map<string, Brand> | null;
  onOpen: (id: string) => void; onDate: (id: string, d: string | null) => void; dragging: React.MutableRefObject<string | null>;
  jobs: Record<string, EditJob>; onPatch: (id: string, p: ItemPatch) => void;
}) {
  const [over, setOver] = useState<string | null>(null);
  const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;     // Monday = 0
  const start = addDays(today, -dow + weekOffset * 7);
  const days = Array.from({ length: 21 }, (_, n) => addDays(start, n));
  const tray = items.filter((i) => !i.post_date && i.stage !== "posted").sort(byPos);
  const drop = (d: string | null) => (e: React.DragEvent) => {
    e.preventDefault(); setOver(null);
    const id = e.dataTransfer.getData("text/plain") || dragging.current;
    dragging.current = null;
    if (id) onDate(id, d);
  };
  return (
    <div className="grid gap-3 lg:grid-cols-[1fr_200px]">
      <div>
        <div className="mb-2 flex items-center gap-2">
          <button className="btn small" onClick={() => setWeekOffset(weekOffset - 1)} aria-label="Earlier"><ChevronLeft size={13} /></button>
          <button className="btn small" onClick={() => setWeekOffset(0)}>This week</button>
          <button className="btn small" onClick={() => setWeekOffset(weekOffset + 1)} aria-label="Later"><ChevronRight size={13} /></button>
          <span className="text-[12px] text-[var(--dim)]">{dayLabel(days[0])} to {dayLabel(days[20])} · filled = upload day, dashed = a working day (record, edit…)</span>
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="px-1 text-[11px] text-[var(--faint)]">{d}</div>)}
          {days.map((d) => {
            const day = items.filter((i) => i.post_date === d).sort(byPos);
            // The working day too: a piece whose next step (record, edit…) is due that day, unless it also goes out then.
            const work = items.filter((i) => i.due_date === d && i.stage !== "posted" && i.post_date !== d).sort(byPos);
            const isToday = d === today;
            return (
              <div key={d} onDragOver={(e) => { e.preventDefault(); setOver(d); }} onDragLeave={() => setOver((o) => (o === d ? null : o))} onDrop={drop(d)}
                className={`min-h-[120px] rounded-lg border p-1.5 ${over === d ? "border-[var(--ember)] bg-[var(--ember-soft)]" : isToday ? "border-[var(--ember)]/60 bg-[var(--panel-2)]" : "border-[var(--line)] bg-[var(--panel-2)]"} ${d < today ? "opacity-70" : ""}`}>
                <div className={`mb-1 text-[11px] ${isToday ? "font-semibold text-[var(--ember-ink)]" : "text-[var(--faint)]"}`}>{Number(d.slice(8))}{d.endsWith("-01") || d === days[0] ? ` ${dayLabel(d).split(" ")[2]}` : ""}</div>
                <div className="flex flex-col gap-1">
                  {day.map((i) => (
                    <button key={i.id} draggable onDragStart={(e) => { dragging.current = i.id; e.dataTransfer.setData("text/plain", i.id); }} onDragEnd={() => { dragging.current = null; }}
                      onClick={() => onOpen(i.id)}
                      className="cursor-pointer rounded border border-[var(--line)] bg-[var(--panel)] px-1.5 py-1 text-left text-[11px] hover:border-[var(--line-2)]"
                      style={{ borderLeft: `3px solid ${FORMAT_COLOR[i.format]}`, opacity: i.stage === "posted" ? 0.7 : 1 }}
                      title={`${FORMAT_LABEL[i.format]} · ${STAGE_LABEL[i.stage]}${brandOf ? ` · ${brandOf.get(i.account_id)?.name ?? ""}` : ""}`}>
                      <div className="line-clamp-3 break-words leading-snug">
                        {brandOf && <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: brandOf.get(i.account_id)?.color }} />}
                        {i.title || "Untitled"}
                      </div>
                      <Status item={i} job={jobs[i.id]} />
                    </button>
                  ))}
                  {work.map((i) => (
                    <button key={`w-${i.id}`} onClick={() => onOpen(i.id)} title={`${STAGE_VERB[i.stage]} this day`}
                      className="cursor-pointer rounded border border-dashed border-[var(--line-2)] px-1.5 py-1 text-left text-[11px] text-[var(--muted)] hover:border-[var(--ember)]">
                      <div className="line-clamp-2 break-words"><span className="text-[#F59E0B]">{STAGE_VERB[i.stage]}:</span> {i.title || "Untitled"}</div>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div onDragOver={(e) => { e.preventDefault(); setOver("tray"); }} onDragLeave={() => setOver((o) => (o === "tray" ? null : o))} onDrop={drop(null)}
        className={`rounded-xl border p-2 ${over === "tray" ? "border-[var(--ember)] bg-[var(--ember-soft)]" : "border-[var(--line)] bg-[var(--panel-2)]"}`}>
        <div className="mb-2 flex items-center justify-between px-1">
          <span className="text-[12px] font-semibold text-[var(--muted)]">No day yet</span>
          <span className="text-[11px] text-[var(--faint)]">{tray.length}</span>
        </div>
        <p className="mb-2 px-1 text-[11px] text-[var(--faint)]">Drag onto a day to plan when it goes out.</p>
        <div className="flex max-h-[520px] flex-col gap-1.5 overflow-y-auto">
          {tray.map((i) => (
            <Card key={i.id} item={i} today={today} brand={brandOf?.get(i.account_id) ?? null} companions={0} onOpen={() => onOpen(i.id)} dragging={dragging} compact
              job={jobs[i.id]} onPatch={(p) => onPatch(i.id, p)} />
          ))}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
// The drawer: everything about one piece, every field one click from the clipboard.

function ItemEditor({ item, items, brands, scoped, today, onPatch, onOpen, onAddCompanions, job, canAutoEdit, onMac, onEdit }: {
  item: ContentItem; items: ContentItem[]; brands: Brand[]; scoped: boolean; today: string;
  onPatch: (p: ItemPatch, debounce?: boolean) => void; onOpen: (id: string) => void; onAddCompanions: (roles: Role[]) => void;
  job: EditJob | null; canAutoEdit: boolean; onMac: boolean; onEdit: () => void;
}) {
  const f = fieldsFor(item.format);
  const left = missing(item);
  const parent = item.parent_id ? items.find((i) => i.id === item.parent_id) : null;
  const children = items.filter((i) => i.parent_id === item.id);
  const missingRoles = (["announce", "intro"] as Role[]).filter((r) => !children.some((c) => c.role === r));
  const text = (k: keyof ItemPatch) => ({
    value: (item[k as keyof ContentItem] as string | null) ?? "",
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onPatch({ [k]: e.target.value } as ItemPatch, true),
  });
  const isTmp = item.id.startsWith("tmp-");

  return (
    <div className="space-y-5">
      <input autoFocus={!item.title} className="input w-full text-[15px]" placeholder="What is it? (working title)" {...text("title")} />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {!scoped && (
          <Field label="Brand">
            <select className="select w-full" value={item.account_id} onChange={(e) => onPatch({ account_id: e.target.value })}>
              {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Format">
          <select className="select w-full" value={item.format} onChange={(e) => onPatch({ format: e.target.value as Format })}>
            {FORMATS.map((x) => <option key={x} value={x}>{FORMAT_LABEL[x]}</option>)}
          </select>
        </Field>
        <Field label="Stage">
          <select className="select w-full" value={item.stage} onChange={(e) => onPatch({ stage: e.target.value as Stage })}>
            {STAGES.map((x) => <option key={x} value={x}>{STAGE_LABEL[x]}</option>)}
          </select>
        </Field>
        <Field label={`${STAGE_VERB[item.stage]} by`}>
          <input type="date" className="input w-full cursor-pointer" onClick={openPicker} value={item.due_date ?? ""} onChange={(e) => onPatch({ due_date: e.target.value || null })} />
        </Field>
        <Field label="Upload">
          <input type="date" className="input w-full cursor-pointer" onClick={openPicker} value={item.post_date ?? ""} onChange={(e) => onPatch({ post_date: e.target.value || null })} />
        </Field>
        <Field label="Next step is">
          <select className="select w-full" value={item.owner} onChange={(e) => onPatch({ owner: e.target.value as "adam" | "client" })}>
            <option value="adam">Mine</option>
            <option value="client">The client&apos;s</option>
          </select>
        </Field>
        <Field label="Goal">
          <select className="select w-full" value={item.goal ?? ""} onChange={(e) => onPatch({ goal: (e.target.value || null) as ItemPatch["goal"] })}>
            <option value="">None</option>
            {GOALS.map((g) => <option key={g} value={g}>{GOAL_LABEL[g]}</option>)}
          </select>
        </Field>
      </div>
      {item.due_date && item.due_date < today && item.stage !== "posted" && (
        <p className="text-[12px] text-[#EF4444]">{STAGE_VERB[item.stage]} was due {relDay(item.due_date, today).replace(" late", "")} ago.</p>
      )}

      {item.stage !== "idea" && (
        <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-[var(--dim)]">Ready to post when it has:</span>
          {readinessList(item).map(([label, done]) => (
            <span key={label} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 ${done ? "border-[var(--good)]/40 text-[var(--good)]" : "border-[var(--line)] text-[var(--faint)]"}`}>
              {done ? <Check size={11} /> : <X size={11} />}{label}
            </span>
          ))}
          {left.length === 0 && item.stage !== "ready" && item.stage !== "posted" && <span className="text-[var(--good)]">All there.</span>}
        </div>
      )}

      {f.youtube && (
        <Section title="YouTube">
          <CopyField label="Title" value={item.yt_title}>
            <input className="input w-full" placeholder="The title as it goes on YouTube" {...text("yt_title")} />
          </CopyField>
          <Thumbnail item={item} disabled={isTmp} onSet={(url) => onPatch({ thumbnail_url: url })} />
          <CopyField label="Description" value={item.yt_description}>
            <textarea className="textarea w-full" rows={8} placeholder="Description with chapters. /youtube-description writes one from the transcript." {...text("yt_description")} />
          </CopyField>
          <CopyField label="Tags" value={item.yt_tags} hint="comma separated">
            <textarea className="textarea w-full" rows={2} placeholder="tag one, tag two, …" {...text("yt_tags")} />
          </CopyField>
        </Section>
      )}

      {(f.hooks || f.caption) && (
        <Section title={item.format === "story" ? "Story" : "Hook and caption"}>
          {f.hooks && (
            <CopyField label={item.format === "story" ? "Text on the story" : "Text hook"} value={item.text_hook}>
              <input className="input w-full" placeholder={item.format === "story" ? "What the story says" : "The words on screen in the first second"} {...text("text_hook")} />
            </CopyField>
          )}
          {item.format === "reel" && (
            <CopyField label="Verbal hook" value={item.verbal_hook}>
              <input className="input w-full" placeholder="The first spoken line" {...text("verbal_hook")} />
            </CopyField>
          )}
          {f.caption && (
            <CopyField label="Caption" value={item.caption}>
              <textarea className="textarea w-full" rows={6} placeholder="The text under the post. /caption writes one in the brand's voice." {...text("caption")} />
            </CopyField>
          )}
        </Section>
      )}

      {f.script && (
        <Section title="Script / outline">
          <CopyField label="" value={item.script}>
            <textarea className="textarea w-full" rows={item.format === "youtube" ? 6 : 4} placeholder="What to say when recording" {...text("script")} />
          </CopyField>
        </Section>
      )}

      <Section title="Files">
        <CopyField label="Raw footage" value={item.raw_files} hint="one path or link per line">
          <textarea className="textarea w-full font-mono text-[12px]" rows={2} placeholder="/Volumes/ADAM BJOORN/1 DUMP/… or a Drive link" {...text("raw_files")} />
        </CopyField>
        <LinkList value={item.raw_files} />
        {item.format !== "carousel" && (
          <FootagePicker accountId={item.account_id} onMac={onMac} attached={item.raw_files}
            onPick={(p) => onPatch({ raw_files: [item.raw_files?.trim(), p].filter(Boolean).join("\n") })} />
        )}
        {item.format === "reel" && canAutoEdit && (
          <AutoEdit item={item} job={job} onEdit={onEdit} />
        )}
        <CopyField label={item.format === "carousel" ? "Slides" : "Edited export"} value={item.edit_file}>
          <input className="input w-full font-mono text-[12px]" placeholder="~/Desktop/… .mp4 or a Drive link" {...text("edit_file")} />
        </CopyField>
        <LinkList value={item.edit_file} />
        <CopyField label="Posted at" value={item.posted_url}>
          <input className="input w-full" placeholder="The live link, once it's up" {...text("posted_url")} />
        </CopyField>
        <LinkList value={item.posted_url} />
      </Section>

      {(item.format === "youtube" || parent || children.length > 0) && (
        <Section title={parent ? "Made from" : "Goes out with it"}>
          {parent && <CompanionRow i={parent} onOpen={onOpen} today={today} />}
          {children.map((c) => <CompanionRow key={c.id} i={c} onOpen={onOpen} today={today} />)}
          {item.format === "youtube" && !isTmp && missingRoles.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {missingRoles.map((r) => (
                <button key={r} className="btn small" onClick={() => onAddCompanions([r])}><Plus size={12} /> {ROLE_LABEL[r]}</button>
              ))}
            </div>
          )}
        </Section>
      )}

      <Section title="Notes">
        <textarea className="textarea w-full" rows={3} placeholder="Anything else: inspiration link, b-roll ideas, feedback" {...text("notes")} />
        <LinkList value={item.notes} />
      </Section>
    </div>
  );
}

const openPicker = (e: React.MouseEvent<HTMLInputElement>) => { try { e.currentTarget.showPicker(); } catch { /* older browser: typing still works */ } };

interface Footage { path: string; name: string; folder: string; size: number; mtime: string }

/** The newest raw clips on the drive, one click to attach. Reads the drive, so only on the Mac. */
function FootagePicker({ accountId, onMac, attached, onPick }: { accountId: string; onMac: boolean; attached: string | null; onPick: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ files: Footage[]; error?: string } | null>(null);
  async function show() {
    setOpen(true); setData(null);
    try {
      const r = await fetch(`/api/content-plan/footage?account=${accountId}`, { cache: "no-store" });
      const d = await r.json();
      setData(r.status === 202 ? { files: [], error: "The footage is on the drive at home: open the hub on the Mac (127.0.0.1:3007) to pick it." } : r.ok ? d : { files: [], error: d.error ?? `HTTP ${r.status}` });
    } catch { setData({ files: [], error: "Couldn't reach the Mac." }); }
  }
  if (!open) {
    return (
      <button className="btn small" onClick={() => void show()} title={onMac ? undefined : "Works on the Mac, where the drive is"}>
        <Upload size={12} /> Pick raw footage from the drive
      </button>
    );
  }
  const have = new Set((attached ?? "").split("\n").map((l) => l.trim()));
  return (
    <div className="rounded-lg border border-[var(--line)] p-2">
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[11px] text-[var(--faint)]">Newest clips on the drive. Click to attach.</span>
        <button className="btn small ghost" onClick={() => setOpen(false)}><X size={12} /></button>
      </div>
      {!data ? <p className="text-[12px] text-[var(--faint)] pulse-soft">Reading the drive…</p>
        : data.error ? <p className="text-[12px] text-[#F59E0B]">{data.error}</p>
        : data.files.length === 0 ? <p className="text-[12px] text-[var(--faint)]">No clips found.</p>
        : (
          <ul className="max-h-[240px] space-y-0.5 overflow-y-auto">
            {data.files.map((f) => (
              <li key={f.path}>
                <button disabled={have.has(f.path)} onClick={() => onPick(f.path)}
                  className="flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-left text-[12px] hover:bg-[var(--panel-2)] disabled:cursor-default disabled:opacity-50">
                  <span className="font-mono">{f.name}</span>
                  <span className="text-[var(--faint)]">{f.folder}</span>
                  <span className="ml-auto text-[11px] text-[var(--faint)]">{(f.size / 1048576).toFixed(0)} MB · {new Date(f.mtime).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                  {have.has(f.path) && <Check size={11} />}
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

/** "Edit it": the Mac runs the brand's reel edit on the first attached clip and leaves it in Resolve for the grade. */
function AutoEdit({ item, job, onEdit }: { item: ContentItem; job: EditJob | null; onEdit: () => void }) {
  // a video FILE, as the Mac needs (a folder path used to enable the button and then fail, 31 Oct 2026 review)
  const hasRaw = (item.raw_files ?? "").split("\n").some((l) => l.trim().startsWith("/") && /\.(mov|mp4|mxf|mts|m4v)$/i.test(l.trim()));
  const running = job?.status === "queued" || job?.status === "editing";
  return (
    <div className="rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-3">
      <div className="flex items-center justify-between gap-3">
        <div className="text-[12px]">
          <div className="font-medium text-[var(--text)]">Edit it automatically</div>
          <div className="text-[var(--faint)]">
            {running ? (job!.status === "editing" ? "Editing on the Mac now. Takes about an hour; this card updates when it's done." : "Queued. The Mac starts it now if it's on, otherwise within the hour.")
              : job?.status === "done" ? `Done: ${job.message ?? "the timeline is in Resolve"}. Grade and export, then put the export path below.`
              : job?.status === "failed" ? `Didn't finish: ${job.message ?? "unknown error"}`
              : hasRaw ? "Cut, captions, B-roll, music and the timeline in Resolve. You grade and export."
              : "Attach the raw video file first (a file, not a folder)."}
          </div>
        </div>
        <button className="btn small primary" disabled={!hasRaw || running} onClick={onEdit}>
          {running ? <Loader2 size={12} className="animate-spin" /> : null}{job?.status === "done" || job?.status === "failed" ? "Edit again" : "Edit it"}
        </button>
      </div>
    </div>
  );
}

function readinessList(i: ContentItem): [string, boolean][] {
  const left = new Set(missing(i));
  const all = missing({ ...i, edit_file: null, yt_title: null, thumbnail_url: null, yt_description: null, yt_tags: null, text_hook: null, caption: null });
  return all.map((k) => [k, !left.has(k)]);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 border-t border-[var(--line)] pt-4">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ember-ink)]">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] text-[var(--faint)]">{label}</span>
      {children}
    </label>
  );
}

function CopyField({ label, value, hint, children }: { label: string; value: string | null; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[11px] text-[var(--faint)]">{label}{hint && <span className="ml-1 text-[var(--faint)]/70">({hint})</span>}</span>
        <CopyBtn value={value} />
      </div>
      {children}
    </div>
  );
}

function CopyBtn({ value }: { value: string | null }) {
  const [done, setDone] = useState(false);
  if (!value?.trim()) return null;
  return (
    <button type="button" onClick={async () => { await navigator.clipboard.writeText(value).catch(() => {}); setDone(true); setTimeout(() => setDone(false), 1200); }}
      className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--dim)] hover:text-[var(--text)]">
      {done ? <><Check size={11} /> Copied</> : <><Copy size={11} /> Copy</>}
    </button>
  );
}

/** Links inside a text field, clickable. Paths stay as text (the copy button covers them). */
function LinkList({ value }: { value: string | null }) {
  const links = (value ?? "").match(/https?:\/\/[^\s)]+/g) ?? [];
  if (!links.length) return null;
  return (
    <div className="-mt-1 flex flex-wrap gap-2">
      {links.map((u) => (
        <a key={u} href={u} target="_blank" rel="noreferrer" className="inline-flex max-w-[320px] items-center gap-1 truncate text-[11px] text-[var(--ember-ink)] hover:underline">
          <ExternalLink size={10} />{u.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48)}
        </a>
      ))}
    </div>
  );
}

function CompanionRow({ i, onOpen, today }: { i: ContentItem; onOpen: (id: string) => void; today: string }) {
  return (
    <button onClick={() => onOpen(i.id)} className="flex w-full cursor-pointer items-center gap-2 rounded-md border border-[var(--line)] px-2.5 py-2 text-left hover:border-[var(--line-2)]">
      <FormatTag f={i.format} />
      <span className="min-w-0 flex-1 truncate text-[13px]">{i.title || "Untitled"}</span>
      <span className="text-[11px] text-[var(--dim)]">{STAGE_LABEL[i.stage]}</span>
      {i.post_date && <span className="text-[11px] text-[var(--faint)]">{relDay(i.post_date, today)}</span>}
    </button>
  );
}

function Thumbnail({ item, disabled, onSet }: { item: ContentItem; disabled: boolean; onSet: (url: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function upload(file: File) {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/content-plan/${item.id}/thumbnail`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fileName: file.name, size: file.size }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? String(r.status));
      const put = await fetch(d.signedUrl, { method: "PUT", body: file, headers: { "content-type": file.type || "image/jpeg", "x-upsert": "true" } });
      if (!put.ok) throw new Error(`upload failed (${put.status})`);
      onSet(d.publicUrl as string);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "upload failed");
    } finally {
      setBusy(false);
    }
  }

  async function download() {
    if (!item.thumbnail_url) return;
    try {
      const blob = await (await fetch(item.thumbnail_url)).blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${(item.yt_title || item.title || "thumbnail").replace(/[^\w\- ]+/g, "").trim() || "thumbnail"}.${(item.thumbnail_url.split(".").pop() || "jpg").split("?")[0]}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch { window.open(item.thumbnail_url, "_blank"); }
  }

  return (
    <div>
      <div className="mb-1 text-[11px] text-[var(--faint)]">Thumbnail</div>
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => { e.preventDefault(); const file = e.dataTransfer.files?.[0]; if (file && !disabled) void upload(file); }}
        className="flex items-center gap-3 rounded-lg border border-dashed border-[var(--line-2)] p-2">
        {item.thumbnail_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.thumbnail_url} alt="Thumbnail" className="aspect-video w-56 rounded object-cover" />
        ) : (
          <div className="flex aspect-video w-56 items-center justify-center rounded bg-[var(--panel-2)] text-[var(--faint)]"><ImagePlus size={20} /></div>
        )}
        <div className="flex flex-col gap-1.5">
          <button className="btn small" disabled={busy || disabled} onClick={() => input.current?.click()}>
            {busy ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />} {item.thumbnail_url ? "Replace" : "Upload"}
          </button>
          {item.thumbnail_url && <button className="btn small" onClick={() => void download()}><Download size={12} /> Download</button>}
          {item.thumbnail_url && <button className="btn small ghost" onClick={() => onSet(null)}>Remove</button>}
          <span className="text-[10.5px] text-[var(--faint)]">or drop an image here</span>
        </div>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="hidden"
          onChange={(e) => { const file = e.target.files?.[0]; if (file) void upload(file); e.target.value = ""; }} />
      </div>
      {err && <p className="mt-1 text-[11px] text-[#EF4444]">{err}</p>}
    </div>
  );
}

/** The compact "content due" block for the Today page: what's due today and late, across every brand. */
export function ContentDueStrip() {
  const [data, setData] = useState<{ items: ContentItem[]; brands: Brand[]; today: string } | null>(null);
  useEffect(() => {
    fetch("/api/content-plan", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then(setData).catch(() => {});
  }, []);
  if (!data) return null;
  const brandOf = new Map(data.brands.map((b) => [b.id, b]));
  const week = addDays(data.today, 7);
  const due = data.items
    .filter((i) => i.stage !== "posted" && i.stage !== "idea" && i.owner === "adam")
    .filter((i) => { const d = whenDue(i); return d && d <= week; })
    .sort(byDue);
  const ready = data.items.filter((i) => i.stage === "ready").length;
  return (
    <div className="panel p-4">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ember-ink)]">Content this week</h2>
        <Link href="/content" className="text-[11px] text-[var(--dim)] hover:text-[var(--text)]">Open the planner →</Link>
      </div>
      {due.length === 0 ? (
        <p className="text-[12px] text-[var(--faint)]">Nothing due this week.{ready ? ` ${ready} ready to post.` : ""}</p>
      ) : (
        <ul className="space-y-1">
          {due.slice(0, 6).map((i) => {
            const d = whenDue(i)!;
            return (
              <li key={i.id}>
                <Link href={`/content?item=${i.id}`} className="flex items-center gap-2 rounded px-1 py-0.5 text-[13px] hover:bg-[var(--panel-2)]">
                  <FormatTag f={i.format} />
                  <span className="min-w-0 flex-1 truncate"><span className="text-[var(--dim)]">{STAGE_VERB[i.stage]}:</span> {i.title || "Untitled"}</span>
                  <BrandTag b={brandOf.get(i.account_id)} />
                  <span className="text-[11px]" style={{ color: d < data.today ? "#EF4444" : d === data.today ? "#F59E0B" : "var(--faint)" }}>{relDay(d, data.today)}</span>
                </Link>
              </li>
            );
          })}
          {due.length > 6 && <li className="px-1 text-[11px] text-[var(--faint)]">+{due.length - 6} more</li>}
        </ul>
      )}
    </div>
  );
}
