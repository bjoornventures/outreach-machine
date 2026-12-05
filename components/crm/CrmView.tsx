"use client";

// CRM (29 Oct 2026): everyone who has actually interacted with Adam and is not a client yet, one row
// per PERSON, in four sections, each row with how warm they are and how long since the last touch.
// Adam: "once I've sent the message or had a conversation … people have actually interacted with.
// Then they go into the CRM and here they are categorized into different sections … people I've met
// in person. Then it would be Emil, Clientone, Mantum and then just ordinary outreach people I've had
// calls with … so I know how warm they are and basically how long ago we last had our last
// interaction." A row opens the person's one page (/people/[id]); the section is a dropdown on the row.
//
// Who is in: anyone with a prospect account, any Dream 100 person past their yes (lib/crm.ts REPLIED: Looms first, Warm leads
// once they book), and network/partner people who are not Dream 100 names waiting for value.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Columns3, Plus, Search } from "lucide-react";
import { PageHead, Button, Chip, Empty } from "@/components/hub";
import { statusLabel, timeAgo } from "@/components/tracking-ui";
import AddProspectModal from "@/components/AddProspectModal";
import { CLOSED_PROSPECT_STATUSES, PROSPECT_STATUS_OPTIONS, type Account, type AccountStatus } from "@/lib/tracking-types";
import type { PersonRow } from "@/lib/people";
import { CRM_GROUPS, REPLIED, WARMTH_LABEL, autoGroupOf, groupOf, laterStep, warmthOf, type CrmGroup, type Warmth, IN_CRM } from "@/lib/crm";
import { nextStep as valueNext } from "@/lib/value-plan";
import { loomStep } from "@/lib/press-flow";

type ProspectRow = Omit<Account, "profile_snapshot" | "call_prep" | "interview_catalog" | "potential_breakdown"> & {
  meeting_count: number; last_meeting: string | null; open_todos: number;
};

interface Row {
  key: string; personId: string | null; account: ProspectRow | null; person: PersonRow | null;
  name: string; company: string | null; group: CrmGroup; lastAt: string | null; warmth: Warmth; days: number | null; next: string;
}

type Hit = { id: string; full_name: string | null; company: string | null; dream100?: boolean };

const WARM_TONE: Record<Warmth, "good" | "gold" | "dim" | "bad"> = { hot: "good", warm: "gold", cooling: "dim", cold: "bad" };

/** What to do next, in Adam's words, from whatever the row knows. */
function nextOf(a: ProspectRow | null, p: PersonRow | null, days: number | null, fuDays?: number[], now = Date.now()): string {
  // interested, later (11 Nov 2026): the day to get back in touch and the gift still to send (a Dream 100 card says it through loomStep, after "they wrote back")
  if (p?.value_plan?.later && !(p.dream100 && REPLIED.includes(p.value_plan.status))) return laterStep(p.value_plan.later, now);
  if (a) {
    if (a.onboarding_assets_at) return "Walk the concept, convert";
    if (a.onboarding_submitted_at) return "Generate brand assets";
    if (a.onboarding_token) return "Waiting on the questionnaire";
    if (a.status === "proposal") return days != null && days > 7 ? `Follow up on the proposal (${days} d quiet)` : "Proposal out, follow up";
    if (a.status === "no_show") return "Rebook the call";
    if (a.status === "on_hold") return "Check in";
    if (a.status === "discovery_done") return "Book Call 2 and send the questionnaire";
  }
  if (p?.dream100 && REPLIED.includes(p.value_plan.status)) return p.value_plan.status === "booked" ? valueNext(p.value_plan, p.pointers) : loomStep(p.value_plan, new Date(), fuDays);
  if (p?.next_touch_label && !p.next_touch_auto) return p.next_touch_label;
  return days != null && days > 30 ? "Reach out again" : "—";
}

export default function CrmView() {
  const router = useRouter();
  const [accounts, setAccounts] = useState<ProspectRow[]>([]);
  const [people, setPeople] = useState<PersonRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const [adding, setAdding] = useState(false);
  // Captured once per mount: the lint forbids Date.now() inside render, and a day's precision is plenty.
  const [now] = useState(() => Date.now());
  const [fuDays, setFuDays] = useState<number[] | undefined>(undefined);
  // Find someone (7 Nov 2026, replaces "Tell me what happened": the Conversation box on their card is the one place to say what happened)
  const [found, setFound] = useState<{ q: string; rows: Hit[] }>({ q: "", rows: [] });

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [a, c] = await Promise.all([fetch("/api/prospects"), fetch("/api/people?relationship=all&crm=1&limit=500")]);
      void fetch("/api/followup-words").then((r) => (r.ok ? r.json() : null)).then((j: { days?: number[] } | null) => { if (j?.days) setFuDays(j.days); }).catch(() => {});
      if (!a.ok) throw new Error(`prospects ${a.status}`);
      setAccounts((await a.json()) as ProspectRow[]);
      if (c.ok) setPeople(((await c.json()) as { rows: PersonRow[] }).rows ?? []);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load");
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  // the search box also finds anyone, not only the people in these sections: a row opens their card on the Conversation box
  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { const t = setTimeout(() => setFound({ q: "", rows: [] }), 0); return () => clearTimeout(t); }
    const t = setTimeout(async () => {
      const res = await fetch(`/api/people?relationship=all&limit=8&q=${encodeURIComponent(s)}`).catch(() => null);
      if (res?.ok) setFound({ q: s, rows: ((await res.json()) as { rows: Hit[] }).rows ?? [] });
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  const closed = useMemo(() => new Set<string>(CLOSED_PROSPECT_STATUSES), []);
  const rows = useMemo<Row[]>(() => {
    const byContact = new Map(accounts.filter((a) => a.contact_id).map((a) => [a.contact_id!, a]));
    const out: Row[] = [];
    const make = (p: PersonRow | null, a: ProspectRow | null): Row => {
      const lastAt = [p?.last_contact_at, a?.last_meeting, a?.last_touch_at].filter(Boolean).sort().pop() ?? null;
      const { warmth, days } = warmthOf(lastAt, now);
      return {
        key: p?.id ?? a!.id, personId: p?.id ?? null, account: a, person: p,
        name: p?.full_name ?? a?.name ?? "Unnamed", company: p?.company ?? a?.company ?? null,
        group: groupOf({ crm_group: p?.crm_group, met_where: p?.met_where, dream100: p?.dream100, account_source: a?.source, status: p?.value_plan?.status, later: p?.value_plan?.later?.until }),
        lastAt, warmth, days, next: nextOf(a, p, days, fuDays, now),
      };
    };
    for (const p of people) {
      if (p.relationship === "client" || p.account?.kind === "client") continue;
      const a = byContact.get(p.id) ?? null;
      const replied = p.dream100 && IN_CRM.includes(p.value_plan.status) && !p.tags.includes("test");
      const known = !p.dream100 && !p.tags.includes("candidate") && ["network", "partner", "prospect"].includes(p.relationship);
      if (!a && !replied && !known && !p.value_plan?.later) continue;
      if (a && closed.has(a.status) && !showClosed) continue;
      out.push(make(p, a));
    }
    // an account with no person behind it: real ones are listed, the onboarding demo is not a deal
    const listed = new Set(people.map((p) => p.id));
    for (const a of accounts) if ((!a.contact_id || !listed.has(a.contact_id)) && !/^demo\b/i.test(a.name) && (showClosed || !closed.has(a.status))) out.push(make(null, a));
    const needle = q.trim().toLowerCase();
    return out
      .filter((r) => !needle || [r.name, r.company, r.account?.notes].some((v) => (v ?? "").toLowerCase().includes(needle)))
      .sort((x, y) => (y.lastAt ?? "").localeCompare(x.lastAt ?? ""));
  }, [accounts, people, q, showClosed, closed, now, fuDays]);

  const setStatus = useCallback(async (id: string, status: AccountStatus) => {
    setAccounts((prev) => prev.map((r) => (r.id === id ? { ...r, status } : r)));
    const res = await fetch(`/api/accounts/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status }) });
    if (!res.ok) await load();
  }, [load]);
  const setGroup = useCallback(async (r: Row, pick: CrmGroup) => {
    if (!r.personId) return;
    // the section they would be in anyway is not saved, so it keeps following their history (a booked call moves them on)
    const auto = autoGroupOf({ met_where: r.person?.met_where, dream100: r.person?.dream100, account_source: r.account?.source, status: r.person?.value_plan?.status, later: r.person?.value_plan?.later?.until });
    const crm_group = pick === auto ? null : pick;
    setPeople((prev) => prev.map((p) => (p.id === r.personId ? { ...p, crm_group } : p)));
    const res = await fetch(`/api/people/${r.personId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ crm_group }) });
    if (!res.ok) await load();
  }, [load]);

  const open = (r: Row) => router.push(r.personId ? `/people/${r.personId}` : `/prospects/${r.account!.id}`);
  const cell = "px-4 py-3";

  return (
    <div className="fade-in">
      <PageHead
        title="CRM"
        subtitle={loading ? "Loading…" : `${rows.length} people you're talking to · ${rows.filter((r) => r.warmth === "hot").length} hot this week${(() => { const due = rows.filter((r) => r.person?.next_touch_at && !r.person.next_touch_auto && r.person.next_touch_at.slice(0, 10) <= new Date(now + 8 * 3600_000).toISOString().slice(0, 10)).length; return due ? ` · ${due} follow-up${due > 1 ? "s" : ""} due` : ""; })()}`}
        actions={<>
          <Link href="/prospects" className="btn" title="The prospects as a board by stage"><Columns3 /> Board view</Link>
          <Button variant="primary" onClick={() => setAdding(true)}><Plus /> Add person</Button>
        </>}
      />

      <div className="mt-2 flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--faint)]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find someone: a name or company"
            className="w-64 rounded-md border border-[var(--line)] bg-[var(--panel-2)] py-2 pl-8 pr-3 text-[13px] text-[var(--text)] placeholder:text-[var(--faint)] outline-none focus:border-[var(--ember)]" />
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--dim)]">
          <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> Show won, lost and not a fit
        </label>
      </div>

      {q.trim().length >= 2 && (
        <div className="mt-3 flex max-w-[640px] flex-col gap-1">
          {found.rows.map((h) => (
            <Link key={h.id} href={`/people/${h.id}#talk`} className="flex items-baseline gap-2 rounded-md border border-[var(--line)] bg-[var(--panel-2)] px-3 py-2 text-[13px] hover:border-[var(--ember)]">
              <span className="font-medium text-[var(--text)]">{h.full_name ?? "Unnamed"}</span>
              {h.company && <span className="text-[12px] text-[var(--dim)]">{h.company}</span>}
              <span className="flex-1" />
              {h.dream100 && <span className="text-[12px] text-[var(--dim)]">Dream 100</span>}
              <span className="text-[12px] text-[var(--dim)]">Open their card</span>
            </Link>
          ))}
          {!found.rows.length && found.q === q.trim() && <div className="text-[12px] text-[var(--faint)]">Nobody by that name yet. Add them with Add person.</div>}
        </div>
      )}
      <div className="mt-3 text-[13px] text-[var(--dim)]">
        Someone wrote to you, or something happened? <Link href="/conversations" className="underline">Go to Conversations</Link>, find them and paste it in their Conversation box.
      </div>

      {loading ? (
        <div className="mt-10 text-[13px] text-[var(--faint)]">Loading…</div>
      ) : err ? (
        <div className="mt-10 text-[13px] text-[var(--bad)]">Could not load the CRM ({err}). <button className="underline" onClick={() => void load()}>Retry</button></div>
      ) : !rows.length ? (
        <Empty title="Nobody here yet" action={<Button variant="primary" onClick={() => setAdding(true)}><Plus /> Add your first person</Button>}>
          People land here when they reply to the value you sent from the Pipeline, or when you add someone you met.
        </Empty>
      ) : CRM_GROUPS.map((g) => {
        const list = rows.filter((r) => r.group === g.key);
        if (!list.length) return null;
        return (
          <section key={g.key} className="mt-7">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">{g.label} <span className="ml-1 text-[var(--dim)]">{list.length}</span></h2>
              <span className="text-[12px] text-[var(--dim)]">{g.hint}</span>
            </div>
            <div className="mt-3 overflow-hidden rounded-[14px] border border-[var(--line)]">
              <table className="w-full text-left text-[13px]">
                <thead className="bg-[var(--panel-2)] text-[11px] uppercase tracking-wider text-[var(--dim)]">
                  <tr>
                    <th className={`${cell} font-medium`}>Person</th>
                    <th className={`${cell} font-medium`}>Warmth</th>
                    <th className={`${cell} font-medium`}>Stage</th>
                    <th className={`${cell} font-medium`}>Next step</th>
                    <th className={`${cell} text-right font-medium`}>Last touch</th>
                    <th className={`${cell} text-right font-medium`}>Section</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.key} onClick={() => open(r)} className="cursor-pointer border-t border-[var(--panel-2)] transition-colors hover:bg-[var(--panel-2)]">
                      <td className={cell}>
                        <div className="font-medium text-[var(--text)]">{r.name}</div>
                        {r.company && r.company !== r.name && <div className="text-[12px] text-[var(--dim)]">{r.company}</div>}
                      </td>
                      <td className={cell}><Chip tone={WARM_TONE[r.warmth]}>{WARMTH_LABEL[r.warmth]}{r.days != null ? ` · ${r.days} d` : ""}</Chip></td>
                      <td className={cell} onClick={(e) => e.stopPropagation()}>
                        {r.account ? (
                          <select value={r.account.status} onChange={(e) => void setStatus(r.account!.id, e.target.value as AccountStatus)}
                            className="cursor-pointer rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[12px] text-[var(--text)] outline-none focus:border-[var(--ember)]">
                            {PROSPECT_STATUS_OPTIONS.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
                          </select>
                        ) : r.person?.dream100 ? <span className="text-[12px] text-[var(--muted)]">{r.person.value_plan.status === "booked" ? "Booked" : r.group === "later" ? "Interested, later" : "Said yes"}</span> : <span className="text-[12px] text-[var(--faint)]">—</span>}
                      </td>
                      <td className={`${cell} text-[12.5px] text-[var(--muted)]`}>
                        {r.group === "looms" && r.person?.dream100 ? <Link href="/looms" onClick={(e) => e.stopPropagation()} className="underline">{r.next}</Link>
                          : r.group === "later" && r.personId ? <Link href={`/people/${r.personId}#talk`} onClick={(e) => e.stopPropagation()} className="underline">{r.next}</Link> : r.next}
                      </td>
                      <td className={`${cell} text-right text-[12px] text-[var(--dim)]`}>{r.lastAt ? timeAgo(r.lastAt) : "never"}</td>
                      <td className={`${cell} text-right`} onClick={(e) => e.stopPropagation()}>
                        {r.personId ? (
                          <select value={r.group} onChange={(e) => void setGroup(r, e.target.value as CrmGroup)}
                            className="cursor-pointer rounded-md border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-[12px] text-[var(--dim)] outline-none focus:border-[var(--ember)]">
                            {/* Later needs a date: it is set from the Conversation box on their card, not here */}
                            {CRM_GROUPS.filter((x) => x.key !== "later" || r.group === "later").map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                          </select>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      {adding && <AddProspectModal onClose={() => setAdding(false)} onCreated={(id) => { setAdding(false); router.push(`/prospects/${id}`); }} />}
    </div>
  );
}
