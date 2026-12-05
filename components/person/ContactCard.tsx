"use client";

// Every way to reach them, editable in place, in Adam's order. Each box saves on blur or Enter,
// normalises what was pasted (an Instagram URL becomes the handle, "00 46…" becomes "+46…"), and
// grows an "open" link the moment it has a value.

import { useState } from "react";
import { Check, ExternalLink, Loader2 } from "lucide-react";
import { CONTACT_ORDER, contactLinks, normalizeContact, type ContactFields, type ContactKey, type OtherLink } from "@/lib/contact-fields";
import { EmailsField, OtherLinksField } from "@/components/people/LinksEditor";

export default function ContactCard({ account, patch, compact = false }: {
  account: ContactFields & { emails?: string[] | null; links?: OtherLink[] | null };
  patch: (b: Record<string, unknown>) => Promise<void>;
  compact?: boolean;
}) {
  const links = Object.fromEntries(contactLinks(account).map((l) => [l.key, l.href])) as Partial<Record<ContactKey, string>>;
  const fields = compact ? CONTACT_ORDER.slice(0, 5) : CONTACT_ORDER;
  return (
    <div className="panel p-5">
      <div className="flex items-baseline justify-between gap-3">
        <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Ways to reach them</div>
        <span className="text-[11px] text-[var(--faint)]">Paste a link or a handle, it is tidied on save</span>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <ContactField key={f.key} field={f.key} label={f.label} placeholder={f.placeholder}
            value={(account[f.key] as string | null) ?? ""} href={links[f.key]}
            onSave={(v) => patch({ [f.key]: v || null })} />
        ))}
      </div>
      {/* 0054: a second address (support@, the assistant) and links with no field of their own. */}
      {!compact && (
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <EmailsField label="More emails" values={account.emails ?? []} onSave={(emails) => patch({ emails })} />
          <OtherLinksField values={account.links ?? []} onSave={(links) => patch({ links })} />
        </div>
      )}
    </div>
  );
}

function ContactField({ field, label, value, placeholder, href, onSave }: {
  field: ContactKey; label: string; value: string; placeholder?: string; href?: string; onSave: (v: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  // Adjust-during-render: when the saved value changes underneath, the box follows it.
  if (synced !== value) { setSynced(value); setDraft(value); }

  async function commit() {
    const next = normalizeContact(field, draft);
    if (next === (value ?? "").trim()) { setDraft(next); return; }
    setState("saving");
    setDraft(next);
    await onSave(next);
    setState("saved");
    setTimeout(() => setState("idle"), 1500);
  }

  return (
    <label className="block">
      <span className="mb-1 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--dim)]">
        {label}
        {state === "saving" && <Loader2 size={10} className="animate-spin text-[var(--faint)]" />}
        {state === "saved" && <Check size={10} className="text-[var(--good)]" />}
        {href && state === "idle" && (
          <a href={href} target={href.startsWith("http") ? "_blank" : undefined} rel="noreferrer" title={`Open ${label}`}
            className="ml-auto inline-flex items-center gap-1 normal-case tracking-normal text-[var(--ember-ink)] hover:underline">
            open <ExternalLink size={10} />
          </a>
        )}
      </span>
      <input value={draft} placeholder={placeholder} spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        className="w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--bg)] px-3 py-2 text-[13.5px] text-[var(--text)] placeholder:text-[var(--faint)] outline-none focus:border-[var(--ember)]" />
    </label>
  );
}
