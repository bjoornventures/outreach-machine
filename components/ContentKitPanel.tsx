"use client";
// "Make content" on the Brand kit tab (29 Oct 2026, Adam: "update the dashboard … so that we have everything we need in
// there to create YouTube videos, but also reels, carousels, stories, all of that stuff"). One card per format: the
// look from brand.json, the client's Drive folders for it (with library sizes), what is still open, and how it is made
// (brand.json → make). Read-only: the files live on Drive, the data in brand_kits / drive_folders / client_media.
import { ExternalLink, Film, MonitorPlay, GalleryHorizontal, Smartphone } from "lucide-react";
import type { ReactNode } from "react";
import { Panel, PanelHead, Chip } from "@/components/hub";

type Folder = { name: string; url: string };
export type ContentData = { folders: Folder[]; counts: { horizontal: number | null; vertical: number | null; photos: number | null } };
type Json = Record<string, unknown>;

// `folder` tests the drive_folders path ("01 Brand/Graphics/Stories v3"), `leaf` its last part, so a carousel named
// "… The Uncut Story" stays a carousel. `link` tests the labels in brand_kits.outputs.links.
const FORMATS: { key: string; title: string; icon: ReactNode; folder?: RegExp; leaf?: RegExp; link: RegExp }[] = [
  { key: "reels", title: "Reels", icon: <Film size={13} />, folder: /Reel kit$|^02 Raw\/B-roll$|^02 Raw\/Talking$/, link: /^reel|^b-roll/i },
  { key: "youtube", title: "YouTube", icon: <MonitorPlay size={13} />, folder: /^02 Raw\/Footage$/, leaf: /^youtube|^thumbnail|^video v\d/i, link: /^youtube|^thumbnail/i },
  { key: "carousels", title: "Carousels", icon: <GalleryHorizontal size={13} />, leaf: /^carousel|^photo library|^photo dump|^fine print/i, link: /^carousel|^photo/i },
  { key: "stories", title: "Stories", icon: <Smartphone size={13} />, leaf: /^stor(y|ies)|^proof|^testimonial|backdrop/i, link: /^stor|backdrop|^proof/i },
];
const SWATCH_ORDER = ["accent", "gold", "paper", "ink", "stone", "text", "line", "panel"];

const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const base = (f: unknown) => (typeof f === "string" ? f.split("/").pop()!.replace(/\.(ttf|otf)$/i, "") : "");

/** "<…>" values left in the reel profile: what has to be filled before the engine runs for this brand. */
function blanks(v: unknown, at = ""): string[] {
  if (typeof v === "string") return v.startsWith("<") ? [at] : [];
  if (Array.isArray(v)) return v.flatMap((x) => blanks(x, at));
  if (v && typeof v === "object") return Object.entries(v as Json).filter(([k]) => !k.startsWith("_")).flatMap(([k, x]) => blanks(x, at ? `${at}.${k}` : k));
  return [];
}

function Swatches({ colors }: { colors: Json }) {
  return (
    <span className="inline-flex items-center gap-1">
      {Object.entries(colors).filter(([, c]) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c as string))
        .sort(([a], [b]) => (SWATCH_ORDER.indexOf(a) + 99) % 99 - (SWATCH_ORDER.indexOf(b) + 99) % 99).slice(0, 5).map(([k, c]) => (
        <span key={k} title={`${k} ${c}`} className="inline-block w-3.5 h-3.5 rounded-sm border border-[var(--line)]" style={{ background: c as string }} />
      ))}
    </span>
  );
}

export default function ContentKitPanel({ tokens, outputs, content }: { tokens: Json | null; outputs: Json | null; content: ContentData | null }) {
  if (!tokens) return null;
  const video = obj(tokens.video);
  const reel = obj(video.reel_edit);
  const profile = obj(reel.profile);
  const make = obj(tokens.make);
  const links = obj(obj(outputs).links) as Record<string, string>;
  const general = Object.entries(links).filter(([k]) => !FORMATS.some((f) => f.link.test(k)));   // kit page, graphics, brand assets…
  const folders = content?.folders ?? [];
  const open = blanks(profile).filter((k) => !k.startsWith("music."));
  const songsOpen = blanks(obj(profile.music)).length > 0;
  const type = obj(profile.type);
  const ytCap = obj(obj(video.youtube).caption);
  const fonts = obj(tokens.fonts);

  const look: Record<string, ReactNode> = {
    reels: <>
      <Swatches colors={Object.keys(obj(profile.colors)).length ? obj(profile.colors) : obj(tokens.colors)} />
      <span>{[obj(type.caption).family, obj(type.big).family].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" + ") || base(fonts.display)}</span>
      {Object.keys(obj(profile.frame)).length > 0 && <span className="text-[var(--dim)]">{String(obj(profile.frame).w)}×{String(obj(profile.frame).h)} · {String(obj(profile.frame).fps)} fps</span>}
    </>,
    youtube: <><span>{ytCap.font ? `captions ${String(ytCap.font)} ${String(ytCap.style ?? "")}` : `captions ${base(fonts.caption)}`}</span></>,
    carousels: <><Swatches colors={obj(tokens.colors)} /><span>{base(fonts.display)}</span></>,
    stories: <><Swatches colors={obj(tokens.colors)} /><span>{[base(fonts.display), base(fonts.numbers)].filter(Boolean).join(" · ")}</span></>,
  };
  const extra: Record<string, ReactNode> = {
    reels: <>
      {(content?.counts.horizontal || content?.counts.vertical) ? <Chip>B-roll: {content.counts.horizontal ?? 0} horizontal · {content.counts.vertical ?? 0} vertical</Chip> : null}
      {open.length > 0 && <Chip tone="gold" title={open.join(", ")}>to fill: {open.join(", ")}</Chip>}
      {songsOpen && <Chip tone="gold">songs not picked</Chip>}
      {Object.keys(profile).length === 0 && <Chip tone="gold">no reel profile yet</Chip>}
    </>,
    carousels: content?.counts.photos != null ? <Chip>{content.counts.photos} photos</Chip> : null,
    stories: null, youtube: null,
  };

  return (
    <Panel>
      <PanelHead title="Make content" right={general.length ? (
        <span className="flex flex-wrap gap-x-3 gap-y-1 justify-end">
          {general.map(([k, u]) => <a key={k} href={u} target="_blank" rel="noreferrer" className="text-xs underline inline-flex items-center gap-1">{k} <ExternalLink size={10} /></a>)}
        </span>) : undefined} />
      <div className="p-4 grid gap-3 md:grid-cols-2">
        {FORMATS.map((f) => {
          const fs = folders.filter((x) => f.folder?.test(x.name) || f.leaf?.test(x.name.split("/").pop() ?? ""));
          const ls = Object.entries(links).filter(([k, u]) => f.link.test(k) && !fs.some((x) => x.url === u));
          return (
            <div key={f.key} className="rounded-md border border-[var(--line)] p-3 text-xs space-y-2 min-w-0">
              <div className="flex items-center gap-1.5 text-sm font-semibold">{f.icon}{f.title}</div>
              <div className="flex flex-wrap items-center gap-2">{look[f.key]}</div>
              {extra[f.key] && <div className="flex flex-wrap gap-1.5">{extra[f.key]}</div>}
              <div className="flex flex-wrap gap-x-3 gap-y-1">
                {fs.map((x) => (
                  <a key={x.name} href={x.url} target="_blank" rel="noreferrer" className="underline inline-flex items-center gap-1 break-all">{x.name.replace(/^0\d (Brand|Raw|Edited)\//, "")} <ExternalLink size={10} /></a>
                ))}
                {ls.map(([k, u]) => (
                  <a key={k} href={u} target="_blank" rel="noreferrer" className="underline inline-flex items-center gap-1">{k} <ExternalLink size={10} /></a>
                ))}
                {!fs.length && !ls.length && <span className="text-[var(--dim)]">No Drive folder yet.</span>}
              </div>
              {typeof make[f.key] === "string" && <p className="text-[var(--dim)] leading-snug">{make[f.key] as string}</p>}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}
