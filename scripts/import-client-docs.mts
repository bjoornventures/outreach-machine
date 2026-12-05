// Import one client's brand documents from a vault folder into `documents`, once.
//
//   npx tsx scripts/import-client-docs.mts <accountId> "<vault folder, relative to Brain>" [--apply]
//
// Reads <folder>/_context/*.md, maps the filename to a document kind (same normalisation as
// scripts/import-vault-docs.mts), skips kinds the account already has, and records the vault path so
// the hourly mirror keeps the row and the file in step. Obsidian stays the owner of these files.
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const fs = await import("node:fs");
const path = await import("node:path");
const { db } = await import("../lib/db");
const { createDocument } = await import("../lib/documents");
const { vaultPath } = await import("../lib/runtime");

const [accountId, folder] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const APPLY = process.argv.includes("--apply");
if (!accountId || !folder) { console.error("usage: import-client-docs.mts <accountId> <vault folder> [--apply]"); process.exit(1); }

const KIND_BY_FILE: Record<string, string> = {
  brandmap: "brand_map", brandblueprint: "brand_blueprint", brandconcept: "brand_blueprint", icp: "icp",
  knowledgebase: "knowledge_base", communicationguidelines: "communication_guidelines", communicationsguidelines: "communication_guidelines",
  copywritingguidelines: "communication_guidelines", storyboard: "storyboard", storymap: "storyboard", commonenemy: "common_enemy",
  neversay: "never_say", strategy: "strategy", offerdocumentation: "offer", offer: "offer", lifestory: "life_story",
  brandassets: "brand_assets", profile: "profile", research: "research", proposal: "proposal", proofbank: "knowledge_base",
};
const norm = (s: string) => s.toLowerCase().replace(/\.md$/, "").replace(/[^a-z0-9]/g, "");

const dir = path.join(vaultPath(), folder, "_context");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".md"));
const { data: existing } = await db.from("documents").select("kind,title").eq("account_id", accountId);
const have = new Set((existing ?? []).map((d) => `${d.kind}:${d.title}`));
const haveKind = new Set((existing ?? []).map((d) => d.kind));

for (const f of files) {
  const kind = KIND_BY_FILE[norm(f)];
  const title = f.replace(/\.md$/, "");
  const body = fs.readFileSync(path.join(dir, f), "utf8");
  if (!kind) { console.log(`  skip   ${f} (no kind for this filename, ${(body.length / 1024).toFixed(0)} KB)`); continue; }
  if (have.has(`${kind}:${title}`) || (kind !== "knowledge_base" && haveKind.has(kind))) { console.log(`  have   ${f} → ${kind}`); continue; }
  const lang = /[åäö]/i.test(body.slice(0, 3000)) && !/\bthe\b/i.test(body.slice(0, 500)) ? "sv" : "en";
  console.log(`  ${APPLY ? "import" : "would "} ${f} → ${kind} (${lang}, ${(body.length / 1024).toFixed(0)} KB)`);
  if (!APPLY) continue;
  await createDocument({ account_id: accountId, kind: kind as never, title, body, lang, owner: "vault", source: "vault_import", vault_path: path.join(folder, "_context", f) });
}
console.log(APPLY ? "done" : "dry run — add --apply to write");
