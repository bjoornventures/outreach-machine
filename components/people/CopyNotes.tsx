"use client";

// Copies the Loom notes as plain text, ready to paste into Loom's speaker notes.

import { useState } from "react";

export default function CopyNotes({ text, className }: { text: string; className?: string }) {
  const [state, setState] = useState<"idle" | "done" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState("done");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2000);
  };
  return (
    <button type="button" className={className} disabled={!text} onClick={() => void copy()}>
      {state === "done" ? "Copied" : state === "failed" ? "Couldn't copy" : "Copy notes for Loom"}
    </button>
  );
}
