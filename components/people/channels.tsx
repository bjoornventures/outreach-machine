"use client";

// The channel row: one small icon per way to reach a person, each a real link.
// lucide 1.x ships no brand marks, so LinkedIn / Instagram / YouTube are drawn here in the same
// 1.8 stroke so the row reads as one set.

import { Mail, MessageCircle, Phone, Globe, Music2, Link2, AtSign } from "lucide-react";
import type { PersonRow } from "@/lib/people";

const S = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export const LinkedInIcon = () => (
  <svg {...S}><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M8 10v7M8 7.5v.01M12 17v-4a2.5 2.5 0 0 1 5 0v4M12 10v7" /></svg>
);
export const InstagramIcon = () => (
  <svg {...S}><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><path d="M17.5 6.5v.01" /></svg>
);
export const YouTubeIcon = () => (
  <svg {...S}><rect x="2.5" y="5" width="19" height="14" rx="4" /><path d="M10 9l5 3-5 3z" /></svg>
);

export const FacebookIcon = () => (
  <svg {...S}><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M15 8h-1.5A2.5 2.5 0 0 0 11 10.5V21M9 13h5" /></svg>
);

export type ChannelKey = "email" | "linkedin" | "instagram" | "whatsapp" | "phone" | "youtube" | "tiktok" | "x" | "website" | "facebook" | `link:${string}`;

type ChannelPerson = Pick<PersonRow, "email" | "linkedin_url" | "instagram_handle" | "whatsapp" | "phone" | "youtube_url" | "tiktok_handle" | "website">
  & Partial<Pick<PersonRow, "facebook_url" | "emails" | "links" | "x_handle">>;

export function channelLinks(p: ChannelPerson) {
  const out: { key: ChannelKey; label: string; href: string; value: string; Icon: () => React.JSX.Element }[] = [];
  const mails = [...new Set([p.email, ...(p.emails ?? [])].filter((x): x is string => !!x))];
  if (mails.length) out.push({ key: "email", label: mails.length > 1 ? `Email (${mails.length})` : "Email", href: `mailto:${mails.join(",")}`, value: mails.join(", "), Icon: () => <Mail /> });
  if (p.linkedin_url) out.push({ key: "linkedin", label: "LinkedIn", href: p.linkedin_url, value: p.linkedin_url.replace(/^https?:\/\/(www\.)?linkedin\.com\/in\//, "").replace(/\/$/, ""), Icon: LinkedInIcon });
  if (p.instagram_handle) out.push({ key: "instagram", label: "Instagram", href: `https://instagram.com/${p.instagram_handle}`, value: `@${p.instagram_handle}`, Icon: InstagramIcon });
  if (p.whatsapp) out.push({ key: "whatsapp", label: "WhatsApp", href: `https://wa.me/${p.whatsapp.replace(/[^\d]/g, "")}`, value: p.whatsapp, Icon: () => <MessageCircle /> });
  if (p.phone && p.phone !== p.whatsapp) out.push({ key: "phone", label: "Phone", href: `tel:${p.phone}`, value: p.phone, Icon: () => <Phone /> });
  if (p.youtube_url) out.push({ key: "youtube", label: "YouTube", href: p.youtube_url, value: p.youtube_url.replace(/^https?:\/\/(www\.)?youtube\.com\//, ""), Icon: YouTubeIcon });
  if (p.tiktok_handle) out.push({ key: "tiktok", label: "TikTok", href: `https://tiktok.com/@${p.tiktok_handle}`, value: `@${p.tiktok_handle}`, Icon: () => <Music2 /> });
  if (p.x_handle) out.push({ key: "x", label: "X", href: `https://x.com/${p.x_handle}`, value: `@${p.x_handle}`, Icon: () => <AtSign /> });
  if (p.facebook_url) out.push({ key: "facebook", label: "Facebook", href: p.facebook_url.startsWith("http") ? p.facebook_url : `https://${p.facebook_url}`, value: p.facebook_url.replace(/^https?:\/\/(www\.)?facebook\.com\//, "").replace(/\/$/, ""), Icon: FacebookIcon });
  if (p.website) out.push({ key: "website", label: "Website", href: p.website.startsWith("http") ? p.website : `https://${p.website}`, value: p.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""), Icon: () => <Globe /> });
  for (const l of p.links ?? []) out.push({ key: `link:${l.url}`, label: l.label, href: l.url, value: l.label, Icon: () => <Link2 /> });
  return out;
}

/** Compact: icons only (the list). */
export function ChannelIcons({ person }: { person: ChannelPerson }) {
  const links = channelLinks(person);
  if (!links.length) return <span className="dim">—</span>;
  return (
    <span className="channel-icons">
      {links.map((l) => (
        <a key={l.key} href={l.href} target={l.key === "email" || l.key === "phone" ? undefined : "_blank"} rel="noreferrer" title={`${l.label}: ${l.value}`} onClick={(e) => e.stopPropagation()} aria-label={l.label}>
          <l.Icon />
        </a>
      ))}
    </span>
  );
}

/** Full: icon + value (the person header). */
export function ChannelRow({ person }: { person: ChannelPerson }) {
  const links = channelLinks(person);
  if (!links.length) return <span className="dim" style={{ fontSize: 13 }}>No channels yet. Press Edit to add one.</span>;
  return (
    <div className="channel-row">
      {links.map((l) => (
        <a key={l.key} href={l.href} target={l.key === "email" || l.key === "phone" ? undefined : "_blank"} rel="noreferrer" className="chip" title={l.label}>
          <l.Icon /><span>{l.value}</span>
        </a>
      ))}
    </div>
  );
}
