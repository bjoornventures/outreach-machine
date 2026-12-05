import { isAuthed } from "@/lib/auth";
import { durableSSE } from "@/lib/jobs/durable-sse";
import { processMeeting } from "@/lib/meetings/process";
import { db } from "@/lib/db";

export const maxDuration = 300; // Hobby cap; worker-only route (see middleware.ts)

/** Process (or re-process) one meeting as a durable job. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  if (!(await isAuthed())) return new Response("unauthorized", { status: 401 });
  const { id } = await ctx.params;

  const { data } = await db.from("meetings").select("title, account_id").eq("id", id).single();
  const title = (data as { title: string | null } | null)?.title ?? "meeting";
  const accountId = (data as { account_id: string | null } | null)?.account_id ?? null;

  return durableSSE({
    skill: "process-meeting",
    accountId,
    args: { meetingId: id },
    label: `Process: ${title}`,
    work: async (emit) => {
      emit.phase("Extracting summary, happiness, to-dos, KB facts…");
      emit.pct(20);
      const res = await processMeeting(id);
      if (!res.ok) throw new Error(res.error);
      emit.pct(100);
      return "processed";
    },
  });
}
