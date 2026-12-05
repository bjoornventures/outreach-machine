"use client";

// The importer. A document of names and links goes in; contacts in the high-value lane come out.
//
// WHY IT IS A PASTE BOX AND NOT A FORM
//
// The people in this lane are hand-picked, one at a time, into a document — a name, then whatever
// links exist for them: LinkedIn, Instagram, YouTube, a site. Twelve of those is twelve trips
// through a modal with eight fields, which is why they stayed in the document. So the input is
// the document itself, and the work is done by the parser in lib/high-value.ts.
//
// THE PREVIEW IS THE CONTRACT. Parsing free text is guessing, so nothing is written until the
// guess is on screen next to the block it came from and Adam has looked at it. Every cell that
// matters is editable there — the email above all, because a row without one is parked on
// arrival, and typing it here is the difference between importing a prospect and importing a
// reminder to go find an address.

import { useCallback, useState } from "react";
import {
  Loader2, AlertTriangle, ClipboardPaste, Check, X, Mail, Globe, Briefcase, Camera,
  Video, Link2, Trash2, Info, Phone,
} from "lucide-react";
import { TONE, SURFACE, TEXT } from "@/lib/ui-tokens";
// The shared half only — lib/high-value.ts imports the service-role db client.
import { problemsFor, type ParsedPerson } from "@/lib/high-value-shared";

const EXAMPLE = `Niklas Shaw — Machineco
person-6f370@example.com
https://site-dc72.example
https://linkedin.com/in/handle-b5a37
https://instagram.com/machineco

Henrik Björk — Shopco
https://site-f451.example
https://youtube.com/@shopco`;

export default function HighValueImport({ onDone, onClose }: {
  onDone: (summary: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [people, setPeople] = useState<ParsedPerson[] | null>(null);
  const [skip, setSkip] = useState<Set<number>>(new Set());
  const [plan, setPlan] = useState("");
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const preview = useCallback(async () => {
    setBusy("preview"); setError(null);
    try {
      const r = await fetch("/api/outreach/high-value", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, preview: true }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      setPeople(d.people as ParsedPerson[]);
      setSkip(new Set());
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    } finally { setBusy(null); }
  }, [text]);

  // A hand-typed website stops being a guess the moment it is typed, so the "check it" warning
  // clears with the edit that answers it.
  const edit = (i: number, patch: Partial<ParsedPerson>) =>
    setPeople((prev) => prev?.map((p, n) => (n === i
      ? recomputeProblems({ ...p, ...patch, website_inferred: "website" in patch ? false : p.website_inferred })
      : p)) ?? null);

  const chosen = (people ?? []).filter((_, i) => !skip.has(i));
  const withEmail = chosen.filter((p) => p.email).length;

  const run = useCallback(async () => {
    setBusy("import"); setError(null);
    try {
      const r = await fetch("/api/outreach/high-value", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ people: chosen, plan: plan.trim() || null }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `HTTP ${r.status}`); return; }
      // Name the merges. A merge means someone in this document was ALREADY in the pipeline and
      // has just been promoted into the high-value lane — their standard-cadence steps are
      // cancelled by that. Reporting it as a bare count hides a real change to a real person.
      const mergedNames = ((d.results ?? []) as { name: string | null; outcome: string }[])
        .filter((r) => r.outcome === "merged").map((r) => r.name ?? "unnamed");
      const bits = [
        `${d.created} added`,
        mergedNames.length ? `${mergedNames.length} already in the pipeline, now promoted: ${mergedNames.join(", ")}` : null,
        d.held ? `${d.held} parked with no email` : null,
        d.failed ? `${d.failed} failed` : null,
      ].filter(Boolean).join(" · ");
      if (d.errors?.length) setError((d.errors as string[]).join("\n"));
      onDone(bits);
      if (!d.failed) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "could not reach the server");
    } finally { setBusy(null); }
  }, [chosen, plan, onDone, onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-6">
      <div className={`w-full max-w-5xl rounded-[14px] border border-[var(--line)] bg-[#0B0B0B] p-5 ${TEXT.body}`}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[var(--text)]">Add high-value people</h2>
            <p className="mt-0.5 text-xs text-[var(--dim)]">
              Paste the document. One person per block, blank line between them — name first, then
              their links in any order. The parse is shown before anything is written.
            </p>
          </div>
          <button onClick={onClose} className="cursor-pointer rounded p-1 text-[var(--faint)] hover:text-[var(--text)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        {!people ? (
          <>
            <textarea
              value={text} onChange={(e) => setText(e.target.value)} rows={14} spellCheck={false}
              placeholder={EXAMPLE}
              className={`mt-4 w-full rounded-md p-3 font-mono text-xs leading-relaxed text-[var(--text)] placeholder-[var(--line)] focus:border-[var(--ember)] focus:outline-none ${SURFACE.input}`} />
            <div className={`mt-2 flex items-start gap-2 rounded-md border p-2.5 text-[11px] ${SURFACE.inset} ${TEXT.muted}`}>
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--faint)]" />
              <div>
                LinkedIn, Instagram, YouTube, TikTok, X and Facebook links are recognised by their
                host; the first other link becomes the website. An email is what makes this lane
                worth running — people without one are still imported, but parked, and show up
                first on the board as work.
              </div>
            </div>
            <div className="mt-4 flex items-center gap-2">
              <button onClick={() => void preview()} disabled={!text.trim() || busy === "preview"}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-md px-4 py-2 text-sm disabled:opacity-40 ${TONE.auto.button}`}>
                {busy === "preview" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ClipboardPaste className="h-4 w-4" />}
                Parse {text.trim() ? "" : "the paste"}
              </button>
              <button onClick={onClose} className="cursor-pointer rounded-md border border-[var(--line)] px-3 py-2 text-sm text-[var(--dim)] hover:text-[var(--text)]">
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
              <span className="text-[var(--text)]">{chosen.length} of {people.length} people</span>
              <span className={withEmail === chosen.length ? TONE.done.text : TONE.you.text}>
                {withEmail} with an email
              </span>
              {chosen.length - withEmail > 0 && (
                <span className="text-[var(--dim)]">
                  {chosen.length - withEmail} will be parked until you find one
                </span>
              )}
              <button onClick={() => { setPeople(null); setSkip(new Set()); }}
                className="ml-auto cursor-pointer text-[11px] text-[var(--dim)] hover:text-[var(--text)]">
                ← back to the paste
              </button>
            </div>

            <div className="mt-3 max-h-[52vh] space-y-2 overflow-y-auto pr-1">
              {people.map((p, i) => (
                <Row key={i} p={p} skipped={skip.has(i)}
                  onEdit={(patch) => edit(i, patch)}
                  onToggle={() => setSkip((s) => {
                    const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n;
                  })} />
              ))}
            </div>

            <label className="mt-3 block">
              <span className="text-[11px] text-[var(--dim)]">
                Starting plan for this batch (optional) — what you intend to build for them. Editable
                per person on the board afterwards.
              </span>
              <textarea value={plan} onChange={(e) => setPlan(e.target.value)} rows={2}
                placeholder="e.g. teardown of their last 10 reels + one rewritten hook, delivered as a Loom"
                className={`mt-1 w-full rounded-md p-2 text-xs text-[var(--text)] placeholder-[var(--line)] focus:border-[var(--ember)] focus:outline-none ${SURFACE.input}`} />
            </label>

            <div className="mt-4 flex items-center gap-2">
              <button onClick={() => void run()} disabled={!chosen.length || busy === "import"}
                className={`inline-flex cursor-pointer items-center gap-2 rounded-md px-4 py-2 text-sm disabled:opacity-40 ${TONE.auto.button}`}>
                {busy === "import" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                Import {chosen.length} into the high-value lane
              </button>
              <button onClick={onClose} className="cursor-pointer rounded-md border border-[var(--line)] px-3 py-2 text-sm text-[var(--dim)] hover:text-[var(--text)]">
                Cancel
              </button>
            </div>
          </>
        )}

        {error && (
          <div className={`mt-3 flex items-start gap-2 whitespace-pre-wrap rounded-md border p-3 text-xs ${TONE.failed.card} ${TONE.failed.text}`}>
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><div>{error}</div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Recompute the warnings after an inline edit, so a typed-in email clears its own red flag.
 *  The rules themselves live in lib/high-value-shared.ts — this is the same function the parser
 *  used, not a second opinion about it. */
function recomputeProblems(p: ParsedPerson): ParsedPerson {
  return { ...p, problems: problemsFor(p) };
}

function Row({ p, skipped, onEdit, onToggle }: {
  p: ParsedPerson;
  skipped: boolean;
  onEdit: (patch: Partial<ParsedPerson>) => void;
  onToggle: () => void;
}) {
  const [showRaw, setShowRaw] = useState(false);
  return (
    <div className={`rounded-lg border p-2.5 ${skipped ? "border-[var(--panel-2)] opacity-40" : p.email ? SURFACE.card : `${TONE.you.card}`}`}>
      <div className="flex flex-wrap items-center gap-2">
        <Cell value={p.name ?? ""} onChange={(v) => onEdit({ name: v || null })} placeholder="name" className="w-40 font-medium text-[var(--text)]" />
        <Cell value={p.company ?? ""} onChange={(v) => onEdit({ company: v || null })} placeholder="company" className="w-36 text-[#aaa]" />
        <Cell icon={Mail} value={p.email ?? ""} onChange={(v) => onEdit({ email: v || null })}
          placeholder="email — required to be worth it" className={`w-60 ${p.email ? "text-[var(--muted)]" : TONE.you.text}`} />
        <Cell icon={Globe} value={p.website ?? ""} onChange={(v) => onEdit({ website: v || null })} placeholder="website" className="w-52 text-[var(--dim)]" />
        <button onClick={onToggle} title={skipped ? "Include" : "Skip this one"}
          className="ml-auto cursor-pointer rounded p-1 text-[var(--faint)] hover:text-[var(--text)]">
          {skipped ? <Check className="h-3.5 w-3.5" /> : <Trash2 className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* The addresses that lost the ranking. Which one answers is not knowable from a document,
          so they are one click from being the primary rather than a decision made for him. */}
      {p.alt_emails.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-[var(--faint)]">
          <span>also:</span>
          {p.alt_emails.map((e) => (
            <button key={e} title="Use this one instead"
              onClick={() => onEdit({
                email: e,
                alt_emails: [p.email, ...p.alt_emails.filter((x) => x !== e)].filter(Boolean) as string[],
              })}
              className="cursor-pointer rounded border border-[var(--line)] px-1.5 py-0.5 text-[var(--dim)] hover:border-[var(--ember)] hover:text-[var(--ember)]">
              {e}
            </button>
          ))}
        </div>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px]">
        <LinkChip icon={Briefcase} label="LinkedIn" href={p.linkedin_url} />
        <LinkChip icon={Camera} label={p.instagram_handle ? `@${p.instagram_handle}` : "Instagram"}
          href={p.instagram_handle ? `https://instagram.com/${p.instagram_handle}` : null} />
        <LinkChip icon={Video} label="YouTube" href={p.links.youtube ?? null} />
        {(["tiktok", "x", "facebook", "other"] as const).map((k) =>
          p.links[k] ? <LinkChip key={k} icon={Link2} label={k === "other" ? "other links" : k} href={p.links[k]!.split(" ")[0]} /> : null)}
        {p.phone && (
          <span className="inline-flex items-center gap-1 text-[#8a8a8a]"><Phone className="h-3 w-3" />{p.phone}</span>
        )}
        <button onClick={() => setShowRaw((s) => !s)} className="ml-auto cursor-pointer text-[var(--faint)] hover:text-[var(--dim)]">
          {showRaw ? "hide source" : "source"}
        </button>
      </div>

      {p.problems.length > 0 && !skipped && (
        <div className={`mt-1.5 text-[10px] ${p.email ? "text-[var(--dim)]" : TONE.you.text}`}>
          {p.problems.join(" · ")}
        </div>
      )}
      {showRaw && (
        <pre className={`mt-1.5 whitespace-pre-wrap rounded p-2 font-mono text-[10px] ${SURFACE.inset} ${TEXT.muted}`}>{p.raw}</pre>
      )}
    </div>
  );
}

function Cell({ value, onChange, placeholder, className = "", icon: Icon }: {
  value: string; onChange: (v: string) => void; placeholder: string; className?: string;
  icon?: typeof Mail;
}) {
  return (
    <span className="inline-flex items-center gap-1 rounded border border-transparent px-1 focus-within:border-[var(--ember)]">
      {Icon && <Icon className="h-3 w-3 shrink-0 text-[var(--faint)]" />}
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        className={`bg-transparent py-0.5 text-[11px] placeholder-[var(--faint)] outline-none ${className}`} />
    </span>
  );
}

function LinkChip({ icon: Icon, label, href }: { icon: typeof Mail; label: string; href: string | null }) {
  if (!href) return <span className="inline-flex items-center gap-1 text-[var(--line)]"><Icon className="h-3 w-3" />{label}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer"
      className="inline-flex items-center gap-1 text-[#8a8a8a] hover:text-[var(--ember)]">
      <Icon className="h-3 w-3" />{label}
    </a>
  );
}
