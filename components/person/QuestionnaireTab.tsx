"use client";

// What they answered, readable without opening the vault. The link lives up in the path strip;
// this tab is for reading the answers back before a call.

import { useEffect, useState } from "react";
import { ExternalLink, FileAudio, Paperclip } from "lucide-react";
import QuestionnaireLink from "@/components/QuestionnaireLink";
import { SECTIONS, isRecordingKey, localize } from "@/lib/onboarding/questions";
import type { Account } from "@/lib/tracking-types";

/** signed_url: a one-hour link from GET /api/onboarding?urls=1 (the files are in private storage). */
type Answer = { type: "text" | "voice"; text?: string; file_url?: string; file_name?: string; transcript?: string; signed_url?: string | null };
interface Submission { id: string; status: string; language: "en" | "sv"; created_at: string; answers: Record<string, Answer>; drive_folder_url?: string | null }
interface Material { id: string; label: string | null; file_name: string | null; file_size: number | null; signed_url?: string | null }

export default function QuestionnaireTab({ account }: { account: Account }) {
  const subId = account.onboarding_submission_id ?? null;
  const [data, setData] = useState<{ submission: Submission; materials: Material[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!subId) return;
    let alive = true;
    fetch(`/api/onboarding?id=${subId}&urls=1`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { submission: Submission; materials?: Material[] }) => { if (alive) setData({ submission: d.submission, materials: d.materials ?? [] }); })
      .catch(() => { if (alive) setErr("Could not load the answers."); });
    return () => { alive = false; };
  }, [subId]);

  const lang = data?.submission.language === "sv" ? "sv" : "en";
  const answers = data?.submission.answers ?? {};
  const recordings = Object.entries(answers).filter(([k, a]) => isRecordingKey(k) && a.type === "voice");
  const writtenCount = Object.entries(answers).filter(([k, a]) => !isRecordingKey(k) && k !== "q_website" && a.type === "text" && a.text?.trim()).length;

  return (
    <div className="mt-6 space-y-5">
      <div className="panel p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Brand Blueprint questionnaire</div>
            <p className="mt-1 text-[13px] text-[var(--dim)]">
              {subId
                ? `Submitted ${data ? new Date(data.submission.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : ""} · ${recordings.length} recording${recordings.length === 1 ? "" : "s"} · ${writtenCount} written answer${writtenCount === 1 ? "" : "s"}`
                : "14 sections, 75 questions. Create the link, send it, and their answers show up here."}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <QuestionnaireLink accountId={account.id} />
            {subId && <a className="btn" href="/onboarding" title="All submissions"><ExternalLink /> Submissions</a>}
          </div>
        </div>
      </div>

      {err && <p className="text-[13px] text-[var(--bad)]">{err}</p>}

      {data && recordings.length > 0 && (
        <div className="panel p-5">
          <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Recordings</div>
          <ul className="mt-3 space-y-2">
            {recordings.map(([k, a]) => (
              <li key={k} className="text-[13px]">
                <div className="flex items-center gap-3">
                  <FileAudio size={15} className="text-[var(--ember-ink)]" />
                  <span className="text-[var(--text)]">{a.file_name || k}</span>
                  {a.transcript && <span className="text-[var(--faint)]">· transcribed</span>}
                  {a.signed_url && <a href={a.signed_url} target="_blank" rel="noreferrer" className="text-[12px] text-[var(--ember-ink)] hover:underline">Download</a>}
                </div>
                {a.signed_url
                  ? <audio controls preload="none" src={a.signed_url} className="mt-2 w-full max-w-[520px]" />
                  : <p className="mt-1 text-[12px] text-[var(--faint)]">Could not open this recording.</p>}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[12px] text-[var(--faint)]">Transcribed when the brand assets are made; the transcript lands in their Obsidian folder. Links work for one hour, reload the page for new ones.</p>
        </div>
      )}

      {data && writtenCount > 0 && (
        <div className="panel p-5">
          <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Written answers</div>
          <div className="mt-4 space-y-6">
            {SECTIONS.map((s, si) => {
              const qs = s.questions.filter((q) => answers[q.id]?.type === "text" && answers[q.id]?.text?.trim());
              if (!qs.length) return null;
              return (
                <div key={s.id}>
                  <div className="text-[13px] font-semibold text-[var(--text)]"><span className="mr-2 tabular-nums text-[var(--ember-ink)]">{String(si + 1).padStart(2, "0")}</span>{localize(s.title, lang)}</div>
                  <dl className="mt-2 space-y-3">
                    {qs.map((q) => (
                      <div key={q.id}>
                        <dt className="text-[12px] text-[var(--dim)]">{localize(q.text, lang)}</dt>
                        <dd className="mt-0.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-[var(--muted)]">{answers[q.id].text}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {data && data.materials.length > 0 && (
        <div className="panel p-5">
          <div className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--ember-ink)]">Materials they uploaded</div>
          <ul className="mt-3 space-y-2">
            {data.materials.map((m) => (
              <li key={m.id} className="flex items-center gap-3 text-[13px]">
                <Paperclip size={14} className="text-[var(--ember-ink)]" />
                {m.signed_url
                  ? <a href={m.signed_url} target="_blank" rel="noreferrer" className="text-[var(--text)] underline decoration-[var(--line-2)] hover:text-[var(--ember-ink)]">{m.file_name ?? m.label ?? "file"}</a>
                  : <span className="text-[var(--text)]">{m.file_name ?? m.label ?? "file"}</span>}
                {m.file_size != null && <span className="text-[var(--faint)]">· {Math.round(m.file_size / 1024)} KB</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
