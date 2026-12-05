// Regenerate one brand asset for a submission (e.g. a Knowledge Base that came out broken), put it in
// the client's Documents, and replace its review Google Doc if the client hasn't been sent it yet.
//   node ../scripts/with-secrets.mjs npx tsx scripts/regen-asset.mts <submissionId> <assetId: brand_map|storyboard|icp|comms|offer|kb|readout> <clientAccountId>
import { generateOnboardingAssets, publishBrandDocuments } from "@/lib/onboarding/generate-assets";
import { getSubmission } from "@/lib/onboarding-db";
import { getDrive } from "@/lib/onboarding/google-drive";
import { publishReviewDocs } from "@/lib/review-docs";
import { db } from "@/lib/db";

const KIND: Record<string, string> = { brand_map: "brand_map", storyboard: "storyboard", icp: "icp", comms: "communication_guidelines", offer: "offer", kb: "knowledge_base", readout: "analysis" };
const [submissionId, assetId, accountId] = process.argv.slice(2);
if (!submissionId || !KIND[assetId] || !accountId) { console.error("usage: regen-asset.mts <submissionId> <assetId> <clientAccountId>"); process.exit(1); }
const r = await generateOnboardingAssets(submissionId, { only: [assetId] }, (e) => { if (e.type === "step") console.log(e.label, e.status, e.detail ?? ""); });
if (!r.ok) { console.error("failed:", r.error); process.exit(1); }
const sub = await getSubmission(submissionId);
console.log("documents:", await publishBrandDocuments(accountId, r.folder, sub?.language === "en" ? "en" : "sv"));
// The old Google Doc holds the broken text: trash it and create a fresh one from the new document.
const { data } = await db.from("documents").select("id, drive_file_id").eq("account_id", accountId).eq("kind", KIND[assetId]).eq("status", "current").limit(1);
const doc = data?.[0] as { id: string; drive_file_id: string | null } | undefined;
if (doc?.drive_file_id) {
  await getDrive().files.update({ fileId: doc.drive_file_id, requestBody: { trashed: true } });
  await db.from("documents").update({ drive_file_id: null }).eq("id", doc.id);
  console.log("google docs:", JSON.stringify(await publishReviewDocs(accountId)));
}
