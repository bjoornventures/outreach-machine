"use client";

// /people/[id] — one person, everything about them, and the next move.
//
// 11 Nov 2026, Adam: "just to get into the call prep, I had to scroll all the way down … rank order everything in what I
// use the most". So: the header, then the deal in one line (stage, the next call, language, the four steps with the one
// button), then ONE tab row that stays pinned, in the order of the sale: Call prep · Questionnaire · Brand assets ·
// Meetings · Conversation · To-dos · Outreach · Profile. It opens on the tab the stage needs (a booked call → Call prep).
// Everything shows once: the stage only in the deal line, their links only in the header, the deal's own second header,
// contact form and stage box are gone. A client keeps their workspace (it has its own tabs).

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowUpRight, Star, CalendarPlus, Check, Pencil } from "lucide-react";
import { Button, Chip, Input, Select, PanelHead, Textarea } from "@/components/hub";
import { Drawer } from "@/components/hub/Drawer";
import { ChannelRow } from "@/components/people/channels";
import { FitCard } from "@/components/people/FitCard";
import ClientWorkspace from "@/components/accounts/ClientWorkspace";
import { PrepTab, ConceptTab, ProfileTab, ResearchLinksCard } from "@/components/accounts/ProspectWorkspace";
import QuestionnaireTab from "@/components/person/QuestionnaireTab";
import PathStrip from "@/components/person/PathStrip";
import PersonTabs from "@/components/person/PersonTabs";
import { MeetingsTab, TodosTab, KbTab } from "@/components/account-tabs";
import { ValueCard } from "@/components/people/ValueCard";
import { Timeline } from "@/components/people/Timeline";
import { TalkBox } from "@/components/people/TalkBox";
import { LinksEditor } from "@/components/people/LinksEditor";
import { PROSPECT_STATUS_OPTIONS, type Account, type AccountStatus } from "@/lib/tracking-types";
import { CRM_GROUPS, autoGroupOf, groupOf, type CrmGroup } from "@/lib/crm";
import { relationshipTone } from "@/components/people/PeopleView";
import { statusLabel, timeAgo } from "@/components/tracking-ui";
import { RELATIONSHIPS, RELATIONSHIP_LABEL, type PersonDetail, type Relationship } from "@/lib/people";
import type { TimelineItem } from "@/lib/person-timeline";

type Tab = "Call prep" | "Questionnaire" | "Brand assets" | "Meetings" | "Conversation" | "To-dos" | "Outreach" | "Profile";

/** Old links (?tab=Overview from the path strip, Notes, Knowledge) still land somewhere sensible. */
const OLD_TAB: Record<string, Tab> = { Overview: "Profile", Notes: "Conversation", Knowledge: "Profile" };

/** The tab a stage needs: a call in the diary opens on its prep, a held call on the questionnaire that comes next. */
function stageTab(status: string | undefined): Tab {
  if (status && ["call_booked", "sales_call_booked", "no_show"].includes(status)) return "Call prep";
  if (status === "discovery_done") return "Questionnaire";
  return "Conversation";
}

function callLine(a: Account): { when: string; rel: string; soon: boolean } | null {
  if (!a.next_call_at) return null;
  const t = new Date(a.next_call_at);
  const ms = t.getTime() - Date.now();
  if (ms < -2 * 3600_000) return null;
  const when = t.toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const h = Math.round(ms / 3600_000);
  const rel = ms < 0 ? "now" : h < 1 ? `in ${Math.max(1, Math.round(ms / 60_000))} min` : h < 36 ? `in ${h} h` : `in ${Math.round(h / 24)} days`;
  return { when, rel, soon: ms < 36 * 3600_000 };
}

type StandingRow = { stage: string; owner: "machine" | "you" | "done"; next: string; due_at: string | null; late_h: number; problem: string | null };
const STAGE_NAME: Record<string, string> = {
  making: "Video being made", held: "Video held back", first: "First message going out", chasing: "Follow-ups before a yes", answer: "They wrote", loom: "Said yes: Loom to record",
  breakdown: "Breakdown going out", after: "Follow-ups after the Loom", later: "Interested, later", paused: "Follow-ups switched off", booked: "Call booked", deal: "After the call",
  quiet: "No answer", unreachable: "No way to reach them", no: "Said no, or not a fit", client: "Client",
};
/** Where this person stands and what happens next, in one line (lib/ledger): the stage, whose move it is, the next step and when. The same row the map shows. */
function Standing({ id }: { id: string }) {
  const [row, setRow] = useState<StandingRow | null>(null);
  useEffect(() => {
    let off = false;
    void fetch(`/api/ledger?id=${id}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (!off) setRow((j as { row?: StandingRow | null } | null)?.row ?? null); }).catch(() => null);
    return () => { off = true; };
  }, [id]);
  if (!row) return null;
  const late = row.owner === "machine" && row.late_h > 0;
  const when = row.due_at ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Makassar", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(Date.parse(row.due_at)).replace(",", "") : "";
  return (
    <div className={`standing ${late ? "late" : row.owner}`}>
      <b>{STAGE_NAME[row.stage] ?? row.stage}</b>
      <span className={`map-who ${row.owner}`} style={{ margin: 0 }}>{row.owner === "machine" ? "Machine" : row.owner === "you" ? "You" : "Nothing more"}</span>
      <span className="next">{row.owner === "done" ? row.next : `Next: ${row.next}`}{row.problem ? ` · ${row.problem}` : ""}</span>
      {when && row.owner !== "done" && <time className={late ? "late" : ""}>{late ? `${row.late_h} h late` : row.owner === "you" ? `since ${when}` : when}</time>}
    </div>
  );
}

export default function PersonView({ id }: { id: string }) {
  const params = useSearchParams();
  const [person, setPerson] = useState<PersonDetail | null>(null);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [acc, setAcc] = useState<Account | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch(`/api/people/${id}`);
    const d = await res.json();
    if (!res.ok) { setErr(d.error ?? "Not found"); return; }
    setPerson(d.person); setTimeline(d.timeline);
  }, [id]);
  useEffect(() => { const t = setTimeout(() => { void load(); }, 0); return () => clearTimeout(t); }, [load]);

  // The deal (a prospect account): the prep, the questionnaire and the brand assets read the full row.
  const dealId = person?.account?.kind === "prospect" ? person.account.id : null;
  const loadAcc = useCallback(async () => {
    if (!dealId) return;
    const r = await fetch(`/api/accounts/${dealId}`).catch(() => null);
    if (r?.ok) setAcc(((await r.json()) as { account: Account }).account);
  }, [dealId]);
  useEffect(() => { const t = setTimeout(() => { void loadAcc(); }, 0); return () => clearTimeout(t); }, [loadAcc]);

  async function patch(p: Record<string, unknown>) {
    const res = await fetch(`/api/people/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    if (res.ok) { void load(); void loadAcc(); }
  }
  async function patchDeal(p: Record<string, unknown>) {
    if (!dealId) return;
    await fetch(`/api/accounts/${dealId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(p) });
    void load(); void loadAcc();
  }

  if (err) return <div className="banner bad" role="alert">{err}</div>;
  if (!person) return <div className="dim">Loading…</div>;

  const base = `/people/${id}`;
  const header = <PersonHeader person={person} onEdit={() => setEditing(true)} onDream100={() => {
    // turning it on starts the machine (a clip, then Send today), so it asks first; turning it off doesn't
    if (!person.dream100 && !window.confirm(`Put ${person.full_name ?? "this person"} on the Dream 100? The Mac makes a clip and they go on Send today.`)) return;
    void patch({ dream100: !person.dream100 });
  }} />;
  const drawer = editing && <EditDrawer key={person.id} person={person} onClose={() => setEditing(false)} onSave={async (p) => { if (Object.keys(p).length) await patch(p); setEditing(false); }} onLive={patch} />;

  // A client: their workspace first (fulfilment), with its own tabs; the conversation follows.
  if (person.account?.kind === "client") {
    return (
      <>
        {header}
        <div className="card" id="deal" style={{ padding: 16, marginBottom: 16 }}>
          <ClientWorkspace id={person.account.id} base={base} embedded />
        </div>
        <Conversation person={person} timeline={timeline} id={id} reload={load} />
        {drawer}
      </>
    );
  }

  const outreach = person.dream100 || person.value_pages.length > 0 || !!person.loom_url;
  const tabs: Tab[] = dealId
    ? ["Call prep", "Questionnaire", "Brand assets", "Meetings", "Conversation", "To-dos", ...(outreach ? ["Outreach" as const] : []), "Profile"]
    : ["Conversation", ...(outreach ? ["Outreach" as const] : []), "To-dos", "Profile"];
  const raw = params.get("tab") ?? "";
  const asked = (OLD_TAB[raw] ?? raw) as Tab;
  // no deal yet: a Dream 100 person's card is about the value being made for them; anyone else, the conversation
  // 14 Nov 2026: the conversation first for everyone without a deal (it now holds every message the machine sent too); the video, page and notes are one tab over
  const fallback: Tab = dealId ? stageTab(person.account?.status) : "Conversation";
  const tab: Tab = tabs.includes(asked) ? asked : fallback;
  const call = acc ? callLine(acc) : null;

  return (
    <>
      {header}
      {person.dream100 && <Standing id={id} />}

      {dealId && (
        <section className="panel deal-bar">
          <div className="row">
            <label style={{ display: "flex", alignItems: "center" }}><span className="lbl">Stage</span>
              <Select value={acc?.status ?? person.account?.status ?? ""} onChange={(e) => void patchDeal({ status: e.target.value as AccountStatus })}>
                {PROSPECT_STATUS_OPTIONS.map((st) => <option key={st} value={st}>{statusLabel(st)}</option>)}
              </Select>
            </label>
            <div className="call">
              {call ? (
                <>
                  <strong>{acc?.next_call_kind === "sales" ? "Sales call" : "Discovery call"}</strong>
                  <span>{call.when}</span>
                  <span className={call.soon ? "soon" : "dim"}>{call.rel}</span>
                  {acc && !acc.next_call_confirmed && <span className="bad" style={{ fontSize: 12 }}>not accepted yet</span>}
                </>
              ) : <span className="dim">No call booked</span>}
            </div>
            {/* the language of the call prep, the brand documents and the concept */}
            <label style={{ display: "flex", alignItems: "center", marginLeft: "auto" }}><span className="lbl">Language</span>
              <Select value={acc?.language ?? ""} onChange={(e) => void patchDeal({ language: e.target.value || null })}>
                <option value="">Not set</option>
                <option value="sv">Svenska</option>
                <option value="en">English</option>
              </Select>
            </label>
          </div>
          {acc && <PathStrip account={acc} base={base} onChanged={loadAcc} compact infoTab="Profile" />}
        </section>
      )}

      <PersonTabs base={base} current={tab} sticky tabs={tabs.map((t) => ({ key: t, label: t }))} />

      <div>
        {tab === "Call prep" && (acc ? (
          <div className="stack">
            <PrepTab account={acc} onChange={loadAcc} />
            {/* what the prep reads besides their site and the outreach: a podcast, a second site, a press piece */}
            <ResearchLinksCard account={acc} />
          </div>
        ) : <Loading />)}
        {tab === "Questionnaire" && (acc ? <QuestionnaireTab account={acc} /> : <Loading />)}
        {tab === "Brand assets" && (acc ? <ConceptTab account={acc} onChange={loadAcc} /> : <Loading />)}
        {tab === "Meetings" && dealId && <MeetingsTab accountId={dealId} />}
        {tab === "Conversation" && <Conversation person={person} timeline={timeline} id={id} reload={load} />}
        {tab === "To-dos" && (
          <div className="stack">
            <Reminders person={person} id={id} reload={load} />
            {dealId && <TodosTab accountId={dealId} />}
          </div>
        )}
        {tab === "Outreach" && (
          <div className="stack">
            {person.dream100 && <ValueCard personId={id} version={person.updated_at ?? null} firstName={person.first_name ?? person.full_name?.split(/\s+/)[0] ?? null} onChange={() => void load()} />}
            <Assets person={person} />
          </div>
        )}
        {tab === "Profile" && (
          <div className="stack">
            <div className="grid g-2" style={{ alignItems: "start" }}>
              <Profile person={person} patch={patch} />
              <FitCard personId={id} initial={person.qualification} />
            </div>
            {acc && <ProfileTab account={acc} patch={patchDeal} contacts={false} links={false} />}
            {dealId && (
              <section className="panel">
                <PanelHead title="Knowledge" />
                <div className="panel-pad" style={{ paddingTop: 6 }}><KbTab accountId={dealId} /></div>
              </section>
            )}
          </div>
        )}
      </div>

      {drawer}
    </>
  );
}

function Loading() {
  return <div className="dim" style={{ padding: "12px 0" }}>Loading…</div>;
}

function PersonHeader({ person, onEdit, onDream100 }: { person: PersonDetail; onEdit: () => void; onDream100: () => void }) {
  return (
    <div className="page-head fade-up" style={{ marginBottom: 16 }}>
      <div style={{ minWidth: 0 }}>
        <div className="person-kicker">
          <Chip tone={relationshipTone(person.relationship)} on={person.relationship === "network" || person.relationship === "partner"}>{RELATIONSHIP_LABEL[person.relationship]}</Chip>
          <button type="button" className={`chip${person.dream100 ? " on" : ""}`} title={person.dream100 ? "On the Dream 100" : "Add to the Dream 100"} onClick={onDream100}>
            <Star /> Dream 100
          </button>
          {person.tags.map((t) => <Chip key={t} tone="dim">{t}</Chip>)}
        </div>
        <h1>{person.full_name ?? "Unnamed"}</h1>
        <p>{[person.title, person.company].filter(Boolean).join(" · ") || person.headline || "No title or company yet."}</p>
        <div style={{ marginTop: 12 }}><ChannelRow person={person} /></div>
        {(person.drive_folder_url || person.stories_folder_url) && (
          // their Drive folder and the story gifts made for them (25 Nov 2026: the stories had sat on Adam's Desktop)
          <div style={{ marginTop: 8, display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13 }}>
            {person.drive_folder_url && <a href={person.drive_folder_url} target="_blank" rel="noreferrer" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>Drive folder <ArrowUpRight size={13} /></a>}
            {person.stories_folder_url && <a href={person.stories_folder_url} target="_blank" rel="noreferrer" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>Stories made for them <ArrowUpRight size={13} /></a>}
          </div>
        )}
      </div>
      <div className="page-actions" style={{ alignSelf: "flex-start", flexWrap: "wrap", justifyContent: "flex-end" }}>
        <Button onClick={onEdit}><Pencil /> Edit</Button>
      </div>
    </div>
  );
}

/** The conversation box, the one place for anything said (7 Nov 2026), with the log under it. */
function Conversation({ person, timeline, id, reload }: { person: PersonDetail; timeline: TimelineItem[]; id: string; reload: () => Promise<void> }) {
  return (
    <div className="stack">
      <TalkBox person={person} onChange={() => void reload()} />
      <section className="panel">
        <PanelHead title="Timeline" right={<span>{timeline.length} {timeline.length === 1 ? "entry" : "entries"}</span>} />
        <div className="panel-pad" style={{ paddingTop: 10 }}>
          <Timeline personId={id} items={timeline} onChange={() => void reload()} />
        </div>
      </section>
    </div>
  );
}

function Reminders({ person, id, reload }: { person: PersonDetail; id: string; reload: () => Promise<void> }) {
  const [reminder, setReminder] = useState<{ label: string; due: string } | null>(null);
  async function addReminder() {
    if (!reminder?.due) return;
    await fetch(`/api/people/${id}/reminder`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ due_at: reminder.due, label: reminder.label || "Follow up" }) });
    setReminder(null); void reload();
  }
  async function doneTouch(touchId: string) {
    await fetch(`/api/people/${id}/reminder`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ touchId }) });
    void reload();
  }
  return (
    <section className="panel">
      <PanelHead title="Reminders" right={<Button small onClick={() => setReminder({ label: "", due: new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10) })}><CalendarPlus /> Reminder</Button>} />
      <div className="panel-pad" style={{ paddingTop: 10 }}>
        {person.pending_touches.length ? (
          <div className="list">
            {person.pending_touches.map((t) => {
              const overdue = t.due_at ? new Date(t.due_at) < new Date() : false;
              return (
                <div key={t.id} className="list-row" style={{ padding: "8px 0" }}>
                  <button type="button" className="check" onClick={() => void doneTouch(t.id)} aria-label="Done"><Check /></button>
                  <span style={{ flex: 1 }}>{t.label}</span>
                  <span className={overdue ? "bad" : "dim"} style={{ fontSize: 12 }}>{t.due_at ? timeAgo(t.due_at).replace(" ago", overdue ? " overdue" : "") : "no date"}</span>
                </div>
              );
            })}
          </div>
        ) : <div className="dim">Nothing scheduled. Add a reminder, or press &apos;What should I send now?&apos; in the Conversation box.</div>}
        {reminder && (
          <div className="stack" style={{ gap: 8, marginTop: 10 }}>
            <Input value={reminder.label} onChange={(e) => setReminder({ ...reminder, label: e.target.value })} placeholder="Follow up on the proposal" autoFocus />
            <div style={{ display: "flex", gap: 8 }}>
              <Input type="date" value={reminder.due} onChange={(e) => setReminder({ ...reminder, due: e.target.value })} />
              <Button variant="primary" onClick={() => void addReminder()}>Add</Button>
              <Button variant="ghost" onClick={() => setReminder(null)}>Cancel</Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Assets({ person }: { person: PersonDetail }) {
  if (!person.value_pages.length && !person.loom_url) return null;
  return (
    <section className="panel">
      <PanelHead title="What they got" />
      <div className="panel-pad list" style={{ paddingTop: 6 }}>
        {person.value_pages.map((v) => (
          <a key={v.slug} className="list-row" style={{ padding: "8px 0" }} href={`/outreach/pages?slug=${encodeURIComponent(v.slug)}`}>
            <span style={{ flex: 1 }}>Value page · {v.headline.replace(/\*/g, "").replace(/\s*\n\s*/g, " ")}</span><span className="dim">{timeAgo(v.created_at)}</span>
          </a>
        ))}
        {person.loom_url && <a className="list-row" style={{ padding: "8px 0" }} href={person.loom_url} target="_blank" rel="noreferrer"><span style={{ flex: 1 }}>Loom</span><ArrowUpRight /></a>}
      </div>
    </section>
  );
}

function Profile({ person, patch }: { person: PersonDetail; patch: (p: Record<string, unknown>) => Promise<void> }) {
  const snapshot = person.profile_snapshot ?? {};
  const crmOf = { crm_group: person.crm_group, met_where: person.met_where, dream100: person.dream100, account_source: person.account?.source, status: person.value_plan?.status };
  const facts: [string, unknown][] = [
    ["Location", person.location ?? (snapshot.location as string | undefined)],
    ["Country", person.country],
    ["Met", [person.met_where, person.met_at].filter(Boolean).join(" · ")],
    ["Added", timeAgo(person.created_at)],
    ["Outreach fit", person.score != null ? `${person.score_tier ?? ""} ${person.score}`.trim() : null],
    ["Followers", (person.signals as { followers?: number } | null)?.followers],
    ["Revenue", (person.registry as { revenue?: string | number } | null)?.revenue],
    ["Employees", (person.registry as { employees?: string | number } | null)?.employees],
  ];
  return (
    <section className="panel">
      <PanelHead title="Profile" />
      <div className="panel-pad" style={{ paddingTop: 10 }}>
        <dl className="facts">
          {facts.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => (
            <div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>
          ))}
        </dl>
        {person.notes && <div className="muted" style={{ marginTop: 10, whiteSpace: "pre-wrap" }}>{person.notes}</div>}
        {!person.notes && facts.every(([, v]) => !v) && <div className="dim">Nothing known yet. Edit to add it.</div>}
        <label className="field" style={{ marginTop: 14, maxWidth: 260 }}><span>CRM section</span>
          <Select value={groupOf(crmOf)}
            // the section it would be in anyway is not saved, so it keeps following their history (a booked call moves them on)
            onChange={(e) => { const g = e.target.value as CrmGroup; void patch({ crm_group: g === autoGroupOf(crmOf) ? null : g }); }}>
            {CRM_GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
          </Select>
        </label>
      </div>
    </section>
  );
}

function EditDrawer({ person, onClose, onSave, onLive }: { person: PersonDetail; onClose: () => void; onSave: (p: Record<string, unknown>) => Promise<void>; onLive: (p: Record<string, unknown>) => Promise<void> }) {
  const [start] = useState(() => ({
    full_name: person.full_name ?? "", company: person.company ?? "", title: person.title ?? "", relationship: person.relationship,
    met_where: person.met_where ?? "", met_at: person.met_at ?? "", location: person.location ?? "", tags: person.tags.join(", "), notes: person.notes ?? "",
  }));
  const [f, setF] = useState(start);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF((s) => ({ ...s, [k]: e.target.value }));
  const field = (k: keyof typeof f, label: string, props: Record<string, unknown> = {}) => (
    <label className="field"><span>{label}</span><Input value={f[k] as string} onChange={set(k)} {...props} /></label>
  );
  // Save sends only what he changed here, so nothing the Mac filed while the drawer was open is written over.
  // Tags merge: the ones he took out go, the ones he added come in, anything new on the card (rejected, a candidate tag) stays.
  const changes = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(start) as (keyof typeof start)[]) {
      if (k === "tags" || f[k] === start[k]) continue;
      out[k] = k === "met_at" ? f.met_at || null : f[k];
    }
    const split = (t: string) => t.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
    const was = split(start.tags), now = split(f.tags);
    if (was.join(",") !== now.join(",")) {
      const gone = new Set(was.filter((t) => !now.includes(t)));
      out.tags = [...new Set([...person.tags.filter((t) => !gone.has(t)), ...now])];
    }
    return out;
  };
  return (
    <Drawer open onClose={onClose} title={`Edit ${person.full_name ?? "person"}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={busy} onClick={async () => { setBusy(true); try { await onSave(changes()); } finally { setBusy(false); } }}>{busy ? "Saving…" : "Save"}</Button></>}>
      <div className="grid g-2e">
        <div style={{ gridColumn: "1 / -1" }}>{field("full_name", "Name")}</div>
        {field("company", "Company")}{field("title", "Title")}
        <label className="field"><span>Relationship</span>
          <Select value={f.relationship} onChange={(e) => setF((s) => ({ ...s, relationship: e.target.value as Relationship }))}>
            {RELATIONSHIPS.map((r) => <option key={r} value={r}>{RELATIONSHIP_LABEL[r]}</option>)}
          </Select>
        </label>
        {field("location", "Location")}
        {field("met_where", "Where you met")}{field("met_at", "When", { type: "date" })}
      </div>
      {/* Channels save as you leave each box (no Save needed): every link, several emails, other links. */}
      <div className="label-sm">Ways to reach them</div>
      <LinksEditor person={person} patch={onLive} />
      {field("tags", "Tags", { placeholder: "comma separated" })}
      <label className="field"><span>About</span><Textarea value={f.notes} onChange={set("notes")} style={{ minHeight: 110 }} placeholder="Standing notes: who they are, what they want, what matters to them." /></label>
    </Drawer>
  );
}
