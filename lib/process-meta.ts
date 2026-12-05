// What the machine does with a keyed step (client acquisition), for the Processes page. Pure: client-safe.
export const FEEDS: Record<string, string | null> = {
  find: "the sourcer's research prompt (nightly)", qualify: "the sourcer's checks", contact: "the channel finder", clip: "the moment picker", leaks: "the leak review",
  message: "the first message (template) and the email", email: "the email", send: null, followups: "the follow-up writer",
  reply: "the Loom pointers", steps: "the steps writer", call: null,
};
/** The Pipeline column a keyed step lives in: the "here now" count. */
export const COLUMN: Record<string, "making" | "ready" | "sent" | "replied"> = { clip: "making", message: "ready", email: "ready", send: "ready", followups: "sent", reply: "replied" };
export const DEFAULT_FLOORS = { min_revenue_sek: 2_000_000, min_audience: 5_000, min_revenue_usd: 200_000, min_audience_en: 5_000, max_audience_en: 100_000 };
