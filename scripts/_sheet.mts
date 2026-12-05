const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { getAccount } = await import("../lib/accounts");
const { generateDiscoveryDoc, writeDiscoveryDoc } = await import("../lib/discovery-doc");
const { db } = await import("../lib/db");

// npx tsx scripts/_sheet.mts <account id>   (no id = Cole Vik, the first sheet ever made)
const ID = process.argv[2] ?? "a7211d90-ce61-4546-816c-326c9bda82e9";
const account = (await getAccount(ID))!;
const catalog = account.interview_catalog as any;
// --keep: Adam (or a hand fix) changed the sheet in the vault. Save THAT on the account, write nothing new.
const keep = process.argv.includes("--keep");
const prior = (account.call_prep as any)?.discovery_doc_path as string | undefined;
let markdown: string, path: string;
if (keep) {
  if (!prior) throw new Error("--keep: this account has no sheet in the vault yet");
  const { readFileSync } = await import("node:fs");
  const { vaultPath } = await import("../lib/runtime");
  markdown = readFileSync(`${vaultPath()}/${prior}`, "utf8");
  path = prior;
} else {
  ({ markdown } = await generateDiscoveryDoc(account, catalog));
  path = writeDiscoveryDoc(account, markdown);
}
const prep = { ...(account.call_prep as any), discovery_doc: markdown, discovery_doc_path: path };
const { error } = await db.from("accounts").update({ call_prep: prep }).eq("id", ID);
console.log("saved:", error?.message ?? path);
console.log("\n" + markdown);
