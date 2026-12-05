// The execute loop — "can I do it myself · do I need to ask · can I not do it myself".
//
// WHAT THIS IS FOR
//
// A to-do list is a list of things nobody has done. Alessandro's loop is the opposite instinct:
// every morning, walk the open list and DECIDE what happens to each row. Three outcomes, and the
// value is in the second one — a to-do that needs a decision from Adam is not "not done yet", it
// is waiting on a specific question that has never been asked out loud. Writing that question down
// is most of the work.
//
//   can_do          → a desk job that produces text. A work order is opened and an agent writes it.
//   needs_question  → doable, but a fact or a decision only Adam has is missing. A BLOCKED work
//                     order is opened carrying the question in plain language.
//   cannot_do       → needs Adam's body, his accounts or his presence. Left alone; it stays in
//                     "you today" on /today, which is exactly where it belongs.
//
// ⚠ NOTHING OUTBOUND SENDS ITSELF. Not one path in this file touches email, LinkedIn, or any DM
// surface. The loop DRAFTS and Adam approves — that gate is the difference between an assistant
// and an incident. The spawned agent is given `noMcp` (no MCP servers, so no LinkedIn surface) and
// no --allowedTools, so nothing it might reach for is pre-approved, and it is told in the prompt
// that it produces text only. There is no send path in this process for it to call either: the
// mailer needs SMTP credentials this loop never hands it.
//
// ⚠ IT TAKES THE CRON LOCK BEFORE SPAWNING. Long `claude -p` runs do not heartbeat between steps,
// and a double-run guard that could not tell "slow" from "dead" is what started duplicate senders
// on 2026-09-02. Two concurrent execute loops would classify the same to-dos and open two work
// orders each. A second run is REFUSED, never queued — see runExecuteGuarded.

import { supabaseAdmin as db } from "./supabase";
import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import { startRun, updateRun, finishRun, activeRunId, claimedRun, sweepOrphanedRuns } from "./runs";
import type { Todo, WorkOrderStep } from "./tracking-types";

/** The agent_runs kind this loop locks on. One at a time, process-wide and across ticks. */
export const EXECUTE_RUN_KIND = "execute";

export type Bucket = "can_do" | "needs_question" | "cannot_do";

export interface Classification {
  todoId: string;
  text: string;
  accountId: string | null;
  accountName: string | null;
  bucket: Bucket;
  /** One sentence: why this bucket. Shown to Adam, so it is written for him, not for a log. */
  reason: string;
  /** The work order title, when the bucket opens one. */
  title: string;
  /** 2-4 steps for a can_do. The step counter on /today counts these. */
  steps: string[];
  /** The actual question, for needs_question. Mandatory — see the guard in classify(). */
  question: string | null;
  /** Work order opened for this classification, when not a dry run. */
  workOrderId?: string;
  /** Where a can_do ended up. */
  outcome?: "done" | "failed";
  /**
   * The text a can_do work order produced.
   *
   * work_orders has no output column, so a finished draft would otherwise exist only in the log of
   * a process that has exited — a work order that says "done" with nothing to read is worse than
   * one that never ran. It is carried back here and persisted onto the run row (agent_runs.output)
   * by runExecuteGuarded, which is the only durable place available without a migration.
   */
  draft?: string;
  error?: string;
}

export interface ExecuteResult {
  dry: boolean;
  runId?: string;
  considered: number;
  counts: Record<Bucket, number>;
  classifications: Classification[];
  /** Work orders opened. Zero on a dry run, by definition. */
  opened: number;
}

/** How many to-dos one run will look at. A morning's list, not a backlog migration. */
const MAX_TODOS = 12;

/** Per-step model budget. A drafting step that takes longer than this is wedged, not thinking. */
const STEP_TIMEOUT_MS = 180_000;

/** Steps are capped so a work order stays readable as "2/4" rather than "7/19". */
const MAX_STEPS = 4;

interface OpenTodo {
  id: string;
  text: string;
  account_id: string | null;
  due_on: string | null;
  priority: Todo["priority"];
  accountName: string | null;
}

/** The open, mine, not-done list — the only rows this loop is allowed to act on. */
async function loadOpenTodos(limit: number): Promise<OpenTodo[]> {
  const [{ data: rows }, { data: accts }] = await Promise.all([
    db
      .from("todos")
      .select("id, text, account_id, due_on, priority, created_at")
      .eq("owner", "me")
      .eq("state", "open")
      // Parked work is invisible here too (0044). state='open' already excludes a parked row —
      // parking sets 'waiting' — but a belt-and-braces filter is cheap and this is the exact place
      // where getting it wrong is expensive: /execute spending a `claude -p` run drafting a reply
      // to someone who has said, in writing, that she is waiting.
      .is("snoozed_until", null)
      .order("due_on", { ascending: true, nullsFirst: false })
      .limit(limit),
    db.from("accounts").select("id, name"),
  ]);
  const nameById = new Map(((accts ?? []) as { id: string; name: string }[]).map((a) => [a.id, a.name]));
  return ((rows ?? []) as (OpenTodo & { created_at: string })[]).map((r) => ({
    id: r.id,
    text: r.text,
    account_id: r.account_id,
    due_on: r.due_on,
    priority: r.priority ?? "normal",
    accountName: r.account_id ? nameById.get(r.account_id) ?? null : null,
  }));
}

/**
 * One model call for the WHOLE list, not one per to-do.
 *
 * Per-row calls would be a dozen `claude -p` spawns at ~200MB each behind a concurrency gate of
 * two — minutes of wall clock for a decision that needs no isolation. Judging them together is
 * also better judgement: the model can see that two rows are the same job.
 */
async function classify(todos: OpenTodo[]): Promise<Classification[]> {
  const list = todos.map((t, i) => ({
    n: i + 1,
    id: t.id,
    client: t.accountName ?? "no client",
    due: t.due_on ?? "no date",
    text: t.text,
  }));

  const prompt = `You are triaging a founder's open to-do list. He runs a one-person content and
outreach agency; his clients are Swedish and Nordic. For EVERY item below, decide which of three
buckets it belongs in.

BUCKETS

"can_do" — an assistant with no access to his accounts could finish this at a desk and hand back
TEXT: a drafted message, a document, an outline, a plan, a checklist, structured research from
what is already written in the item. Everything needed to do it is in the item's own wording.

"needs_question" — the work is desk work, but one fact or decision that only he has is missing: a
price, which of two options, a file he has not shared, a date he has not picked, what was agreed on
a call. Put the missing thing in "question", addressed TO HIM, as a plain sentence ending in "?".

"cannot_do" — it needs his body, his accounts, his face or his presence: attending or running a
call, phoning someone, recording video, filming, signing, paying, physically sending a message from
his own LinkedIn or inbox, meeting anyone.

HARD RULES
- SENDING is never "can_do". Drafting the thing that will be sent IS "can_do". If an item is
  "follow up with X", the draft is can_do; pressing send is his.
- If you are unsure between can_do and needs_question, choose needs_question and write the question.
  A wrong question costs him ten seconds. A wrong assumption costs him a client.
- "question" MUST be non-null for needs_question, and null otherwise.
- "steps" is 2 to ${MAX_STEPS} short imperative steps for can_do (e.g. "Draft the message"), and []
  for the other two buckets.
- "title" is a short work-order name, max 8 words, in the language of the item.
- "reason" is ONE sentence to him explaining the call.

ITEMS
${JSON.stringify(list, null, 1)}

Return a JSON array with one object per item, in the same order:
[{"id":"<the id verbatim>","bucket":"can_do|needs_question|cannot_do","title":"...","reason":"...","steps":["..."],"question":null}]${JSON_CONTRACT}`;

  // noMcp: this call reasons over text it was handed. Starting the LinkedIn MCP's headless
  // Chromium for it would cost more than the call itself.
  const raw = await runClaude({ prompt, noMcp: true, timeoutMs: STEP_TIMEOUT_MS });
  const parsed = extractJson<Array<{
    id?: string; bucket?: string; title?: string; reason?: string; steps?: string[]; question?: string | null;
  }>>(raw);

  const byId = new Map(todos.map((t) => [t.id, t]));
  const out: Classification[] = [];
  for (const p of Array.isArray(parsed) ? parsed : []) {
    const todo = p.id ? byId.get(p.id) : undefined;
    if (!todo) continue;   // a hallucinated id must never open a work order against nothing
    let bucket: Bucket =
      p.bucket === "can_do" || p.bucket === "needs_question" || p.bucket === "cannot_do"
        ? p.bucket : "cannot_do";
    const question = typeof p.question === "string" && p.question.trim() ? p.question.trim() : null;

    // A needs_question with no question is the failure this whole design exists to prevent: a
    // blocked row nobody can act on. Demote it rather than write one.
    if (bucket === "needs_question" && !question) bucket = "cannot_do";

    out.push({
      todoId: todo.id,
      text: todo.text,
      accountId: todo.account_id,
      accountName: todo.accountName,
      bucket,
      reason: (p.reason ?? "").trim() || "No reason given.",
      title: (p.title ?? "").trim().slice(0, 120) || todo.text.slice(0, 80),
      steps: (Array.isArray(p.steps) ? p.steps : []).map((s) => String(s)).slice(0, MAX_STEPS),
      question,
    });
  }
  return out;
}

/**
 * Has this to-do already got a work order carrying it?
 *
 * This used to match on account + title, because work_orders (0027) had no foreign key back to the
 * to-do. Title text is model output and drifts by a word between runs, so it missed — and four of
 * the five work orders on the board on 2026-09-07 were the same Erik follow-up, restated by
 * successive runs. Migration 0031 adds `work_orders.todo_id` and a unique index over the LIVE
 * statuses, so the question is now exact and the database enforces the answer even if this check
 * is ever skipped.
 *
 * Finished orders (done / failed) deliberately do not count as cover: a to-do whose first attempt
 * failed should be attemptable again, and the failed row stays as the record that it was tried.
 */
async function alreadyCovered(c: Classification): Promise<boolean> {
  const { data } = await db
    .from("work_orders").select("id")
    .eq("todo_id", c.todoId)
    .in("status", ["running", "blocked"])
    .limit(1);
  return !!data?.length;
}

async function openWorkOrder(c: Classification, agentRunId: string | undefined, blocked: boolean) {
  const steps: WorkOrderStep[] = (blocked ? [] : c.steps).map((label) => ({ label, done: false }));
  const { data, error } = await db
    .from("work_orders")
    .insert({
      account_id: c.accountId,
      todo_id: c.todoId,
      title: c.title,
      steps,
      step_done: 0,
      status: blocked ? "blocked" : "running",
      // MANDATORY on a blocked row. The question is the blocker, verbatim — anything vaguer and
      // the row is indistinguishable from a crashed one on /today.
      blocked_reason: blocked ? c.question : null,
      needs: blocked ? "Adam" : null,
      agent_run_id: agentRunId ?? null,
    })
    .select("id")
    .single();
  if (error) throw new Error(`could not open a work order: ${error.message}`);
  return (data as { id: string }).id;
}

/** Persist step progress. Called after EVERY step so a long order is never a silent bar. */
async function advance(id: string, steps: WorkOrderStep[], stepDone: number) {
  await db.from("work_orders")
    .update({ steps, step_done: stepDone, updated_at: new Date().toISOString() })
    .eq("id", id);
}

/**
 * Do one can_do work order, step by step.
 *
 * Each step is its own `claude -p` call carrying what the previous steps produced. One call that
 * "does all four steps" would advance the counter from 0 to 4 in a single jump, which makes the
 * progress display a lie — and the whole reason /today shows 1/4 is so a stalled order is visible.
 */
async function runWorkOrder(c: Classification, workOrderId: string): Promise<{ ok: boolean; output: string; error?: string }> {
  const steps: WorkOrderStep[] = c.steps.map((label) => ({ label, done: false }));
  let context = "";

  for (let i = 0; i < steps.length; i++) {
    const prompt = `You are doing desk work for a one-person Nordic content agency. You produce
TEXT ONLY — you never send anything, never open any account, and never claim to have contacted
anyone. Whatever you write is a DRAFT for Adam to review and send himself.

THE TASK: ${c.text}
${c.accountName ? `CLIENT: ${c.accountName}` : "No client — this is internal."}
PLAN: ${steps.map((s, n) => `${n + 1}. ${s.label}`).join(" ")}

${context ? `WHAT YOU HAVE PRODUCED SO FAR:\n${context}\n` : ""}
Do step ${i + 1} only: ${steps[i].label}

Write in the language the task is written in. If the step turns out to need a fact you do not have,
say so plainly in the output rather than inventing it — an invented client fact is worse than an
unfinished step.${JSON_CONTRACT}

Return: {"output":"<the text this step produced>","blocked":<true if you could not proceed>,"question":"<what you would need to ask Adam, or null>"}`;

    let parsed: { output?: string; blocked?: boolean; question?: string | null };
    try {
      const raw = await runClaude({ prompt, noMcp: true, timeoutMs: STEP_TIMEOUT_MS });
      parsed = extractJson(raw);
    } catch (e) {
      return { ok: false, output: context, error: e instanceof Error ? e.message : String(e) };
    }

    // A step that discovers a missing fact converts the whole order to blocked — with the question
    // written down. This is the same rule as the classifier's: never guess a client fact.
    if (parsed.blocked && parsed.question) {
      await db.from("work_orders").update({
        status: "blocked",
        blocked_reason: parsed.question,
        needs: "Adam",
        steps, step_done: i,
        updated_at: new Date().toISOString(),
      }).eq("id", workOrderId);
      return { ok: true, output: context, error: undefined };
    }

    context += `\n\n## ${steps[i].label}\n${parsed.output ?? ""}`;
    steps[i].done = true;
    await advance(workOrderId, steps, i + 1);
  }

  return { ok: true, output: context.trim() };
}

export interface ExecuteOptions {
  /** Classify and report; open nothing, spawn nothing. The only safe way to test this. */
  dry?: boolean;
  /** How many open to-dos to consider. */
  limit?: number;
  onProgress?: (done: number, total: number, label: string) => void;
}

/**
 * The loop itself. Callers should use runExecuteGuarded — this one does NOT take the lock.
 */
export async function runExecute(opts: ExecuteOptions = {}, runId?: string): Promise<ExecuteResult> {
  const dry = !!opts.dry;
  const todos = await loadOpenTodos(Math.min(opts.limit ?? MAX_TODOS, MAX_TODOS));

  const counts: Record<Bucket, number> = { can_do: 0, needs_question: 0, cannot_do: 0 };
  if (!todos.length) {
    return { dry, runId, considered: 0, counts, classifications: [], opened: 0 };
  }

  opts.onProgress?.(0, todos.length + 1, `Classifying ${todos.length} to-dos…`);
  const classifications = await classify(todos);
  for (const c of classifications) counts[c.bucket]++;

  // Remember the verdict. It is what lets the morning briefing say "and these three are yours
  // alone" — the third of Alessandro's questions, which used to be computed and then discarded
  // the moment the run ended. Written even on a dry run's behalf? No: a dry run writes nothing,
  // by definition, and this is a write.
  if (!dry) {
    const at = new Date().toISOString();
    for (const c of classifications) {
      await db.from("todos").update({ bucket: c.bucket, bucket_at: at }).eq("id", c.todoId);
    }
  }

  if (dry) {
    // Heartbeat even on a dry run: the guard reads the run row, not this function.
    void updateRun(runId, { done: todos.length + 1, total: todos.length + 1, label: "Dry run" });
    return { dry, runId, considered: todos.length, counts, classifications, opened: 0 };
  }

  let opened = 0;
  let i = 0;
  for (const c of classifications) {
    i++;
    // cannot_do touches nothing. The to-do stays open and stays Adam's — that IS the outcome.
    if (c.bucket === "cannot_do") continue;

    opts.onProgress?.(i, classifications.length + 1, c.title);
    // Heartbeat per work order. A step can take three minutes and the guard buries a run after
    // six of silence; without this a four-step order would look dead halfway through.
    void updateRun(runId, { done: i, total: classifications.length + 1, label: c.title });

    try {
      if (await alreadyCovered(c)) { c.reason = `${c.reason} (skipped — a live work order already covers this)`; continue; }

      if (c.bucket === "needs_question") {
        c.workOrderId = await openWorkOrder(c, runId, true);
        opened++;
        continue;
      }

      c.workOrderId = await openWorkOrder(c, runId, false);
      opened++;
      const res = await runWorkOrder(c, c.workOrderId);
      // A blocked-mid-run order has already set its own status; only close the ones that finished.
      const { data: row } = await db.from("work_orders").select("status").eq("id", c.workOrderId).single();
      if ((row as { status?: string } | null)?.status === "blocked") {
        c.outcome = "done";
        if (res.output) c.draft = res.output;
        continue;
      }

      await db.from("work_orders").update({
        status: res.ok ? "done" : "failed",
        // A failed order MUST say why, for the same reason a blocked one must.
        blocked_reason: res.ok ? null : (res.error ?? "the agent failed with no message"),
        needs: res.ok ? null : "Adam",
        updated_at: new Date().toISOString(),
      }).eq("id", c.workOrderId);
      c.outcome = res.ok ? "done" : "failed";
      c.error = res.error;
      if (res.output) c.draft = res.output;
    } catch (e) {
      c.outcome = "failed";
      c.error = e instanceof Error ? e.message : String(e);
    }
  }

  return { dry, runId, considered: todos.length, counts, classifications, opened };
}

export interface GuardedResult {
  refused: boolean;
  /** The run already in flight, when refused. */
  runId?: string;
  result?: ExecuteResult;
}

/**
 * Take the cron lock, then run.
 *
 * The lock is the same `agent_runs` row + heartbeat mechanism the outreach autopilot uses
 * (lib/runs.ts): activeRunId() finds a run of this kind that is still beating, and a second caller
 * is REFUSED rather than queued. Queuing would be worse than refusing — the queued run would wake
 * up minutes later, re-read a to-do list the first run has already acted on, and open a duplicate
 * work order for every row.
 *
 * A dry run skips the lock: it reads, classifies and writes nothing, so two of them cannot
 * conflict, and refusing a read-only inspection because a real run is in flight would make the
 * one safe way to look at this loop unavailable exactly when you most want it.
 */
export async function runExecuteGuarded(opts: ExecuteOptions = {}): Promise<GuardedResult> {
  if (opts.dry) return { refused: false, result: await runExecute(opts) };

  // Heal rows orphaned by a dev-server restart first, or the guard reads a dead run as live and
  // refuses forever.
  await sweepOrphanedRuns();
  const existing = await activeRunId(EXECUTE_RUN_KIND);
  if (existing) return { refused: true, runId: existing };

  const { id } = await startRun(EXECUTE_RUN_KIND, MAX_TODOS + 1, "Execute loop");

  // ⚠ THE CHECK ABOVE IS A READ; THIS IS THE CLAIM.
  //
  // Two callers can both pass activeRunId() before either has inserted a row — a dozen seconds
  // apart is plenty — and then both "hold" a lock neither took. That happened: two loops on
  // 2026-09-07 classifying the same to-dos. So the row we just wrote is now compared against
  // every other live row of this kind, and the later one stands down. Its row is closed rather
  // than left running, or it would hold the lock against everyone for six minutes.
  if (id && !(await claimedRun(EXECUTE_RUN_KIND, id))) {
    const winner = await activeRunId(EXECUTE_RUN_KIND);
    await finishRun(id, "error", { done: 0, total: 1, label: "Stood down" }, {
      error: "Another execute loop claimed the lock first — this one stood down without doing anything.",
    });
    return { refused: true, runId: winner ?? undefined };
  }

  // ⚠ THE HEARTBEAT IS WHAT KEEPS THE LOCK HONEST.
  //
  // activeRunId() treats six minutes of silence as death. The loop's own updateRun calls only fire
  // at work-order boundaries, and the FIRST boundary is on the far side of the classify call — so a
  // slow classification would look dead to the next caller and let a second loop start against the
  // same to-dos. This beats regardless of which part is running, exactly like the outreach
  // autopilot's beat (lib/outreach-jobs.ts). It needs no stall deadline of its own: every step
  // this loop takes is a runClaude call with a hard timeout, so runExecute always resolves.
  let beatDone = 0;
  const beat = setInterval(() => { void updateRun(id, { done: beatDone, total: MAX_TODOS + 1, label: "Working…" }); }, 60_000);

  try {
    const result = await runExecute({ ...opts, onProgress: (d, t, l) => { beatDone = d; opts.onProgress?.(d, t, l); } }, id);
    // The drafts go on the run row. finishRun truncates nothing, so cap here: three long drafts
    // would otherwise put tens of kilobytes of text on a row the UI reads on every poll.
    await finishRun(id, "done", { done: result.considered + 1, total: result.considered + 1, label: "Done" }, {
      output: JSON.stringify({
        counts: result.counts,
        opened: result.opened,
        drafts: result.classifications
          .filter((c) => c.draft)
          .map((c) => ({ workOrderId: c.workOrderId, title: c.title, draft: c.draft!.slice(0, 8000) })),
      }),
    });
    return { refused: false, runId: id, result };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await finishRun(id, "error", { done: 0, total: 1, label: "Failed" }, { error });
    throw e;
  } finally {
    clearInterval(beat);
  }
}
