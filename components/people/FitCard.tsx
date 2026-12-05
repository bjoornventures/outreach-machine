"use client";

// Alessandro's checklist on the person: six gates, nine signals, one number.

import { useState } from "react";
import { Score } from "@/components/hub";
import { CHECKS, GATES, SIGNALS, scoreQualification, TIER_LABEL, type Answer, type Qualification } from "@/lib/qualification";

export function FitCard({ personId, initial }: { personId: string; initial: Qualification }) {
  const [q, setQ] = useState<Qualification>(initial);
  const [saving, setSaving] = useState(false);
  const fit = scoreQualification(q);

  async function set(key: string, value: Answer) {
    const next = { ...q, [key]: q[key] === value ? null : value };
    setQ(next);
    setSaving(true);
    try {
      await fetch(`/api/people/${personId}/qualification`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ answers: next }) });
    } finally {
      setSaving(false);
    }
  }

  const row = (c: (typeof CHECKS)[number]) => (
    <div key={c.key} className="fit-row" title={c.hint}>
      <span className="fit-label">{c.label}{c.type === "signal" && c.weight > 1 && <span className="dim"> ×{c.weight}</span>}</span>
      <span className="fit-toggle" role="group" aria-label={c.label}>
        <button type="button" className={`t yes${q[c.key] === "yes" ? " on" : ""}`} onClick={() => void set(c.key, "yes")}>Yes</button>
        <button type="button" className={`t no${q[c.key] === "no" ? " on" : ""}`} onClick={() => void set(c.key, "no")}>No</button>
      </span>
    </div>
  );

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Fit</h2>
        <div className="panel-right">
          {saving && <span className="dim">saving…</span>}
          <Score tone={fit.gateFailed.length ? "down" : fit.tier === "dream" ? "hot" : fit.tier === "watch" ? "up" : "flat"}>
            {fit.answered ? `${fit.score} · ${TIER_LABEL[fit.tier]}` : "not scored"}
          </Score>
        </div>
      </div>
      <div className="panel-pad" style={{ paddingTop: 12 }}>
        {fit.gateFailed.length > 0 && (
          <div className="banner bad" style={{ marginBottom: 12 }}>
            A gate failed: {fit.gateFailed.map((k) => CHECKS.find((c) => c.key === k)?.label).join(", ")}. Not a client, whatever the rest says.
          </div>
        )}
        <div className="label-sm">Gates · any no ends it</div>
        <div className="fit-list">{GATES.map(row)}</div>
        <div className="label-sm" style={{ marginTop: 14 }}>Signals · money already moving</div>
        <div className="fit-list">{SIGNALS.map(row)}</div>
      </div>
    </section>
  );
}
