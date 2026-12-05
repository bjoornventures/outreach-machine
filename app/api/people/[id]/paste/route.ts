import { route, ok, fail } from "@/lib/api";
import { pasteThread } from "@/lib/people";
import type { PasteChannel } from "@/lib/paste-parse";
export const runtime = "nodejs";
const idOf = (req: Request) => new URL(req.url).pathname.match(/\/api\/people\/([0-9a-f-]{36})/i)?.[1] ?? null;
const CHANNELS = new Set<PasteChannel>(["whatsapp", "linkedin_dm", "instagram_dm"]);

/** POST /api/people/:id/paste { channel, text } → { inserted, skipped, unparsed, total, workOrderId } */
export const POST = route(async (req) => {
  const id = idOf(req);
  if (!id) return fail("bad id", 400);
  const b = await req.json().catch(() => null) as { channel?: PasteChannel; text?: string } | null;
  if (!b?.channel || !CHANNELS.has(b.channel)) return fail("channel must be whatsapp, linkedin_dm or instagram_dm", 400);
  if (!b.text?.trim()) return fail("paste the conversation first", 400);
  if (b.text.length > 400_000) return fail("that paste is too large — split it", 413);
  return ok(await pasteThread(id, b.channel, b.text, process.env.OWNER_NAME ?? "Adam Bjöörn"));
});
