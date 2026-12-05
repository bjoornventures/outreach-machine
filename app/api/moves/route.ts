import { route, ok } from "@/lib/api";
import { loadMoves } from "@/lib/moves";

export const runtime = "nodejs";

/** GET /api/moves → Your moves: what only Adam does, in order (Looms, answers, check-ins, gifts, calls, the machine's problems). See lib/moves.ts. */
export const GET = route(async () => ok(await loadMoves()));
