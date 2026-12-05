// The Documents tab's Client review buttons, from the Mac: create the review Google Docs, share them
// with the account's email, or pull the client's edits back.
//   node ../scripts/with-secrets.mjs npx tsx scripts/review-docs.mts <accountId> <publish|share|pull>
import { getAccount } from "@/lib/accounts";
import { runReview, type ReviewAction } from "@/lib/worker/review-jobs";

const [accountId, action] = process.argv.slice(2) as [string, ReviewAction];
if (!accountId || !["publish", "share", "pull"].includes(action)) { console.error("usage: review-docs.mts <accountId> <publish|share|pull>"); process.exit(1); }
const account = await getAccount(accountId);
if (!account) { console.error("account not found"); process.exit(1); }
console.log(JSON.stringify(await runReview(accountId, account.name, action)));
