"use client";

// The record: everything said and done with this person, newest first.

import { useState } from "react";
import { Copy, Check, ExternalLink, Trash2 } from "lucide-react";
import { Button, Empty } from "@/components/hub";
import { timeAgo } from "@/components/tracking-ui";
import type { TimelineItem } from "@/lib/person-timeline";

export function Timeline({ personId, items, onChange }: { personId: string; items: TimelineItem[]; onChange: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!items.length) return <Empty title="Nothing on the record yet">Add a note, or paste the conversation you already had.</Empty>;

  async function markSent(messageId: string) {
    await fetch(`/api/people/${personId}/messages`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId, status: "sent" }) });
    onChange();
  }
  async function remove(messageId: string) {
    await fetch(`/api/people/${personId}/messages`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ messageId, delete: true }) });
    onChange();
  }
  async function copy(id: string, text: string) {
    await navigator.clipboard.writeText(text).catch(() => null);
    setCopied(id); setTimeout(() => setCopied(null), 1200);
  }

  return (
    <ol className="timeline">
      {items.map((it) => {
        const dir = it.direction ?? (it.kind === "note" ? "note" : null);
        const draft = it.status === "draft";
        const mid = it.ref.table === "messages" ? it.ref.id : null;
        return (
          <li key={it.id} className={`tl-item ${dir ?? it.kind}${draft ? " draft" : ""}`}>
            <div className="tl-head">
              <span className="tl-title">{it.title}</span>
              <span className="tl-when" title={new Date(it.at).toLocaleString("en-GB")}>{timeAgo(it.at)}</span>
            </div>
            {it.body && <div className="tl-body">{it.body}</div>}
            {(it.href || draft || (mid && (it.kind === "note" || it.status === "draft"))) && (
              <div className="tl-actions">
                {it.href && <a className="btn small" href={it.href} target={it.href.startsWith("/") ? undefined : "_blank"} rel="noreferrer"><ExternalLink /> Open</a>}
                {draft && it.body && <Button small onClick={() => void copy(it.id, it.body!)}>{copied === it.id ? <><Check /> Copied</> : <><Copy /> Copy</>}</Button>}
                {draft && mid && <Button small variant="primary" onClick={() => void markSent(mid)}><Check /> Mark sent</Button>}
                {mid && (it.kind === "note" || draft) && <Button small variant="ghost" onClick={() => void remove(mid)} title="Delete"><Trash2 /></Button>}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
