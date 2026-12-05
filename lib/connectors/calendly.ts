import type { Account, DataSource } from "@/lib/tracking-types";
import type { Connector, MetricPoint } from "./types";
import { today } from "./types";

/**
 * Calendly — booked calls (the top of the agency funnel). Needs a Personal Access
 * Token (calendly.com → Integrations → API & webhooks). Metrics: calls booked in the
 * last 30 days and calls upcoming. Token from the source config or CALENDLY_TOKEN env.
 */
async function calendlyGet<T>(url: string, token: string): Promise<T> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  if (!res.ok) throw new Error(`Calendly ${res.status}`);
  return (await res.json()) as T;
}

export const calendlyConnector: Connector = {
  type: "calendly",
  label: "Calendly (booked calls)",
  metrics: ["calls_booked_30d", "calls_upcoming"],
  configFields: [{ key: "token", label: "Personal Access Token", placeholder: "eyJ… (Calendly API key)" }],

  async sync(source: DataSource, _account: Account): Promise<MetricPoint[]> {
    const token = source.config.token || process.env.CALENDLY_TOKEN;
    if (!token) throw new Error("no Calendly token (set it on the source or CALENDLY_TOKEN)");

    const me = await calendlyGet<{ resource: { uri: string } }>("https://api.calendly.com/users/me", token);
    const user = me.resource.uri;
    const now = new Date();
    const iso = (d: Date) => d.toISOString();
    const monthAgo = new Date(now.getTime() - 30 * 86400000);
    const monthAhead = new Date(now.getTime() + 60 * 86400000);

    const past = await calendlyGet<{ collection: unknown[] }>(
      `https://api.calendly.com/scheduled_events?user=${encodeURIComponent(user)}&min_start_time=${iso(monthAgo)}&max_start_time=${iso(now)}&count=100&status=active`,
      token
    );
    const upcoming = await calendlyGet<{ collection: unknown[] }>(
      `https://api.calendly.com/scheduled_events?user=${encodeURIComponent(user)}&min_start_time=${iso(now)}&max_start_time=${iso(monthAhead)}&count=100&status=active`,
      token
    );

    const d = today();
    return [
      { metric: "calls_booked_30d", value: past.collection.length, capturedOn: d },
      { metric: "calls_upcoming", value: upcoming.collection.length, capturedOn: d },
    ];
  },
};
