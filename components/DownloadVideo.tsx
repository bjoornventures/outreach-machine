"use client";

// The download button on the video page and the value page.

import { useState, useSyncExternalStore } from "react";
import { inAppBrowser } from "@/lib/press-flow";

const noSubscribe = () => () => {};
const canShareVideo = () => {
  try { return !!navigator.canShare?.({ files: [new File([""], "video.mp4", { type: "video/mp4" })] }); } catch { return false; }
};

/**
 * Inside the LinkedIn, Instagram or Facebook app a download link does nothing: those browsers can't save a file (4 Nov 2026, Simon Hart, iPhone, LinkedIn app: seven tries
 * in two minutes, then he wrote back). There the button fetches the video and hands it to the phone's share sheet, where Save Video puts it in their photos. A phone that won't
 * share gets the plain link and the line on how to open the page in a real browser. Everywhere else it is the plain link, nothing changes.
 */
export function Download({ href, file, name, label, getting, save, note }: { href: string; file: string; name: string; label: string; getting: string; save: string; note?: string }) {
  const app = useSyncExternalStore(noSubscribe, () => inAppBrowser(navigator.userAgent), () => null);
  const [ready, setReady] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  // the share sheet can refuse when the fetch took a while, or they close it: the button stays and says Save the video, a fresh press always works
  const share = async (f: File) => { try { await navigator.share({ files: [f] }); } catch { /* the button stays */ } };
  async function press(e: React.MouseEvent) {
    if (!app || !canShareVideo()) return;   // the plain link
    e.preventDefault();
    if (busy) return;
    if (ready) { await share(ready); return; }
    setBusy(true);
    try {
      const r = await fetch(file);
      if (!r.ok) throw new Error("no video");
      const f = new File([await r.blob()], name, { type: "video/mp4" });
      setReady(f);
      await share(f);
    } catch { window.location.href = href; } finally { setBusy(false); }
  }
  return (
    <>
      <a className="vp-btn solo dl" href={href} onClick={(e) => void press(e)}>{busy ? getting : ready ? save : label}</a>
      {app && note && <p className="vp-sub" style={{ margin: "8px 0 0", fontSize: 13 }}>{note.replace("{app}", app)}</p>}
    </>
  );
}
