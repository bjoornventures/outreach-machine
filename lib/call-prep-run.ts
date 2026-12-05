// One call-prep run: question bank → call plan → discovery sheet, saved on the account and in the vault.
//
// Shared by the Prep tab's button (app/api/accounts/[id]/call-prep, streamed) and the worker's
// "Prep the call for" order (lib/worker/person-jobs.ts), which runs the moment a Dream 100 person
// books on Cal.com (11 Nov 2026, Adam: "I just pressed the button … and the plan for the discovery
// call was created" — Tage Vik booked off his page and there was no button to press).

import { db } from "@/lib/db";
import { getAccount } from "@/lib/accounts";
import {
  generateCallPrep, writeCallPrepDoc, generateInterviewCatalog, writeCatalogDoc,
} from "@/lib/call-prep";
import { generateDiscoveryDoc, writeDiscoveryDoc } from "@/lib/discovery-doc";
import { writeIndexNote } from "@/lib/prospect-vault";
import type { CallPrep, InterviewCatalog, RunStep } from "@/lib/tracking-types";

export type CallPrepWhat = "plan" | "catalog" | "sheet" | "both";

export interface CallPrepHooks {
  phase?: (text: string) => void;
  pct?: (n: number) => void;
  steps?: (steps: RunStep[]) => void;
}

export async function runCallPrep(accountId: string, what: CallPrepWhat = "both", hooks: CallPrepHooks = {}): Promise<string[]> {
  const account = await getAccount(accountId);
  if (!account) throw new Error("account not found");
  const phase = hooks.phase ?? (() => {});
  const pct = hooks.pct ?? (() => {});

  const wantCatalog = what === "catalog" || what === "both";
  const wantPlan = what === "plan" || what === "both";
  const wantSheet = what === "plan" || what === "both" || what === "sheet";

  // The checklist the Prep tab renders. Steps are declared up front (all of them, pending) so
  // the card shows what the run WILL do from the first second, not one line at a time.
  const steps: RunStep[] = [];
  if (wantCatalog) steps.push({ key: "catalog", label: "Question bank", state: "pending" });
  if (wantPlan) steps.push({ key: "plan", label: "Call plan", state: "pending" });
  if (wantSheet) steps.push({ key: "sheet", label: "Discovery sheet", state: "pending" });
  const set = (key: string, state: RunStep["state"]) => {
    const s = steps.find((x) => x.key === key);
    if (s) s.state = state;
    hooks.steps?.([...steps]);
  };
  hooks.steps?.([...steps]);

  const patch: Record<string, unknown> = {};

  // ORDER MATTERS. The catalog is the SOURCE of the interview questions and the plan is its
  // consumer: the bank is written wide, the best two or three are picked out of it, and those
  // exact questions go into the plan's interview phase. Generating the plan on its own is what
  // made every prospect get the same three question shapes — they were invented in the plan
  // instead of chosen from anything.
  let catalog: InterviewCatalog | null = (account.interview_catalog as InterviewCatalog | null) ?? null;

  if (wantCatalog) {
    phase("Reading their site and profile, writing the question bank…");
    pct(5);
    set("catalog", "running");
    catalog = await generateInterviewCatalog(account);
    let vault_path: string | null = null;
    try { vault_path = writeCatalogDoc(account, catalog); }
    catch (e) { console.error(`[call-prep] catalog vault write for ${account.name} failed:`, e); }
    catalog = { ...catalog, vault_path };
    patch.interview_catalog = catalog;
    set("catalog", "done");
    pct(35);
  }

  if (wantPlan) {
    // Asked for just the plan and there's no bank yet? Write one first — the plan can't pick
    // from questions that don't exist, and silently inventing them is the bug this replaced.
    if (!catalog?.picks?.length) {
      phase("No question bank yet — writing one first…");
      catalog = await generateInterviewCatalog(account);
      try { catalog = { ...catalog, vault_path: writeCatalogDoc(account, catalog) }; }
      catch (e) { console.error(`[call-prep] catalog vault write failed:`, e); }
      patch.interview_catalog = catalog;
    }
    phase("Adapting your five-phase call plan to them…");
    pct(40);
    set("plan", "running");
    const prep = await generateCallPrep(account, catalog);
    // The vault write is best-effort: a failed disk write must not throw away a prep that cost
    // a full claude -p run. The dashboard copy is still complete.
    let vault_path: string | null = null;
    try { vault_path = writeCallPrepDoc(account, prep); }
    catch (e) { console.error(`[call-prep] vault write for ${account.name} failed:`, e); }
    patch.call_prep = { ...prep, vault_path };
    set("plan", "done");
    pct(70);
  }

  // The sheet is what the whole run is FOR: Adam reads this on the call, not the long plan. It
  // is generated last so it can use the picked questions, and its failure is not allowed to
  // throw away a plan that has already been written.
  if (wantSheet) {
    const base = (patch.call_prep as CallPrep | undefined) ?? (account.call_prep as CallPrep | null);
    phase("Filling your discovery-sheet template…");
    pct(75);
    set("sheet", "running");
    try {
      const { markdown } = await generateDiscoveryDoc(account, catalog);
      let discovery_doc_path: string | null = null;
      try { discovery_doc_path = writeDiscoveryDoc(account, markdown); }
      catch (e) { console.error(`[call-prep] discovery sheet vault write for ${account.name} failed:`, e); }
      if (base) patch.call_prep = { ...base, discovery_doc: markdown, discovery_doc_path };
      set("sheet", "done");
    } catch (e) {
      console.error(`[call-prep] discovery sheet for ${account.name} failed:`, e);
      set("sheet", "error");
      // Asked for ONLY the sheet and it failed? That is the whole request — fail the run.
      // Otherwise a written plan is still worth saving, so fall through to the update.
      if (what === "sheet") throw e;
    }
  }

  phase("Saving…");
  pct(95);
  const { error } = await db.from("accounts").update(patch).eq("id", accountId);
  if (error) throw new Error(error.message);

  // His notes for the call live in Notion (Business page, under their name). The page is made here, once, as soon as
  // the sheet is saved. If Notion cannot be reached now, the hourly run makes it (lib/notion-calls.ts).
  if (wantSheet) {
    try {
      const { syncCallsToNotion } = await import("@/lib/notion-calls");
      const n = await syncCallsToNotion({ accountId });
      if (n.errors.length) console.error(`[call-prep] Notion page for ${account.name}:`, n.errors.join(" · "));
    } catch (e) { console.error(`[call-prep] Notion page for ${account.name} failed, the hourly run tries again:`, e); }
  }

  try { writeIndexNote(account); } catch { /* index is cosmetic */ }
  pct(100);
  return Object.keys(patch);
}
