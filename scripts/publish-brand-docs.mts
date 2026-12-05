// Put an already-generated brand's assets into a client's Documents.
//   node ../scripts/with-secrets.mjs npx tsx scripts/publish-brand-docs.mts <accountId> "<_context folder, vault-relative>" <sv|en>
// e.g. e9a6… "Business/Onboarding/Emil Ward/_context/Swedish brand" sv
import path from "node:path";
import { publishBrandDocuments } from "@/lib/onboarding/generate-assets";
import { vaultPath } from "@/lib/runtime";

const [accountId, folder, lang] = process.argv.slice(2);
if (!accountId || !folder || (lang !== "sv" && lang !== "en")) {
  console.error("usage: publish-brand-docs.mts <accountId> <vault-relative _context folder> <sv|en>");
  process.exit(1);
}
console.log(await publishBrandDocuments(accountId, path.join(vaultPath(), folder), lang), "documents");
