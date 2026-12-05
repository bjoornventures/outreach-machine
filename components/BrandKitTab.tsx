"use client";
// The brand-kit process for one client, as a tab on the account. Seven stages, read left to right.
// Adam fills the inputs, Claude proposes the tokens, the Mac worker builds, the client reviews and
// every note becomes a rule. See lib/brand-kit.ts and the playbook in the vault.
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Loader2, Sparkles, Hammer, Plus, Save, FolderOpen, ExternalLink, Inbox, FolderUp } from "lucide-react";
import { Panel, PanelHead, Button, Input, Textarea, Chip, Banner, Empty } from "@/components/hub";
import ContentKitPanel, { type ContentData } from "@/components/ContentKitPanel";

type Rule = { at: string; text: string };
type Kit = {
  id: string; account_id: string; status: string;
  inputs: Record<string, unknown>; tokens: Record<string, unknown> | null; outputs: Record<string, unknown> | null;
  rules: Rule[]; notes: string | null; last_error: string | null; updated_at: string;
};
type Stage = { key: string; label: string; hint: string };
type Questionnaire = { linked: boolean; submittedAt: string | null; submissionId: string | null; uploads: { photos: number; brand: number } };
type Payload = { kit: Kit | null; stages: Stage[]; formats: readonly string[]; done: Record<string, boolean>; hosted: boolean; questionnaire: Questionnaire | null; uploadFolderUrl: string | null; driveConfigured: boolean; content?: ContentData };
type Intake = { pulled_at: string; photos: number; brand: number; files: { group: string; name: string; path: string }[]; notes?: string };

/** What the client has to hand over before a kit can be drafted. Shown as a checklist, so the ask is always the same. */
const CLIENT_ASKS = [
  "10–30 photos of them, straight from the camera, upright, mixed settings (the questionnaire's photo box, or Drive → Photos of you)",
  "Their current content: screenshots of carousels, reels, thumbnails, the profile grid (materials box, or Drive → Brand material)",
  "Brand guidelines, logo files, fonts, decks, documents (materials box, or Drive → Documents)",
  "The handle and one signature line (brand section of the questionnaire)",
  "Optional, Adam's side: extra inspiration folders or links to elevate the brand, then Propose again",
];

const STATUS_LABEL: Record<string, string> = {
  collecting: "Collecting inputs", proposing: "Claude is proposing tokens…", proposed: "Tokens proposed — edit, then build",
  building: "Building on the Mac…", built: "Built — review with the client", reviewing: "In review", done: "Done", failed: "Failed",
};

export default function BrandKitTab({ accountId }: { accountId: string }) {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({ inspo_paths: "", inspo_links: "", brief: "", must_keep: "", avoid: "", photos_path: "", handle: "", signature: "", formats: [] as string[] });
  const [tokensText, setTokensTextRaw] = useState("");
  const [rule, setRule] = useState("");
  const [loadErr, setLoadErr] = useState<string | null>(null);

  // What Adam is typing must survive the reloads: the tab polls every 8 s while the Mac works, and
  // every save reloads. The form and the tokens box are only refilled from the server on the first
  // load, or when nothing has been typed into them since the last save.
  const formDirty = useRef(false);
  const tokensDirty = useRef(false);
  const setFormTyped = (next: typeof form) => { formDirty.current = true; setForm(next); };
  const setTokensText = (v: string) => { tokensDirty.current = true; setTokensTextRaw(v); };

  const load = useCallback(async () => {
    let p: Payload;
    try {
      const res = await fetch(`/api/accounts/${accountId}/brand-kit`);
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        setLoadErr(`Could not load the brand kit${j.error ? `: ${j.error}` : ` (${res.status})`}.`);
        return;
      }
      p = (await res.json()) as Payload;
    } catch {
      setLoadErr("Could not load the brand kit. Check your connection and try again.");
      return;
    }
    setLoadErr(null);
    setData(p);
    if (!formDirty.current) {
      const i = (p.kit?.inputs ?? {}) as Record<string, unknown>;
      setForm({
        inspo_paths: ((i.inspo_paths as string[]) ?? []).join("\n"), inspo_links: ((i.inspo_links as string[]) ?? []).join("\n"),
        brief: (i.brief as string) ?? "", must_keep: (i.must_keep as string) ?? "", avoid: (i.avoid as string) ?? "",
        photos_path: (i.photos_path as string) ?? "", handle: (i.handle as string) ?? "", signature: (i.signature as string) ?? "",
        formats: (i.formats as string[]) ?? [],
      });
    }
    if (!tokensDirty.current) setTokensTextRaw(p.kit?.tokens ? JSON.stringify(p.kit.tokens, null, 2) : "");
  }, [accountId]);
  useEffect(() => { void load(); }, [load]);

  // While the worker runs, poll so the status flips without a reload.
  useEffect(() => {
    const s = data?.kit?.status;
    if (s !== "proposing" && s !== "building") return;
    const t = setInterval(() => { void load(); }, 8000);
    return () => clearInterval(t);
  }, [data?.kit?.status, load]);

  async function put(patch: Record<string, unknown>, label: string) {
    setBusy(label); setErr(null);
    try {
      const res = await fetch(`/api/accounts/${accountId}/brand-kit`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "save failed");
      // Saved: the server copy is now the truth again, so the next load may refill that box.
      if (label === "inputs") formDirty.current = false;
      if (label === "tokens") tokensDirty.current = false;
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  async function act(action: "intake" | "propose" | "build" | "drive") {
    setBusy(action); setErr(null);
    try {
      const res = await fetch(`/api/accounts/${accountId}/brand-kit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
      const j = (await res.json().catch(() => ({}))) as { error?: string; hosted?: boolean };
      if (!res.ok) throw new Error(j.error ?? "could not start");
      // Asking Claude for tokens means the box should show its proposal when it lands.
      if (action === "propose" || action === "intake") tokensDirty.current = false;
      await load();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  const saveInputs = () => put({
    inputs: {
      inspo_paths: form.inspo_paths.split("\n").map((s) => s.trim()).filter(Boolean),
      inspo_links: form.inspo_links.split("\n").map((s) => s.trim()).filter(Boolean),
      brief: form.brief, must_keep: form.must_keep, avoid: form.avoid, photos_path: form.photos_path.trim(),
      handle: form.handle.trim(), signature: form.signature.trim(), formats: form.formats,
    },
  }, "inputs");
  const saveTokens = () => {
    try { const t = JSON.parse(tokensText || "{}"); void put({ tokens: t, status: "proposed" }, "tokens"); }
    catch { setErr("The tokens are not valid JSON."); }
  };

  if (!data) {
    if (loadErr) {
      return (
        <div className="p-6 space-y-3">
          <Banner tone="bad">{loadErr}</Banner>
          <Button small onClick={() => void load()}>Try again</Button>
        </div>
      );
    }
    return <div className="text-sm text-[var(--dim)] p-6">Loading…</div>;
  }
  const kit = data.kit; const done = data.done;
  const status = kit?.status ?? "collecting";
  const running = status === "proposing" || status === "building";
  const outputs = (kit?.outputs ?? {}) as Record<string, unknown>;
  const links = (outputs.links ?? {}) as Record<string, string>;
  const q = data.questionnaire; const intake = (kit?.inputs?.intake ?? null) as Intake | null;

  return (
    <div className="space-y-4">
      {/* Stage rail */}
      <Panel pad>
        <div className="flex flex-wrap gap-2 items-center">
          {data.stages.map((s, idx) => (
            <span key={s.key} title={s.hint} className="inline-flex items-center gap-1.5">
              <Chip on={done[s.key]} tone={done[s.key] ? "good" : undefined}>{done[s.key] ? <Check size={11} className="inline mr-1" /> : null}{idx + 1}. {s.label}</Chip>
              {idx < data.stages.length - 1 && <span className="text-[var(--dim)] text-xs">→</span>}
            </span>
          ))}
          <span className="ml-auto text-xs text-[var(--dim)]">{running && <Loader2 size={12} className="inline animate-spin mr-1" />}{STATUS_LABEL[status] ?? status}</span>
        </div>
        {kit?.last_error && <Banner tone="bad" className="mt-3">{kit.last_error}</Banner>}
        {err && <Banner tone="bad" className="mt-3">{err}</Banner>}
        {loadErr && <Banner tone="bad" className="mt-3">{loadErr}</Banner>}
        {data.hosted && <p className="mt-3 text-xs text-[var(--dim)]">Propose and Build queue for the Mac worker and run on its next drain. On the Mac they run immediately.</p>}
      </Panel>

      <ContentKitPanel tokens={kit?.tokens ?? null} outputs={kit?.outputs ?? null} content={data.content ?? null} />

      {/* 1: the questionnaire feeds the kit by itself */}
      <Panel>
        <PanelHead title="1. Questionnaire" right={
          <Button small variant="primary" onClick={() => act("intake")} disabled={running || busy === "intake" || !(q?.submissionId || data.uploadFolderUrl)}><Inbox size={13} /> {intake ? "Pull again & redraft" : "Pull uploads & draft kit"}</Button>} />
        <div className="p-4 text-sm space-y-3">
          {!q?.linked && <p className="text-xs text-[var(--dim)]">No questionnaire link yet. Create it with the Questionnaire step at the top of this page and send it to them. The kit starts by itself when they send their answers.</p>}
          {q?.linked && !q.submissionId && <p className="text-xs text-[var(--dim)]">Link sent, nothing submitted yet. When they submit, the worker pulls their uploads, proposes the tokens and builds a draft kit without anyone pressing anything.</p>}
          {q?.submissionId && (
            <p className="text-xs">
              Submitted {q.submittedAt ? new Date(q.submittedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : ""} · {q.uploads.photos} photos · {q.uploads.brand} brand files
              {intake ? <> · pulled {new Date(intake.pulled_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ({intake.photos} photos, {intake.brand} brand files into projects/brand-kits)</> : <> · not pulled yet</>}
            </p>
          )}
          <p className="text-xs flex items-center gap-2">
            <FolderUp size={12} />
            {data.uploadFolderUrl
              ? <>Drive upload folder: <a href={data.uploadFolderUrl} target="_blank" rel="noreferrer" className="underline inline-flex items-center gap-1">open <ExternalLink size={10} /></a> <span className="text-[var(--dim)]">· shared by link, pulled with the uploads</span></>
              : data.driveConfigured
                ? <><span className="text-[var(--dim)]">No Drive upload folder yet.</span> <Button small onClick={() => act("drive")} disabled={busy === "drive"}>Create Drive folder</Button></>
                : <span className="text-[var(--dim)]">Drive is not configured on this host; the folder is created on the Mac when the questionnaire link is minted.</span>}
          </p>
          <div>
            <div className="text-xs text-[var(--dim)] mb-1">What the client hands over</div>
            <ul className="text-xs list-disc pl-4 space-y-0.5">{CLIENT_ASKS.map((t) => <li key={t}>{t}</li>)}</ul>
          </div>
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* 2–3–5: inputs */}
        <Panel>
          <PanelHead title="2. Brief, inspiration and photos" right={<Button small onClick={saveInputs} disabled={busy === "inputs"}><Save size={13} /> Save</Button>} />
          <div className="p-4 space-y-3 text-sm">
            <label className="block text-xs text-[var(--dim)]">Inspo folders on the Mac, one per line (the questionnaire's brand files land here by themselves; add your own to elevate the brand)
              <Textarea rows={3} value={form.inspo_paths} onChange={(e) => setFormTyped({ ...form, inspo_paths: e.target.value })} placeholder={"/Users/…/Brand kit inspo\n/Users/…/Text and feel"} /></label>
            <label className="block text-xs text-[var(--dim)]">Reference links (Pinterest boards, their channel, people they like)
              <Textarea rows={2} value={form.inspo_links} onChange={(e) => setFormTyped({ ...form, inspo_links: e.target.value })} /></label>
            <label className="block text-xs text-[var(--dim)]">Brief, in their words
              <Textarea rows={5} value={form.brief} onChange={(e) => setFormTyped({ ...form, brief: e.target.value })} placeholder="Light core, not black backgrounds. Same yellow we always used. 4:3 video. Grainy like Fight Club, not soft. Clean, never cluttered…" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-[var(--dim)]">Must keep<Input value={form.must_keep} onChange={(e) => setFormTyped({ ...form, must_keep: e.target.value })} /></label>
              <label className="block text-xs text-[var(--dim)]">Avoid<Input value={form.avoid} onChange={(e) => setFormTyped({ ...form, avoid: e.target.value })} /></label>
              <label className="block text-xs text-[var(--dim)]">Handle<Input value={form.handle} onChange={(e) => setFormTyped({ ...form, handle: e.target.value })} placeholder="@handle" /></label>
              <label className="block text-xs text-[var(--dim)]">Signature line<Input value={form.signature} onChange={(e) => setFormTyped({ ...form, signature: e.target.value })} placeholder="one line for every footer" /></label>
            </div>
            <label className="block text-xs text-[var(--dim)]">Photos folder on the Mac (filled from the questionnaire's photo box when they upload)
              <Input value={form.photos_path} onChange={(e) => setFormTyped({ ...form, photos_path: e.target.value })} placeholder="/Users/…/Photos" /></label>
            <div>
              <div className="text-xs text-[var(--dim)] mb-1">Formats</div>
              <div className="flex flex-wrap gap-1.5">
                {data.formats.map((f) => {
                  const on = form.formats.includes(f);
                  return <button key={f} type="button" onClick={() => setFormTyped({ ...form, formats: on ? form.formats.filter((x) => x !== f) : [...form.formats, f] })}><Chip on={on}>{f}</Chip></button>;
                })}
              </div>
            </div>
          </div>
        </Panel>

        {/* 3: tokens. The raw brand.json is for hand edits only, so it sits folded away. */}
        <Panel>
          <PanelHead title="3. Colours and fonts" right={
            <Button small onClick={() => act("propose")} disabled={running || busy === "propose" || !done.brief}><Sparkles size={13} /> Propose with Claude</Button>} />
          <div className="p-4 space-y-3 text-sm">
            {!done.brief
              ? <p className="text-xs text-[var(--dim)]">Save a brief first. Claude reads the inspiration, the brief and their brand documents, then proposes six colours, four fonts, a signature line and a default look.</p>
              : <p className="text-xs text-[var(--dim)]">{kit?.tokens ? "Colours and fonts are set. Build the kit next." : "Press Propose with Claude to get the colours and fonts."}</p>}
            {kit?.tokens && Array.isArray((kit.tokens as { rationale?: string[] }).rationale) && (
              <ul className="text-xs text-[var(--dim)] list-disc pl-4 space-y-0.5">{((kit.tokens as { rationale: string[] }).rationale).map((r, i) => <li key={i}>{r}</li>)}</ul>
            )}
            <details className="rounded-md border border-[var(--line)] px-3 py-2">
              <summary className="cursor-pointer text-xs text-[var(--dim)]">Advanced: edit the raw tokens (brand.json)</summary>
              <div className="mt-3 space-y-2">
                <Textarea rows={14} value={tokensText} onChange={(e) => setTokensText(e.target.value)} placeholder='{"name": "…", "handle": "…", "colors": {…}, "fonts": {…}}' className="font-mono text-xs" />
                <Button small onClick={saveTokens} disabled={busy === "tokens"}><Save size={13} /> Save tokens</Button>
              </div>
            </details>
          </div>
        </Panel>

        {/* 5: build + outputs */}
        <Panel>
          <PanelHead title="4. Build the kit" right={<Button small variant="primary" onClick={() => act("build")} disabled={running || busy === "build" || !kit?.tokens}><Hammer size={13} /> Build kit</Button>} />
          <div className="p-4 text-sm space-y-2">
            {!kit?.outputs && <Empty title="Nothing built yet">Tokens plus a photos folder give the starter set: covers, carousel, dump, stories, video frames, thumbnails, posters, the kit page and its PDF.</Empty>}
            {kit?.outputs && (
              <ul className="space-y-1 text-xs">
                {Object.entries(outputs).filter(([k, v]) => typeof v === "string" && k !== "links").map(([k, v]) => (
                  <li key={k} className="flex gap-2"><span className="text-[var(--dim)] w-28 shrink-0">{k.replace(/_/g, " ")}</span><span className="font-mono break-all">{String(v)}</span></li>
                ))}
                {Array.isArray(outputs.renders) && <li className="flex gap-2"><span className="text-[var(--dim)] w-28 shrink-0">renders</span><span>{(outputs.renders as string[]).join(", ") || "—"}</span></li>}
                {Object.entries(links).map(([k, v]) => (
                  <li key={k} className="flex gap-2"><span className="text-[var(--dim)] w-28 shrink-0">{k}</span><a href={v} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">{v} <ExternalLink size={10} /></a></li>
                ))}
              </ul>
            )}
            <p className="text-xs text-[var(--dim)] flex items-center gap-1"><FolderOpen size={12} /> Brand folders live in projects/brand-kits/&lt;slug&gt;; the kit is also copied to the client&apos;s vault out/ folder.</p>
          </div>
        </Panel>

        {/* 6–7: review rules + handoff */}
        <Panel>
          <PanelHead title="5. Client review and handoff" right={
            <div className="flex gap-2">
              {status !== "done" && kit?.outputs && <Button small onClick={() => put({ status: "reviewing" }, "status")}>In review</Button>}
              {status !== "done" && kit?.outputs && <Button small variant="primary" onClick={() => put({ status: "done" }, "status")}><Check size={13} /> Hand off</Button>}
            </div>} />
          <div className="p-4 text-sm space-y-3">
            <div className="flex gap-2">
              <Input value={rule} onChange={(e) => setRule(e.target.value)} placeholder="What the client said: “no bars around video”, “thumbnails without grain”…" onKeyDown={(e) => { if (e.key === "Enter" && rule.trim()) { void put({ rule }, "rule"); setRule(""); } }} />
              <Button small onClick={() => { if (rule.trim()) { void put({ rule }, "rule"); setRule(""); } }}><Plus size={13} /></Button>
            </div>
            {kit?.rules?.length ? (
              <ol className="space-y-1 text-xs list-decimal pl-4">{kit.rules.map((r, i) => <li key={i}><span className="text-[var(--dim)]">{r.at.slice(0, 10)} · </span>{r.text}</li>)}</ol>
            ) : <p className="text-xs text-[var(--dim)]">Every review note becomes a rule here, so the next render and the next client start from it.</p>}
            <label className="block text-xs text-[var(--dim)]">Notes
              <Textarea rows={3} defaultValue={kit?.notes ?? ""} onBlur={(e) => { if (e.target.value !== (kit?.notes ?? "")) void put({ notes: e.target.value }, "notes"); }} /></label>
          </div>
        </Panel>
      </div>
    </div>
  );
}
