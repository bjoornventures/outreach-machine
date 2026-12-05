import { supabaseAdmin } from "@/lib/content/supabase";

// Per-account scrape bookkeeping. last_scraped_at drives incremental pulls
// (onlyPostsNewerThan), so a refresh only fetches — and only bills — reels we've
// never seen. deep_scanned_at records the last full back-catalogue pull.
export interface ScrapeState {
  id: string;
  account_id: string;
  handle: string;
  kind: "own" | "competitor";
  last_scraped_at: string | null;
  deep_scanned_at: string | null;
  reel_count: number | null;
  followers: number | null;
  updated_at: string;
}

export async function getScrapeState(
  accountId: string,
  handle: string,
  kind: "own" | "competitor",
): Promise<ScrapeState | null> {
  const { data } = await supabaseAdmin
    .from("scrape_state")
    .select("*")
    .eq("account_id", accountId)
    .eq("handle", handle)
    .eq("kind", kind)
    .maybeSingle();
  return (data as ScrapeState | null) ?? null;
}

export async function upsertScrapeState(
  accountId: string,
  handle: string,
  kind: "own" | "competitor",
  fields: Partial<Pick<ScrapeState, "last_scraped_at" | "deep_scanned_at" | "reel_count" | "followers">>,
): Promise<void> {
  await supabaseAdmin.from("scrape_state").upsert(
    {
      account_id: accountId,
      handle,
      kind,
      ...fields,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "account_id,handle,kind" },
  );
}
