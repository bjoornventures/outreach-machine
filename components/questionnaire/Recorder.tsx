"use client";

// In-browser recording for the questionnaire. One take at a time; each finished take is uploaded
// straight to storage and handed back to the form, which lists it under "Your recordings".
// Safari (iPhone) records audio/mp4, Chrome records webm/opus; the extension follows the codec so
// Whisper gets a file it can open.

import { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";
import { uploadToQuestionnaire, type UploadedFile } from "@/lib/onboarding/upload-client";
import type { QCopy } from "@/lib/onboarding/q-copy";

export interface RecordedTake extends UploadedFile {
  seconds: number;
}

function mmss(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export default function Recorder({
  token, copy, nextIndex, onRecorded,
}: {
  token: string;
  copy: QCopy;
  nextIndex: number;
  onRecorded: (take: RecordedTake) => void;
}) {
  const [state, setState] = useState<"idle" | "recording" | "saving">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const secondsRef = useRef(0);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      recRef.current?.stream.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function start() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
      const mime = candidates.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m));
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        void save(rec.mimeType);
      };
      recRef.current = rec;
      rec.start(1000);
      secondsRef.current = 0;
      setSeconds(0);
      timerRef.current = setInterval(() => {
        secondsRef.current += 1;
        setSeconds(secondsRef.current);
      }, 1000);
      setState("recording");
    } catch {
      setError(copy.micDenied);
    }
  }

  function stop() {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    setState("saving");
    recRef.current?.stop();
  }

  async function save(mime: string) {
    const type = (mime || "audio/webm").split(";")[0];
    const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
    const blob = new Blob(chunksRef.current, { type });
    try {
      const up = await uploadToQuestionnaire(token, blob, { kind: "voice", fileName: `take-${nextIndex}.${ext}` });
      onRecorded({ ...up, seconds: secondsRef.current });
    } catch {
      setError(copy.uploadFailed);
    } finally {
      setState("idle");
      setSeconds(0);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      {state === "idle" && (
        <button
          type="button"
          onClick={() => void start()}
          className="inline-flex items-center gap-2 rounded-full bg-[var(--blue)] px-5 py-3 text-[14px] font-semibold text-[var(--ink-on-blue)] hover:bg-[var(--blue-hover)] cursor-pointer"
        >
          <Mic size={16} /> {copy.startRecording}
        </button>
      )}
      {state === "recording" && (
        <>
          <span className="inline-flex items-center gap-2 text-[15px] tabular-nums text-[var(--text)]">
            <span className="h-2.5 w-2.5 rounded-full bg-[var(--bad)] animate-pulse" />
            {mmss(seconds)}
          </span>
          <button
            type="button"
            onClick={stop}
            className="inline-flex items-center gap-2 rounded-full border border-[var(--bad)]/50 bg-[var(--bad-soft)] px-5 py-3 text-[14px] font-semibold text-[var(--text)] cursor-pointer"
          >
            <Square size={14} /> {copy.stopRecording}
          </button>
        </>
      )}
      {state === "saving" && (
        <span className="inline-flex items-center gap-2 text-[14px] text-[var(--dim)]">
          <Loader2 size={15} className="animate-spin" /> {copy.saving}
        </span>
      )}
      {error && <p className="w-full text-[13px] text-[var(--bad)]">{error}</p>}
    </div>
  );
}
