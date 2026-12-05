"use client";

// Send the opener everywhere they can see it, in Adam's order (29 Oct 2026): "we're gonna start with
// email … then LinkedIn, Instagram, Facebook, WhatsApp … so that I need to do as little as possible."
//
// One row per channel; one press copies the right words and opens the right place:
//   Email     → Gmail compose on you@yourbrand.example, every address, subject and body filled in.
//               The Mac reads Gmail every 5 minutes and ticks Email itself once it went out.
//   LinkedIn  → their profile open; Connect WITHOUT a note (Adam: a note on an invite is "very salesy").
//               By hand on purpose: automating LinkedIn got the account restricted (lib/limits.ts).
//   Instagram → the DM on the clipboard, their DM thread open; the clip goes first as a video.
//   Facebook / WhatsApp / a community → the DM with the clip link, the chat open.
// Every press except Email ticks the channel (tap the tick to undo).

import { useState } from "react";
import { copyWords } from "@/lib/copy-words";
import { ArrowUpRight, Check, Copy, Download } from "lucide-react";
import { Button } from "@/components/hub";
import { timeAgo } from "@/components/tracking-ui";
import type { PersonRow } from "@/lib/people";

const GMAIL_USER = "you@yourbrand.example";
// the short clip link (app/c/[slug]); lib/value-page has the same rule but reads the db, so not here
const clipUrl = (slug: string) => `${(process.env.NEXT_PUBLIC_SITE_URL || "https://hub.yourbrand.example").replace(/\/+$/, "")}/c/${slug}`;

interface Row { key: string; label: string; hint: string; button: string; copy: string | null; href: string | null; tickOnOpen: boolean }

function rowsFor(r: PersonRow): Row[] {
  const v = r.value_plan;
  const dm = v.message?.body ?? "";
  const link = v.asset_url && v.page_slug ? clipUrl(v.page_slug) : null;
  const withLink = dm && link && !dm.includes(link) ? `${dm}\n\n${link}` : dm;
  const mails = [...new Set([r.email, ...(r.emails ?? [])].filter((x): x is string => !!x))];
  const email = v.channel_copy?.email;
  const out: Row[] = [];
  if (mails.length) {
    const href = email
      ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(GMAIL_USER)}&view=cm&fs=1&to=${encodeURIComponent(mails.join(","))}&su=${encodeURIComponent(email.subject)}`
      : `mailto:${mails.join(",")}`;
    out.push({ key: "email", label: "Email", hint: `${mails.join(", ")}${email ? "" : " · the email version is still being written"}`, button: "Open in Gmail", copy: email?.body ?? null, href, tickOnOpen: false });
  }
  if (r.linkedin_url) out.push({ key: "linkedin", label: "LinkedIn", hint: "Connect, no note. The clip follows once they accept.", button: "Open profile", copy: null, href: r.linkedin_url, tickOnOpen: true });
  if (r.instagram_handle) out.push({ key: "instagram", label: "Instagram", hint: `@${r.instagram_handle} · send the clip as a video first, then paste`, button: "Copy DM + open", copy: dm || null, href: `https://ig.me/m/${r.instagram_handle}`, tickOnOpen: true });
  if (r.facebook_url) {
    const user = r.facebook_url.match(/facebook\.com\/(?!profile\.php|people\/|p\/|groups\/)([\w.]+)\/?$/i)?.[1];
    out.push({ key: "facebook", label: "Facebook", hint: user ? `m.me/${user}` : "open the profile, then Message", button: "Copy DM + open", copy: withLink || null, href: user ? `https://m.me/${user}` : r.facebook_url, tickOnOpen: true });
  }
  if (r.whatsapp) out.push({ key: "whatsapp", label: "WhatsApp", hint: r.whatsapp, button: "Open with message", copy: null, href: `https://wa.me/${r.whatsapp.replace(/[^\d]/g, "")}${withLink ? `?text=${encodeURIComponent(withLink)}` : ""}`, tickOnOpen: true });
  for (const l of r.links ?? []) {
    if (!/skool|discord|circle|telegram|t\.me|facebook\.com\/groups|calendly|whop/i.test(l.url)) continue;
    out.push({ key: `link:${l.url}`, label: l.label, hint: "message them there", button: "Copy DM + open", copy: withLink || null, href: l.url, tickOnOpen: true });
  }
  return out;
}

export function SendPanel({ r, tick }: { r: PersonRow; tick: (key: string, on: boolean) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const sent = r.value_plan.sent_on ?? {};
  const rows = rowsFor(r);
  const v = r.value_plan;

  async function go(row: Row) {
    if (row.copy) { try { await copyWords(row.copy); setCopied(row.key); setTimeout(() => setCopied(null), 2000); } catch { /* the page still opens */ } }
    if (row.href) window.open(row.href, "_blank", "noopener");
    if (row.tickOnOpen && !sent[row.key]) { setBusy(row.key); try { await tick(row.key, true); } finally { setBusy(null); } }
  }

  if (!rows.length) return <div className="dim" style={{ fontSize: 13 }}>No way to reach them yet: add an email or a link above.</div>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      {v.asset_url && (
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <a className="btn small" href={`${v.asset_url}?download=${encodeURIComponent((r.full_name ?? "clip").replace(/\s+/g, "_"))}.mp4`}><Download size={13} /> Download the clip</a>
        </div>
      )}
      {rows.map((row) => {
        const at = sent[row.key];
        return (
          <div key={row.key} style={{ display: "grid", gridTemplateColumns: "92px 1fr auto", gap: 8, alignItems: "center", padding: "6px 0", borderTop: "1px solid var(--line)" }}>
            <div style={{ fontWeight: 600, fontSize: 13 }}>{row.label}</div>
            <div className="dim" style={{ fontSize: 12, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={row.hint}>{row.hint}</div>
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {at ? (
                <button type="button" className="chip on" disabled={busy === row.key} onClick={async () => { setBusy(row.key); try { await tick(row.key, false); } finally { setBusy(null); } }}
                  title="Sent: tap to undo" style={{ borderColor: "var(--good)", color: "var(--good)" }}>
                  <Check size={12} /> {row.key === "linkedin" ? "Invited" : "Sent"} <span className="dim" style={{ marginLeft: 4 }}>{timeAgo(at)}</span>
                </button>
              ) : !row.tickOnOpen ? (
                <button type="button" className="chip" disabled={busy === row.key} onClick={async () => { setBusy(row.key); try { await tick(row.key, true); } finally { setBusy(null); } }} title="Ticks itself within 5 minutes of sending from Gmail">Mark sent</button>
              ) : null}
              <Button small variant={at ? undefined : "primary"} onClick={() => void go(row)} disabled={busy === row.key}>
                {copied === row.key ? <><Check size={13} /> Copied</> : <>{row.copy ? <Copy size={13} /> : null}{row.button}<ArrowUpRight size={12} /></>}
              </Button>
            </div>
          </div>
        );
      })}
      {v.reply && (
        <div className="banner info" style={{ marginTop: 6, whiteSpace: "pre-wrap" }}>
          <b>They replied by {v.reply.channel}</b> {timeAgo(v.reply.at)}:{"\n"}{v.reply.snippet}
        </div>
      )}
    </div>
  );
}
