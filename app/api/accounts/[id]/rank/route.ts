import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { rankProspect } from "@/lib/asset-gen";
import { getAccount } from "@/lib/accounts";

export const maxDuration = 300;

/** Re-rank an account's revenue potential from the full relationship context. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { id } = await ctx.params;
  const account = await getAccount(id);
  if (!account) return new Response("account not found", { status: 404 });

  return durableSSE({
    skill: "rank-account",
    accountId: id,
    label: `Rank · ${account.name}`,
    work: async (emit) => {
      emit.phase("Scoring revenue potential…");
      emit.pct(30);
      const res = await rankProspect(account);
      emit.pct(100);
      return JSON.stringify(res);
    },
  });
}
