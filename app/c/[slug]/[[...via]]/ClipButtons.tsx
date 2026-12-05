"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { PressButton, Via } from "@/lib/press-flow";

// The two buttons on the video page share one answer: press either and both say it's done.
let pressed = false;
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const mark = (on: boolean) => { pressed = on; listeners.forEach((f) => f()); };

const post = (slug: string, body: Record<string, unknown>) =>
  fetch(`/api/c/${encodeURIComponent(slug)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true });

/**
 * They opened it, and from where. Only once a person touches the page: Instagram, Facebook and LinkedIn each send a robot with a real browser within seconds of every message,
 * and until 4 Nov 2026 that counted as an open for everyone he messaged (the request log: Windows and Mac browsers in the US, 16 to 84 seconds after each send).
 */
export function Seen({ slug, via }: { slug: string; via: Via | null }) {
  useEffect(() => {
    const events = ["pointerdown", "touchstart", "wheel", "keydown"] as const;
    const stop = () => events.forEach((e) => window.removeEventListener(e, once, true));
    const once = () => { stop(); void post(slug, { event: "seen", via }).catch(() => {}); };
    events.forEach((e) => window.addEventListener(e, once, { capture: true, passive: true }));
    return stop;
  }, [slug, via]);
  return null;
}

export function Press({ slug, via, button, label, done, doneSub, dm, retry, preview, already }: {
  slug: string; via: Via | null; button: PressButton; label: string; done: string; doneSub: string; dm: string | null; retry: string; preview: boolean; already: boolean;
}) {
  const isPressed = useSyncExternalStore(subscribe, () => pressed, () => false) || already;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // "Done" the instant they press (a phone on a slow connection shouldn't wait for the save); if the save fails, the button comes back with a word
  // `human`: a person's click is a trusted one; a platform's link robot presses from a script (24 Nov 2026: LinkedIn's pressed yes for two people)
  async function go(human: boolean) {
    setBusy(true); setFailed(false); mark(true);
    try {
      if (!preview) { const r = await post(slug, { event: "press", via, button, human }); if (!r.ok) throw new Error("not saved"); }
    } catch { mark(false); setFailed(true); } finally { setBusy(false); }
  }
  if (isPressed) {
    return (
      <div style={{ marginTop: 18, textAlign: "center" }}>
        <p style={{ fontSize: 20, fontWeight: 800, margin: 0 }}>{done}</p>
        <p className="vp-sub" style={{ margin: "8px 0 0" }}>{doneSub}</p>
        {dm && <a className="vp-dl" href="https://ig.me/m/handle-03ea7">{dm}</a>}
      </div>
    );
  }
  return (
    <>
      <button type="button" className="vp-btn solo big" disabled={busy} onClick={(e) => void go(e.isTrusted)}>{label}</button>
      {failed && <p className="vp-sub" style={{ margin: "8px 0 0", textAlign: "center" }}>{retry}</p>}
    </>
  );
}
