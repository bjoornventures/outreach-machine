import { route, ok, fail } from "@/lib/api";
import { listProcesses, createProcess } from "@/lib/processes";

export const runtime = "nodejs";

/** GET /api/processes → every process with its step counts (Mac / you / review). */
export const GET = route(async () => ok({ processes: await listProcesses() }));

/** POST /api/processes { title, summary? } → a new, empty process. */
export const POST = route(async (req) => {
  const b = (await req.json().catch(() => null)) as { title?: string; summary?: string } | null;
  if (!b?.title?.trim()) return fail("a process needs a name", 400);
  return ok({ process: await createProcess(b.title.trim(), b.summary ?? "") });
});
