"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentRun, RunProgress, RunStep } from "@/lib/tracking-types";

export interface DurableJob<R = unknown> {
  id: string;                 // stable local id
  runId: string | null;       // agent_runs row id once known
  label: string;
  state: "running" | "done" | "error";
  phase: string;
  pct: number;
  /** Named steps of a multi-step run, so the UI can say WHICH part is running. */
  steps: RunStep[];
  output: string;
  error: string | null;
  startedAt: number;
  meta?: R;
}

export interface UseDurableJobConfig<O, R> {
  /** agent_runs.skill — used both when starting and to rehydrate in-flight rows. */
  skill: string;
  /** POST endpoint that runs the durable job (returns an SSE stream). */
  endpoint: string;
  /** Scopes rehydration polling to the active account. */
  accountId?: string | null;
  /** Build the POST body from the caller's options. */
  buildBody: (opts: O) => Record<string, unknown>;
  /** Short human label for the queue card. */
  labelOf: (opts: O) => string;
  /** Per-op metadata kept on the job. */
  metaOf?: (opts: O) => R;
  /** Fired once when a job reaches done — use to re-read the page's data from the DB. */
  onComplete?: (job: DurableJob<R>) => void;
  /** Reconstruct label/meta from a rehydrated row's args (reload survival). */
  rehydrate?: (row: AgentRun) => { label: string; meta?: R } | null;
}

const rid = () => Math.random().toString(36).slice(2);

export function useDurableJob<O, R = unknown>(cfg: UseDurableJobConfig<O, R>) {
  const [jobs, setJobs] = useState<DurableJob<R>[]>([]);
  const optsRef = useRef<Map<string, O>>(new Map());
  const pollers = useRef<Map<string, ReturnType<typeof setInterval>>>(new Map());
  // The account each job STARTED under — so the fallback poller keeps querying that
  // account_id even if the user navigates to another account mid-run.
  const startAccountRef = useRef<Map<string, string | null>>(new Map());
  // Keep latest config in a ref so the mount effect doesn't re-run on every render.
  const cfgRef = useRef(cfg);
  cfgRef.current = cfg;

  const patch = useCallback((id: string, p: Partial<DurableJob<R>>) => {
    setJobs(prev => prev.map(j => (j.id === id ? { ...j, ...p } : j)));
  }, []);

  const stopPoll = useCallback((id: string) => {
    const t = pollers.current.get(id);
    if (t) { clearInterval(t); pollers.current.delete(id); }
  }, []);

  const complete = useCallback((id: string, finalState: "done" | "error", patchExtra: Partial<DurableJob<R>>) => {
    stopPoll(id);
    setJobs(prev => prev.map(j => {
      if (j.id !== id) return j;
      const next = { ...j, ...patchExtra, state: finalState } as DurableJob<R>;
      if (finalState === "done") { try { cfgRef.current.onComplete?.(next); } catch {} }
      return next;
    }));
  }, [stopPoll]);

  /** Poll the agent_runs row by id until it resolves — fallback when the SSE isn't connected. */
  const startPoll = useCallback((id: string, runId: string) => {
    if (pollers.current.has(id)) return;
    const c = cfgRef.current;
    const startAccountId = startAccountRef.current.has(id) ? startAccountRef.current.get(id)! : c.accountId ?? null;
    // Give up after ~3 min (40 × 4s) of never resolving the row rather than spinning forever.
    let misses = 0;
    const tick = async () => {
      // A background tab doesn't need the run's progress — it isn't rendering it. Skipping the
      // read while hidden (the next visible tick catches up within 4s) keeps an open-but-ignored
      // dashboard from polling Supabase all day. `misses` deliberately doesn't advance here:
      // hidden isn't a failed lookup, and a job shouldn't time out because Adam switched tabs.
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        // Ask for THE run, not the last 100 to then find it here. Same filters → same miss
        // semantics (the 40-tick timeout still fires for a run under another account), but a 4s
        // poll now ships one row instead of a hundred full outputs. Supabase egress guard.
        const qs = new URLSearchParams({ id: runId, skill: c.skill });
        if (startAccountId) qs.set("account_id", startAccountId);
        const res = await fetch(`/api/agent-runs?${qs}`);
        if (!res.ok) throw new Error(`${res.status}`);
        const rows = (await res.json()) as AgentRun[];
        const row = rows.find(r => r.id === runId);
        if (!row) {
          if (++misses >= 40) complete(id, "error", { phase: "Timed out", error: "run not found — gave up polling" });
          return;
        }
        misses = 0;
        const pr = (row.progress ?? {}) as RunProgress;
        if (row.status === "running") {
          patch(id, {
            phase: pr.phase ?? "Working…", pct: pr.pct ?? 0,
            steps: pr.steps ?? [], output: pr.partialOutput ?? "",
          });
        } else if (row.status === "done") {
          complete(id, "done", { phase: "Done", pct: 100, output: row.output ?? pr.partialOutput ?? "" });
        } else if (row.status === "error") {
          complete(id, "error", { phase: "Failed", error: row.error ?? "failed" });
        }
      } catch {
        if (++misses >= 40) complete(id, "error", { phase: "Timed out", error: "polling failed" });
      }
    };
    void tick();
    pollers.current.set(id, setInterval(tick, 4000));
  }, [patch, complete]);

  /** Consume the SSE stream for a freshly-started job (navigation-survival path). */
  const consume = useCallback(async (id: string, body: Record<string, unknown>) => {
    const c = cfgRef.current;
    try {
      const res = await fetch(c.endpoint, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      // 202 with JSON = the hosted hub's door (proxy.ts) saying this job only runs on the Mac. It has a body, so
      // without this the stream "ended" with no done or error and the button span forever (7 Nov 2026).
      if (res.status === 202 && !(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        complete(id, "error", { phase: "Failed", error: d.error || "This runs on your Mac." });
        return;
      }
      if (!res.ok || !res.body) throw new Error(`${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let out = "";
      let runId: string | null = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const e = JSON.parse(line.slice(6)) as {
            type: string; text?: string; pct?: number; message?: string; runId?: string; steps?: RunStep[];
          };
          if (e.type === "run" && e.runId) { runId = e.runId; patch(id, { runId }); }
          else if (e.type === "phase") patch(id, { phase: e.text ?? "" });
          else if (e.type === "pct") patch(id, { pct: e.pct ?? 0 });
          else if (e.type === "steps") patch(id, { steps: e.steps ?? [] });
          else if (e.type === "output") { out += e.text ?? ""; patch(id, { output: out }); }
          // Streamed output wins when there is any — it is the live transcript. Otherwise take the
          // done event's text, which is what a job that returns a summary instead of streaming has
          // to offer. Same value the poll fallback reads off the row, so both paths agree.
          else if (e.type === "done") complete(id, "done", { phase: "Done", pct: 100, output: out || (e.text ?? "") });
          else if (e.type === "error") complete(id, "error", { phase: "Failed", error: e.message ?? e.text ?? "failed" });
        }
      }
      // Stream ended without an explicit done/error (e.g. connection dropped) but the server
      // keeps working — fall back to polling the row if we know its id.
      setJobs(prev => {
        const j = prev.find(x => x.id === id);
        if (j && j.state === "running" && (runId ?? j.runId)) startPoll(id, (runId ?? j.runId)!);
        return prev;
      });
    } catch {
      setJobs(prev => {
        const j = prev.find(x => x.id === id);
        if (j && j.state === "running" && j.runId) startPoll(id, j.runId);
        else if (j && j.state === "running") complete(id, "error", { phase: "Failed", error: "connection failed" });
        return prev;
      });
    }
  }, [patch, complete, startPoll]);

  const start = useCallback((opts: O) => {
    const id = rid();
    const c = cfgRef.current;
    optsRef.current.set(id, opts);
    startAccountRef.current.set(id, c.accountId ?? null);
    const job: DurableJob<R> = {
      id, runId: null, label: c.labelOf(opts), state: "running",
      phase: "Starting…", pct: 0, steps: [], output: "", error: null, startedAt: Date.now(),
      meta: c.metaOf?.(opts),
    };
    setJobs(prev => [job, ...prev]);
    void consume(id, c.buildBody(opts));
    return id;
  }, [consume]);

  const retry = useCallback((id: string) => {
    const opts = optsRef.current.get(id);
    if (!opts) return;
    patch(id, { state: "running", phase: "Retrying…", pct: 0, error: null, runId: null });
    void consume(id, cfgRef.current.buildBody(opts));
  }, [patch, consume]);

  const dismiss = useCallback((id: string) => {
    stopPoll(id);
    optsRef.current.delete(id);
    startAccountRef.current.delete(id);
    setJobs(prev => prev.filter(j => j.id !== id));
  }, [stopPoll]);

  // ── Reload survival: on mount, rehydrate any in-flight rows for this skill ──
  useEffect(() => {
    const c = cfgRef.current;
    if (!c.rehydrate) return;
    let cancelled = false;
    (async () => {
      try {
        const qs = new URLSearchParams({ skill: c.skill, status: "running", limit: "20" });
        if (c.accountId) qs.set("account_id", c.accountId);
        const res = await fetch(`/api/agent-runs?${qs}`);
        const rows = (await res.json()) as AgentRun[];
        if (cancelled) return;
        setJobs(prev => {
          const known = new Set(prev.map(j => j.runId).filter(Boolean));
          const add: DurableJob<R>[] = [];
          for (const row of rows) {
            if (known.has(row.id)) continue;
            const meta = c.rehydrate!(row);
            if (!meta) continue;
            const pr = (row.progress ?? {}) as RunProgress;
            const id = rid();
            startAccountRef.current.set(id, c.accountId ?? null);
            add.push({
              id, runId: row.id, label: pr.label ?? meta.label, state: "running",
              phase: pr.phase ?? "Working…", pct: pr.pct ?? 0, steps: pr.steps ?? [],
              output: pr.partialOutput ?? "",
              error: null, startedAt: new Date(row.started_at).getTime(), meta: meta.meta,
            });
            setTimeout(() => startPoll(id, row.id), 0);
          }
          return add.length ? [...add, ...prev] : prev;
        });
      } catch {}
    })();
    return () => { cancelled = true; };
    // accountId in deps so switching accounts re-checks for that account's in-flight work
  }, [cfg.accountId, cfg.skill, startPoll]);

  // Clean up timers if the provider ever unmounts
  useEffect(() => {
    const map = pollers.current;
    return () => { map.forEach(clearInterval); map.clear(); };
  }, []);

  return { jobs, start, retry, dismiss };
}
