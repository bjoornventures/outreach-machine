"""photos.py <ref.jpg|-> <photo> [<photo> ...] -> JSON lines, one per photo: is it him, alone enough, clean enough to carry text?
The carousel gift (27 Nov 2026): every slide is a real photo of HIM, his whole head clear of the text (fit.js), no text burned into the photo.
ref = his profile picture. Without one, the face seen in most photos is taken as his.
Models (OpenCV zoo, free): ~/Library/Application Support/outreach/carousel/models/{yunet,sface}.onnx"""
import cv2, json, os, subprocess, sys
import numpy as np
M = os.path.expanduser("~/Library/Application Support/outreach/carousel/models")
TEXTDETECT = os.path.expanduser("~/Documents/Claude/scripts/resolve/retention/bin/textread")   # accurate: the fast reader missed big title text on reel covers (Rhys Tully "GNYDM 2026", 30 Nov 2026)
rec = cv2.FaceRecognizerSF.create(os.path.join(M, "sface.onnx"), "")
def faces(img):
    h, w = img.shape[:2]
    d = cv2.FaceDetectorYN.create(os.path.join(M, "yunet.onnx"), "", (w, h), 0.75, 0.3, 50)
    _, r = d.detect(img)
    return [] if r is None else list(r)
def feat(img, f): return rec.feature(rec.alignCrop(img, f))
def match(a, b): return float(rec.match(a, b, cv2.FaceRecognizerSF_FR_COSINE))
ref_path, files = sys.argv[1], sys.argv[2:]
ref = None
if ref_path != "-":
    im = cv2.imread(ref_path)
    fs = faces(im) if im is not None else []
    if fs: ref = feat(im, max(fs, key=lambda b: b[2] * b[3]))
rows = []
for f in files:
    im = cv2.imread(f)
    if im is None: continue
    h, w = im.shape[:2]
    fs = faces(im)
    rows.append({"file": f, "w": w, "h": h, "img": im, "faces": fs, "feats": [feat(im, b) for b in fs]})
if ref is None:   # no profile picture: the face that turns up in most photos
    best, best_n = None, 0
    for r in rows:
        for a in r["feats"]:
            n = sum(any(match(a, b) >= 0.363 for b in o["feats"]) for o in rows)
            if n > best_n: best, best_n = a, n
    ref = best
text, boxes = {}, {}
# 29 Nov 2026: the reader missed a big reel caption ("We're In Deep SH-T", Grant Hedlund) at the photo's own size and caught half of it at 2x.
# So every photo is read twice (as is, and enlarged 2x, under 1600 px), and a caption line found counts the lines next to it too:
# captions come in stacks, and the styled word in them (bold, coloured, a dash) is the one the reader drops.
import tempfile
tmp = tempfile.mkdtemp(prefix="photos-2x-")
big = {}
for k, r in enumerate(rows):
    if max(r["w"], r["h"]) * 2 <= 3200:
        b = os.path.join(tmp, f"{k}.png"); cv2.imwrite(b, cv2.resize(r["img"], None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)); big[b] = r["file"]
try:
    out = subprocess.run([TEXTDETECT, *[r["file"] for r in rows], *big.keys()], capture_output=True, text=True, timeout=300).stdout
    for line in out.splitlines():
        try:
            d = json.loads(line)
            f = big.get(d["file"], d["file"])
            real = [t for t in d.get("text", []) if 0.012 <= t["h"] <= 0.5 and len(t.get("s", "").strip()) >= 3]
            # text high in the photo is never covered; lower down it may sit under the shade, which carousel-jobs.ts checks per slide from the boxes
            text[f] = max(text.get(f, 0), sum(t["w"] * t["h"] for t in real if t["y"] < 0.4))
            boxes.setdefault(f, []).extend([round(max(0, t["y"] - 2 * t["h"]), 4), round(min(1, t["y"] + 3 * t["h"]) - max(0, t["y"] - 2 * t["h"]), 4)] for t in real)
        except Exception: pass
except Exception: pass
for r in rows:
    out = {"file": r["file"], "w": r["w"], "h": r["h"], "ok": False}
    if ref is None or not r["faces"]: out["why"] = "no face"; print(json.dumps(out)); continue
    sims = [match(ref, x) for x in r["feats"]]
    i = int(np.argmax(sims)); b = r["faces"][i]
    big = max(x[2] * x[3] for x in r["faces"])
    out.update(face=[int(v) for v in b[:4]], sim=round(float(sims[i]), 3), others=len(r["faces"]) - 1, text=round(float(text.get(r["file"], 0)), 4), boxes=boxes.get(r["file"], []))
    fh = b[3] / r["h"]
    if sims[i] < 0.363: out["why"] = "not him"
    elif b[2] * b[3] < 0.5 * big: out["why"] = "someone else is the main face"
    # a podcast split screen, an interview, a group: every slide is HIM, so nobody else may be near his size
    elif any(x[2] * x[3] >= 0.3 * b[2] * b[3] for k, x in enumerate(r["faces"]) if k != i): out["why"] = "someone else in the photo"
    elif min(r["w"], r["h"]) < 560: out["why"] = "too small"
    elif fh < 0.06: out["why"] = "face too small"
    elif out["text"] > 0.015: out["why"] = "text in the photo"
    else:
        out["ok"] = True
        # solo, sharp, a face that is a portrait but not a crop of the nose
        sharp = cv2.Laplacian(cv2.cvtColor(r["img"], cv2.COLOR_BGR2GRAY), cv2.CV_64F).var()
        out["score"] = round(float((1.0 if out["others"] == 0 else 0.6) * min(1, min(r["w"], r["h"]) / 1080) * (1 - abs(fh - 0.2)) * min(1.2, 0.6 + sharp / 400)), 3)
    print(json.dumps(out), flush=True)
