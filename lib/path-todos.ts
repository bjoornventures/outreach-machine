// The to-dos the path creates by itself, so Today tells Adam what to do next the way Alessandro's
// system does ("you closed a new client, probably good to send out the contract").
//
// Every helper is idempotent: the same text for the same account is never inserted twice while one
// is still open, so a re-run of the questionnaire or a second convert click adds nothing.

import { db } from "@/lib/db";

export interface PathTodo { text: string; dueInDays?: number; dueOn?: string; priority?: "urgent" | "normal" | "later" }

async function hasOpen(accountId: string, text: string): Promise<boolean> {
  const { data } = await db.from("todos").select("id").eq("account_id", accountId).eq("text", text).neq("state", "done").limit(1);
  return Boolean(data && data.length);
}

export async function ensureTodo(accountId: string, todo: PathTodo): Promise<boolean> {
  if (await hasOpen(accountId, todo.text)) return false;
  const due = todo.dueOn ?? (todo.dueInDays != null ? new Date(Date.now() + todo.dueInDays * 864e5).toISOString().slice(0, 10) : null);
  const { error } = await db.from("todos").insert({
    account_id: accountId,
    text: todo.text,
    due_on: due,
    owner: "me",
    state: "open",
    priority: todo.priority ?? "normal",
    source: "manual",
  });
  if (error) { console.error("ensureTodo:", error.message); return false; }
  return true;
}

export async function closeTodo(accountId: string, text: string): Promise<void> {
  await db.from("todos").update({ state: "done", done: true, completed_at: new Date().toISOString() })
    .eq("account_id", accountId).eq("text", text).neq("state", "done");
}

/** The questionnaire came in: the next move is generating the assets (on the Mac). */
export async function todosOnQuestionnaireIn(accountId: string, name: string): Promise<void> {
  await closeTodo(accountId, nudgeText(name));
  await ensureTodo(accountId, { text: `Generate brand assets for ${name}`, dueInDays: 1, priority: "urgent" });
}

/** Assets are in the vault: book the second call and walk the concept. */
export async function todosOnAssetsReady(accountId: string, name: string): Promise<void> {
  await closeTodo(accountId, `Generate brand assets for ${name}`);
  await ensureTodo(accountId, { text: `Book Call 2 with ${name}: walk through the concept and say the price`, dueInDays: 3 });
}

/**
 * They said yes. One to-do, pointing at where it is all done: the agreement, the invoices and the onboarding call are
 * made and sent from the Onboarding tab (lib/client-onboarding.ts), and the client books the call in their portal.
 * Until 24 Nov 2026 this left three to-dos from before that flow existed ("Send the agreement", "Send the first
 * invoice", "Book the kick-off call"), which told Adam to do by hand what the portal does.
 */
export async function todosOnConvert(accountId: string, name: string): Promise<void> {
  await closeTodo(accountId, `Book Call 2 with ${name}: walk through the concept and say the price`);
  await ensureTodo(accountId, { text: `Onboard ${name}: open their Onboarding tab, fill in the terms and their company, approve the six parts, open the portal and send them the message`, dueInDays: 0, priority: "urgent" });
}

export function nudgeText(name: string): string {
  return `Nudge ${name}: the questionnaire is still not in`;
}

/**
 * The questionnaire filter (Alessandro: whoever does not fill it in is not an action taker). After
 * three days without a submission, one nudge to-do per person; it closes itself when the answers land.
 */
export async function sweepQuestionnaireNudges(): Promise<{ nudged: string[] }> {
  const cutoff = new Date(Date.now() - 3 * 864e5).toISOString();
  const { data } = await db.from("accounts")
    .select("id, name, kind, status")
    .not("onboarding_token", "is", null)
    .is("onboarding_submitted_at", null)
    .lte("onboarding_link_created_at", cutoff);
  const nudged: string[] = [];
  for (const a of (data ?? []) as { id: string; name: string; kind: string; status: string }[]) {
    if (["lost", "not_a_fit", "churned"].includes(a.status)) continue;
    if (await ensureTodo(a.id, { text: nudgeText(a.name), dueInDays: 0 })) nudged.push(a.name);
  }
  return { nudged };
}
