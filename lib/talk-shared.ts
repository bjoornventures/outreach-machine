// The names and shapes of Conversations, safe for the browser (the page and the box import these; lib/talk.ts has the database half).

export const TALK_ORDER = "What to answer ";

/** Where they wrote. `key` is the record's channel, `ch` the outreach machine's (null: not one of its platforms). */
export const TALK_CHANNELS = [
  { key: "email", label: "Email", ch: "email" },
  { key: "instagram_dm", label: "Instagram", ch: "instagram" },
  { key: "linkedin_dm", label: "LinkedIn", ch: "linkedin" },
  { key: "facebook_dm", label: "Facebook", ch: "facebook" },
  { key: "whatsapp", label: "WhatsApp", ch: "whatsapp" },
  { key: "sms", label: "SMS", ch: null },
  { key: "other", label: "Other", ch: null },
] as const;
export type TalkChannel = (typeof TALK_CHANNELS)[number]["key"];
export const isTalkChannel = (c: unknown): c is TalkChannel => TALK_CHANNELS.some((x) => x.key === c);
export const talkLabel = (c: string | null | undefined) => TALK_CHANNELS.find((x) => x.key === c)?.label ?? (c ? c.replace(/_dm$/, "") : "Other");
/**
 * Instagram's own label on a chat with more than one unread message ("2 new messages", "4+ new messages"): a count, never their words.
 * The machine reads the chat list without opening the chat, so that label is all it gets (16 Nov 2026: Brandco wrote twice after he booked,
 * Today quoted "2 new messages" as his answer and Adam had to ask what he wrote; Ludvig Sharp's two messages the day before, the same).
 */
export function countOnly(text: string | null | undefined): number | null {
  const m = (text ?? "").trim().match(/^(\d+)\+?\s+(?:new|unread|nya|olästa)\s+(?:messages?|meddelanden?)\.?$/i);
  return m ? Number(m[1]) : null;
}
/** The machine's platform name ("instagram") as the record's channel ("instagram_dm"). */
export const talkChannelOf = (ch: string | null | undefined): TalkChannel => TALK_CHANNELS.find((x) => x.ch === ch || x.key === ch)?.key ?? "other";

export interface TalkReply { id: string | null; to: string; channel: string; subject: string | null; cc: string | null; body: string; sent?: boolean }
export interface TalkAnswer {
  situation: string;
  todo: string[];
  replies: TalkReply[];
  status: "keep_going" | "booked" | "not_interested" | "wait" | "later";
  /** status later: the day to get back in touch, YYYY-MM-DD (11 Nov 2026) */
  later_until?: string | null;
  new_person: { name: string; email: string | null; role: string | null } | null;
  /** who answers (plan v2, 12 Nov 2026): "machine" = sent by the machine in his words, "adam" = his lane, on his moves list */
  lane?: "machine" | "adam";
  /** the kind of reply, from lib/answer-templates (thanks, praise, file, …) or "other" */
  kind?: string | null;
}
export interface TalkState {
  order_id: string; status: "running" | "done" | "failed"; error: string | null; at: string;
  they: { channel: string; body: string; at: string } | null; answer: TalkAnswer | null;
}
