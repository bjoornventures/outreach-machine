#!/usr/bin/env python3
"""Browser-free clip renderer: 9:16 crop + word-by-word captions, with ffmpeg and Pillow only.

Why this exists (27 Oct 2026): Remotion renders through a headless Chrome, and on the Air with
Resolve open no Chrome could start at all (Remotion's shell, Puppeteer's, the system one: all hung).
This ffmpeg has no libass and no drawtext either. What it does have is `overlay`, and Pillow can
draw. So every caption state (the phrase with the spoken word lit) becomes one transparent PNG and
ffmpeg switches them with enable='between(t,a,b)'.

    python3 render_captions.py --source clip_source.mp4 --manifest manifest.json --out clip.mp4
        [--font /path/Inter-ExtraBold.otf] [--size 76] [--active '#FFD60A']
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1080, 1920
FPS = 30


def log(m: str) -> None:
    print(m, file=sys.stderr, flush=True)


def clean(word: str) -> str:
    # No punctuation on screen (Adam's caption rule); keep letters, digits, apostrophes, hyphens.
    w = re.sub(r"[^\w'’\-]+", "", word, flags=re.UNICODE)
    return w.upper()


def phrases(words: list[dict], max_words: int = 3, max_chars: int = 14) -> list[list[dict]]:
    out: list[list[dict]] = []
    cur: list[dict] = []
    for w in words:
        txt = clean(w["word"])
        if not txt:
            continue
        w = {**w, "text": txt}
        chars = sum(len(x["text"]) for x in cur) + len(cur) + len(txt)
        # a long pause (> 0.7 s) also breaks the phrase, so a caption never hangs across silence
        gap = (w["start"] - cur[-1]["end"]) if cur else 0.0
        if cur and (len(cur) >= max_words or chars > max_chars or gap > 0.7):
            out.append(cur)
            cur = []
        cur.append(w)
    if cur:
        out.append(cur)
    return out


def render_state(font: ImageFont.FreeTypeFont, phrase: list[dict], active: int, color_active: str, y_center: int, stroke: int) -> Image.Image:
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    gap = int(font.size * 0.28)
    widths = [d.textlength(w["text"], font=font) for w in phrase]
    total = sum(widths) + gap * (len(phrase) - 1)
    # wrap to two lines when the phrase is wider than the safe width
    lines: list[list[int]] = [[]]
    safe = W - 120
    run = 0.0
    for i, wd in enumerate(widths):
        add = wd + (gap if lines[-1] else 0)
        if lines[-1] and run + add > safe:
            lines.append([i]); run = wd
        else:
            lines[-1].append(i); run += add
    line_h = int(font.size * 1.18)
    top = y_center - (line_h * len(lines)) // 2
    for li, idxs in enumerate(lines):
        lw = sum(widths[i] for i in idxs) + gap * (len(idxs) - 1)
        x = (W - lw) / 2
        y = top + li * line_h
        for i in idxs:
            fill = color_active if i == active else "#FFFFFF"
            d.text((x, y), phrase[i]["text"], font=font, fill=fill, stroke_width=stroke, stroke_fill="#000000")
            x += widths[i] + gap
    del total
    return img


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True)
    ap.add_argument("--manifest", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--font", default=str(Path.home() / "Library/Fonts/Inter-ExtraBold.otf"))
    ap.add_argument("--size", type=int, default=76)
    ap.add_argument("--active", default="#FFD60A")
    ap.add_argument("--y", type=float, default=0.70, help="caption centre as a fraction of height")
    ap.add_argument("--crf", type=int, default=20)
    a = ap.parse_args()

    entry = json.loads(Path(a.manifest).read_text())
    entry = entry[0] if isinstance(entry, list) else entry
    seg = entry["segments"][0]
    offset = float(seg["sourceStartSec"])
    dur = float(seg["sourceEndSec"]) - offset
    words = [w for w in entry["words"] if not w.get("removed")]
    if not words:
        log("no words in manifest"); sys.exit(2)

    font_path = a.font if Path(a.font).exists() else None
    if not font_path:
        for cand in [Path.home() / "Library/Fonts/Inter-Bold.otf", Path(__file__).resolve().parents[2] / "public/fonts/Satoshi-Bold.otf"]:
            if cand.exists():
                font_path = str(cand); break
    if not font_path:
        log("no font found"); sys.exit(2)
    font = ImageFont.truetype(font_path, a.size)
    log(f"font {font_path} size {a.size}")

    tmp = Path(tempfile.mkdtemp(prefix="caps-"))
    states: list[tuple[float, float, Path]] = []
    hold = 0.12
    for pi, ph in enumerate(phrases(words)):
        for wi, w in enumerate(ph):
            start = float(w["start"])
            end = float(ph[wi + 1]["start"]) if wi + 1 < len(ph) else float(w["end"]) + hold
            if end <= start:
                end = start + 0.08
            img = render_state(font, ph, wi, a.active, int(H * a.y), stroke=max(4, a.size // 12))
            p = tmp / f"s{pi:03d}_{wi:02d}.png"
            img.save(p, optimize=True)
            states.append((start, end, p))
    log(f"{len(states)} caption states")

    # ONE caption track instead of one overlay per state. The first version fed every state as its
    # own `-loop 1` input and ffmpeg decoded all 135 PNGs for every one of 1,560 frames: it never
    # finished. The concat demuxer reads each PNG once and holds it for its duration, transparent
    # frames fill the gaps, and a single overlay does the rest.
    blank = tmp / "blank.png"
    Image.new("RGBA", (W, H), (0, 0, 0, 0)).save(blank)
    lines = ["ffconcat version 1.0"]
    t = 0.0
    for s, e, p in states:
        if s > t + 0.001:
            lines.append(f"file '{blank}'"); lines.append(f"duration {s - t:.3f}")
        lines.append(f"file '{p}'"); lines.append(f"duration {max(0.04, e - s):.3f}")
        t = e
    if dur > t:
        lines.append(f"file '{blank}'"); lines.append(f"duration {dur - t + 0.5:.3f}")
    # the concat demuxer needs the last file repeated so the final duration is honoured
    lines.append(f"file '{blank}'")
    lst = tmp / "captions.ffconcat"
    lst.write_text("\n".join(lines) + "\n")

    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
           "-ss", f"{offset:.3f}", "-t", f"{dur:.3f}", "-i", a.source,
           "-f", "concat", "-safe", "0", "-i", str(lst)]
    chain = ("[0:v]crop=ih*9/16:ih,scale=1080:1920:flags=lanczos,setsar=1,fps=30[v0];"
             "[1:v]format=rgba,fps=30[c];"
             "[v0][c]overlay=0:0:eof_action=pass:format=auto[v]")
    cmd += ["-filter_complex", chain, "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", str(a.crf), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-t", f"{dur:.3f}", "-movflags", "+faststart", a.out]
    log("ffmpeg …")
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        log(r.stderr[-1500:]); sys.exit(1)
    for _, _, p in states:
        try: p.unlink()
        except OSError: pass
    try: blank.unlink(); lst.unlink()
    except OSError: pass
    log(f"wrote {a.out}")


if __name__ == "__main__":
    main()
