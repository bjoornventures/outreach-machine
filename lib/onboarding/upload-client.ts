"use client";

// Browser → Supabase Storage, directly. The hub only mints a signed upload URL (a tiny JSON
// request); the file bytes never pass through a Vercel function, so a 100 MB voice memo is fine.

export interface UploadedFile {
  fileUrl: string;   // bucket-qualified storage path, what the pipeline reads
  fileName: string;
  fileType: string;
  fileSize: number;
  label?: string;    // "photos" = photos of the client (brand kit), otherwise brand material
}

export async function uploadToQuestionnaire(
  token: string,
  file: Blob,
  opts: { kind: "voice" | "material"; fileName: string },
): Promise<UploadedFile> {
  const res = await fetch(`/api/q/${token}/upload-url`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileName: opts.fileName, kind: opts.kind, size: file.size, type: file.type }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `Could not get an upload URL (${res.status})`);
  }
  const { signedUrl, fileUrl } = (await res.json()) as { signedUrl: string; fileUrl: string };

  const put = await fetch(signedUrl, {
    method: "PUT",
    body: file,
    headers: { "content-type": file.type || "application/octet-stream", "x-upsert": "false" },
  });
  if (!put.ok) throw new Error(`Upload failed (${put.status})`);

  return { fileUrl, fileName: opts.fileName, fileType: file.type || "application/octet-stream", fileSize: file.size };
}
