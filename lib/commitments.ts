// The commitment filter, in one place.
//
// Alessandro's definition, 2026-09-06 [02:12:25]: "you need a filter to figure out what's a to-do
// — whenever somebody commits to an action in a written or verbal way." That test has to mean the
// same thing whatever channel the text arrived on, or the to-do list stops being one list.
//
// It was written inline in POST /api/todos/ingest and is now shared, because inbound EMAIL needs
// the identical filter (lib/inbound-todos.ts). A second copy would have drifted within a week and
// then a commitment made on WhatsApp and the same words sent by mail would produce different rows.

import { runClaude, extractJson, JSON_CONTRACT } from "./claude";
import type { TodoOwner, TodoPriority } from "./tracking-types";

const TODO_OWNERS: TodoOwner[] = ["me", "client", "team"];
const TODO_PRIORITIES: TodoPriority[] = ["urgent", "normal", "later"];

export interface Commitment {
  text: string;
  owner: TodoOwner;
  due_on: string | null;
  priority: TodoPriority;
  question: string | null;
  quote: string | null;
}

/** A row ready for `todos`, minus the account — the caller owns that. */
export interface CommitmentRow {
  text: string;
  due_on: string | null;
  source: "manual";
  owner: TodoOwner;
  state: "open" | "waiting";
  priority: TodoPriority;
  question: string | null;
  source_quote: string;
}

export async function extractCommitments(opts: {
  text: string;
  accountName?: string | null;
  /** Where this came from, in words — it ends up on the row as provenance. */
  origin: string;
}): Promise<CommitmentRow[]> {
  const { text, accountName, origin } = opts;

  const prompt = `Extract the COMMITMENTS from the text below. It came from: ${origin}.
${accountName ? `The counterparty is ${accountName}. "Adam" is the service provider.` : `There is no single counterparty — this may mention several people.`}

The test for a commitment is: someone committed to an action, in a written or verbal way. "I'll send the numbers tomorrow", "we'll get back to you Friday", "let me check with our CFO" all count. Speculation ("we could maybe look at..."), opinions, and things already finished do NOT.

A REQUEST addressed to Adam is Adam's commitment, not the asker's. "Can you send me the references?" is owner "me" — the person asking is not the person who has to act.

Return a JSON object with one field:
- "todos": array of {"text": "...", "owner": "me" | "client" | "team", "due_on": "YYYY-MM-DD" or null, "priority": "urgent" | "normal" | "later", "question": "..." or null, "quote": "..."}
  - "owner": "me" if ADAM committed to it OR was asked to do it. "client" if the other side committed, or if it is something Adam is now waiting on them for. "team" if it belongs to someone working for Adam.
  - "question": only when the item is an unanswered question rather than a task. Otherwise null.
  - "priority": "urgent" only for a named deadline inside a week or something visibly blocked. Default "normal".
  - "quote": the verbatim sentence this comes from. Copy it exactly.
  Empty array if there are no commitments. Do not invent work to fill the list.

TEXT:
${text.slice(0, 120_000)}${JSON_CONTRACT}`;

  const out = await runClaude({ prompt, noMcp: true });
  const todos = extractJson<{ todos: Commitment[] }>(out).todos ?? [];

  return todos
    .filter((t) => t?.text)
    .map((t) => {
      const owner: TodoOwner = TODO_OWNERS.includes(t.owner as TodoOwner) ? (t.owner as TodoOwner) : "me";
      const question = t.question ? String(t.question).slice(0, 500) : null;
      return {
        text: String(t.text).slice(0, 500),
        due_on: t.due_on && /^\d{4}-\d{2}-\d{2}$/.test(t.due_on) ? t.due_on : null,
        source: "manual" as const,
        owner,
        // A question, or work that is theirs, is not on Adam's list today — it is a thing he is
        // waiting for. Same rule as the meeting extractor.
        state: (question || owner === "client" ? "waiting" : "open") as "open" | "waiting",
        priority: (TODO_PRIORITIES.includes(t.priority as TodoPriority) ? t.priority : "normal") as TodoPriority,
        question,
        // No Fathom link to point at, so the provenance IS the quote plus where it came from.
        source_quote: t.quote ? `${origin}: ${String(t.quote).slice(0, 900)}` : `from ${origin}`,
      };
    });
}
