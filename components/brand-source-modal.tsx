"use client";

// "Find brands" — the paid step, so the modal is explicit about what each toggle costs and what
// signal it buys. Meta Ad Library is the default because a brand running ads has already proved it
// pays for marketing; Google Maps is what supplies the phone number the day-5 touch needs.

import { useState } from "react";
import { Loader2, Camera, Phone, Megaphone } from "lucide-react";
import { BRAND_CATEGORIES, sectorKeysFor, type BrandSegment } from "@/lib/brand-targeting";

const COUNTRIES = [
  { code: "SE", label: "Sweden" }, { code: "NO", label: "Norway" },
  { code: "DK", label: "Denmark" }, { code: "FI", label: "Finland" },
];

export function BrandSourceModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [segment, setSegment] = useState<BrandSegment>("dtc");
  const [sectors, setSectors] = useState<string[]>(() => sectorKeysFor("dtc").slice(0, 3));
  const [country, setCountry] = useState("SE");
  const [perRun, setPerRun] = useState("3");
  const [maxItems, setMaxItems] = useState("15");
  const [enrich, setEnrich] = useState(true);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<Record<string, number | string[]> | null>(null);
  const [error, setError] = useState<string | null>(null);

  const available = sectorKeysFor(segment);
  const chip = (active: boolean) =>
    `rounded-full px-2.5 py-1 text-[11px] cursor-pointer transition-colors ${active ? "bg-[var(--blue)] text-[var(--ink-on-blue)] font-medium" : "border border-[var(--line)] text-[var(--dim)] hover:text-[var(--text)]"}`;
  const num = "mt-1 block w-24 rounded-md border border-[var(--line)] bg-[var(--bg)] px-3 py-2 text-xs text-[var(--text)] focus:border-[var(--ember)] focus:outline-none";

  function switchSegment(s: BrandSegment) {
    setSegment(s);
    setSectors(sectorKeysFor(s).slice(0, 3));
    setResult(null);
  }
  const toggle = (v: string) => setSectors(sectors.includes(v) ? sectors.filter((x) => x !== v) : [...sectors, v]);

  async function submit() {
    setSaving(true); setError(null); setResult(null);
    try {
      const r = await fetch("/api/email/source", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "brands", brandSegment: segment, sectors, countryCode: country,
          perRun: Number(perRun) || 3, maxItems: Number(maxItems) || 15, enrich,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? "Source failed");
      setResult(d);
    } catch (e) { setError(e instanceof Error ? e.message : "Source failed"); }
    finally { setSaving(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-6 fade-in" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-base font-semibold">Find brands</h2>
        <p className="mt-1 text-xs text-[var(--dim)]">
          Meta Ad Library first (already paying for marketing), Google Maps second (supplies the phone number).
          <span className="text-[#c99a4a]"> Costs Apify credits.</span>
        </p>

        <div className="mt-4 flex gap-1.5">
          <button onClick={() => switchSegment("dtc")} className={chip(segment === "dtc")}>Consumer / DTC</button>
          <button onClick={() => switchSegment("b2b_product")} className={chip(segment === "b2b_product")}>B2B with a product</button>
        </div>
        <p className="mt-2 text-[11px] text-[var(--faint)]">
          {segment === "dtc"
            ? "Products that render well and sell on how they look."
            : "The Clientco shape — a real product, a marketing budget, and almost no video."}
        </p>

        <div className="mt-4 text-[10px] uppercase tracking-wide text-[var(--faint)]">Categories</div>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {available.map((k) => (
            <button key={k} onClick={() => toggle(k)} className={chip(sectors.includes(k))}>{BRAND_CATEGORIES[k].label}</button>
          ))}
        </div>

        <div className="mt-4 flex flex-wrap items-end gap-4">
          <label className="block text-xs text-[var(--dim)]">Country
            <select value={country} onChange={(e) => setCountry(e.target.value)} className={`${num} w-32 cursor-pointer`}>
              {COUNTRIES.map((c) => <option key={c.code} value={c.code} className="bg-[var(--panel-2)]">{c.label}</option>)}
            </select>
          </label>
          <label className="block text-xs text-[var(--dim)]">Searches / run
            <input type="number" min="1" max="10" value={perRun} onChange={(e) => setPerRun(e.target.value)} className={num} />
          </label>
          <label className="block text-xs text-[var(--dim)]">Places / search
            <input type="number" min="1" max="60" value={maxItems} onChange={(e) => setMaxItems(e.target.value)} className={num} />
          </label>
        </div>

        <label className="mt-4 flex cursor-pointer items-start gap-2 rounded-lg border border-[var(--line)] bg-[var(--panel-2)] p-3">
          <input type="checkbox" checked={enrich} onChange={(e) => setEnrich(e.target.checked)} className="mt-0.5" />
          <span className="text-[11px] text-[#aaa]">
            <span className="font-medium text-[var(--text)]">Scrape Instagram signals</span>
            <span className="mt-0.5 block text-[10px] leading-relaxed text-[var(--dim)]">
              Handle comes off their own site (free). One batched scrape gets followers, engagement and video share —
              the three numbers the email quotes back at them. Turn off to fill the funnel cheaply and enrich later.
            </span>
          </span>
        </label>

        {result && (
          <div className="mt-4 rounded-lg border border-[#34D399]/30 bg-[#34D399]/5 px-3 py-2.5 text-[11px] text-[#34D399]">
            <div>Pulled {String(result.rawCount ?? 0)} · imported <b>{String(result.inserted ?? 0)}</b> ({String(result.duplicates ?? 0)} dupes{result.droppedSameDomain ? `, ${String(result.droppedSameDomain)} same-company` : ""})</div>
            <div className="mt-1.5 flex flex-wrap gap-3 text-[10px] text-[#7bbf9a]">
              <span className="inline-flex items-center gap-1"><Camera size={10} /> {String(result.withInstagram ?? 0)} with a handle</span>
              <span className="inline-flex items-center gap-1"><Phone size={10} /> {String(result.withPhone ?? 0)} with a number</span>
            </div>
            {Array.isArray(result.searches) && result.searches.length > 0 && (
              <div className="mt-1.5 text-[10px] text-[#5f9e7f]">{(result.searches as string[]).slice(0, 6).join(" · ")}</div>
            )}
          </div>
        )}
        {error && <div className="mt-4 rounded border border-[#EF4444]/40 bg-[#EF4444]/10 px-3 py-2 text-[11px] text-[#EF4444]">{error}</div>}

        <div className="mt-5 flex justify-end gap-2">
          <button onClick={onClose} className="rounded-md border border-[var(--line)] px-3 py-2 text-xs text-[var(--dim)] hover:text-[var(--text)] cursor-pointer">Close</button>
          {result
            ? <button onClick={onDone} className="rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] cursor-pointer">Done</button>
            : <button onClick={() => void submit()} disabled={saving || !sectors.length}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--blue)] px-3 py-2 text-xs font-medium text-[var(--ink-on-blue)] disabled:opacity-50 cursor-pointer">
                {saving ? <Loader2 size={12} className="animate-spin" /> : <Megaphone size={12} />} {saving ? "Sourcing…" : "Find brands"}
              </button>}
        </div>
      </div>
    </div>
  );
}
