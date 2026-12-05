"use client";

import { useRef, useState } from "react";

/**
 * The carousel gift on /c/<slug> (27 Nov 2026): the slides to swipe, and one button that saves all of them. On a phone it hands the slides to the share sheet
 * ("Save N images" puts them in their photos, inside the Instagram app too, where a download link does nothing: Simon Hart, 4 Nov). On a computer each slide downloads.
 * Arrows and tappable dots (Adam, 27 Nov: "he can't see the actual carousel, only the first image"): a mouse can't swipe.
 */
export function CarouselSlides({ slides, zip, name, label, getting, alt }: { slides: string[]; zip: string | null; name: string; label: string; getting: string; alt: string }) {
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const go = (i: number) => { const el = track.current; if (!el) return; const n = Math.max(0, Math.min(slides.length - 1, i)); el.scrollTo({ left: n * el.clientWidth, behavior: "smooth" }); setAt(n); };
  const arrow = (side: "left" | "right"): React.CSSProperties => ({ position: "absolute", top: "50%", [side]: 8, transform: "translateY(-50%)", width: 40, height: 40, borderRadius: 20, border: "none", background: "rgba(0,0,0,.55)", color: "#fff", fontSize: 22, lineHeight: "40px", cursor: "pointer", padding: 0 });
  async function save(e: React.MouseEvent) {
    const probe = (() => { try { return !!navigator.canShare?.({ files: [new File([""], "a.jpg", { type: "image/jpeg" })] }); } catch { return false; } })();
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const files = await Promise.all(slides.map(async (u, i) => new File([await (await fetch(u)).blob()], `${name}_${String(i + 1).padStart(2, "0")}.jpg`, { type: "image/jpeg" })));
      if (probe) { await navigator.share({ files }); return; }
      // a computer: each slide saved as its own file
      for (const f of files) {
        const a = document.createElement("a"); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
        await new Promise((r) => setTimeout(r, 350));
      }
    } catch { /* closed the sheet: the button stays */ } finally { setBusy(false); }
  }
  return (
    <div>
      <div style={{ position: "relative", maxWidth: 400, margin: "0 auto" }}>
      <div
        ref={track}
        onScroll={(e) => { const el = e.currentTarget; setAt(Math.round(el.scrollLeft / Math.max(1, el.clientWidth))); }}
        style={{ display: "flex", overflowX: "auto", scrollSnapType: "x mandatory", gap: 0, borderRadius: 14, border: "1px solid var(--line)", scrollbarWidth: "none" }}
      >
        {slides.map((u, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={u} src={u} alt={`${alt} ${i + 1}/${slides.length}`} loading={i < 2 ? "eager" : "lazy"} style={{ flex: "0 0 100%", width: "100%", aspectRatio: "4 / 5", objectFit: "cover", scrollSnapAlign: "center", display: "block" }} />
        ))}
      </div>
      {at > 0 && <button type="button" aria-label="Previous" onClick={() => go(at - 1)} style={arrow("left")}>‹</button>}
      {at < slides.length - 1 && <button type="button" aria-label="Next" onClick={() => go(at + 1)} style={arrow("right")}>›</button>}
      </div>
      <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 4, marginTop: 8 }}>
        {slides.map((u, i) => <button type="button" key={u} aria-label={`${alt} ${i + 1}`} onClick={() => go(i)} style={{ border: "none", background: "none", padding: 5, cursor: "pointer" }}><span style={{ display: "block", width: 8, height: 8, borderRadius: 4, background: i === at ? "var(--text)" : "var(--line-2)" }} /></button>)}
        <span style={{ fontSize: 13, opacity: .6, marginLeft: 6 }}>{at + 1}/{slides.length}</span>
      </div>
      <div style={{ textAlign: "center" }}>
        <a className="vp-btn solo big" style={{ marginTop: 16, display: "inline-flex" }} href={zip ?? slides[0]} download={`${name}_carousel.zip`} onClick={(e) => void save(e)}>{busy ? getting : label}</a>
      </div>
    </div>
  );
}
