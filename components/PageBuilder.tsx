"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui";
import BlockEditor from "@/components/BlockEditor";
import type { ValueBlock } from "@/lib/value-page";
import { jget, jpost } from "@/lib/clientapi";

/**
 * The page builder — the thing that replaced a CLI scaffolder and a Netlify redeploy.
 *
 * Saving writes a row to `value_pages`, and the public site renders that row per request, so the
 * URL is live the instant this returns. That is what makes "add the Loom afterwards" a five-second
 * edit rather than a second build: record the video, paste the id, save.
 *
 * Three problems, never two or four. It is the shape of the page and the whole argument it makes.
 */
export interface PageSubject {
  id: string;
  full_name: string;
  company: string | null;
  language: "sv" | "en";
  page_url: string | null;
  /** Preferred lookup key. The /pages screen knows the slug; a WhatsApp card only knows the person. */
  slug?: string;
  /** WhatsApp cards pass true while the page does not exist yet; other callers can omit it. */
  blocked?: boolean;
  /**
   * Which template a NEW page starts on. The high-value board passes "high_value" so building
   * from a person's card opens the template that lane actually uses; everything else defaults to
   * the standard four-section page. Ignored once a page exists — that row already knows.
   */
  variant?: "standard" | "high_value";
}

export default function PageBuilder({ subject, onDone }: { subject: PageSubject; onDone: () => void | Promise<void> }) {
  const person = subject;
  // THE THREE, PREFILLED — Alessandro's spine, not a set I invented.
  //
  // "The three biggest things I've seen business owners get wrong when it comes to social media:
  // not having clear content, not having conversion, and not having tracking. Show how you fix the
  // first one, the second one, the third one." — 2026-08-23 group coaching.
  //
  // The reason it is these three and not a tidier-sounding set: each one justifies a different part
  // of the fee — content, landing pages, and the tracking system. Three problems is three things to
  // charge for. A page that names only "you need more content" can only ever sell one.
  //
  // The bodies are starting points. They have to end up specific to the business or the page reads
  // generated — but a draft to edit is faster than a blank box.
  //
  // ⚠ THE THIRD ONE IS PHRASED CAREFULLY. It read "Ni vet inte vad som fungerar / varje månad är en
  // gissning" — three assertions about what the prospect does not know, to someone who may well
  // know perfectly well. It also said nothing: "what's working" can mean anything. The gap now sits
  // in the SETUP (nothing connects a post to a conversation), not in them, and it names the actual
  // measurable — a booked call, not "results". Same rule as the other two: an observation with a
  // cost, never a verdict on them.
  const DEFAULTS: Record<"sv" | "en", { title: string; body: string }[]> = {
    sv: [
      { title: "För få ser vad ni kan göra",
        body: "Ni har svaret på det era kunder faktiskt behöver. Men det når bara dem som redan hittat er. Resten letar fortfarande, och hittar någon annan." },
      { title: "Trafik betalar inga räkningar",
        body: "Även när folk hittar er finns det inget som tar dem vidare. Uppmärksamheten tar slut i flödet istället för att bli ett samtal." },
      { title: "Views syns. Kunder gör det inte.",
        body: "Räckvidd går att mäta direkt. Vilket inlägg som faktiskt ledde till ett samtal gör det inte, inte om ingenting kopplar ihop dem. Det är den kopplingen som avgör vad ni gör mer av nästa månad." },
    ],
    en: [
      { title: "Too few people see what you can do",
        body: "You have the answer your customers actually need. But it only reaches the ones who already found you. The rest are still looking, and they are finding someone else." },
      { title: "Traffic does not pay the bills",
        body: "Even when people find you, nothing carries them further. The attention ends in the feed instead of becoming a conversation." },
      { title: "Views are visible. Customers are not.",
        body: "Reach is easy to measure. Which post actually led to a conversation is not, not unless something connects the two. That connection is what decides what you do more of next month." },
    ],
  };

  // THE DEFAULT HEADLINE, chosen by Adam 2026-09-07.
  //
  // It pairs attention with money, which is the pitch in two lines: Alessandro's "all the traffic
  // in the world is not going to pay your bills". It also works for a prospect who ALREADY has an
  // audience — the earlier drafts all said the market did not know them, which reads as no research
  // the moment someone has five thousand followers. "Mer" and "bättre" grant what they have and
  // ask for more of it.
  //
  // Prefilled rather than blank because it is a template. Overwrite it whenever the research gives
  // something sharper: a line naming what they actually do always beats this one.
  const HEADLINE: Record<"sv" | "en", string> = {
    sv: "Ni förtjänar mer uppmärksamhet.\nOch *bättre betalt för den*.",
    en: "You deserve more attention.\nAnd *better paid for it*.",
  };
  const [headline, setHeadline] = useState(HEADLINE[person.language === "en" ? "en" : "sv"]);
  const [things, setThings] = useState(() =>
    DEFAULTS[person.language === "en" ? "en" : "sv"].map((t) => ({ ...t })));
  // Fixed. Every page is Bjoorn Ventures brand now, so there is nothing to pick — the value is
  // still sent so existing rows keep a sane `brand` object.
  const accent = "#3F6D85";
  const [loomId, setLoomId] = useState("");
  const [slug, setSlug] = useState<string | null>(person.slug ?? null);

  // THE SECOND TEMPLATE. Same skeleton — headline, the three fixed problems, the Loom, the booker
  // — with one section added between the problems and the video for the work Adam did by hand
  // before sending the link. The three problems stay fixed on BOTH templates: the specificity
  // budget goes on the headline, the built asset and the Loom, never on rewriting the three.
  const [variant, setVariant] = useState<"standard" | "high_value">(person.variant ?? "standard");
  const [blocks, setBlocks] = useState<ValueBlock[]>([]);
  const [blocksTitle, setBlocksTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(person.page_url);
  /** Blocked pages always show the full form; finished ones open in Loom-only mode. */
  const [full, setFull] = useState(false);

  // Editing an existing page loads it first, so saving can never blank fields the form did not show.
  useEffect(() => {
    if (!person.page_url && !person.slug) return;
    // By slug when we have one: a page with no contact behind it cannot be found any other way.
    const q = person.slug
      ? `slug=${encodeURIComponent(person.slug)}`
      : `contact_id=${encodeURIComponent(person.id)}`;
    jget<{ page: Record<string, unknown> | null }>(`/api/value-page?${q}`)
      .then((r) => {
        const pg = r.page; if (!pg) return;
        setHeadline(String(pg.headline ?? ""));
        setLoomId(String(pg.loom_id ?? ""));
        setSlug(String(pg.slug ?? ""));
        const t = pg.things as { title: string; body: string }[] | undefined;
        if (Array.isArray(t) && t.length === 3) setThings(t);
        // The row is the truth about which template this is — a caller's default must not flip an
        // existing high-value page back to standard and silently orphan its blocks on save.
        setVariant(pg.variant === "high_value" ? "high_value" : "standard");
        setBlocks(Array.isArray(pg.blocks) ? (pg.blocks as ValueBlock[]) : []);
        setBlocksTitle(String(pg.blocks_title ?? ""));
      })
      .catch(() => {});
  }, [person.id, person.page_url, person.slug]);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await jpost<{ url: string; slug?: string }>("/api/value-page", {
        contact_id: person.id, slug: slug ?? undefined,
        lang: person.language, for_name: person.full_name, company: person.company ?? person.full_name,
        headline, things, loom_id: loomId, brand: { accent },
        variant, blocks, blocks_title: blocksTitle,
      });
      setUrl(r.url);
      // Remember the slug the server settled on. Without this, a page created here keeps filing
      // its uploads under _unfiled for the rest of the session.
      if (r.slug) setSlug(r.slug);
      await onDone();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  const field = "w-full rounded border border-[#242424] bg-[var(--panel-2)] px-2.5 py-1.5 text-xs text-[var(--text)] outline-none focus:border-[var(--ember)]";

  // THE COMMON CASE, ON ITS OWN. A page that exists and is only waiting for its video does not need
  // a headline box and six problem fields on screen — it needs one field and a save. Everything
  // else is behind "Edit the text", which is the rarer job.
  if (!person.blocked && !full) {
    return (
      <div className="mt-2 space-y-2 rounded bg-[var(--panel-2)] p-3">
        <p className="flex items-center gap-2 text-xs text-[var(--dim)]">
          Loom → Share → Copy link, then paste it here.
          {variant === "high_value" && (
            <span className="rounded bg-[#A78BFA]/15 px-1.5 py-0.5 text-[10px] text-[#A78BFA]">
              high value · {blocks.length} block{blocks.length === 1 ? "" : "s"}
            </span>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <input value={loomId} onChange={(e) => setLoomId(e.target.value)}
            className={`${field} flex-1 min-w-[16rem]`} placeholder="https://www.loom.com/share/…" />
          <Button disabled={busy} onClick={save}>{busy ? "Saving…" : "Save"}</Button>
          <button onClick={() => setFull(true)} className="text-xs text-[var(--faint)] hover:text-[var(--ember)]">Edit the text</button>
        </div>
        {err && <p className="text-xs text-[#E5484D]">{err}</p>}
        {url && <a href={url} target="_blank" rel="noreferrer" className="block text-xs text-[var(--ember)] hover:underline">{url}</a>}
      </div>
    );
  }

  return (
    <div className="mt-2 space-y-2 rounded bg-[var(--panel-2)] p-3">
      <p className="text-xs text-[var(--dim)]">
        {person.blocked
          ? "They said yes. Build their page — it goes live the moment you save."
          : "Editing the live page. Changes show immediately."}
      </p>

      {/* WHICH TEMPLATE. Two, and only ever two — a page shape is a decision Adam made once, not a
          per-prospect design exercise. Standard is what goes out after a yes; high value is the
          same page with the work he did by hand in it, for someone worth a day. */}
      <div className="flex flex-wrap items-center gap-1.5">
        {([
          ["standard", "Standard", "Headline, three problems, Loom, booking."],
          ["high_value", "High value", "The same, plus what you built for them."],
        ] as const).map(([v, label, hint]) => (
          <button key={v} type="button" onClick={() => setVariant(v)} title={hint}
            className={`cursor-pointer rounded px-2 py-1 text-[11px] transition-colors ${
              variant === v
                ? "bg-[#A78BFA]/15 text-[#A78BFA] ring-1 ring-[#A78BFA]/40"
                : "text-[var(--faint)] hover:text-[var(--text)]"}`}>
            {label}
          </button>
        ))}
        <span className="text-[10px] text-[var(--faint)]">
          {variant === "high_value"
            ? "One extra section, between the problems and the Loom."
            : "Four sections. Nothing else."}
        </span>
      </div>

      <input value={headline} onChange={(e) => setHeadline(e.target.value)} className={field}
        placeholder="Headline — e.g. Ni bygger X. Och marknaden *vet inte om det*." />
      <p className="-mt-1 text-[10px] text-[var(--faint)]">
        A default that works for anyone. Replace it whenever the research gives you something
        sharper: what they actually do, then the gap. Wrap a phrase in *stars* to accent it.
      </p>

      {things.map((t, i) => (
        <div key={i} className="flex gap-2">
          <span className="pt-2 font-mono text-[10px] text-[var(--faint)]">{String(i + 1).padStart(2, "0")}</span>
          <div className="flex-1 space-y-1">
            <input value={t.title} className={field} placeholder={`Problem ${i + 1} — title`}
              onChange={(e) => setThings((v) => v.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            <textarea value={t.body} rows={2} className={field} placeholder="Two or three sentences. What it costs them."
              onChange={(e) => setThings((v) => v.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))} />
          </div>
        </div>
      ))}

      {/* IN THE SAME ORDER AS THE PAGE — after the three problems, before the Loom field. The form
          is the page, top to bottom, so what he is editing is never a guess. */}
      {variant === "high_value" && (
        <>
          <input value={blocksTitle} onChange={(e) => setBlocksTitle(e.target.value)} className={field}
            placeholder={person.language === "en"
              ? "Section heading — default: Here is how I would *fix it*."
              : "Rubrik för sektionen — standard: Så här skulle jag *lösa det*."} />
          <BlockEditor blocks={blocks} onChange={setBlocks} slug={slug} onError={setErr} />
        </>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input value={loomId} onChange={(e) => setLoomId(e.target.value)}
          className={`${field} flex-1 min-w-[12rem]`} placeholder="Paste the whole Loom link once you have recorded it" />
      </div>

      {err && <p className="text-xs text-[#E5484D]">{err}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={busy} onClick={save}>{busy ? "Saving…" : person.blocked ? "Build the page" : "Save changes"}</Button>
        {url && (
          <a href={url} target="_blank" rel="noreferrer" className="text-xs text-[var(--ember)] hover:underline">{url}</a>
        )}
      </div>
    </div>
  );
}
