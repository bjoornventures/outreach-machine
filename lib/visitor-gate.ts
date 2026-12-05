// Who is on a prospect's page? (10 Nov 2026) The tracker could not tell Adam from a prospect: all three "watched to 100%" events
// fell between his own edits to the page, and the calendar flag fired 1-2 s after opening. Nothing a prospect does is counted
// unless it passes here. Adam and Clientb sit in Bali, prospects never do, so an Indonesian visitor is us; link previews and
// crawlers announce themselves in the user agent.
import { isAuthed } from "@/lib/auth";

const BOT = /bot|crawl|spider|preview|facebookexternalhit|facebookcatalog|linkedinbot|slackbot|twitterbot|telegrambot|whatsapp|discordbot|skypeuripreview|embedly|quora link|pinterest|vkshare|w3c_validator|headless|phantom|lighthouse|pagespeed|gtmetrix|curl\/|wget\/|python-requests|go-http-client|axios\/|node-fetch|okhttp/i;

export type Visitor = { ok: true; country: string | null; ua: string } | { ok: false; why: "Adam" | "Bali" | "bot" | "preview"; country: string | null; ua: string };

/** Reads the request, says whether this visitor's events may count. `why` names the reason they don't. */
export async function visitorGate(req: Request): Promise<Visitor> {
  const h = req.headers;
  const ua = (h.get("user-agent") ?? "").slice(0, 200);
  const country = h.get("x-vercel-ip-country") ?? h.get("cf-ipcountry") ?? null;
  const url = new URL(req.url);
  if (url.searchParams.has("preview") || h.get("referer")?.includes("preview=1")) return { ok: false, why: "preview", country, ua };
  if (await isAuthed()) return { ok: false, why: "Adam", country, ua };
  if (country === "ID") return { ok: false, why: "Bali", country, ua };
  if (!ua || BOT.test(ua)) return { ok: false, why: "bot", country, ua };
  return { ok: true, country, ua };
}
