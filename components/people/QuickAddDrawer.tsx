"use client";

// Add a person in twenty seconds: who they are, how to reach them, where you met, first note.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Drawer } from "@/components/hub/Drawer";
import { Button, Input, Select, Textarea } from "@/components/hub";
import { RELATIONSHIPS, RELATIONSHIP_LABEL, type PersonRow, type Relationship } from "@/lib/people";
import { linkLabel, normalizeFacebook, normalizeTikTok, normalizeX } from "@/lib/contact-fields";

const EMPTY = {
  // added by hand = a prospect (Adam, 30 Oct 2026)
  full_name: "", company: "", title: "", relationship: "prospect" as Relationship, met_where: "", met_at: "",
  whatsapp: "", email: "", linkedin_url: "", instagram_handle: "", youtube_url: "", website: "", tags: "", note: "", dream100: false,   // the CRM is the network, not outreach: the Dream 100 page passes dream100 true (Adam, 30 Oct)
  // every channel the cards know (30 Oct, Adam: "no place for extra links or Facebook … Skool or just anything")
  facebook_url: "", x_handle: "", tiktok_handle: "", other_links: "",
};

export function QuickAddDrawer({ open, onClose, onCreated, defaults }: {
  open: boolean; onClose: () => void; onCreated?: (p: PersonRow) => void; defaults?: Partial<typeof EMPTY> & { market?: string; language?: string };
}) {
  const router = useRouter();
  const [f, setF] = useState({ ...EMPTY, ...defaults });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof EMPTY) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF((s) => ({ ...s, [k]: e.target.type === "checkbox" ? (e.target as HTMLInputElement).checked : e.target.value }));

  async function submit(openAfter: boolean) {
    setBusy(true); setErr(null);
    try {
      const res = await fetch("/api/people", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...f, tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean), met_at: f.met_at || null,
          facebook_url: f.facebook_url ? normalizeFacebook(f.facebook_url) : null, x_handle: f.x_handle ? normalizeX(f.x_handle) : null,
          tiktok_handle: f.tiktok_handle ? normalizeTikTok(f.tiktok_handle) : null, other_links: undefined,
          // one link per line (Skool, Discord, a podcast, a booking page…)
          links: f.other_links.split(/\s*\n\s*|\s+/).map((u) => u.trim()).filter((u) => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+/.test(u))
            .map((u) => { const url = /^https?:/i.test(u) ? u : `https://${u}`; return { label: linkLabel(url), url }; }),
        }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not save");
      setF({ ...EMPTY, ...defaults });
      onCreated?.(d as PersonRow);
      onClose();
      if (openAfter) router.push(`/people/${(d as PersonRow).id}`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer open={open} onClose={onClose} title="Add a person"
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button onClick={() => void submit(false)} disabled={busy || !f.full_name.trim()}>Save</Button>
        <Button variant="primary" onClick={() => void submit(true)} disabled={busy || !f.full_name.trim()}>{busy ? "Saving…" : "Save and open"}</Button>
      </>}>
      <div className="grid g-2e">
        <label className="field" style={{ gridColumn: "1 / -1" }}><span>Name</span><Input value={f.full_name} onChange={set("full_name")} placeholder="First Last" autoFocus /></label>
        <label className="field"><span>Company</span><Input value={f.company} onChange={set("company")} /></label>
        <label className="field"><span>Title</span><Input value={f.title} onChange={set("title")} placeholder="Founder, coach, …" /></label>
        <label className="field"><span>Relationship</span>
          <Select value={f.relationship} onChange={set("relationship")}>
            {RELATIONSHIPS.filter((r) => r !== "lead").map((r) => <option key={r} value={r}>{RELATIONSHIP_LABEL[r]}</option>)}
          </Select>
        </label>
        <label className="field" style={{ justifyContent: "flex-end" }}>
          <span className="chip-check"><input type="checkbox" checked={f.dream100} onChange={set("dream100")} /> Dream 100</span>
        </label>
        <label className="field"><span>Where you met</span><Input value={f.met_where} onChange={set("met_where")} placeholder="Canggu co-working, a call, LinkedIn…" /></label>
        <label className="field"><span>When</span><Input type="date" value={f.met_at} onChange={set("met_at")} /></label>
      </div>
      <div className="label-sm" style={{ marginTop: 6 }}>Channels</div>
      <div className="grid g-2e">
        <label className="field"><span>WhatsApp</span><Input value={f.whatsapp} onChange={set("whatsapp")} placeholder="+62 …" inputMode="tel" /></label>
        <label className="field"><span>Email</span><Input value={f.email} onChange={set("email")} type="email" /></label>
        <label className="field"><span>LinkedIn</span><Input value={f.linkedin_url} onChange={set("linkedin_url")} placeholder="https://linkedin.com/in/…" /></label>
        <label className="field"><span>Instagram</span><Input value={f.instagram_handle} onChange={set("instagram_handle")} placeholder="@handle" /></label>
        <label className="field"><span>YouTube</span><Input value={f.youtube_url} onChange={set("youtube_url")} placeholder="https://youtube.com/@…" /></label>
        <label className="field"><span>Website</span><Input value={f.website} onChange={set("website")} /></label>
        <label className="field"><span>Facebook</span><Input value={f.facebook_url} onChange={set("facebook_url")} placeholder="facebook.com/…" /></label>
        <label className="field"><span>X</span><Input value={f.x_handle} onChange={set("x_handle")} placeholder="@handle or the x.com link" /></label>
        <label className="field"><span>TikTok</span><Input value={f.tiktok_handle} onChange={set("tiktok_handle")} placeholder="@handle" /></label>
      </div>
      <label className="field"><span>Other links</span><Textarea value={f.other_links} onChange={set("other_links")} placeholder={"Skool, Discord, a podcast, a booking page… one per line"} style={{ minHeight: 60 }} /></label>
      <label className="field"><span>Tags</span><Input value={f.tags} onChange={set("tags")} placeholder="bali, coach, podcast (comma separated)" /></label>
      <label className="field"><span>First note</span><Textarea value={f.note} onChange={set("note")} placeholder="What they said, what they need, what you promised." style={{ minHeight: 90 }} /></label>
      {err && <div className="banner bad" role="alert">{err}</div>}
    </Drawer>
  );
}
