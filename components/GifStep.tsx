"use client";

/**
 * A follow-up step that is a GIF instead of a message.
 *
 * The dashboard cannot send anything — every outreach page here is copy-and-paste by hand — and a
 * GIF is the one step where there is nothing to copy. Pasting a link to a GIF file defeats the
 * point: it arrives as a URL somebody has to click, not as a moving image sitting in the thread.
 * The only way to get the real thing is the app's own GIF picker, so the card hands over the
 * search term and gets out of the way.
 *
 * Shared by the Loom lane and the WhatsApp lane because it is deliberately the same GIF in both.
 * The step's copy modules (lib/loom-followup.ts, lib/whatsapp-followup.ts) own WHICH one; this
 * only knows how to say it.
 */

import { Check, Copy, Film } from "lucide-react";
import { useState } from "react";

export interface Attachment { search: string; note: string }

export default function GifStep({ attach }: { attach: Attachment }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    await navigator.clipboard.writeText(attach.search);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="mt-2 rounded border border-[var(--ember)]/25 bg-[var(--blue)]/[0.06] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Film size={14} className="text-[var(--ember)]" />
        <span className="text-xs font-semibold text-[var(--ember)]">GIF, not a message</span>
        <button
          onClick={() => void copy()}
          title="Copy the search term, then paste it into the GIF picker in LinkedIn or WhatsApp"
          className="inline-flex items-center gap-1.5 rounded bg-[var(--panel-2)] px-2 py-1 font-mono text-xs text-[var(--muted)] transition-colors hover:text-[var(--text)]"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />} {attach.search}
        </button>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
        Open the chat, hit the GIF button, search that. {attach.note}
      </p>
    </div>
  );
}
