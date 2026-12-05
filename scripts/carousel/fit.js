// Places each photo so his whole head sits in the clear part above the text; the shade starts just above the text.
// place() is copied in lib/worker/carousel-jobs.ts (fits), which picks the photos: change both together.
// 1. whole head clear (hair to chin above the shade), zooming in no further than 2x the photo's own pixels
// 2. the same, the chin allowed into the start of the fade
// 3. a close-up (a face over 430 px tall): hair at the top (the top of the hair may be cut, 29 Nov), eyes and mouth above the fade (Arvid's phone photo, approved 27 Nov)
// 28 Nov 2026: the photo only has to reach the SOLID part of the shade (solid), not the slide's bottom edge: below it nothing of the photo shows,
// and demanding the full 1350 px kept portrait photos too low (7 of 12 carousels held for "no photo keeps his head clear of the text").
function place(face, iw, ih, clear, solid = 1350) {
  const [fx, fy, fw, fh] = face, W = 1080, H = Math.min(1350, solid), s0 = Math.max(W / iw, H / ih);
  let first = null;
  for (const tier of [1, 2, 3]) {
    for (let z = 1; z <= 2.0001 && (z === 1 || s0 * z <= 2); z += 0.05) {
      const s = s0 * z, sw = iw * s, sh2 = ih * s, cx = (fx + fw / 2) * s, cy = (fy + fh / 2) * s, top0 = fy * s - fh * s * 0.35;
      // tier 3: hair at the top, or (29 Nov) moved up until his mouth clears the text when the face is too big for that
      const want = tier === 3 ? Math.min(20 - top0, clear - (fy + fh * 0.8) * s) : clear * 0.5 - cy;
      const oy = Math.min(0, Math.max(H - sh2, want)), ox = Math.min(0, Math.max(W - sw, W / 2 - cx));
      const t = top0 + oy, c = (fy + fh) * s + fh * s * 0.1 + oy, mouth = (fy + fh * 0.8) * s + oy;
      const r = { sw, sh2, ox, oy, t, c, ok: false };
      if (!first) first = r;
      if (tier === 1 && t >= 15 && c <= clear - 10) return { ...r, ok: true };
      if (tier === 2 && t >= 0 && c <= clear + 60) return { ...r, ok: true };
      // 29 Nov 2026: a close-up may lose the top of his hair at the slide's edge (a normal portrait crop); the face box itself stays whole
      // 4 Dec 2026 (T55): a medium face (250 px+) at the photo's top edge may lose a little of its hair too (at most a fifth of the face's
      // height above the edge); Daniel Holmgren and Axel Bergman were held on the last slide with their hair 1-46 px past the slide's top
      if (tier === 3 && (fh * s >= 430 || (fh * s >= 250 && t >= -0.2 * fh * s)) && fy * s + oy >= 0 && mouth <= clear + 30) return { ...r, ok: true };
      if (tier === 3) break;   // a close-up is never zoomed further
    }
  }
  return first;
}
// 29 Nov 2026: a slide with class "flip" has its text at the TOP and the photo at the bottom, for portraits with his head low in the frame
// (5 English carousels held 28 Nov because no photo kept a low head clear of a bottom text block). The same sums mirrored: the clear part is
// the bottom "clear" px, the photo only has to reach up to where the shade turns solid. placeLow() is copied in carousel-jobs.ts (fitsLow).
function placeLow(face, iw, ih, clear, solid = 1350) {
  const [fx, fy, fw, fh] = face, W = 1080, R = Math.min(1350, solid), s0 = Math.max(W / iw, R / ih), lo = R - clear;
  let first = null;
  for (const tier of [1, 2]) {
    for (let z = 1; z <= 2.0001 && (z === 1 || s0 * z <= 2); z += 0.05) {
      const s = s0 * z, sw = iw * s, sh2 = ih * s, cx = (fx + fw / 2) * s, cy = (fy + fh / 2) * s, top0 = fy * s - fh * s * 0.35;
      const oy = Math.min(0, Math.max(R - sh2, (lo + R) / 2 - cy)), ox = Math.min(0, Math.max(W - sw, W / 2 - cx));
      const t = top0 + oy, c = (fy + fh) * s + fh * s * 0.1 + oy;
      const r = { sw, sh2, ox, oy: oy + 1350 - R, t, c, ok: false };
      if (!first) first = r;
      if (tier === 1 && t >= lo + 10 && c <= R - 15) return { ...r, ok: true };
      if (tier === 2 && t >= lo - 60 && c <= R) return { ...r, ok: true };
    }
  }
  return first;
}
function fit(sl) {
  if (sl.classList.contains("flip")) return fitLow(sl);
  const im = sl.querySelector("img.bg"), bot = sl.querySelector(".bot"), sh = sl.querySelector(".sh");
  const W = 1080, H = 1350;
  const tt = bot.getBoundingClientRect().top - sl.getBoundingClientRect().top;
  const clear = Math.max(300, tt - 170);
  sl.dataset.clear = String(Math.round(clear));
  sh.style.background = `linear-gradient(180deg,rgba(${DR},0) 0px,rgba(${DR},0) ${clear}px,rgba(${DR},.92) ${tt - 30}px,rgb(${DR}) ${tt + 40}px,rgb(${DR}) 100%)`;
  if (!im.dataset.face) { sl.dataset.bad = "noface"; return; }
  const [fx, fy, fw, fh] = im.dataset.face.split(",").map(Number), iw = +im.dataset.iw, ih = +im.dataset.ih;
  const best = place([fx, fy, fw, fh], iw, ih, clear, tt + 40);
  Object.assign(im.style, { objectFit: "fill", inset: "auto", width: best.sw + "px", height: best.sh2 + "px", left: best.ox + "px", top: best.oy + "px" });
  if (!best.ok) sl.dataset.bad = `head ${Math.round(best.t)}..${Math.round(best.c)} clear ${clear}`;
}
function fitLow(sl) {
  const im = sl.querySelector("img.bg"), bot = sl.querySelector(".bot"), sh = sl.querySelector(".sh");
  const tt = 1350 - (bot.getBoundingClientRect().bottom - sl.getBoundingClientRect().top);   // text bottom, measured from the slide's bottom edge
  const clear = Math.max(300, tt - 170);
  sl.dataset.clear = String(Math.round(clear));
  sh.style.background = `linear-gradient(0deg,rgba(${DR},0) 0px,rgba(${DR},0) ${clear}px,rgba(${DR},.92) ${tt - 30}px,rgb(${DR}) ${tt + 40}px,rgb(${DR}) 100%)`;
  if (!im.dataset.face) { sl.dataset.bad = "noface"; return; }
  const [fx, fy, fw, fh] = im.dataset.face.split(",").map(Number), iw = +im.dataset.iw, ih = +im.dataset.ih;
  const best = placeLow([fx, fy, fw, fh], iw, ih, clear, tt + 40);
  Object.assign(im.style, { objectFit: "fill", inset: "auto", width: best.sw + "px", height: best.sh2 + "px", left: best.ox + "px", top: best.oy + "px" });
  if (!best.ok) sl.dataset.bad = `low head ${Math.round(best.t)}..${Math.round(best.c)} clear ${clear}`;
}
// "Comment WORD" on one line, as big as fits (Adam, 30 Nov 2026: the comment ask has to be big enough that people see it)
function oneLine(sl) {
  const cm = sl.querySelector(".cm");
  if (!cm) return;
  for (let fs = 84; fs >= 44; fs -= 2) { cm.style.fontSize = fs + "px"; if (cm.scrollWidth <= cm.clientWidth + 1) break; }
}
const all = () => document.querySelectorAll(".slide").forEach((sl) => { sl.style.display = "block"; oneLine(sl); fit(sl); sl.style.display = ""; });
all();
document.fonts.ready.then(() => { all(); document.body.dataset.ready = 1; });
