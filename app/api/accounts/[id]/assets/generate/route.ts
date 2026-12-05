import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { generateAsset } from "@/lib/asset-gen";
import { getAccount } from "@/lib/accounts";
import type { AssetType } from "@/lib/tracking-types";

export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

const TYPES: AssetType[] = ["landing_page", "script", "offer_doc", "analysis", "other"];

/** Generate a value asset (landing page / script / offer doc / analysis) as a durable job. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { type?: string; instructions?: string };
  const type = TYPES.includes(body.type as AssetType) ? (body.type as AssetType) : "analysis";

  const account = await getAccount(id);
  if (!account) return new Response("account not found", { status: 404 });

  return durableSSE({
    skill: "generate-asset",
    accountId: id,
    args: { type, instructions: body.instructions ?? null },
    label: `${type.replace("_", " ")} · ${account.name}`,
    work: async (emit) => {
      emit.phase("Assembling account brief (KB + meetings + metrics + vault)…");
      emit.pct(15);
      emit.phase(`Generating ${type.replace("_", " ")}…`);
      emit.pct(35);
      const res = await generateAsset(account, type, body.instructions);
      emit.pct(100);
      return JSON.stringify({ assetId: res.id, title: res.title });
    },
  });
}
