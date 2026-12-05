/**
 * Put the calls that are coming up into Adam's Notion (Business page: a heading per person, a page per call), by hand.
 *
 * The hub does this itself: when a prep finishes, and every hour. This is for running it now.
 *
 *   npx tsx scripts/notion-calls.mts                       every call coming up
 *   npx tsx scripts/notion-calls.mts <account id>          one person
 *   npx tsx scripts/notion-calls.mts --record <account id> <key> <type> <page id>
 *        a page made by hand already belongs to this call: write that down, so the hub does not make
 *        a second one. key = intro | koncept, type = Intro | Koncept.
 *   npx tsx scripts/notion-calls.mts --forget <account id>   clear the record (pages are not touched)
 */
const { loadEnv } = await import("./_env.mjs");
loadEnv();
const { db } = await import("../lib/db");
const { syncCallsToNotion } = await import("../lib/notion-calls");

const args = process.argv.slice(2);
if (args[0] === "--record") {
  const [, id, key, type, pageId] = args;
  if (!id || !key || !type || !pageId) throw new Error("--record <account id> <key> <type> <page id>");
  const { data, error } = await db.from("accounts").select("name, notion_calls").eq("id", id).single();
  if (error) throw new Error(error.message);
  const page_id = pageId.replace(/-/g, "");
  const notion_calls = {
    ...((data.notion_calls as Record<string, unknown>) ?? {}),
    [key]: { page_id, url: `https://app.notion.com/p/${page_id}`, type, written_at: new Date().toISOString() },
  };
  const { error: e2 } = await db.from("accounts").update({ notion_calls }).eq("id", id);
  console.log(e2?.message ?? `recorded: ${data.name} · ${key}`);
} else if (args[0] === "--forget") {
  const { error } = await db.from("accounts").update({ notion_calls: {} }).eq("id", args[1]);
  console.log(error?.message ?? "forgotten");
} else {
  console.log(JSON.stringify(await syncCallsToNotion(args[0] ? { accountId: args[0] } : {}), null, 2));
}
