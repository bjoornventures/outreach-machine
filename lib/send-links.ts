// The link that opens the right chat for one person. One place, for Send today and the Looms tab.
import { communityOf, type Ch } from "@/lib/cadence";
import { sendAddresses } from "@/lib/contact-gaps";
import { FB_SYSTEM_PATHS } from "@/lib/page-steps";

const GMAIL_USER = "you@yourbrand.example";

export const mailsOf = (r: Record<string, unknown>): string[] =>
  sendAddresses([...new Set([r.email as string | null, ...((r.emails as string[] | null) ?? [])].filter(Boolean) as string[])], r.full_name as string | null);

export const gmailThreadLink = (threadId: string) => `https://mail.google.com/mail/?authuser=${encodeURIComponent(GMAIL_USER)}#all/${threadId}`;

/**
 * Gmail opens with the address and subject, EMPTY on purpose: with the words pre-filled Gmail leaves out his signature and the link stays plain text
 * (4 Nov 2026, tried both). The button copies the words with a real link (lib/copy-words); he presses ⌘V under the signature Gmail puts in.
 */
export function chatLinks(r: Record<string, unknown>) {
  const mails = mailsOf(r);
  // a reply opens the thread of their first email, once the Mac has found it (lib/value-mail): he presses Reply and his signature is there. A compose window with "Re:" would be a new email.
  const thread = (r.value_plan as { gmail_thread?: string } | null | undefined)?.gmail_thread;
  const wa = String(r.whatsapp ?? "").replace(/[^\d]/g, "");
  const fbUser = String(r.facebook_url ?? "").match(/facebook\.com\/(?!profile\.php|people\/|p\/|groups\/|share\/)([\w.]+)\/?$/i)?.[1];
  return (ch: Ch, w: { subject?: string | null; body?: string | null }): string | null => ({
    email: thread && /^re:/i.test(w.subject ?? "") ? gmailThreadLink(thread) : mails.length ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(GMAIL_USER)}&view=cm&fs=1&to=${encodeURIComponent(mails.join(","))}&su=${encodeURIComponent(w.subject ?? "")}` : null,
    instagram: r.instagram_handle ? `https://ig.me/m/${r.instagram_handle}` : null,
    linkedin: (r.linkedin_url as string) ?? null,
    // facebook.com/settings or /adpreferences on a card is Facebook's own page, never theirs (20 Nov 2026): no chat to open
    facebook: fbUser ? (FB_SYSTEM_PATHS.includes(fbUser.toLowerCase()) ? null : `https://m.me/${fbUser}`) : ((r.facebook_url as string) ?? null),
    whatsapp: wa ? `https://wa.me/${wa}${w.body ? `?text=${encodeURIComponent(w.body)}` : ""}` : null,
    // X: their profile, then Message (a DM link needs their numeric id)
    x: r.x_handle ? `https://x.com/${r.x_handle}` : null,
    other: communityOf(r.links as { url: string }[] | null)?.url ?? null,
  })[ch];
}
