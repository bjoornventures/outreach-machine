import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { generateMarketingOverview } from "@/lib/asset-gen";
import { getAccount } from "@/lib/accounts";

export const maxDuration = 300;

/** Generate / refresh the marketing overview card. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const account = await getAccount(id);
  if (!account) return new Response("account not found", { status: 404 });

  return durableSSE({
    skill: "marketing-overview",
    accountId: id,
    label: `Overview · ${account.name}`,
    work: async (emit) => {
      emit.phase("Distilling marketing overview…");
      emit.pct(30);
      const overview = await generateMarketingOverview(account);
      emit.pct(100);
      return JSON.stringify(overview);
    },
  });
}
