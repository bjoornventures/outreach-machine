// One-time: the client-information layer of the vault becomes rows.
//
// Scope, in Adam's words (7 Sept): "we can't have everything in the vault in the database. It's
// the things I have in the dashboard that should be in the database. All the client information,
// everything we're using to create content — not renders or when we create a website."
//
// So this reads brand maps, ICPs, knowledge bases, research, proposals, call notes and sales-call
// analyses. It does NOT touch Adam's own layer — daily logs, 🧠 DUMP, Content Ideas, Adam/Notes,
// Adam/Knowledge Base, Alessandro/ — which stays a normal Obsidian vault he writes in.
//
// ── THE THREE THINGS THAT MAKE THIS NON-TRIVIAL ──────────────────────────────
//
// 1. TWO FOLDER SCHEMAS. Clients grew Brand Map / ICP / Knowledge Base / Storyboard; prospects grew
//    Profile / Research / Proposal / Sales Call. Plus drift that differs only in case and a space:
//    "Communication guidelines" vs "Communication Guidelines", "Story Board" vs "Storyboard".
//    KIND_BY_FILE normalises on a lowercased, punctuation-stripped key, so all four land correctly.
//
// 2. NAMES ARE NOT IDS. "Clientco Group" is Erik Thorn's COMPANY; "Henrik Thorn" is a PERSON
//    whose account carries the company Company 7CF8. Matching on one field would orphan the
//    other. resolveAccount() checks vault_folder first (the explicit link the dashboard already
//    maintains), then company, then person — the same precedence as findExistingFolder() in
//    lib/prospect-vault.ts, which is the function this mirrors.
//
// 3. NOTHING IS GUESSED. A file that resolves to no account is REPORTED and left alone. An import
//    that silently files a prospect's research under the wrong client is worse than one that
//    imports less.
//
//   npx tsx scripts/import-vault-docs.mts            dry run: the full plan as a table
//   npx tsx scripts/import-vault-docs.mts --apply    write it
//
// Re-running is safe and is a no-op when nothing changed: rows are matched on (account, kind,
// title) and only written when the body checksum differs.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { stripMirrorFooter } = await import("../lib/documents");

const VAULT = process.env.VAULT_PATH || "/Users/you/notes-vault";
const BUSINESS = path.join(VAULT, "Business");
const apply = process.argv.includes("--apply");

// ── kind mapping ─────────────────────────────────────────────────────────────

const key = (s: string) => s.toLowerCase().replace(/\.md$/, "").replace(/[^a-z0-9åäöü]/g, "");

const KIND_BY_FILE: Record<string, string> = {
  brandmap: "brand_map",
  brandblueprint: "brand_blueprint",
  brandconcept: "brand_blueprint",
  icp: "icp",
  knowledgebase: "knowledge_base",
  communicationguidelines: "communication_guidelines",
  communicationsguidelines: "communication_guidelines",
  storyboard: "storyboard",
  commonenemy: "common_enemy",
  neversay: "never_say",
  strategy: "strategy",
  offerdocumentation: "offer",
  offer: "offer",
  lifestory: "life_story",
  brandassets: "brand_assets",
  profile: "profile",
  research: "research",
  proposal: "proposal",
  förslagklientversion: "proposal",
  salescall: "sales_call",
};

/**
 * Files that are navigation or dashboard state, not client content.
 *
 * ⚠ These are `key()`ed values, NOT filenames. key() strips every non-alphanumeric character, so
 * `_state.md` becomes "state" — the first version of this set listed "_state", which therefore never
 * matched, and both `_state.md` files were imported as `analysis` documents and then MIRRORED with a
 * generated footer. Those files are Adam's own client-state pages and `/end-session` writes to them
 * every session, so the mirror would have fought the close-out routine for the rest of time.
 */
const SKIP = new Set(["state", "readme", "claude"]);

type Plan = {
  file: string; rel: string; accountId: string; account: string;
  kind: string; title: string; body: string; checksum: string; lang: string;
  status: "current" | "archived";
};
const plans: Plan[] = [];
const unmatched: { rel: string; why: string }[] = [];

// ── account resolution ───────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");

const { data: accountRows, error: acctErr } = await db
  .from("accounts").select("id, name, company, kind, vault_folder");
if (acctErr) { console.error(`Could not read accounts: ${acctErr.message}`); process.exit(1); }

type Acct = { id: string; name: string; company: string | null; kind: string; vault_folder: string | null };
const accounts = (accountRows ?? []) as Acct[];

const byFolder = new Map<string, Acct>();
const byName = new Map<string, Acct>();
for (const a of accounts) {
  if (a.vault_folder) byFolder.set(a.vault_folder.replace(/\/+$/, ""), a);
  // Company first, then person: a later set() must not overwrite a company match with a person's.
  for (const n of [a.company, a.name]) if (n && !byName.has(norm(n))) byName.set(norm(n), a);
}

/** Folder → account. vault_folder wins, then the folder name as company, then as person. */
function resolveByFolder(relFolder: string): Acct | null {
  return byFolder.get(relFolder) ?? byName.get(norm(path.basename(relFolder))) ?? null;
}

/** For Adam's sales-call files, whose only clue is a person's name inside the filename. */
function resolveByFilename(base: string): Acct | null {
  for (const a of accounts) {
    for (const n of [a.name, a.company]) {
      if (n && norm(base).includes(norm(n))) return a;
    }
  }
  return null;
}

// ── walking ──────────────────────────────────────────────────────────────────

const IGNORE_DIR = new Set(["node_modules", ".next", ".netlify", ".git", "Assets", "out", "_scrapes"]);

function firstHeading(body: string, fallback: string): string {
  const m = body.match(/^#\s+(.+)$/m);
  return (m?.[1] ?? fallback).trim().slice(0, 200);
}

/** Swedish unless the text is clearly not. Cheap, and only used as a display hint. */
function guessLang(body: string): "sv" | "en" {
  const sv = (body.match(/\b(och|att|för|inte|som|med|är|det|vi|du)\b/gi) ?? []).length;
  const en = (body.match(/\b(and|the|that|with|for|not|you|we|is|of)\b/gi) ?? []).length;
  return sv > en ? "sv" : "en";
}

function add(file: string, account: Acct, kind: string, titleFallback: string): void {
  // ⚠ Strip the mirror's footer. Once mirror-vault.mts has run, every one of these files ends with
  // a generated provenance block. Hashing the raw file would make every import see a change that
  // is not one, rewrite the body to include the footer, and then the next mirror would append a
  // SECOND footer under the first. Two runs of two scripts is all it takes.
  const body = stripMirrorFooter(fs.readFileSync(file, "utf8"));
  if (!body.trim()) return;
  plans.push({
    file,
    rel: path.relative(VAULT, file),
    accountId: account.id,
    account: account.company || account.name,
    kind,
    title: firstHeading(body, titleFallback),
    body,
    checksum: createHash("sha256").update(body).digest("hex"),
    lang: guessLang(body),
    status: "current",
  });
}

/** `_context/` — the brand-context documents, both schemas. */
function scanContext(root: string): void {
  if (!fs.existsSync(root)) return;
  for (const folder of fs.readdirSync(root)) {
    if (folder.startsWith("_") || folder.startsWith(".")) continue;
    const dir = path.join(root, folder);
    if (!fs.statSync(dir).isDirectory()) continue;
    const relFolder = path.relative(VAULT, dir);
    const account = resolveByFolder(relFolder);

    const ctx = path.join(dir, "_context");
    if (fs.existsSync(ctx)) {
      for (const f of fs.readdirSync(ctx)) {
        if (!f.endsWith(".md")) continue;
        const k = key(f);
        if (SKIP.has(k)) continue;
        if (!account) { unmatched.push({ rel: path.join(relFolder, "_context", f), why: "no account matches this folder" }); continue; }
        const kind = KIND_BY_FILE[k];
        if (!kind) { unmatched.push({ rel: path.join(relFolder, "_context", f), why: `unknown document kind "${f}"` }); continue; }
        add(path.join(ctx, f), account, kind, f.replace(/\.md$/, ""));
      }
    }

    // Loose top-level notes: the one-off analyses that never got a _context home.
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".md")) continue;
      const k = key(f);
      if (SKIP.has(k)) continue;
      if (k === norm(folder) || key(f) === key(folder)) continue; // the Obsidian index note; navigation, not content
      if (!account) { unmatched.push({ rel: path.join(relFolder, f), why: "no account matches this folder" }); continue; }
      add(path.join(dir, f), account, "analysis", f.replace(/\.md$/, ""));
    }

    // Calls/ — per-prospect call notes and plans.
    const calls = path.join(dir, "Calls");
    if (fs.existsSync(calls) && account) {
      for (const f of fs.readdirSync(calls)) {
        if (!f.endsWith(".md")) continue;
        add(path.join(calls, f), account, "meeting_note", f.replace(/\.md$/, ""));
      }
    }
  }
}

scanContext(path.join(BUSINESS, "Clients"));
scanContext(path.join(BUSINESS, "Potential Clients"));
scanContext(path.join(BUSINESS, "Onboarding"));

// Adam's sales-call database. The account is only recoverable from the person's name in the
// filename ("2026-08-26 — Erik Thorn — Call 2 (Stage 4).md").
const salesCalls = path.join(VAULT, "Adam", "Sales Calls", "Calls");
if (fs.existsSync(salesCalls)) {
  for (const f of fs.readdirSync(salesCalls)) {
    if (!f.endsWith(".md")) continue;
    const account = resolveByFilename(f);
    if (!account) { unmatched.push({ rel: path.join("Adam/Sales Calls/Calls", f), why: "no account name appears in the filename" }); continue; }
    add(path.join(salesCalls, f), account, "sales_call", f.replace(/\.md$/, ""));
  }
}
void IGNORE_DIR;

// ── one current document per singleton kind ──────────────────────────────────
//
// Adam Bjöörn exists in the vault TWICE: `Business/Clients/Adam Bjöörn/_context/` and
// `Business/Onboarding/Adam Bjöörn/_context/`, and both resolve to the same account. Both hold an
// ICP, a knowledge base, a storyboard and comms guidelines — four pairs that cannot both be
// `current` under 0037's singleton index.
//
// The older copy is not deleted and not skipped: it is imported as `archived`, so the onboarding-day
// snapshot survives as history and the live folder wins. Losing it would be losing the record of
// what the brand looked like before, which is a thing worth being able to read.
const SINGLETON = new Set([
  "brand_map", "brand_blueprint", "icp", "knowledge_base", "communication_guidelines",
  "storyboard", "common_enemy", "never_say", "strategy", "offer", "life_story",
  "brand_assets", "profile", "research", "proposal", "call_prep",
]);
/** Lower rank wins the `current` slot. The live client folder beats the onboarding snapshot. */
const rank = (rel: string) =>
  rel.includes("Business/Clients/") ? 0 : rel.includes("Business/Potential Clients/") ? 1 : 2;

const seen = new Map<string, Plan>();
for (const p of plans) {
  if (!SINGLETON.has(p.kind)) continue;
  const k = `${p.accountId}|${p.kind}`;
  const held = seen.get(k);
  if (!held) { seen.set(k, p); continue; }
  const loser = rank(p.rel) < rank(held.rel) ? held : p;
  loser.status = "archived";
  if (loser === held) seen.set(k, p);
}

// ── report ───────────────────────────────────────────────────────────────────

plans.sort((a, b) => a.account.localeCompare(b.account) || a.kind.localeCompare(b.kind));
console.log(apply ? "Applying.\n" : "DRY RUN — nothing is written. Re-run with --apply.\n");
console.log(`${plans.length} document(s) to import:\n`);
console.log(`  ${"ACCOUNT".padEnd(26)} ${"KIND".padEnd(26)} ${"LANG".padEnd(5)} TITLE`);
for (const p of plans) {
  const flag = p.status === "archived" ? " [archived — superseded]" : "";
  console.log(`  ${p.account.slice(0, 25).padEnd(26)} ${p.kind.padEnd(26)} ${p.lang.padEnd(5)} ${p.title.slice(0, 46)}${flag}`);
}

if (unmatched.length) {
  console.log(`\n${unmatched.length} file(s) NOT imported — left untouched in the vault:`);
  for (const u of unmatched) console.log(`  ${u.rel}\n      ${u.why}`);
}

if (!apply) { console.log("\n--dry-run: nothing written."); process.exit(0); }

// ── write ────────────────────────────────────────────────────────────────────

let inserted = 0, updated = 0, unchanged = 0, failed = 0;
// Insert the winners first: an archived row carries no unique constraint, but inserting it before
// its `current` counterpart would make the log read as though the wrong copy won.
plans.sort((a, b) => (a.status === b.status ? 0 : a.status === "current" ? -1 : 1));
for (const p of plans) {
  const { data: existing } = await db
    .from("documents").select("id, checksum")
    .eq("account_id", p.accountId).eq("kind", p.kind).eq("title", p.title).eq("status", p.status)
    .maybeSingle();

  if (existing) {
    if ((existing as { checksum: string | null }).checksum === p.checksum) { unchanged++; continue; }
    const { error } = await db.from("documents")
      .update({ body: p.body, checksum: p.checksum, lang: p.lang, vault_path: p.rel })
      .eq("id", (existing as { id: string }).id);
    if (error) { console.log(`  ERR update ${p.rel}: ${error.message}`); failed++; } else updated++;
    continue;
  }

  const { error } = await db.from("documents").insert({
    account_id: p.accountId, kind: p.kind, title: p.title, body: p.body,
    lang: p.lang, status: p.status, source: "vault_import",
    vault_path: p.rel, checksum: p.checksum,
  });
  if (error) { console.log(`  ERR insert ${p.rel} (${p.kind}): ${error.message}`); failed++; } else inserted++;
}

console.log(`\nDone. ${inserted} inserted, ${updated} updated, ${unchanged} unchanged, ${failed} failed.`);
