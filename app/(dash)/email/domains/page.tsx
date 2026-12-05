"use client";

import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2, Mail, Globe, Settings2, CheckCircle2, XCircle } from "lucide-react";
import { StatTile } from "@/components/tracking-ui";
import { mailboxCurrentCap, mailboxSecretEnv, warmupProgress, type DomainWithCapacity, type EmailMailbox, type EmailStatus } from "@/lib/email";

const STATUS_COLORS: Record<EmailStatus, string> = {
  pending: "text-[var(--dim)] border-[var(--line)] bg-[var(--panel-2)]",
  warming: "text-[#F59E0B] border-[#F59E0B]/30 bg-[#F59E0B]/10",
  active:  "text-[#34D399] border-[#34D399]/30 bg-[#34D399]/10",
  paused:  "text-[#EF4444] border-[#EF4444]/30 bg-[#EF4444]/10",
};
const STATUSES: EmailStatus[] = ["pending", "warming", "active", "paused"];

/**
 * The mailboxes the live email sender uses: the ones named on the Send step (numbers.mailboxes), the same list
 * lib/value-send.ts reads. The rest still get a warm-up cap here but send nothing (7 Nov 2026: "Safe sends / day"
 * counted all of them). null = that list couldn't be read, so every mailbox counts, as before.
 */
type UsedSet = Set<string> | null;
const isUsed = (used: UsedSet, email: string) => !used || used.has(email.toLowerCase());

export default function DomainsPage() {
  const [domains, setDomains] = useState<DomainWithCapacity[]>([]);
  const [totals, setTotals] = useState({ current: 0, target: 0, mailboxes: 0 });
  const [used, setUsed] = useState<UsedSet>(null);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [res, pb] = await Promise.all([fetch("/api/email/domains"), fetch("/api/playbook").catch(() => null)]);
      if (pb?.ok) {
        const d = (await pb.json().catch(() => ({}))) as { rows?: Record<string, { numbers?: { mailboxes?: string[] } }> };
        const list = d.rows?.send?.numbers?.mailboxes;
        // no list on the Send step = the sender uses none (lib/value-send.ts reads `mailboxes ?? []`)
        setUsed(new Set((Array.isArray(list) ? list : []).map((m) => String(m).toLowerCase())));
      }
      if (res.ok) {
        const d = await res.json();
        setDomains(d.domains ?? []);
        setTotals(d.totals ?? { current: 0, target: 0, mailboxes: 0 });
      }
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // Only the mailboxes the sender uses count toward what can go out a day.
  const allBoxes = domains.flatMap((d) => d.mailboxes);
  const usedBoxes = allBoxes.filter((m) => isUsed(used, m.email));
  const shown = used ? {
    current: usedBoxes.reduce((n, m) => n + mailboxCurrentCap(m), 0),
    target: usedBoxes.filter((m) => m.status !== "paused").reduce((n, m) => n + m.target_daily, 0),
  } : totals;

  return (
    <div className="fade-in">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h1 className="page-title">Email domains</h1>
          <p className="mt-0.5 text-xs text-[var(--dim)]">Your sending domains, mailboxes, and how much you can safely send today.</p>
        </div>
        <button onClick={() => setAddOpen(true)} className="inline-flex items-center gap-1.5 rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] cursor-pointer">
          <Plus size={13} /> Add domain
        </button>
      </div>

      <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Safe sends / day" value={String(shown.current)} hint={used ? "today, mailboxes in use" : "today, given warm-up"} />
        <StatTile label="Target / day" value={String(shown.target)} hint="at full warm-up" />
        <StatTile label="Domains" value={String(domains.length)} />
        <StatTile label="Mailboxes" value={String(totals.mailboxes)} hint={used ? `${usedBoxes.length} in use` : undefined} />
      </div>

      {loading ? (
        <div className="mt-12 text-center text-sm text-[var(--faint)] pulse-soft">Loading…</div>
      ) : domains.length === 0 ? (
        <div className="mt-10 rounded-[14px] border border-dashed border-[var(--line)] p-10 text-center">
          <p className="text-sm text-[var(--dim)]">No domains yet.</p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[var(--faint)]">Add your first sending domain (e.g. bjoorn-ventures.com), then add mailboxes and start warming them up. Capacity ramps automatically as each mailbox ages.</p>
          <button onClick={() => setAddOpen(true)} className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-xs text-[var(--text)] hover:border-[var(--ember)] cursor-pointer">
            <Plus size={13} /> Add domain
          </button>
        </div>
      ) : (
        <div className="mt-6 space-y-3">
          {domains.map((d) => <DomainCard key={d.id} domain={d} used={used} onChange={load} />)}
        </div>
      )}

      {addOpen && <AddDomainModal onClose={() => setAddOpen(false)} onAdded={() => { setAddOpen(false); void load(); }} />}
    </div>
  );
}

function DomainCard({ domain: d, used, onChange }: { domain: DomainWithCapacity; used: UsedSet; onChange: () => Promise<void> }) {
  const [addMb, setAddMb] = useState(false);
  const pct = Math.round(warmupProgress(d.status, d.warmup_started_on) * 100);
  const inUse = d.mailboxes.filter((m) => isUsed(used, m.email));
  const cap = used ? inUse.reduce((n, m) => n + mailboxCurrentCap(m), 0) : d.current_daily_cap;
  const target = used ? inUse.filter((m) => m.status !== "paused").reduce((n, m) => n + m.target_daily, 0) : d.target_daily_cap;

  async function patchDomain(patch: Record<string, unknown>) {
    await fetch(`/api/email/domains/${d.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
    await onChange();
  }
  async function removeDomain() {
    if (!confirm(`Delete ${d.domain} and its mailboxes?`)) return;
    await fetch(`/api/email/domains/${d.id}`, { method: "DELETE" });
    await onChange();
  }

  return (
    <div className="rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-5">
      <div className="flex flex-wrap items-center gap-3">
        <Globe size={15} className="text-[var(--ember)]" />
        <span className="text-sm font-medium text-[var(--text)]">{d.domain}</span>
        {d.provider && <span className="rounded bg-[var(--panel-2)] px-1.5 py-0.5 text-[10px] text-[var(--dim)]">{d.provider}</span>}
        <select value={d.status} onChange={(e) => void patchDomain({ status: e.target.value })}
          className={`rounded-full border px-2 py-0.5 text-[11px] cursor-pointer focus:outline-none ${STATUS_COLORS[d.status]}`}>
          {STATUSES.map((s) => <option key={s} value={s} className="bg-[var(--panel-2)] text-[var(--text)]">{s}</option>)}
        </select>
        <div className="ml-auto flex items-center gap-4 text-xs">
          <span className="tabular-nums text-[var(--text)]"><span className="text-[#34D399]">{cap}</span><span className="text-[var(--faint)]"> / {target} per day</span></span>
          {d.warmup_day !== null && d.status === "warming" && <span className="text-[11px] text-[var(--dim)]">warm-up day {d.warmup_day}</span>}
          <button onClick={() => void removeDomain()} className="text-[var(--faint)] hover:text-[#EF4444] cursor-pointer" title="Delete domain"><Trash2 size={13} /></button>
        </div>
      </div>

      {d.status === "warming" && (
        <div className="mt-3 h-1 w-full overflow-hidden rounded-full bg-[var(--bg)]">
          <div className="h-full rounded-full bg-[#F59E0B]" style={{ width: `${pct}%` }} />
        </div>
      )}

      <div className="mt-4 space-y-1.5">
        {d.mailboxes.length === 0 && <p className="text-xs text-[var(--faint)]">No mailboxes yet.</p>}
        {d.mailboxes.map((m) => <MailboxRow key={m.id} mb={m} inUse={isUsed(used, m.email)} onChange={onChange} />)}
      </div>

      {addMb ? (
        <AddMailboxForm domainId={d.id} defaultTarget={d.target_daily_per_mailbox} onClose={() => setAddMb(false)} onAdded={() => { setAddMb(false); void onChange(); }} />
      ) : (
        <button onClick={() => setAddMb(true)} className="mt-3 inline-flex items-center gap-1 text-[11px] text-[var(--ember)] hover:underline cursor-pointer">
          <Plus size={11} /> Add mailbox
        </button>
      )}
    </div>
  );
}

function MailboxRow({ mb, inUse, onChange }: { mb: EmailMailbox; inUse: boolean; onChange: () => Promise<void> }) {
  const cap = mailboxCurrentCap(mb);
  const [open, setOpen] = useState(false);
  async function patch(p: Record<string, unknown>) {
    await fetch(`/api/email/mailboxes/${mb.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    await onChange();
  }
  async function remove() {
    await fetch(`/api/email/mailboxes/${mb.id}`, { method: "DELETE" });
    await onChange();
  }
  return (
    <div className="rounded-lg border border-[var(--panel-2)] bg-[var(--panel-2)]">
      <div className="flex items-center gap-3 px-3 py-2">
        <Mail size={12} className="text-[var(--faint)]" />
        <span className="text-xs text-[var(--text)]">{mb.email}</span>
        {mb.sender_name && <span className="text-[11px] text-[var(--faint)]">({mb.sender_name})</span>}
        <select value={mb.status} onChange={(e) => void patch({ status: e.target.value, warmup_started_on: e.target.value === "warming" && !mb.warmup_started_on ? new Date().toISOString().slice(0, 10) : mb.warmup_started_on })}
          className={`rounded border px-1.5 py-0.5 text-[10px] cursor-pointer focus:outline-none ${STATUS_COLORS[mb.status]}`}>
          {STATUSES.map((s) => <option key={s} value={s} className="bg-[var(--panel-2)] text-[var(--text)]">{s}</option>)}
        </select>
        {!inUse && (
          <span className="rounded border border-[var(--line)] px-1.5 py-0.5 text-[10px] text-[var(--faint)]"
            title="The email sender doesn't use this one. It sends nothing, so it isn't in Safe sends / day.">
            not used
          </span>
        )}
        <span className={`ml-auto text-[11px] tabular-nums ${inUse ? "" : "opacity-40"}`}><span className="text-[#34D399]">{cap}</span><span className="text-[var(--faint)]"> / {mb.target_daily}</span></span>
        <button onClick={() => setOpen((o) => !o)} className={`cursor-pointer ${open ? "text-[var(--ember)]" : "text-[var(--faint)] hover:text-[var(--text)]"}`} title="SMTP / IMAP config"><Settings2 size={13} /></button>
        <button onClick={() => void remove()} className="text-[var(--faint)] hover:text-[#EF4444] cursor-pointer" title="Delete mailbox"><Trash2 size={12} /></button>
      </div>
      {open && <MailboxConfig mb={mb} onSave={patch} />}
    </div>
  );
}

function MailboxConfig({ mb, onSave }: { mb: EmailMailbox; onSave: (p: Record<string, unknown>) => Promise<void> }) {
  const [f, setF] = useState({
    smtp_host: mb.smtp_host ?? "smtppro.zoho.com", smtp_port: String(mb.smtp_port ?? 465),
    imap_host: mb.imap_host ?? "imappro.zoho.com", imap_port: String(mb.imap_port ?? 993),
    secret_env: mb.secret_env ?? "", reply_to: mb.reply_to ?? "", target_daily: String(mb.target_daily),
  });
  const [saving, setSaving] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; error?: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const input = "w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-[11px] text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none";
  const label = "block text-[10px] uppercase tracking-wide text-[var(--faint)]";
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const derivedEnv = mailboxSecretEnv({ email: mb.email, secret_env: f.secret_env || null });

  async function save() {
    setSaving(true);
    try {
      await onSave({
        smtp_host: f.smtp_host, smtp_port: Number(f.smtp_port), imap_host: f.imap_host, imap_port: Number(f.imap_port),
        secret_env: f.secret_env || null, reply_to: f.reply_to || null, target_daily: Number(f.target_daily) || 40,
      });
    } finally { setSaving(false); }
  }
  async function runTest() {
    setTesting(true); setTest(null);
    try {
      const res = await fetch(`/api/email/mailboxes/${mb.id}/verify`, { method: "POST" });
      const d = await res.json().catch(() => ({}));
      setTest(res.ok ? d : { ok: false, error: d.error ?? "failed" });
    } catch (e) { setTest({ ok: false, error: e instanceof Error ? e.message : "failed" }); } finally { setTesting(false); }
  }

  return (
    <div className="border-t border-[var(--panel-2)] px-3 py-3">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <label className={label}>SMTP host<input value={f.smtp_host} onChange={set("smtp_host")} className={input} /></label>
        <label className={label}>SMTP port<input value={f.smtp_port} onChange={set("smtp_port")} className={input} /></label>
        <label className={label}>IMAP host<input value={f.imap_host} onChange={set("imap_host")} className={input} /></label>
        <label className={label}>IMAP port<input value={f.imap_port} onChange={set("imap_port")} className={input} /></label>
        <label className={label}>Target / day<input value={f.target_daily} onChange={set("target_daily")} className={input} /></label>
        <label className={label}>Reply-To (optional)<input value={f.reply_to} onChange={set("reply_to")} placeholder="you@yourbrand.example" className={input} /></label>
        <label className={`${label} md:col-span-2`}>App-password env var<input value={f.secret_env} onChange={set("secret_env")} placeholder={derivedEnv} className={input} /></label>
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-[var(--faint)]">
        Put the Zoho <span className="text-[var(--dim)]">app password</span> in <code className="rounded bg-[var(--panel-2)] px-1 text-[var(--ember)]">{derivedEnv}</code> in <code className="text-[var(--dim)]">.env.local</code> — never in the dashboard. Then Test to confirm the SMTP login.
      </p>
      <div className="mt-3 flex items-center gap-2">
        <button onClick={() => void save()} disabled={saving} className="rounded-full bg-[var(--blue)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-50 cursor-pointer">{saving ? "Saving…" : "Save"}</button>
        <button onClick={() => void runTest()} disabled={testing} className="rounded-md border border-[var(--line)] px-2.5 py-1.5 text-[11px] text-[var(--text)] hover:border-[var(--ember)] disabled:opacity-50 cursor-pointer">{testing ? "Testing…" : "Test SMTP"}</button>
        {test && (test.ok
          ? <span className="inline-flex items-center gap-1 text-[11px] text-[#34D399]"><CheckCircle2 size={12} /> Login OK</span>
          : <span className="inline-flex items-center gap-1 text-[11px] text-[#EF4444]"><XCircle size={12} /> {test.error}</span>)}
      </div>
    </div>
  );
}

function AddMailboxForm({ domainId, defaultTarget, onClose, onAdded }: { domainId: string; defaultTarget: number; onClose: () => void; onAdded: () => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [target, setTarget] = useState(String(defaultTarget));
  const [saving, setSaving] = useState(false);
  const input = "rounded-md border border-[var(--line)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) return;
    setSaving(true);
    try {
      await fetch("/api/email/mailboxes", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ domain_id: domainId, email, sender_name: name || null, target_daily: Number(target) || 40 }) });
      onAdded();
    } finally { setSaving(false); }
  }
  return (
    <form onSubmit={submit} className="mt-3 flex flex-wrap items-center gap-2">
      <input autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@domain.com" className={`flex-1 ${input}`} />
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Sender name" className={`w-32 ${input}`} />
      <input type="number" min="1" value={target} onChange={(e) => setTarget(e.target.value)} title="Target sends/day" className={`w-20 ${input}`} />
      <button type="submit" disabled={saving} className="rounded-full bg-[var(--blue)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-50 cursor-pointer">Add</button>
      <button type="button" onClick={onClose} className="text-[11px] text-[var(--faint)] hover:text-[var(--text)] cursor-pointer">Cancel</button>
    </form>
  );
}

function AddDomainModal({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const [form, setForm] = useState({ domain: "", provider: "", target_daily_per_mailbox: "40", notes: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const input = "mt-1 block w-full rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--faint)] focus:border-[var(--ember)] focus:outline-none";
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true); setError(null);
    try {
      const res = await fetch("/api/email/domains", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...form, target_daily_per_mailbox: Number(form.target_daily_per_mailbox) || 40 }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error ?? "Failed"); }
      onAdded();
    } catch (e) { setError(e instanceof Error ? e.message : "Failed"); } finally { setSaving(false); }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div className="w-full max-w-sm rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-6 fade-in" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold">Add domain</h2>
        <form onSubmit={submit} className="mt-4 space-y-3">
          <label className="block text-xs text-[var(--dim)]">Domain *
            <input required value={form.domain} onChange={set("domain")} placeholder="bjoorn-ventures.com" className={input} />
          </label>
          <label className="block text-xs text-[var(--dim)]">Provider
            <input value={form.provider} onChange={set("provider")} placeholder="Google Workspace / Zoho / …" className={input} />
          </label>
          <label className="block text-xs text-[var(--dim)]">Target sends / mailbox / day
            <input type="number" min="1" value={form.target_daily_per_mailbox} onChange={set("target_daily_per_mailbox")} className={input} />
          </label>
          <label className="block text-xs text-[var(--dim)]">Notes
            <input value={form.notes} onChange={set("notes")} placeholder="DNS status, SIM/login blocker, etc." className={input} />
          </label>
          {error && <div className="rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-[11px] text-[#EF4444]">{error}</div>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">Cancel</button>
            <button type="submit" disabled={saving || !form.domain} className="rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-50 cursor-pointer">{saving ? "Adding…" : "Add domain"}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
