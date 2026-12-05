"use client";

// The header chip row: every way to reach them, in order, each one a real link.

// lucide 1.x dropped the brand marks, so each channel gets a plain glyph instead.
import { AtSign, Briefcase, Globe, Mail, MessageCircle, Music2, Phone, Play, Send, ThumbsUp, type LucideIcon } from "lucide-react";
import { contactLinks, type ContactFields, type ContactKey } from "@/lib/contact-fields";

const ICON: Record<ContactKey, LucideIcon> = {
  whatsapp: MessageCircle, email: Mail, instagram_handle: AtSign, linkedin_url: Briefcase, facebook_url: ThumbsUp,
  youtube_handle: Play, tiktok_handle: Music2, website: Globe, phone: Phone, telegram_channel: Send,
};

export default function ContactLinks({ account, className = "" }: { account: ContactFields; className?: string }) {
  const links = contactLinks(account);
  if (links.length === 0) return <span className={`text-[12px] text-[var(--faint)] ${className}`}>No way to reach them yet. Add one below.</span>;
  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {links.map((l) => {
        const Icon = ICON[l.key];
        return (
          <a key={l.key} href={l.href} target={l.href.startsWith("http") ? "_blank" : undefined} rel="noreferrer" title={`${l.label}: ${l.display}`}
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--line)] bg-[var(--panel-2)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:border-[var(--ember)] hover:text-[var(--text)]">
            <Icon size={12} /> {l.display}
          </a>
        );
      })}
    </div>
  );
}
