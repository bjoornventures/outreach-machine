"use client";

// The Brand Blueprint questionnaire as the client sees it. Modelled on the SocialBrands page
// Alessandro sends his leads: document header, FOR / SUBJECT / FROM, a greeting, the honest intro
// ("that's intentionally a lot"), one answer method chosen up front, then the whole questionnaire
// in the open so a voice memo can walk through it top to bottom.
//
// This is a public page for someone who did not build it. No internal vocabulary, nothing that
// needs the hub to make sense, and every draft autosaves in the browser so a closed tab costs nothing.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, FileAudio, FolderUp, Loader2, Paperclip, X } from "lucide-react";
import { localize, sectionsFor, type QuestionSet } from "@/lib/onboarding/questions";
import { Q_COPY } from "@/lib/onboarding/q-copy";
import type { QLang } from "@/lib/onboarding/questionnaire";
import { uploadToQuestionnaire, type UploadedFile } from "@/lib/onboarding/upload-client";
import Recorder, { type RecordedTake } from "./Recorder";

type Method = "upload" | "record" | "write";

interface Rec extends UploadedFile {
  seconds?: number;
  source: "upload" | "record";
}

interface Draft {
  method: Method;
  lang: QLang;
  answers: Record<string, string>;
  recordings: Rec[];
  materials: UploadedFile[];
  name: string;
  email: string;
  website: string;
}

export interface QuestionnaireProps {
  token: string;
  account: { name: string; company: string | null; email: string | null; website: string | null; language: QLang };
  set: QuestionSet;
  /** Questions already answered before the sale: left out. */
  skip?: string[];
  /** Languages already submitted. A brand link takes one per language, a full link only one. */
  submittedLangs: QLang[];
  submittedAt: string | null;
  uploadFolderUrl?: string | null;
}

const AUDIO_ACCEPT = "audio/*,video/*,.mp3,.m4a,.wav,.ogg,.webm,.aac,.flac,.mp4,.mov";
const MAX_BYTES = 100 * 1024 * 1024;

function fmtSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export default function QuestionnaireView({ token, account, set, skip, submittedLangs, submittedAt, uploadFolderUrl = null }: QuestionnaireProps) {
  const sections = useMemo(() => sectionsFor(set, skip), [set, skip]);
  const totalQuestions = sections.reduce((n, s) => n + s.questions.length, 0);
  const otherLang: QLang = account.language === "sv" ? "en" : "sv";
  // A brand link that is done in its own language opens on the other one.
  const openLang: QLang = set === "brand" && submittedLangs.includes(account.language) && !submittedLangs.includes(otherLang) ? otherLang : account.language;
  const storageKey = `bv-q-${token}`;
  const [draft, setDraft] = useState<Draft>({
    method: "upload",
    lang: openLang,
    answers: {},
    recordings: [],
    materials: [],
    name: account.name,
    email: account.email ?? "",
    website: account.website ?? "",
  });
  const [hydrated, setHydrated] = useState(false);
  const [uploading, setUploading] = useState<string[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<"audio" | "materials" | "photos" | null>(null);
  const [justSubmitted, setJustSubmitted] = useState<QLang[]>([]);
  const [submitState, setSubmitState] = useState<"idle" | "submitting">("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const copy = Q_COPY[draft.lang];
  const doneIn = (l: QLang) => justSubmitted.includes(l) || (set === "brand" ? submittedLangs.includes(l) : Boolean(submittedAt));
  const done = doneIn(draft.lang);
  // Done before this visit, as opposed to just now.
  const already = done && !justSubmitted.includes(draft.lang);
  const locale = draft.lang === "sv" ? "sv-SE" : "en-GB";

  // Restore a draft. Wrapped because storage can be blocked (private mode) and the page must
  // still work without it.
  useEffect(() => {
    // Deferred to a microtask: the restore is a client-only read that must not run during the
    // hydration render, and React's lint forbids a synchronous setState in an effect body.
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const saved = JSON.parse(raw) as Partial<Draft>;
          setDraft((d) => ({ ...d, ...saved, recordings: saved.recordings ?? [], materials: saved.materials ?? [], answers: saved.answers ?? {} }));
        }
      } catch { /* no draft */ }
      setHydrated(true);
    });
    return () => { cancelled = true; };
  }, [storageKey]);

  useEffect(() => {
    if (!hydrated) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      try { localStorage.setItem(storageKey, JSON.stringify(draft)); } catch { /* ignore */ }
    }, 400);
  }, [draft, hydrated, storageKey]);

  const patch = useCallback((p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p })), []);

  const answeredCount = useMemo(() => Object.values(draft.answers).filter((t) => t.trim()).length, [draft.answers]);
  const hasContent = answeredCount > 0 || draft.recordings.length > 0 || draft.materials.length > 0;

  async function addFiles(files: FileList | File[], kind: "voice" | "material", label?: string) {
    setUploadError(null);
    for (const file of Array.from(files)) {
      if (file.size > MAX_BYTES) { setUploadError(`${file.name}: ${copy.dropFormats}`); continue; }
      const id = `${file.name}-${file.size}`;
      setUploading((u) => [...u, id]);
      try {
        const up = await uploadToQuestionnaire(token, file, { kind, fileName: file.name });
        if (kind === "voice") setDraft((d) => ({ ...d, recordings: [...d.recordings, { ...up, source: "upload" }] }));
        else setDraft((d) => ({ ...d, materials: [...d.materials, label ? { ...up, label } : up] }));
      } catch {
        setUploadError(copy.uploadFailed);
      } finally {
        setUploading((u) => u.filter((x) => x !== id));
      }
    }
  }

  function onDrop(e: React.DragEvent, kind: "voice" | "material") {
    e.preventDefault();
    setDragOver(null);
    if (e.dataTransfer.files?.length) void addFiles(e.dataTransfer.files, kind);
  }

  async function submit() {
    if (!hasContent) { setSubmitError(copy.needSomething); return; }
    setSubmitError(null);
    setSubmitState("submitting");
    const answers: Record<string, { type: "text" | "voice"; text?: string; file_url?: string; file_name?: string }> = {};
    for (const [qid, text] of Object.entries(draft.answers)) if (text.trim()) answers[qid] = { type: "text", text };
    draft.recordings.forEach((r, i) => { answers[`recording_${i + 1}`] = { type: "voice", file_url: r.fileUrl, file_name: r.fileName }; });
    try {
      const res = await fetch(`/api/q/${token}/submit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          answers,
          materials: draft.materials.map((m) => ({ label: m.label, file_url: m.fileUrl, file_name: m.fileName, file_type: m.fileType, file_size: m.fileSize })),
          name: draft.name,
          email: draft.email,
          website: draft.website,
          language: draft.lang,
        }),
      });
      if (res.ok || res.status === 409) {
        try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
        setJustSubmitted((l) => (set === "brand" ? [...l, draft.lang] : ["en", "sv"]));
        setDraft((d) => ({ ...d, answers: {}, recordings: [], materials: [] }));
        setSubmitState("idle");
        window.scrollTo({ top: 0, behavior: "smooth" });
      } else {
        setSubmitState("idle");
        setSubmitError(copy.submitError);
      }
    } catch {
      setSubmitState("idle");
      setSubmitError(copy.submitError);
    }
  }

  const firstName = (draft.name || account.name).trim().split(/\s+/)[0] || account.name;
  const today = new Date().toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
  const label = "text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--dim)]";
  const hairline = "border-t border-[var(--line)]";
  const input = "w-full rounded-[10px] border border-[var(--line-2)] bg-[var(--panel)] px-4 py-3 text-[15px] text-[var(--text)] placeholder:text-[var(--faint)] outline-none focus:border-[var(--ember)]";

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <div className="mx-auto w-full max-w-[960px] px-5 py-10 sm:px-8 sm:py-14">
        {/* Document header */}
        <header className="flex items-start justify-between gap-6">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/bv-mark.svg" alt="" className="h-8 w-8" />
            <span className="text-[22px] tracking-[0.01em]">BJRN—VNTRS™</span>
          </div>
          <div className="text-right">
            <div className={label}>{copy.docLabel}</div>
            <div className="mt-1 text-[13px] text-[var(--dim)]">{today}</div>
            <button
              type="button"
              onClick={() => patch({ lang: draft.lang === "sv" ? "en" : "sv" })}
              className="mt-2 text-[12px] text-[var(--faint)] underline-offset-4 hover:text-[var(--ember-ink)] hover:underline cursor-pointer"
            >
              {copy.switchLang}
            </button>
          </div>
        </header>

        <div className={`${hairline} mt-10`} />

        {/* FOR / SUBJECT / FROM */}
        <dl className="mt-2">
          {[
            [copy.forLabel, account.company ? `${account.name} · ${account.company}` : account.name],
            [copy.subjectLabel, copy.subject],
            [copy.fromLabel, copy.from],
          ].map(([k, v]) => (
            <div key={k} className="grid grid-cols-[110px_1fr] items-baseline gap-4 border-b border-[var(--line)] py-5 sm:grid-cols-[180px_1fr]">
              <dt className={label}>{k}</dt>
              <dd className="text-[17px] text-[var(--text)]">{v}</dd>
            </div>
          ))}
        </dl>

        {done ? (
          <Done
            copy={copy}
            already={already}
            next={set === "brand" && !doneIn(draft.lang === "sv" ? "en" : "sv") ? () => patch({ lang: draft.lang === "sv" ? "en" : "sv" }) : null}
          />
        ) : (
          <>
            {/* Greeting + intro */}
            <h1 className="mt-16 text-[44px] font-semibold leading-none tracking-[-0.03em] sm:text-[56px]">{copy.hello(firstName)}</h1>
            <div className="mt-8 max-w-[760px] space-y-5 text-[17px] leading-[1.65] text-[var(--muted)]">
              <p>{copy.intro1}</p>
              <p>
                {copy.intro2.a}<strong className="font-semibold text-[var(--text)]">{copy.intro2.strong1(sections.length, totalQuestions)}</strong>
                {copy.intro2.b}<strong className="font-semibold text-[var(--text)]">{copy.intro2.strong2}</strong>
                {copy.intro2.c}
              </p>
              <p>
                <strong className="font-semibold text-[var(--text)]">{copy.intro3.strong}</strong>{copy.intro3.rest}
              </p>
            </div>

            <div className={`${hairline} mt-16`} />

            {/* Answer method */}
            <section className="mt-12">
              <div className={label}>{copy.methodLabel}</div>
              <div className="mt-5 grid grid-cols-1 gap-1 rounded-[14px] border border-[var(--line)] bg-[var(--panel-2)] p-1 sm:grid-cols-3">
                {(["upload", "record", "write"] as Method[]).map((m) => {
                  const on = draft.method === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => patch({ method: m })}
                      className={`flex items-center justify-center gap-2 rounded-[11px] px-4 py-4 text-[16px] transition-colors cursor-pointer ${
                        on
                          ? "border border-[var(--ember)]/50 bg-[var(--ember-soft)] text-[var(--ember-ink)]"
                          : "border border-transparent text-[var(--muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {copy.methods[m]}
                      {m === "upload" && (
                        <span className="rounded-full border border-[var(--ember)]/50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-[var(--ember-ink)]">
                          {copy.recommended}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              <div className="mt-4 rounded-[14px] border border-[var(--line)] bg-[var(--panel)] p-4 sm:p-6">
                {draft.method === "upload" && (
                  <>
                    <p className="text-[14px] leading-relaxed text-[var(--dim)]">{copy.uploadHint}</p>
                    <label
                      onDragOver={(e) => { e.preventDefault(); setDragOver("audio"); }}
                      onDragLeave={() => setDragOver(null)}
                      onDrop={(e) => onDrop(e, "voice")}
                      className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-[12px] border border-dashed px-6 py-12 text-center transition-colors ${
                        dragOver === "audio" ? "border-[var(--ember)] bg-[var(--ember-soft)]" : "border-[var(--line-2)] hover:border-[var(--ember)]"
                      }`}
                    >
                      <input type="file" accept={AUDIO_ACCEPT} multiple className="hidden" onChange={(e) => { if (e.target.files) void addFiles(e.target.files, "voice"); e.target.value = ""; }} />
                      <ArrowUp size={36} strokeWidth={1.5} className="text-[var(--dim)]" />
                      <div className="mt-5 text-[18px]"><span className="font-semibold text-[var(--text)]">{copy.dropTitle}</span><span className="text-[var(--dim)]">{copy.dropRest}</span></div>
                      <div className="mt-2 text-[13px] text-[var(--faint)]">{copy.dropFormats}</div>
                    </label>
                  </>
                )}
                {draft.method === "record" && (
                  <>
                    <p className="text-[14px] leading-relaxed text-[var(--dim)]">{copy.recordHint}</p>
                    <div className="mt-5">
                      <Recorder
                        token={token}
                        copy={copy}
                        nextIndex={draft.recordings.length + 1}
                        onRecorded={(take: RecordedTake) => setDraft((d) => ({ ...d, recordings: [...d.recordings, { ...take, source: "record" }] }))}
                      />
                    </div>
                  </>
                )}
                {draft.method === "write" && <p className="text-[14px] leading-relaxed text-[var(--dim)]">{copy.writeHint}</p>}

                {(draft.recordings.length > 0 || uploading.length > 0) && (
                  <div className="mt-6">
                    <div className={label}>{copy.recordingsTitle}</div>
                    <ul className="mt-3 space-y-2">
                      {draft.recordings.map((r, i) => (
                        <li key={`${r.fileUrl}-${i}`} className="flex items-center gap-3 rounded-[10px] border border-[var(--line)] bg-[var(--panel-2)] px-4 py-3 text-[14px]">
                          <FileAudio size={16} className="shrink-0 text-[var(--ember-ink)]" />
                          <span className="min-w-0 flex-1 truncate text-[var(--text)]">
                            {r.source === "record" ? `${copy.take} ${i + 1}` : r.fileName}
                          </span>
                          <span className="shrink-0 text-[12px] tabular-nums text-[var(--faint)]">
                            {r.seconds != null ? `${Math.floor(r.seconds / 60)}:${String(r.seconds % 60).padStart(2, "0")}` : fmtSize(r.fileSize)}
                          </span>
                          <button type="button" title={copy.remove} onClick={() => setDraft((d) => ({ ...d, recordings: d.recordings.filter((_, j) => j !== i) }))} className="shrink-0 text-[var(--faint)] hover:text-[var(--bad)] cursor-pointer">
                            <X size={15} />
                          </button>
                        </li>
                      ))}
                      {uploading.map((id) => (
                        <li key={id} className="flex items-center gap-3 rounded-[10px] border border-[var(--line)] px-4 py-3 text-[14px] text-[var(--dim)]">
                          <Loader2 size={16} className="animate-spin" /> {copy.saving}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {uploadError && <p className="mt-3 text-[13px] text-[var(--bad)]">{uploadError}</p>}
              </div>
            </section>

            <div className={`${hairline} mt-16`} />

            {/* The questionnaire */}
            <section className="mt-12">
              <div className={label}>{copy.questionnaire}</div>
              <div className="mt-4 space-y-14">
                {sections.map((s, si) => (
                  <div key={s.id}>
                    <h2 className="flex items-baseline gap-4 text-[26px] font-semibold tracking-[-0.02em] sm:text-[30px]">
                      <span className="text-[15px] font-medium tabular-nums text-[var(--ember-ink)]">{String(si + 1).padStart(2, "0")}</span>
                      <span className="text-[13px] text-[var(--faint)]">·</span>
                      <span>{localize(s.title, draft.lang)}</span>
                    </h2>
                    <ul className="mt-6 space-y-5">
                      {s.questions.map((qq) => (
                        <li key={qq.id} className="flex gap-4">
                          <span className="mt-[11px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ember)]" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[17px] leading-[1.55] text-[var(--muted)]">{localize(qq.text, draft.lang)}</p>
                            {qq.hint && <p className="mt-1 text-[13px] text-[var(--faint)]">{localize(qq.hint, draft.lang)}</p>}
                            {draft.method === "write" && (
                              <textarea
                                rows={3}
                                value={draft.answers[qq.id] ?? ""}
                                onChange={(e) => setDraft((d) => ({ ...d, answers: { ...d.answers, [qq.id]: e.target.value } }))}
                                placeholder={copy.answerPlaceholder}
                                className={`${input} mt-3 resize-y`}
                              />
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>

            <div className={`${hairline} mt-16`} />

            {/* Photos of them — the brand kit's raw material, kept apart from the other files */}
            <section className="mt-12">
              <div className={label}>{copy.photosTitle}</div>
              <p className="mt-3 max-w-[720px] text-[14px] leading-relaxed text-[var(--dim)]">{copy.photosHint}</p>
              <label
                onDragOver={(e) => { e.preventDefault(); setDragOver("photos"); }}
                onDragLeave={() => setDragOver(null)}
                onDrop={(e) => { e.preventDefault(); setDragOver(null); if (e.dataTransfer.files?.length) void addFiles(e.dataTransfer.files, "material", "photos"); }}
                className={`mt-4 flex cursor-pointer items-center justify-center gap-3 rounded-[12px] border border-dashed px-6 py-7 text-[15px] transition-colors ${
                  dragOver === "photos" ? "border-[var(--ember)] bg-[var(--ember-soft)]" : "border-[var(--line-2)] hover:border-[var(--ember)]"
                }`}
              >
                <input type="file" multiple accept="image/*,.heic" className="hidden" onChange={(e) => { if (e.target.files) void addFiles(e.target.files, "material", "photos"); e.target.value = ""; }} />
                <Paperclip size={16} className="text-[var(--dim)]" />
                <span className="font-semibold text-[var(--text)]">{copy.dropTitle}</span>
                <span className="text-[var(--dim)]">{copy.photosRest}</span>
              </label>
              {draft.materials.some((m) => m.label === "photos") && (
                <ul className="mt-3 space-y-2">
                  {draft.materials.map((m, i) => m.label === "photos" ? (
                    <li key={`${m.fileUrl}-${i}`} className="flex items-center gap-3 rounded-[10px] border border-[var(--line)] bg-[var(--panel)] px-4 py-3 text-[14px]">
                      <Paperclip size={15} className="shrink-0 text-[var(--ember-ink)]" />
                      <span className="min-w-0 flex-1 truncate">{m.fileName}</span>
                      <span className="shrink-0 text-[12px] text-[var(--faint)]">{fmtSize(m.fileSize)}</span>
                      <button type="button" title={copy.remove} onClick={() => setDraft((d) => ({ ...d, materials: d.materials.filter((_, j) => j !== i) }))} className="shrink-0 text-[var(--faint)] hover:text-[var(--bad)] cursor-pointer">
                        <X size={15} />
                      </button>
                    </li>
                  ) : null)}
                </ul>
              )}
            </section>

            {/* Big files: their Drive folder, shared by link */}
            {uploadFolderUrl && (
              <section className="mt-12">
                <div className={label}>{copy.driveTitle}</div>
                <p className="mt-3 max-w-[720px] text-[14px] leading-relaxed text-[var(--dim)]">{copy.driveHint}</p>
                <a href={uploadFolderUrl} target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-2 rounded-[12px] border border-[var(--line-2)] px-5 py-3 text-[15px] font-semibold text-[var(--text)] hover:border-[var(--ember)]">
                  <FolderUp size={16} className="text-[var(--ember-ink)]" /> {copy.driveOpen}
                </a>
              </section>
            )}

            {/* Materials */}
            <section className="mt-12">
              <div className={label}>{copy.materialsTitle}</div>
              <p className="mt-3 max-w-[720px] text-[14px] leading-relaxed text-[var(--dim)]">{copy.materialsHint}</p>
              <label
                onDragOver={(e) => { e.preventDefault(); setDragOver("materials"); }}
                onDragLeave={() => setDragOver(null)}
                onDrop={(e) => onDrop(e, "material")}
                className={`mt-4 flex cursor-pointer items-center justify-center gap-3 rounded-[12px] border border-dashed px-6 py-7 text-[15px] transition-colors ${
                  dragOver === "materials" ? "border-[var(--ember)] bg-[var(--ember-soft)]" : "border-[var(--line-2)] hover:border-[var(--ember)]"
                }`}
              >
                <input type="file" multiple className="hidden" onChange={(e) => { if (e.target.files) void addFiles(e.target.files, "material"); e.target.value = ""; }} />
                <Paperclip size={16} className="text-[var(--dim)]" />
                <span className="font-semibold text-[var(--text)]">{copy.dropTitle}</span>
                <span className="text-[var(--dim)]">{copy.dropRest}</span>
              </label>
              {draft.materials.some((m) => m.label !== "photos") && (
                <ul className="mt-3 space-y-2">
                  {draft.materials.map((m, i) => m.label === "photos" ? null : (
                    <li key={`${m.fileUrl}-${i}`} className="flex items-center gap-3 rounded-[10px] border border-[var(--line)] bg-[var(--panel)] px-4 py-3 text-[14px]">
                      <Paperclip size={15} className="shrink-0 text-[var(--ember-ink)]" />
                      <span className="min-w-0 flex-1 truncate">{m.fileName}</span>
                      <span className="shrink-0 text-[12px] text-[var(--faint)]">{fmtSize(m.fileSize)}</span>
                      <button type="button" title={copy.remove} onClick={() => setDraft((d) => ({ ...d, materials: d.materials.filter((_, j) => j !== i) }))} className="shrink-0 text-[var(--faint)] hover:text-[var(--bad)] cursor-pointer">
                        <X size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* Details */}
            <section className="mt-12">
              <div className={label}>{copy.detailsTitle}</div>
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <input className={input} value={draft.name} onChange={(e) => patch({ name: e.target.value })} placeholder={copy.name} />
                <input className={input} type="email" value={draft.email} onChange={(e) => patch({ email: e.target.value })} placeholder={copy.email} />
                <input className={input} value={draft.website} onChange={(e) => patch({ website: e.target.value })} placeholder={copy.website} />
              </div>
            </section>

            {/* Submit */}
            <section className="mt-12 flex flex-col items-start gap-4 border-t border-[var(--line)] pt-10 sm:flex-row sm:items-center sm:justify-between">
              <div className="text-[13px] text-[var(--dim)]">{copy.progress(answeredCount, totalQuestions, draft.recordings.length)}</div>
              <button
                type="button"
                onClick={() => void submit()}
                disabled={submitState === "submitting" || uploading.length > 0}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--blue)] px-7 py-3.5 text-[15px] font-semibold text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] disabled:opacity-60 cursor-pointer"
              >
                {submitState === "submitting" ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />}
                {submitState === "submitting" ? copy.submitting : copy.submit}
              </button>
            </section>
            {submitError && <p className="mt-4 text-[13px] text-[var(--bad)]">{submitError}</p>}
          </>
        )}

        <footer className="mt-20 text-[12px] text-[var(--faint)]">Bjoorn Ventures</footer>
      </div>
    </div>
  );
}

function Done({ copy, already, next }: { copy: (typeof Q_COPY)["en"]; already: boolean; next: (() => void) | null }) {
  return (
    <div className="mt-16 max-w-[720px]">
      <div className="flex h-14 w-14 items-center justify-center rounded-full border border-[var(--ember)]/40 bg-[var(--ember-soft)]">
        <Check size={26} className="text-[var(--ember-ink)]" />
      </div>
      <h1 className="mt-8 text-[40px] font-semibold leading-none tracking-[-0.03em] sm:text-[48px]">{already ? copy.alreadyTitle : copy.doneTitle}</h1>
      <p className="mt-6 text-[17px] leading-[1.65] text-[var(--muted)]">{already ? copy.alreadyLead : copy.doneLead}</p>
      {next && (
        <button
          type="button"
          onClick={() => { next(); window.scrollTo({ top: 0, behavior: "smooth" }); }}
          className="mt-8 inline-flex items-center gap-2 rounded-full bg-[var(--blue)] px-7 py-3.5 text-[15px] font-semibold text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] cursor-pointer"
        >
          {copy.nextLang}
        </button>
      )}
      {!already && (
        <div className="mt-10 rounded-[14px] border border-[var(--line)] bg-[var(--panel)] p-6">
          <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--dim)]">{copy.doneNextTitle}</div>
          <ol className="mt-4 space-y-3">
            {copy.doneSteps.map((s, i) => (
              <li key={i} className="flex gap-4 text-[15px] text-[var(--muted)]">
                <span className="tabular-nums text-[var(--ember-ink)]">{String(i + 1).padStart(2, "0")}</span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
