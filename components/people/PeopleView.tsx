"use client";

// /people — everyone Adam has a relationship with, one row each. Machine-sourced leads stay out
// unless asked for; they have their own machine under MORE.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Search, Star } from "lucide-react";
import { PageHead, Button, Input, Chip, Score, Table, Empty, Panel } from "@/components/hub";
import { QuickAddDrawer } from "@/components/people/QuickAddDrawer";
import { ChannelIcons } from "@/components/people/channels";
import { timeAgo } from "@/components/tracking-ui";
import { RELATIONSHIP_LABEL, type PersonRow, type Relationship } from "@/lib/people";

type FilterKey = "default" | "client" | "prospect" | "network" | "partner" | "dream100" | "lead" | "past";
const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "default", label: "Everyone" }, { key: "client", label: "Clients" }, { key: "prospect", label: "Prospects" },
  { key: "network", label: "Network" }, { key: "partner", label: "Partners" }, { key: "dream100", label: "Dream 100" },
  { key: "lead", label: "Leads" }, { key: "past", label: "Past" },
];

export function relationshipTone(r: Relationship): "good" | "gold" | "dim" | undefined {
  return r === "client" ? "good" : r === "prospect" ? "gold" : r === "past" || r === "lead" ? "dim" : undefined;
}

export function fitTone(score: number | null): "hot" | "up" | "flat" | "down" {
  if (score == null) return "flat";
  return score >= 70 ? "hot" : score >= 40 ? "up" : "down";
}

export default function PeopleView() {
  const router = useRouter();
  const [filter, setFilter] = useState<FilterKey>("default");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<PersonRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    const p = new URLSearchParams();
    if (filter === "dream100") { p.set("relationship", "all"); p.set("dream100", "1"); }
    else p.set("relationship", filter);
    if (q.trim()) p.set("q", q.trim());
    try {
      const res = await fetch(`/api/people?${p}`);
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not load");
      setRows(d.rows); setTotal(d.total);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load");
    } finally {
      setLoading(false);
    }
  }, [filter, q]);

  useEffect(() => { const t = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(t); }, [load, q]);

  const subtitle = useMemo(() => {
    if (loading) return "Loading…";
    const n = total === rows.length ? `${total}` : `${rows.length} of ${total}`;
    return `${n} ${total === 1 ? "person" : "people"}${filter === "default" ? " you have a relationship with" : ""}.`;
  }, [loading, total, rows.length, filter]);

  return (
    <>
      <PageHead title="People" subtitle={subtitle}
        actions={<Button variant="primary" onClick={() => setAdding(true)}><Plus /> Add person</Button>} />

      <div className="people-bar">
        <div className="chips">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" className={`chip${filter === f.key ? " on" : ""}`} onClick={() => setFilter(f.key)}>
              {f.key === "dream100" && <Star />}{f.label}
            </button>
          ))}
        </div>
        <label className="search">
          <Search />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, email…" />
        </label>
      </div>

      {err && <div className="banner bad" role="alert">{err}</div>}

      <Panel>
        {!loading && !rows.length ? (
          <Empty title={filter === "default" ? "Nobody here yet" : "Nobody matches"} action={<Button variant="primary" onClick={() => setAdding(true)}><Plus /> Add the first person</Button>}>
            {filter === "default" ? "Add the people you meet, the ones you want to work with, and the ones you already do." : "Try another filter or a shorter search."}
          </Empty>
        ) : (
          <Table>
            <thead>
              <tr>
                <th>Name</th><th>Relationship</th><th>Channels</th><th>Fit</th><th>Last contact</th><th>Next</th><th>Tags</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="row" onClick={() => router.push(`/people/${p.id}`)}>
                  <td>
                    <div className="person-cell">
                      <span className="name">{p.dream100 && <Star className="star" />}{p.full_name ?? "—"}</span>
                      <span className="sub">{[p.title, p.company].filter(Boolean).join(" · ") || p.headline || ""}</span>
                    </div>
                  </td>
                  <td><Chip tone={relationshipTone(p.relationship)} on={p.relationship === "network" || p.relationship === "partner"}>{RELATIONSHIP_LABEL[p.relationship]}</Chip></td>
                  <td><ChannelIcons person={p} /></td>
                  <td>{p.qualification_score == null ? <span className="dim">—</span> : <Score tone={fitTone(p.qualification_score)}>{p.qualification_score}</Score>}</td>
                  <td className="dim" title={p.last_contact_at ?? undefined}>{p.last_contact_at ? timeAgo(p.last_contact_at) : "never"}</td>
                  <td className="dim">{p.next_touch_at ? <span title={p.next_touch_label ?? undefined} className={new Date(p.next_touch_at) < new Date() ? "bad" : undefined}>{timeAgo(p.next_touch_at).replace(" ago", "")}{new Date(p.next_touch_at) < new Date() ? " overdue" : ""}</span> : "—"}</td>
                  <td><div className="chips">{p.tags.slice(0, 3).map((t) => <Chip key={t} tone="dim">{t}</Chip>)}{p.tags.length > 3 && <span className="dim">+{p.tags.length - 3}</span>}</div></td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Panel>

      <QuickAddDrawer open={adding} onClose={() => setAdding(false)} onCreated={() => void load()} />
    </>
  );
}
