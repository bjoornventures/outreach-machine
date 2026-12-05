import { db, bjoornDb, bjoornConfigured } from "@/lib/db";

interface BjoornClient {
  id: string;
  slug: string;
  name: string;
  instagram_handle: string | null;
}

/**
 * Idempotently registers Adam's two test clients (personal brand + Clientone) and
 * their default data sources. Looks up bjoorn-dashboard client slugs at runtime
 * so IG metrics can be reused instead of re-scraped.
 */
export async function seedClients(): Promise<{ seeded: string[]; skipped: string[] }> {
  let bjoornClients: BjoornClient[] = [];
  if (bjoornConfigured()) {
    const { data } = await bjoornDb.from("clients").select("id, slug, name, instagram_handle");
    bjoornClients = (data ?? []) as BjoornClient[];
  }
  const findBjoorn = (needle: string) =>
    bjoornClients.find((c) => c.name.toLowerCase().includes(needle) || c.slug.includes(needle));

  const wanted = [
    {
      slug: "adam-bjoorn",
      name: "Adam Bjöörn",
      company: "Bjoorn Ventures",
      vault_folder: "Business/Clients/Adam Bjöörn",
      bjoorn: findBjoorn("bjöörn") ?? findBjoorn("bjoorn") ?? findBjoorn("adam"),
      telegram: null as string | null,
    },
    {
      slug: "clientone",
      name: "Clientone",
      company: "Clientone",
      vault_folder: "Business/Clients/Clientone",
      bjoorn: findBjoorn("clientone"),
      telegram: null as string | null, // Adam fills the channel handle in the UI
    },
    {
      // Adam's own agency, tracked as its own account — the business cockpit.
      // Attach Calendly + Stripe sources (with keys) via the account's "Add source".
      slug: "bjoorn-ventures",
      name: "Bjoorn Ventures",
      company: "Bjoorn Ventures",
      vault_folder: null as string | null,
      bjoorn: undefined as BjoornClient | undefined,
      telegram: null as string | null,
    },
  ];

  const seeded: string[] = [];
  const skipped: string[] = [];

  for (const w of wanted) {
    const { data: existing } = await db.from("accounts").select("id").eq("slug", w.slug).maybeSingle();
    if (existing) {
      skipped.push(w.slug);
      continue;
    }
    const { data: acc, error } = await db
      .from("accounts")
      .insert({
        kind: "client",
        name: w.name,
        company: w.company,
        slug: w.slug,
        vault_folder: w.vault_folder,
        bjoorn_client_slug: w.bjoorn?.slug ?? null,
        instagram_handle: w.bjoorn?.instagram_handle ?? null,
        telegram_channel: w.telegram,
        source: "manual",
        status: "active",
      })
      .select("id")
      .single();
    if (error || !acc) {
      skipped.push(`${w.slug} (${error?.message ?? "insert failed"})`);
      continue;
    }
    const accountId = (acc as { id: string }).id;

    // Default data sources — connectors arrive in Phase 3; rows are inert until then.
    const sources: { type: string; config: Record<string, string> }[] = [
      { type: "revenue_manual", config: {} },
    ];
    if (w.bjoorn?.instagram_handle || w.bjoorn?.slug) {
      sources.push({
        type: "instagram",
        config: { handle: w.bjoorn?.instagram_handle ?? "" },
      });
    }
    if (w.slug === "clientone") {
      sources.push({ type: "telegram", config: { channel: "" } });
    }
    for (const s of sources) {
      await db.from("data_sources").insert({ account_id: accountId, ...s });
    }
    seeded.push(w.slug);
  }

  return { seeded, skipped };
}
