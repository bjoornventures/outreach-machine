"""gen4.py <spec.json>: the carousel gift (look locked by Adam 27 Nov 2026, Arvid Nash "M"). Was gen2: the outlier carousel in THEIR brand. Every slide a full photo of them, text on a shade in their dark colour,
their fonts from their website, their accent from their logo / site / feed. Spec = gen.py spec + "brand" block:
  brand: {head, headW, upper, track, body, serif (optional italic accent font), accent, dark, light}
"""
import json, sys, os, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from facepos import pos as _fpos
d = json.load(open(sys.argv[1])); base = os.path.dirname(os.path.abspath(sys.argv[1]))
b = d["brand"]
A, D, L = b["accent"], b["dark"], b.get("light", "#ffffff")
H, HW, BODY, SERIF = b["head"], b.get("headW", 800), b.get("body", "Inter"), b.get("serif")
UP = "uppercase" if b.get("upper", True) else "none"
TR = b.get("track", "0")
def rgb(h): h = h.lstrip("#"); return ",".join(str(int(h[i:i+2], 16)) for i in (0, 2, 4))
DR = rgb(D)
N = 2 + len(d["steps"])

fams = [f"family={urllib.parse.quote_plus(H)}:wght@{HW}", f"family={urllib.parse.quote_plus(BODY)}:wght@400;600;700"]
if SERIF: fams.append(f"family={urllib.parse.quote_plus(SERIF)}:ital,wght@1,500;1,600")
fonts = "https://fonts.googleapis.com/css2?" + "&".join(fams) + "&display=block"

css = f'''*{{box-sizing:border-box;margin:0;padding:0}}
html,body{{width:1080px;height:1350px;overflow:hidden;background:{D}}}
body{{font-family:"{BODY}",Inter,Arial,sans-serif;color:#fff;-webkit-font-smoothing:antialiased}}
.slide{{display:none;width:1080px;height:1350px;position:relative;overflow:hidden;background:{D}}}
.slide.on{{display:block}}
.bg{{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}}
.sh{{position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.45) 0%,rgba(0,0,0,0) 17%,rgba({DR},0) 40%,rgba({DR},.95) 63%,rgb({DR}) 78%,rgb({DR}) 100%)}}
.top{{position:absolute;left:64px;right:64px;top:52px;display:flex;align-items:center;justify-content:space-between}}
.who{{display:flex;align-items:center;gap:16px;font-weight:700;font-size:28px;letter-spacing:.02em}}
.who img{{width:64px;height:64px;border-radius:50%;object-fit:cover;border:3px solid rgba(255,255,255,.9)}}
.who small{{display:block;font-weight:400;font-size:22px;opacity:.8;letter-spacing:0}}
.cnt{{font-weight:600;font-size:24px;letter-spacing:.12em;opacity:.9}}
.bar{{position:absolute;left:64px;right:64px;top:30px;display:flex;gap:8px}}
.bar i{{flex:1;height:5px;border-radius:3px;background:rgba(255,255,255,.28)}}
.bar i.f{{background:{A}}}
.bot{{position:absolute;left:64px;right:64px;bottom:60px}}
.num{{font-family:"{H}";font-weight:{HW};font-size:150px;line-height:.8;color:{A};letter-spacing:-.02em}}
.rule{{width:90px;height:6px;background:{A};margin:26px 0 24px;border-radius:3px}}
.h{{font-family:"{H}";font-weight:{HW};text-transform:{UP};letter-spacing:{TR};font-size:84px;line-height:1.0;color:#fff}}
.h em{{display:block;font-style:normal;color:{A}}}
.h em.serif{{font-family:"{SERIF}",serif;font-style:italic;font-weight:600;text-transform:none;letter-spacing:0;font-size:1.0em}}
.p{{font-size:33px;line-height:1.42;margin-top:24px;color:rgba(255,255,255,.88);max-width:900px}}
.p b{{color:#fff}}
.ft{{display:flex;justify-content:space-between;align-items:center;margin-top:34px;padding-top:24px;border-top:1px solid rgba(255,255,255,.22);font-weight:600;font-size:23px;letter-spacing:.14em;text-transform:uppercase;color:rgba(255,255,255,.75)}}
.ft b{{color:{A};font-weight:700}}
.flip .bot{{top:60px;bottom:auto}}
.cover .h{{font-size:112px}}
.cover .p{{font-size:36px}}
.cover .tag{{display:inline-block;background:{A};color:{L if b.get("tagDarkText") is None else D};font-weight:700;font-size:24px;letter-spacing:.14em;text-transform:uppercase;padding:10px 18px;border-radius:6px;margin-bottom:28px}}
.cta .sh{{background:linear-gradient(180deg,rgba(0,0,0,.4) 0%,rgba(0,0,0,0) 15%,rgba({DR},0) 30%,rgba({DR},.92) 50%,rgb({DR}) 62%)}}
.cta .key{{margin-top:30px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.18);border-radius:22px;padding:26px 30px}}
.cta .key .cm{{display:flex;flex-wrap:nowrap;white-space:nowrap;align-items:center;gap:22px;font-family:"{H}";font-weight:{HW};letter-spacing:{TR};font-size:84px;line-height:1;text-transform:uppercase}}
.cta .key .v{{color:#fff}}
.cta .key .w{{color:{D};background:{A};padding:8px 28px 4px;border-radius:14px;white-space:nowrap}}
.cta .key .s{{font-size:36px;line-height:1.3;color:#fff;margin-top:18px}}
.cta .card{{position:absolute;right:64px;top:150px;width:330px;height:412px;border-radius:18px;overflow:hidden;box-shadow:0 30px 60px rgba(0,0,0,.45);border:4px solid #fff;transform:rotate(3deg)}}
.cta .card img{{width:100%;height:100%;object-fit:cover}}'''

def top(i):
    return ""
    bars = "".join(f'<i class="{"f" if k < i else ""}"></i>' for k in range(N))
    handle = d.get("handle", "")
    return f'<div class="bar">{bars}</div><div class="top"><div class="who"><img src="{d["avatar"]}"><div>{d["name"]}<small>{handle}</small></div></div><div class="cnt">{i:02d} / {N:02d}</div></div>'

import re as _re
def give(g): return _re.sub(r"^(?:(?:so|and)\s+)?I(?:'ll| will)?\s+send\s+you\s+|^(?:så|och)\s+skickar\s+jag(?:\s+dig)?\s+", "", g.strip(), flags=_re.I)

def conn(t): return t.get("and") or ("and I\'ll send you" if t.get("verb", "").lower() == "comment" else "så skickar jag dig")

def em(s, serif=False): return f'<em class="serif">{s}</em>' if serif and SERIF else f"<em>{s}</em>"

def zoom(s): return f"transform:scale({s['zoom']});transform-origin:{s.get('origin','center bottom')}" if s.get("zoom") else ""

import cv2
from facepos import face as _face
def autopos(x):
    im = cv2.imread(os.path.join(base, x["img"]))
    b = None if im is None else _face(im)
    if b is None: print("CHECK PHOTO (no face):", x["img"], file=sys.stderr); x["face"] = ""
    else: x["face"] = f'data-face="{",".join(str(int(v)) for v in b)}" data-iw="{im.shape[1]}" data-ih="{im.shape[0]}"'
for x in [d["cover"], *d["steps"], d["cta"]]: autopos(x)
S = []
c = d["cover"]
fl = lambda x: " flip" if x.get("flip") else ""
S.append(f'<section class="slide cover{fl(c)}"><img class="bg" {c["face"]} src="{c["img"]}" style="object-position:{c.get("pos","center")}"><div class="sh"></div>{top(1)}<div class="bot">{f"""<div class="tag">{c["tag"]}</div>""" if c.get("tag") else ""}<div class="h">{c["h1"]}{em(c["h2"], True)}</div><div class="p">{c["sub"]}</div><div class="ft"><span>{c["foot"]}</span><b>Swipe →</b></div></div></section>')
for k, s in enumerate(d["steps"], 1):
    S.append(f'<section class="slide{fl(s)}"><img class="bg" {s["face"]} src="{s["img"]}" style="object-position:{s.get("pos","center 25%")};{zoom(s)}"><div class="sh"></div>{top(k+1)}<div class="bot"><div class="rule"></div><div class="h">{s["h1"]}{em(s["h2"])}</div><div class="p">{s["p"]}</div></div></section>')
t = d["cta"]
card = f'<div class="card"><img src="{t["card"]}" style="object-position:{t.get("cardPos","center")}"></div>' if t.get("card") else ""
S.append(f'<section class="slide cta"><img class="bg" {t["face"]} src="{t["img"]}" style="object-position:{t.get("pos","center 20%")}"><div class="sh"></div>{card}{top(N)}<div class="bot"><div class="h">{t["h1"]}{em(t["h2"], True)}</div><div class="p">{t["p"]}</div><div class="key"><div class="cm"><span class="v">{t.get("verb","Kommentera")}</span><span class="w">{t["word"]}</span></div><div class="s">{conn(t)} {give(t["give"])}</div></div></div></section>')

html = f'<!doctype html><html><head><meta charset="utf-8"><link href="{fonts}" rel="stylesheet"><style>{css}</style></head><body>\n' + "\n".join(S) + "\n<script>const DR='"+DR+"';"+open(os.path.join(os.path.dirname(os.path.abspath(__file__)),"fit.js")).read()+"const n=+(location.hash.slice(1)||1);[...document.querySelectorAll('.slide')][n-1].classList.add('on');</script>\n</body></html>"
open(os.path.join(base, d["out"]), "w").write(html)
print("wrote", d["out"], N, "slides")
