import { route, ok } from "@/lib/api";
import { buildTrackBoard } from "@/lib/track-board";

export const runtime = "nodejs";

// GET /api/outreach/waiting
//
// The counts, and only the counts, of everything sitting in Adam's court on the LinkedIn board.
//
// Replies is an EMAIL screen. The work itself is done on /track, and duplicating the cards here
// would just rebuild the board in a second place and let the two drift apart. So this returns
// numbers with somewhere to click, nothing more.
//
// It reuses buildTrackBoard() rather than counting the same stages a second way, because the
// stage rules are not a simple query — a follow-up is only "due" if its predecessor is done and
// nothing has been answered since, and conversation columns take precedence over cadence ones.
// Reimplementing that here would produce a reminder that quietly disagrees with the board it
// points at, which is worse than no reminder. The payload is a handful of integers; the board's
// ~200KB of cards never crosses the wire.
interface WaitingCounts {
  ok: true;
  at: string;
  linkedIn: { connect: number; banner: number; fu1: number; fu2: number; followUps: number };
  looms: number;
  responded: number;
  loomRunning: number;
  parked: number;
}

// buildTrackBoard() is a ~10s read — it assembles every card on the board, and this route throws
// all of them away to keep six integers. That is the right trade for correctness (see above) and
// the wrong one to repeat on every page load, so the counts are cached for a minute.
//
// A minute is well inside the accuracy this needs: these numbers change when Adam sends a message
// on /track, and that page recomputes the board itself. The same 60s TTL as lib/funnel.ts, for the
// same reason.
let cached: { at: number; counts: WaitingCounts } | null = null;
const TTL_MS = 60_000;

export function invalidateWaiting(): void { cached = null; }

export const GET = route(async () => {
  if (cached && Date.now() - cached.at < TTL_MS) return ok(cached.counts);

  const board = await buildTrackBoard();
  const n = (k: keyof typeof board.stages) => board.stages[k].length;

  // Steps that are actually workable right now. A card carrying a blocked_reason is visible on
  // the board but not doable, and counting it would send him to /track to do nothing.
  const workable = (k: keyof typeof board.stages) =>
    board.stages[k].filter((c) => !c.blocked_reason).length;

  // Connection requests owed. Not part of followUps: they are sent in LinkedIn itself, not
  // pasted from here, so counting them in "messages to paste by hand" would overstate that queue.
  const connect = workable("toConnect");
  const banner = workable("toContact");
  const fu1 = workable("fu1");
  const fu2 = workable("fu2");

  const counts: WaitingCounts = {
    ok: true,
    at: board.at,
    linkedIn: {
      connect,
      banner,
      fu1,
      fu2,
      /** The one number for "messages to paste into LinkedIn by hand". */
      followUps: banner + fu1 + fu2,
    },
    /** They said yes and are waiting on a Loom — the most expensive queue on the board. */
    looms: workable("sendLoom"),
    /** Answered, not yet triaged into yes / no / later. Adam's 33. */
    responded: n("responded"),
    /** Informational: Loom is out and the post-Loom sequence is running itself. */
    loomRunning: n("loomSent"),
    /** Parked deliberately — not work, shown so the number is not mistaken for a backlog. */
    parked: n("comeBack"),
  };

  cached = { at: Date.now(), counts };
  return ok(counts);
});
