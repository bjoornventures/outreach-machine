"use client";

import { useEffect } from "react";
import type { Via } from "@/lib/press-flow";

type Report = { event: "open" | "play" | "watched" | "cal"; pct?: number };

/**
 * How far they get on their value page, step by step (9 Nov 2026, the Loom split test; lib/press.ts recordValueEvent). The same rule as their video page: nothing
 * counts until a person touches the page, because LinkedIn, Instagram, Facebook and email scanners load every link in a real browser seconds after a send.
 *   open     their first touch: a tap, a scroll, a key, or a click into the Loom or the calendar (those land in another frame; the page only loses focus to it)
 *   play     Loom's own player says it started. The embed speaks player.js: it announces "ready", and the page asks it for play / timeupdate / ended
 *   watched  how far into the Loom they got, at 25, 50, 75 and 100% (the ending, where the ask is)
 *   cal      a calendar's top in the upper two thirds of their screen while they use the page, or a click into it
 * One report at a time: each is a read-and-write of their card on the server, and two at once could undo each other.
 */
export default function Track({ slug, via }: { slug: string; via: Via | null }) {
  useEffect(() => {
    let chain: Promise<unknown> = Promise.resolve();
    const sent = new Set<string>();
    const report = (r: Report, key: string = r.event) => {
      if (sent.has(key)) return;
      sent.add(key);
      const body = JSON.stringify({ ...r, via });
      chain = chain.then(() => fetch(`/api/v/${encodeURIComponent(slug)}`, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {}));
    };

    let touched = false;
    const shown = new Set<Element>();
    const touch = () => {
      if (touched) return;
      touched = true;
      report({ event: "open" });
      if (shown.size) report({ event: "cal" });
    };

    const kinds = ["pointerdown", "touchstart", "wheel", "keydown"] as const;
    const onTouch = () => touch();
    kinds.forEach((k) => window.addEventListener(k, onTouch, { capture: true, passive: true }));
    const onBlur = () => setTimeout(() => {
      const a = document.activeElement;
      if (!(a instanceof HTMLIFrameElement)) return;
      touch();
      if (a.closest(".vp-cal")) report({ event: "cal" });
    }, 0);
    window.addEventListener("blur", onBlur);

    const io = new IntersectionObserver((entries) => {
      for (const e of entries) { if (e.isIntersecting) shown.add(e.target); else shown.delete(e.target); }
      if (shown.size && touched) report({ event: "cal" });
    }, { rootMargin: "0px 0px -33% 0px", threshold: 0 });
    document.querySelectorAll(".vp-book").forEach((el) => io.observe(el));

    const loom = document.querySelector<HTMLIFrameElement>(".vp-loom iframe");
    const subscribe = () => {
      for (const ev of ["play", "timeupdate", "ended"]) loom?.contentWindow?.postMessage(JSON.stringify({ context: "player.js", version: "0.0.11", method: "addEventListener", value: ev, listener: `bv-${ev}` }), "*");
    };
    const watched = (pct: number) => {
      for (const step of [25, 50, 75]) if (pct >= step) report({ event: "watched", pct: step }, `w${step}`);
      if (pct >= 95) report({ event: "watched", pct: 100 }, "w100");
    };
    const onMessage = (e: MessageEvent) => {
      if (!loom || e.source !== loom.contentWindow) return;
      let m: { context?: string; event?: string; value?: { seconds?: number; duration?: number } } | null = null;
      try { m = typeof e.data === "string" ? JSON.parse(e.data) : e.data; } catch { return; }
      if (m?.context !== "player.js") return;
      if (m.event === "ready") subscribe();
      else if (m.event === "play") { touch(); report({ event: "play" }); }
      else if (m.event === "timeupdate") { const s = m.value?.seconds ?? 0, d = m.value?.duration ?? 0; if (s > 0 && d > 0) { touch(); report({ event: "play" }); watched((s / d) * 100); } }
      else if (m.event === "ended") { touch(); report({ event: "play" }); watched(100); }
    };
    window.addEventListener("message", onMessage);
    // the player may have said "ready" before this page was listening
    subscribe();

    return () => {
      kinds.forEach((k) => window.removeEventListener(k, onTouch, true));
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("message", onMessage);
      io.disconnect();
    };
  }, [slug, via]);
  return null;
}
