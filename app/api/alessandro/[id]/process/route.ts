import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { processIntoKb } from "@/lib/meetings/alessandro";
import { db } from "@/lib/db";

export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/**
 * Run the /alessandro-kb skill over one of his calls, as a durable job — the skill reads a full
 * transcript and edits several topic files, which takes minutes, so the work must survive the
 * client navigating away.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { id } = await ctx.params;

  const { data } = await db.from("meetings").select("title").eq("id", id).single();
  const title = (data as { title: string | null } | null)?.title ?? "call";

  return durableSSE({
    skill: "alessandro-kb",
    accountId: null,
    args: { meetingId: id },
    label: `Alessandro KB: ${title}`,
    work: async (emit) => {
      emit.phase("Running /alessandro-kb over the transcript…");
      emit.pct(15);
      const res = await processIntoKb(id);
      if (!res.ok) throw new Error(res.error);
      emit.pct(100);
      return res.report?.slice(0, 2000) ?? "done";
    },
  });
}
