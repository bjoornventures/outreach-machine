"use client";

// Add a person to the CRM: anyone Adam met, got referred, or decided to pursue. Name first, then
// every way to reach them in his order (WhatsApp, email, Instagram, LinkedIn, Facebook, YouTube,
// website), then other links worth reading, then notes. Pasted links are tidied on save: an
// Instagram profile URL becomes the handle.
//
// The scrape toggle still matters: a person with a LinkedIn or website scrape gets call prep and a
// concept grounded in real specifics; one without gets generic filler.

import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { Button } from "@/components/ui";
import { jpost } from "@/lib/clientapi";
import { parseLinkLines } from "@/lib/research-links-shared";
import { CONTACT_ORDER, normalizeContact } from "@/lib/contact-fields";

interface Props {
  onClose: () => void;
  onCreated: (id: string) => void;
}

const CHANNELS = ["whatsapp", "email", "instagram_handle", "linkedin_url", "facebook_url", "youtube_handle", "tiktok_handle", "website"] as const;
type FormChannel = (typeof CHANNELS)[number];

export default function AddProspectModal({ onClose, onCreated }: Props) {
  const [form, setForm] = useState({
    name: "",
    company: "",
    whatsapp: "",
    email: "",
    instagram_handle: "",
    linkedin_url: "",
    facebook_url: "",
    youtube_handle: "",
    tiktok_handle: "",
    website: "",
    links: "",
    notes: "",
    language: "" as "" | "sv" | "en",
    status: "new" as "new" | "value_given" | "call_booked",
    enrich: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const canEnrich = !!(form.linkedin_url.trim() || form.website.trim());

  async function submit() {
    if (!form.name.trim()) { setError("Name is required."); return; }
    setBusy(true);
    setError(null);
    try {
      const tidy = Object.fromEntries(CHANNELS.map((k) => [k, normalizeContact(k, form[k])])) as Record<FormChannel, string>;
      const res = await jpost<{ id: string; enrichError?: string | null }>("/api/prospects", {
        ...form,
        ...tidy,
        language: form.language || null,
        enrich: form.enrich && canEnrich,
        links: parseLinkLines(form.links),
      });
      if (res.enrichError) console.warn("[prospects] enrichment failed:", res.enrichError);
      onCreated(res.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t add them.");
    } finally {
      setBusy(false);
    }
  }

  const fieldMeta = (k: FormChannel) => CONTACT_ORDER.find((f) => f.key === k)!;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold text-[var(--text)]">Add person</h2>
          <button onClick={onClose} className="text-[var(--faint)] hover:text-[var(--text)] cursor-pointer"><X size={16} /></button>
        </div>

        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name *" value={form.name} onChange={(v) => set({ name: v })} placeholder="Emil Lang" autoFocus />
            <Field label="Company" value={form.company} onChange={(v) => set({ company: v })} placeholder="Their company" />
          </div>

          <div>
            <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Ways to reach them</div>
            <div className="grid grid-cols-2 gap-3">
              {CHANNELS.map((k) => {
                const m = fieldMeta(k);
                return (
                  <Field key={k} label={m.label} value={form[k]} placeholder={m.placeholder}
                    onChange={(v) => set({ [k]: v } as Partial<typeof form>)}
                    onBlur={() => set({ [k]: normalizeContact(k, form[k]) } as Partial<typeof form>)} />
                );
              })}
            </div>
          </div>

          <label className="block">
            <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[var(--dim)]">Other links</span>
            <textarea value={form.links} onChange={(e) => set({ links: e.target.value })} rows={3} spellCheck={false}
              placeholder={"One per line, optional label first:\nher podcast | https://…\nhttps://company.se/about"}
              className="w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--faint)] outline-none focus:border-[var(--ember)]" />
            <span className="mt-1 block text-[11px] text-[var(--faint)]">Read now and used in the call prep. You can add more later on their page.</span>
          </label>

          <label className="block">
            <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[var(--dim)]">Notes</span>
            <textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} rows={3}
              placeholder="How you know them, what you talked about, why they're worth pursuing"
              className="w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--faint)] outline-none focus:border-[var(--ember)]" />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[var(--dim)]">Language</span>
              <select value={form.language} onChange={(e) => set({ language: e.target.value as typeof form.language })}
                className="w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--ember)]">
                <option value="">Auto-detect</option>
                <option value="sv">Svenska</option>
                <option value="en">English</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-[var(--dim)]">Stage</span>
              <select value={form.status} onChange={(e) => set({ status: e.target.value as typeof form.status })}
                className="w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--ember)]">
                <option value="new">New</option>
                <option value="value_given">Value given</option>
                <option value="call_booked">Call booked</option>
              </select>
            </label>
          </div>

          <label className={`flex items-start gap-2 rounded-[10px] border p-3 ${canEnrich ? "border-[var(--line)] bg-[var(--bg)]" : "border-[var(--panel-2)] bg-[var(--bg)] opacity-60"}`}>
            <input type="checkbox" checked={form.enrich && canEnrich} disabled={!canEnrich}
              onChange={(e) => set({ enrich: e.target.checked })} className="mt-0.5 accent-[var(--ember)]" />
            <span className="text-[12px] leading-snug text-[var(--muted)]">
              <span className="font-medium text-[var(--text)]">Scrape their profile</span>
              <br />
              {canEnrich
                ? "Pulls their headline, about, posts and company from LinkedIn or the website. This is what makes the call prep and concept specific. About 30 seconds."
                : "Add a LinkedIn or website first."}
            </span>
          </label>
        </div>

        {error && <p className="mt-3 text-[12px] text-[var(--bad)]">{error}</p>}

        <div className="mt-4 flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={submit} busy={busy} disabled={!form.name.trim()}>
            {busy && form.enrich && canEnrich ? <><Loader2 size={13} className="animate-spin" /> Scraping…</> : "Add person"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, onBlur, placeholder, autoFocus }: {
  label: string; value: string; onChange: (v: string) => void; onBlur?: () => void; placeholder?: string; autoFocus?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--dim)]">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} onBlur={onBlur} placeholder={placeholder} spellCheck={false} autoFocus={autoFocus}
        className="w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--faint)] outline-none focus:border-[var(--ember)]" />
    </label>
  );
}
