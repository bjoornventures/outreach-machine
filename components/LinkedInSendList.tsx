"use client";

/**
 * The banner send list — every person who has accepted and is owed their first message.
 *
 * ⚠ IT READS THE BOARD'S OWN `toContact` STAGE, not /api/outreach/queue. The first version fetched
 * the due-touch queue and showed NINE people while the board's "Send banner" column showed 53:
 * `dueTouches()` only returns touches whose due_at has arrived, and a freshly accepted person's
 * banner step is dated ahead. Two lists claiming to be the same work and disagreeing by 44 people
 * is worse than either one alone, so there is now one source and the column it duplicated is gone.
 *
 * Thin rows on purpose. Adam works this by clicking down it — name left, action right, always in
 * the same place — and the banner only takes up space once it exists.
 *
 * ONE button after generation, because it is one gesture in LinkedIn: copy the message, open their
 * profile, download the PNG. Then in their chat: attach → pick the banner → ⌘V.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Download, Check, RefreshCw } from "lucide-react";
import { Button, Card, Empty, SectionTitle } from "@/components/ui";
import { jpost } from "@/lib/clientapi";
import type { BoardCard } from "@/lib/track-board";

interface Kit {
  banner: string | null;
  message: string | null;
  generating?: boolean;
  run?: { status: string; error?: string | null } | null;
}

export default function LinkedInSendList({ cards, onChange }: {
  cards: BoardCard[];
  onChange: () => Promise<void>;
}) {
  // Workable first. Someone whose step is blocked still renders, greyed with its reason, but must
  // never sit above a person who is ready.
  const rows = cards.slice().sort(
    (a, b) => Number(Boolean(a.blocked_reason)) - Number(Boolean(b.blocked_reason))
  );
  const ready = rows.filter((c) => !c.blocked_reason).length;

  return (
    <Card className="p-4">
      <SectionTitle right={<span className="text-[11px] text-[var(--faint)]">{ready} to send</span>}>
        Send banners
      </SectionTitle>

      {!rows.length ? (
        <Empty>Nobody waiting on a message. Import the people who just accepted above.</Empty>
      ) : (
        /* The same inset well the board columns use. A bare divided list floating on the card
           background is what made this read as unfinished beside them. */
        <div className="divide-y divide-[var(--panel-2)] overflow-hidden rounded-lg border border-[var(--panel-2)] bg-[var(--bg)]">
          {rows.map((c) => <Row key={c.id} card={c} onChange={onChange} />)}
        </div>
      )}
    </Card>
  );
}

function Row({ card, onChange }: { card: BoardCard; onChange: () => Promise<void> }) {
  const [kit, setKit] = useState<Kit | null>(null);
  const [busy, setBusy] = useState(false);
  const [prepped, setPrepped] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const blocked = Boolean(card.blocked_reason);

  const load = useCallback(async () => {
    if (blocked) return;
    try {
      const r = await fetch(`/api/outreach/banner/${card.id}`);
      const d = (await r.json().catch(() => ({}))) as Kit & { error?: string };
      if (r.ok) setKit(d);
    } catch { /* the row still works without a banner */ }
  }, [card.id, blocked]);
  useEffect(() => { void load(); }, [load]);

  // Poll only while a build is in flight. The run survives navigation, so a row re-attaches to it
  // on the next mount instead of starting a second one.
  useEffect(() => {
    if (!kit?.generating) return;
    const i = setInterval(() => { void load(); }, 4000);
    return () => clearInterval(i);
  }, [kit?.generating, load]);

  async function generate() {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/outreach/banner/${card.id}`, { method: "POST" });
      const d = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) { setErr(d.error ?? `HTTP ${r.status}`); return; }
      setKit((k) => ({ ...(k ?? { banner: null, message: null }), generating: true }));
      await load();
    } catch { setErr("Couldn't reach the server."); }
    finally { setBusy(false); }
  }

  /** The one gesture: copy the message, open their profile, download the banner. */
  async function sendKit() {
    // The STORED message wins over the board's rendered copy: it is the one written in the language
    // the kit actually came out in. A Swede who posts in English gets an English banner and a
    // Swedish DM, and that split is deliberate.
    const message = kit?.message ?? card.copy;
    if (message) { try { await navigator.clipboard.writeText(message); } catch { /* blocked */ } }
    if (card.profile_url) window.open(card.profile_url, "_blank");
    if (kit?.banner) {
      try {
        const res = await fetch(kit.banner);
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement("a");
        a.href = url;
        a.download = `banner-${(card.full_name ?? "contact").replace(/\s+/g, "-")}.png`;
        a.click();
        URL.revokeObjectURL(url);
      } catch {
        // A blocked blob download still beats no banner — open it and let him save it by hand.
        window.open(kit.banner, "_blank");
      }
    }
    setPrepped(true);
  }

  // Logged through the board's own endpoint, so marking sent here advances the cadence exactly the
  // way the column used to — same write, same next-step dating, no second code path to drift.
  async function markSent() {
    if (!card.touch_id) { setErr("no step to log against"); return; }
    setBusy(true); setErr(null);
    try {
      await jpost("/api/track/log", { id: card.id, touchId: card.touch_id, action: "sent" });
      await onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "could not mark sent");
    } finally { setBusy(false); }
  }

  return (
    <div className={`px-3 py-2 ${blocked ? "opacity-45" : ""}`}>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            {/* The name IS the link to their profile — checking who someone is before sending them
                a banner is the most common thing done from this row, and it was a copy-paste. */}
            {card.profile_url ? (
              <a href={card.profile_url} target="_blank" rel="noreferrer"
                title="Open their LinkedIn profile"
                className="truncate text-[13px] font-medium text-[var(--text)] transition-colors hover:text-[var(--ember)] hover:underline">
                {card.full_name ?? "?"}
              </a>
            ) : (
              <span className="truncate text-[13px] font-medium text-[var(--text)]">{card.full_name ?? "?"}</span>
            )}
            <span className="truncate text-[11px] text-[var(--dim)]">{card.company ?? ""}</span>
          </div>
          {blocked
            ? <p className="mt-0.5 text-[10px] text-[var(--faint)]">{card.blocked_reason}</p>
            : err && <p className="mt-0.5 text-[10px] text-[#E5484D]">{err}</p>}
        </div>

        {!blocked && (
          <div className="flex flex-shrink-0 items-center gap-1.5">
            {kit?.generating ? (
              <span className="flex items-center gap-1 text-[11px] text-[var(--faint)]">
                <Loader2 size={11} className="animate-spin" /> Building…
              </span>
            ) : kit?.banner ? (
              <>
                <Button size="sm" variant={prepped ? "ghost" : "primary"} onClick={() => void sendKit()}
                  title="Copies the message, opens their profile and downloads the banner">
                  <Download size={12} /> {prepped ? "Ready — attach + ⌘V" : "Copy + open + download"}
                </Button>
                <button onClick={() => void generate()} disabled={busy}
                  title="Rebuild the banner" aria-label={`Rebuild the banner for ${card.full_name ?? "this contact"}`}
                  className="cursor-pointer rounded-md border border-[var(--line)] p-1.5 text-[var(--dim)] transition-colors hover:border-[var(--ember)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-40">
                  <RefreshCw size={12} />
                </button>
                <button onClick={() => void markSent()} disabled={busy}
                  title="Mark sent" aria-label={`Mark the banner to ${card.full_name ?? "this contact"} as sent`}
                  className="cursor-pointer rounded-md border border-[var(--line)] p-1.5 text-[var(--dim)] transition-colors hover:border-[#34D399] hover:text-[#34D399] disabled:cursor-not-allowed disabled:opacity-40">
                  <Check size={12} />
                </button>
              </>
            ) : (
              <Button size="sm" variant="ghost" busy={busy} onClick={() => void generate()}>
                Generate banner
              </Button>
            )}
          </div>
        )}
      </div>

      {kit?.banner && (
        <a href={kit.banner} target="_blank" rel="noreferrer"
          title="Open the full-size banner"
          className="mt-2 block overflow-hidden rounded-md border border-[var(--panel-2)] transition-colors hover:border-[var(--line)]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={kit.banner} alt={`Banner for ${card.full_name ?? "this contact"}`} className="block w-full" />
        </a>
      )}
    </div>
  );
}
