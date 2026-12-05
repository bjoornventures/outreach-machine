// One page per call in Adam's Notion, laid out the way HE laid out Tage Vik's (18 Nov 2026).
//
// He reads his call notes in Notion at the side of the screen ("so I can just open Notion instead of
// having to go into the dashboard, copy, and put into Notion"). My first version was a database with
// Type and Date columns; he threw that out and built Tage's himself: "I want it like I have done for
// Tage, not like you did." His layout, on the 💼 Business page:
//
//   ## Tage Vik                 ← one heading per person, their full name
//   [Tage Vik Intro]            ← a plain sub-page per call: "<name> Intro", "<name> Koncept"
//   [Tage Vik Koncept]
//
// and each page starts with the notes' own heading ("## Tage intro call") followed by the notes.
//
// Rules:
//   1. ONE page per call, made ONCE. `accounts.notion_calls` records which page is which call.
//   2. After the page exists its text is HIS. The hub never writes it again, and a page with his name
//      on it that already has text is never touched.
//   3. Only Intro and Koncept get pages: those are the calls the hub writes notes for. Anything later
//      he writes himself, the way he did for Tage.
//   4. A failure never breaks a prep. The hourly run calls the same function, so a page that could not
//      be made now is made within the hour.
//
// The write goes through `claude -p` with only the Notion connection loaded.

import fs from "fs";
import path from "path";
import { db } from "./db";
import { runClaude, extractJson } from "./claude";
import { isHosted } from "./runtime";
import { callsDir } from "./prospect-vault";
import type { Account, AccountStatus } from "./tracking-types";

/** His 💼 Business page, where every person has a heading and their calls sit under it. */
export const NOTION_BUSINESS_PAGE = "YOUR_NOTION_PAGE_ID";
const NOTION_MCP = JSON.stringify({ mcpServers: { notion: { type: "http", url: "https://mcp.notion.com/mcp" } } });
const TOOLS = ["mcp__notion__notion-fetch", "mcp__notion__notion-update-page"];

export type NotionCallType = "Intro" | "Koncept";
export interface NotionCallRef { page_id: string; url: string; type: NotionCallType; written_at: string }
export type NotionCalls = Record<string, NotionCallRef>;

// Once the concept has been shown, the next calls are his to write (Tage, 19 Nov).
const AFTER_CONCEPT: AccountStatus[] = ["proposal", "won", "active", "paused", "lost", "not_a_fit"];

export function notionCallType(status: AccountStatus, kind: "discovery" | "sales" | null): NotionCallType | null {
  if (AFTER_CONCEPT.includes(status)) return null;
  return kind === "sales" ? "Koncept" : "Intro";
}

/**
 * The hub's notes as Notion takes them: heading kept (his pages start with it), four spaces of indent
 * become a tab (a nested bullet in Notion), `$` and `<` escaped (maths and tags otherwise).
 */
export function notesForNotion(markdown: string): string {
  return markdown.replace(/\r/g, "").trim().split("\n").map((l) => {
    const indent = l.match(/^ */)![0].length;
    return "\t".repeat(Math.floor(indent / 4)) + l.slice(indent).replace(/\$/g, "\\$").replace(/</g, "\\<");
  }).join("\n").trim();
}

type Row = Pick<Account, "id" | "name" | "company" | "kind" | "status" | "next_call_at" | "next_call_kind" | "vault_folder"> & {
  call_prep: { discovery_doc?: string | null } | null;
  notion_calls: NotionCalls | null;
};

/** The notes for this call, or null while they are not written yet. */
function notesFor(row: Row, type: NotionCallType): string | null {
  if (type === "Intro") return row.call_prep?.discovery_doc?.trim() || null;
  // Koncept: the sheet /concept writes next to the discovery sheet, newest first.
  try {
    const dir = callsDir(row);
    const sheet = fs.readdirSync(dir).filter((f) => /Call 2 sheet\.md$/i.test(f)).sort().pop();
    return sheet ? fs.readFileSync(path.join(dir, sheet), "utf8").trim() || null : null;
  } catch { return null; }
}

/** Put one call's page under the person's heading on his Business page, and fill it. */
async function placePage(name: string, type: NotionCallType, notes: string): Promise<{ page_id: string; url: string }> {
  const title = `${name} ${type}`;
  const prompt = `You are filing call notes in a Notion workspace. Use only the Notion tools.

The page "Business" (id ${NOTION_BUSINESS_PAGE}) lists people. Each person has a heading "## <full name>",
and under it a plain sub-page per call, titled "<full name> Intro" or "<full name> Koncept".

Job: make sure a sub-page titled exactly "${title}" sits under the heading "## ${name}", and that it
holds the notes below. Steps:

1. Fetch the Business page.
2. If a sub-page titled exactly "${title}" is already on it: fetch that sub-page. If it has ANY text,
   stop: do not change it, it belongs to the owner. If it is empty, go to step 5.
3. If the heading "## ${name}" is on the page: with mcp__notion__notion-update-page, command
   "update_content", put a new sub-page right after the LAST sub-page under that heading (before the next
   heading). old_str = that last <page url="...">...</page> tag exactly as fetched (or the heading line
   itself if it has no sub-pages yet); new_str = the same text, then a blank line, then
   <page>${title}</page>
4. If the heading is not on the page: command "insert_content", position end, content:
   ## ${name}

   <page>${title}</page>
5. Fetch the Business page again to get the url of "${title}". Then on THAT sub-page run command
   "insert_content", position end, with the notes below as content, passed byte for byte: do not fix,
   translate, shorten, reorder or reformat anything, and keep every tab and line break.
6. Never change, move or delete anything else on either page.

Reply with ONLY this JSON: {"page_id": "<the sub-page id>", "url": "<the sub-page url>"}
If you stopped at step 2 because the page has text, still reply with its id and url.
If a tool fails, reply with ONLY: {"error": "<what the tool said>"}

THE NOTES (between the markers, markers not included):
<<<NOTES
${notes}
NOTES>>>`;
  const raw = await runClaude({ prompt, model: "sonnet", allowedTools: TOOLS, mcpConfig: NOTION_MCP, timeoutMs: 300_000, label: `notion-call:${title}` });
  const out = extractJson<{ page_id?: string; url?: string; error?: string }>(raw);
  if (out.error || !out.page_id || !out.url) throw new Error(out.error ?? "Notion gave no page back");
  return { page_id: out.page_id, url: out.url };
}

export interface NotionCallSync { made: string[]; waiting: string[]; errors: string[]; skipped?: string }

/**
 * Give every call that is coming up its page in Notion. Safe to run as often as you like.
 * `accountId` limits it to one person (the prep run calls it that way the moment the sheet exists).
 */
export async function syncCallsToNotion(opts: { accountId?: string } = {}): Promise<NotionCallSync> {
  const result: NotionCallSync = { made: [], waiting: [], errors: [] };
  if (isHosted()) return { ...result, skipped: "the Mac writes to Notion, the hosted hub does not" };

  // Two hours back, so a call that has just started still gets its page.
  const from = new Date(Date.now() - 2 * 3600_000).toISOString();
  let q = db.from("accounts")
    .select("id, name, company, kind, status, next_call_at, next_call_kind, vault_folder, call_prep, notion_calls")
    .gte("next_call_at", from);
  if (opts.accountId) q = q.eq("id", opts.accountId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);

  for (const row of (data ?? []) as unknown as Row[]) {
    const type = notionCallType(row.status, row.next_call_kind);
    if (!type) continue;
    const key = type.toLowerCase();
    const ledger: NotionCalls = { ...(row.notion_calls ?? {}) };
    if (ledger[key]) continue; // made once, his from then on
    try {
      const notes = notesFor(row, type);
      if (notes === null) { result.waiting.push(`${row.name} · ${type} (notes not written yet)`); continue; }
      const page = await placePage(row.name, type, notesForNotion(notes));
      ledger[key] = { ...page, type, written_at: new Date().toISOString() };
      const { error: saveError } = await db.from("accounts").update({ notion_calls: ledger }).eq("id", row.id);
      if (saveError) throw new Error(`page made but not recorded: ${saveError.message}`);
      result.made.push(`${row.name} ${type} → ${page.url}`);
    } catch (e) {
      result.errors.push(`${row.name} ${type}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return result;
}
