"use client";

import { useEffect, useRef } from "react";

// Cal.com's official inline embed, set up like the landing page's (projects/bjoorn-ventures-site/site.js). It grows with what is in it,
// so the calendar has no scroll box of its own (Adam, 2 Nov 2026: "now you need to scroll").
type CalApi = ((...args: unknown[]) => void) & { q?: unknown[]; ns?: Record<string, CalApi>; loaded?: boolean };
declare global { interface Window { Cal?: CalApi } }

function loadCal(): CalApi {
  if (window.Cal) return window.Cal;
  const push = (a: CalApi, ar: unknown) => { a.q = a.q ?? []; a.q.push(ar); };
  const cal: CalApi = (...ar) => {
    if (!cal.loaded) {
      cal.ns = {};
      cal.q = cal.q ?? [];
      document.head.appendChild(document.createElement("script")).src = "https://app.cal.com/embed/embed.js";
      cal.loaded = true;
    }
    if (ar[0] === "init") {
      const api: CalApi = (...args) => push(api, args);
      const ns = ar[1];
      if (typeof ns === "string") {
        cal.ns![ns] = cal.ns![ns] ?? api;
        push(cal.ns![ns], ar);
        push(cal, ["initNamespace", ns]);
      } else push(cal, ar);
      return;
    }
    push(cal, ar);
  };
  window.Cal = cal;
  return cal;
}

/** namespace: one per embed, so the page can carry the calendar twice (under the Loom and at the end, 7 Nov 2026). */
export default function CalInline({ calLink, slug, namespace = "book" }: { calLink: string; slug?: string; namespace?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver((entries) => {
      if (!entries[0].isIntersecting) return;
      io.disconnect();
      const cal = loadCal();
      cal("init", namespace, { origin: "https://app.cal.com" });
      const ns = cal.ns![namespace];
      ns("inline", { elementOrSelector: el, calLink, config: { layout: "month_view", theme: "dark", ...(slug ? { "metadata[slug]": slug } : {}) } });
      ns("ui", {
        theme: "dark", layout: "month_view", hideEventTypeDetails: false,
        cssVarsPerTheme: { dark: { "cal-brand": "#8ECDF7", "cal-brand-text": "#08080B", "cal-brand-emphasis": "#A6D8F9", "cal-bg": "#0E0E13", "cal-bg-muted": "#0E0E13", "cal-bg-subtle": "#17171E", "cal-bg-emphasis": "#24242C", "cal-border": "#24242C", "cal-border-subtle": "#24242C", "cal-border-booker": "#24242C" } },
      });
    }, { rootMargin: "800px" });
    io.observe(el);
    return () => io.disconnect();
  }, [calLink, slug, namespace]);
  return <div ref={box} className="vp-cal" />;
}
