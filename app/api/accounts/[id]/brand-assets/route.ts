import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isAuthed } from "@/lib/auth";
import { getAccount } from "@/lib/accounts";
import { generateAllProspectAssets, generateProspectAsset, ASSET_CHAIN } from "@/lib/prospect-assets";
import { writeIndexNote, readContextDoc } from "@/lib/prospect-vault";
import type { ConceptState, ProspectAssetKey } from "@/lib/tracking-types";
import type { Account } from "@/lib/tracking-types";

export const runtime = "nodejs";
// Six sequential claude -p runs over the full research context.
export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/** GET — which documents exist, read live from the vault (the vault is the source of truth). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const account = await getAccount(id);
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });

  return NextResponse.json(
    ASSET_CHAIN.map((step) => {
      const content = readContextDoc(account, step.key);
      return {
        key: step.key,
        exists: !!content,
        // Enough to preview in the tab without shipping six full documents to the browser.
        preview: content ? content.replace(/^---[\s\S]*?---\n/, "").slice(0, 600) : null,
        chars: content?.length ?? 0,
      };
    })
  );
}

/**
 * POST /api/accounts/[id]/brand-assets  { asset?: string }
 *
 * Step 1 of the concept flow: research the prospect and write their brand documents into the vault,
 * in dependency order, ending with the Brand Blueprint.
 *
 * Without `asset` it runs the whole chain. With one, it regenerates that single document — which is
 * what you want when the ICP came out wrong but the blueprint underneath it is fine.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as { asset?: string };

  const account = await getAccount(id);
  if (!account) return NextResponse.json({ error: "account not found" }, { status: 404 });

  let generated: ProspectAssetKey[] = [];
  let failed: { key: ProspectAssetKey; error: string }[] = [];

  if (body.asset) {
    const key = ASSET_CHAIN.find((s) => s.key === body.asset)?.key;
    if (!key) return NextResponse.json({ error: `unknown asset: ${body.asset}` }, { status: 400 });
    try {
      await generateProspectAsset(account, key);
      generated = [key];
    } catch (e) {
      failed = [{ key, error: e instanceof Error ? e.message : "generation failed" }];
    }
  } else {
    const res = await generateAllProspectAssets(account);
    generated = res.generated;
    failed = res.failed;
  }

  await persistConceptState(account, generated);
  return NextResponse.json({ generated, failed });
}

/**
 * Record which documents exist so the Concept tab knows whether step 1 is done. Merges rather than
 * replaces — regenerating one document must not erase the record of the other five.
 */
async function persistConceptState(account: Account, generated: ProspectAssetKey[]): Promise<void> {
  const prev = (account.concept ?? {}) as Partial<ConceptState>;
  const assets = Array.from(new Set([...(prev.assets ?? []), ...generated]));
  const concept: ConceptState = {
    dir: prev.dir ?? null,
    url: prev.url ?? null,
    // Don't regress a built site back to "assets" just because a document was regenerated.
    status: prev.status === "built" || prev.status === "deployed" ? prev.status : assets.length ? "assets" : "none",
    assets,
    generated_at: new Date().toISOString(),
  };
  await db.from("accounts").update({ concept }).eq("id", account.id);
  try { writeIndexNote(account); } catch { /* index is cosmetic */ }
}
