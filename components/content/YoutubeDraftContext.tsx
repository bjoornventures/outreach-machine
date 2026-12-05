"use client";

import { createContext, useContext, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useClient } from "@/components/content/ClientContext";

// Holds the YouTube publish-form draft (title, video/thumbnail files, description, etc.).
// Mounted in (dash)/layout.tsx, which does NOT unmount on client-side navigation, so the
// whole draft — including the in-memory File objects — survives leaving the tab and coming
// back. (A full browser reload still drops the File, since a File can't be serialized.)
interface YoutubeDraftValue {
  title: string;            setTitle: Dispatch<SetStateAction<string>>;
  videoUrl: string;         setVideoUrl: Dispatch<SetStateAction<string>>;
  thumbnailUrl: string;     setThumbnailUrl: Dispatch<SetStateAction<string>>;
  description: string;      setDescription: Dispatch<SetStateAction<string>>;
  tags: string;             setTags: Dispatch<SetStateAction<string>>;
  scheduledAt: string;      setScheduledAt: Dispatch<SetStateAction<string>>;
  thumbNotes: string;       setThumbNotes: Dispatch<SetStateAction<string>>;
  videoFile: File | null;   setVideoFile: Dispatch<SetStateAction<File | null>>;
  thumbFile: File | null;   setThumbFile: Dispatch<SetStateAction<File | null>>;
  transcript: string;       setTranscript: Dispatch<SetStateAction<string>>;
  ytUrl: string;            setYtUrl: Dispatch<SetStateAction<string>>;
  ctaLine: string;          setCtaLine: Dispatch<SetStateAction<string>>;
  videoTitleForGen: string; setVideoTitleForGen: Dispatch<SetStateAction<string>>;
  descGenOpen: boolean;     setDescGenOpen: Dispatch<SetStateAction<boolean>>;
}

const noop = () => {};
const YoutubeDraftCtx = createContext<YoutubeDraftValue>({
  title: "", setTitle: noop,
  videoUrl: "", setVideoUrl: noop,
  thumbnailUrl: "", setThumbnailUrl: noop,
  description: "", setDescription: noop,
  tags: "", setTags: noop,
  scheduledAt: "", setScheduledAt: noop,
  thumbNotes: "", setThumbNotes: noop,
  videoFile: null, setVideoFile: noop,
  thumbFile: null, setThumbFile: noop,
  transcript: "", setTranscript: noop,
  ytUrl: "", setYtUrl: noop,
  ctaLine: "", setCtaLine: noop,
  videoTitleForGen: "", setVideoTitleForGen: noop,
  descGenOpen: false, setDescGenOpen: noop,
});

export function useYoutubeDraft() {
  return useContext(YoutubeDraftCtx);
}

export function YoutubeDraftProvider({ children }: { children: React.ReactNode }) {
  const [title, setTitle] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [thumbnailUrl, setThumbnailUrl] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [thumbNotes, setThumbNotes] = useState("");
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [thumbFile, setThumbFile] = useState<File | null>(null);
  const [transcript, setTranscript] = useState("");
  const [ytUrl, setYtUrl] = useState("");
  const { client } = useClient();
  const [ctaLine, setCtaLine] = useState("");
  // Default the CTA to the active client's Instagram whenever the client changes.
  // Manual edits persist within a client; switching clients re-defaults it.
  useEffect(() => {
    const h = client?.instagram_handle;
    setCtaLine(h ? `https://www.instagram.com/${h.replace(/^@/, "")}` : "");
  }, [client?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [videoTitleForGen, setVideoTitleForGen] = useState("");
  const [descGenOpen, setDescGenOpen] = useState(false);

  // A publish draft belongs to the client it was started under — switching clients must never
  // carry a half-composed draft over to another client's channel. Clear every field back to its
  // initial state whenever the active client changes. (ctaLine is re-defaulted by the effect
  // above, so it's intentionally excluded here.)
  useEffect(() => {
    setTitle(""); setVideoUrl(""); setThumbnailUrl(""); setDescription(""); setTags("");
    setScheduledAt(""); setThumbNotes(""); setVideoFile(null); setThumbFile(null);
    setTranscript(""); setYtUrl(""); setVideoTitleForGen(""); setDescGenOpen(false);
  }, [client?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <YoutubeDraftCtx.Provider value={{
      title, setTitle,
      videoUrl, setVideoUrl,
      thumbnailUrl, setThumbnailUrl,
      description, setDescription,
      tags, setTags,
      scheduledAt, setScheduledAt,
      thumbNotes, setThumbNotes,
      videoFile, setVideoFile,
      thumbFile, setThumbFile,
      transcript, setTranscript,
      ytUrl, setYtUrl,
      ctaLine, setCtaLine,
      videoTitleForGen, setVideoTitleForGen,
      descGenOpen, setDescGenOpen,
    }}>
      {children}
    </YoutubeDraftCtx.Provider>
  );
}
