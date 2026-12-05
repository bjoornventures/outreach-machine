"""facepos.py: where to place a photo so his head sits whole, centred, in the top part of a 1080x1350 slide.
pos(path) -> (css object-position, ok). ok=False when the photo can't show his whole head (pick another photo)."""
import cv2
W, H = 1080, 1350
import os
MODEL = os.path.expanduser("~/Library/Application Support/outreach/carousel/models/yunet.onnx")
def face(img):
    h, w = img.shape[:2]
    d = cv2.FaceDetectorYN.create(MODEL, "", (w, h), 0.7, 0.3, 50)
    _, r = d.detect(img)
    if r is None or not len(r): return None
    b = max(r, key=lambda b: b[2] * b[3])
    return b[:4]
def pos(path, target_y=0.30):
    img = cv2.imread(path)
    if img is None: return "center 25%", False
    h, w = img.shape[:2]; s = max(W / w, H / h); sw, sh = w * s, h * s
    b = face(img)
    if b is None: return "center 25%", False
    x, y, fw, fh = (v * s for v in b)
    cx, cy = x + fw / 2, y + fh / 2
    def place(cont, size, want):
        if size - cont < 1: return 50.0, 0.0
        off = min(0, max(cont - size, want))
        return off / (cont - size) * 100, off
    px, ox = place(W, sw, W / 2 - cx)
    py, oy = place(H, sh, H * target_y - cy)
    top = y + oy - fh * 0.35          # top of hair
    side = min(x + ox, W - (x + ox + fw))
    ok = top >= 0 and side >= 10 and ((y + oy + fh) < H * 0.62 or fh > H * 0.4)   # whole head, above the text
    return f"{px:.0f}% {py:.0f}%", ok
if __name__ == "__main__":
    import sys
    for p in sys.argv[1:]: print(p, *pos(p))
