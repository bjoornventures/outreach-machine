import type { Account, DataSource } from "@/lib/tracking-types";
import type { Connector, MetricPoint } from "./types";
import { today } from "./types";

/**
 * Member count from the public t.me/<channel> preview page — no bot token, no
 * login. The count sits in the page as e.g. "12 345 members" / "312 subscribers".
 * If Telegram changes the page format, last_error surfaces on the source chip;
 * the Bot API (getChatMemberCount, needs the bot in the channel) is the upgrade path.
 */
async function fetchMemberCount(channel: string): Promise<number> {
  const clean = channel.replace(/^https?:\/\/t\.me\//, "").replace(/^@/, "").replace(/\/$/, "");
  const res = await fetch(`https://t.me/${clean}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
  });
  if (!res.ok) throw new Error(`t.me returned ${res.status}`);
  const html = await res.text();

  const m =
    html.match(/([\d\s ,.]+)\s*(?:members|subscribers)/i) ??
    html.match(/tgme_page_extra">([\d\s ,.]+)/);
  if (!m) throw new Error("member count not found on t.me page");
  const n = parseInt(m[1].replace(/[^\d]/g, ""), 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`could not parse member count from "${m[1]}"`);
  return n;
}

export const telegramConnector: Connector = {
  type: "telegram",
  label: "Telegram",
  metrics: ["members"],
  configFields: [{ key: "channel", label: "Channel", placeholder: "t.me/… or @handle" }],

  async sync(source: DataSource, account: Account): Promise<MetricPoint[]> {
    const channel = source.config.channel || account.telegram_channel;
    if (!channel) throw new Error("no Telegram channel configured");
    const members = await fetchMemberCount(channel);
    return [{ metric: "members", value: members, capturedOn: today() }];
  },
};
