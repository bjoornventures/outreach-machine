// One document per account that is always true, because nobody maintains it.
//
// Alessandro, 6 Sept: "this context is now fixed, it's documents. It doesn't live, it's not alive
// ... A PDF is not alive." A brand map written in July describes a client as they were in July. It
// does not know about the three calls since, the proposal that went out, or the fact that they
// went quiet for two weeks. Somebody has to reconcile all that, and in practice nobody ever does.
//
// So this is not a document Adam keeps up to date. It is a VIEW, rendered to markdown every hour
// from the rows that already changed on their own: the account, its meetings, its open
// commitments, its documents. Stale is not a state it can reach.
//
// ── DETERMINISTIC, NOT SUMMARISED BY A MODEL ─────────────────────────────────
//
// The tempting version asks an LLM to "write what's true about this client now". That version can
// hallucinate a number into the one document every other agent is about to treat as ground truth,
// and it would do it hourly, unattended, on an 8 GB laptop that has frozen from unattended fan-out
// before. Everything here is assembled from rows. Where prose is genuinely needed — what was said
// on a call — it quotes the summary that lib/meetings/process.ts already extracted and attributes
// it to the meeting, rather than paraphrasing it a second time.
//
// ── IT IS SYSTEM-OWNED, AND THAT IS WHAT MAKES IT SAFE ───────────────────────
//
// Because it is regenerated, it must never be somewhere Adam might type. owner='system' means the
// mirror writes it down into _context/ with the generated footer and overwrites it freely — and
// because 0043 split ownership per document, that is now a safe thing to say about ONE document
// rather than a claim over his whole vault.

import { db } from "@/lib/db";
import { fetchAllPages } from "@/lib/supabase";
import { KIND_LABELS, type DocumentKind } from "@/lib/documents";

type Account = Record<string, unknown> & { id: string; name: string | null; company: string | null };
type Meeting = {
  id: string; account_id: string | null; title: string | null; meeting_date: string | null;
  summary: string | null; happiness: number | null; status: string; fathom_url: string | null;
};
type Todo = {
  account_id: string; text: string; done: boolean; due_on: string | null;
  owner: string | null; state: string | null; completed_at: string | null;
};
type DocRow = {
  account_id: string; kind: DocumentKind; title: string; version: number;
  updated_at: string; owner: string; status: string;
};

const day = (s: string | null | undefined) => (s ? String(s).slice(0, 10) : "—");

/** Nulls, empty strings and the string "null" all mean "we don't know". Rendering any of them as
 *  a value would put a fact in this document that nobody ever asserted. */
function val(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s && s !== "null" && s !== "undefined" ? s : null;
}

function field(label: string, v: unknown): string | null {
  const s = val(v);
  return s ? `- **${label}:** ${s}` : null;
}

export function renderClientContext(
  a: Account,
  meetings: Meeting[],
  todos: Todo[],
  docs: DocRow[],
  now = new Date()
): string {
  const name = val(a.company) ?? val(a.name) ?? "Unknown";
  const out: string[] = [];

  out.push(`# ${name} — Client Context`, "");

  // ── who ───────────────────────────────────────────────────────────────────
  out.push("## Who");
  const who = [
    field("Company", a.company),
    field("Contact", a.name),
    field("Email", a.email),
    field("Phone", a.phone ?? a.whatsapp),
    field("Status", a.status),
    field("Language", a.language),
    field("Website", a.website),
    field("LinkedIn", a.linkedin_url),
    field("Instagram", a.instagram_handle ? `@${String(a.instagram_handle).replace(/^@/, "")}` : null),
    field("Source", a.source),
    field("Potential", a.potential_tier ? `${a.potential_tier} (${a.potential_score ?? "?"})` : null),
    field("Retainer", a.retainer_amount ? `${a.retainer_amount} ${a.retainer_currency ?? ""} / ${a.retainer_interval ?? "month"}`.trim() : null),
  ].filter(Boolean) as string[];
  out.push(...(who.length ? who : ["- (nothing on file)"]), "");

  // ── where things stand ────────────────────────────────────────────────────
  const done = todos.filter((t) => t.done);
  const open = todos.filter((t) => !t.done);
  const last = meetings[0];
  out.push("## Where it stands");
  const stand = [
    field("Calls so far", meetings.length || null),
    field("Last call", last ? `${day(last.meeting_date)} — ${val(last.title) ?? "untitled"}` : null),
    field("Next call", a.next_call_at ? `${day(a.next_call_at as string)}${a.next_call_kind ? ` (${a.next_call_kind})` : ""}${a.next_call_confirmed ? "" : " — UNCONFIRMED"}` : null),
    field("Open commitments", open.length || null),
    field("Completed", done.length || null),
    field("Last inbound", a.last_inbound_at ? day(a.last_inbound_at as string) : null),
    field("Last outbound", a.last_outbound_at ? day(a.last_outbound_at as string) : null),
    field("Health", a.health),
    field("Next milestone", a.next_milestone),
  ].filter(Boolean) as string[];
  out.push(...(stand.length ? stand : ["- (no activity recorded)"]), "");

  // ── the calls ─────────────────────────────────────────────────────────────
  if (meetings.length) {
    out.push("## Calls");
    for (const m of meetings) {
      const bits = [day(m.meeting_date), val(m.title) ?? "untitled"];
      if (m.happiness != null) bits.push(`happiness ${m.happiness}/10`);
      out.push(`### ${bits.join(" — ")}`);
      const s = val(m.summary);
      // The summary as extracted, indented as a quote so it is visibly THEIR words via the
      // extractor, not this file's assertion.
      if (s) out.push(...s.split("\n").map((l) => (l.trim() ? `> ${l}` : ">")));
      else out.push("> _no summary extracted_");
      if (val(m.fathom_url)) out.push("", `[Recording](${m.fathom_url})`);
      out.push("");
    }
  }

  // ── open commitments ──────────────────────────────────────────────────────
  out.push("## Open commitments");
  if (open.length) {
    for (const t of open) {
      const tags = [t.owner, t.due_on ? `due ${day(t.due_on)}` : null, t.state && t.state !== "open" ? t.state : null]
        .filter(Boolean).join(", ");
      out.push(`- [ ] ${t.text}${tags ? `  _(${tags})_` : ""}`);
    }
  } else out.push("- none open");
  out.push("");

  // ── the paper trail ───────────────────────────────────────────────────────
  out.push("## Documents on file");
  if (docs.length) {
    for (const d of docs) {
      const mark = d.owner === "vault" ? "✍️" : "⚙️";
      out.push(`- ${mark} **${KIND_LABELS[d.kind] ?? d.kind}** — ${d.title} _(v${d.version}, ${day(d.updated_at)})_`);
    }
    out.push("", "_✍️ = written by Adam in Obsidian (editable there) · ⚙️ = generated (edits are overwritten)_");
  } else out.push("- none");
  out.push("");

  if (val(a.notes)) out.push("## Notes on the account", String(a.notes).trim(), "");

  out.push(
    "---",
    `_Assembled from the database at ${now.toISOString()}. Every line above came from a row —` +
    " nothing here was written by hand or by a model, which is why it is safe to trust and" +
    " pointless to edit._"
  );

  return out.join("\n");
}

export type ClientContextResult = { written: number; unchanged: number; accounts: number; notes: string[] };

export async function rebuildClientContext(): Promise<ClientContextResult> {
  const res: ClientContextResult = { written: 0, unchanged: 0, accounts: 0, notes: [] };

  const accounts = await fetchAllPages<Account>((from, to) =>
    db.from("accounts").select("*").range(from, to));
  const meetings = await fetchAllPages<Meeting>((from, to) =>
    db.from("meetings").select("id, account_id, title, meeting_date, summary, happiness, status, fathom_url")
      .order("meeting_date", { ascending: false }).range(from, to));
  const todos = await fetchAllPages<Todo>((from, to) =>
    db.from("todos").select("account_id, text, done, due_on, owner, state, completed_at").range(from, to));
  const docs = await fetchAllPages<DocRow>((from, to) =>
    db.from("documents").select("account_id, kind, title, version, updated_at, owner, status")
      .eq("status", "current").range(from, to));

  const { createDocument, updateDocument } = await import("@/lib/documents");
  const { data: existing } = await db
    .from("documents").select("id, account_id, body").eq("kind", "client_context").eq("status", "current");
  const byAccount = new Map<string, { id: string; body: string }>();
  for (const r of (existing ?? []) as { id: string; account_id: string; body: string }[]) {
    byAccount.set(r.account_id, { id: r.id, body: r.body });
  }

  for (const a of accounts) {
    res.accounts++;
    const body = renderClientContext(
      a,
      meetings.filter((m) => m.account_id === a.id),
      todos.filter((t) => t.account_id === a.id),
      // The context document does not list itself.
      docs.filter((d) => d.account_id === a.id && d.kind !== "client_context"),
    );

    const prev = byAccount.get(a.id);
    if (prev) {
      // The trailing timestamp changes on every run by construction, so comparing whole bodies
      // would rewrite all 15 documents every hour and bury the real changes in document_versions.
      // Compare everything ABOVE the footer instead.
      const strip = (s: string) => s.split("\n---\n_Assembled from the database")[0];
      if (strip(prev.body) === strip(body)) { res.unchanged++; continue; }
      await updateDocument(prev.id, { body });
      res.written++;
      continue;
    }

    try {
      await createDocument({
        account_id: a.id,
        kind: "client_context",
        title: "Client Context",
        body,
        owner: "system",
        source: "sync",
      });
      res.written++;
    } catch (e) {
      res.notes.push(`${val(a.company) ?? val(a.name) ?? a.id}: ${String((e as Error).message ?? e).slice(0, 120)}`);
    }
  }

  return res;
}
