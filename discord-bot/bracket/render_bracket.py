"""Rend un bracket single elimination 16 équipes + petite finale avec Pillow."""
import sys, json
from PIL import Image, ImageDraw, ImageFont

import os
FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "fonts")
FONT_CANDIDATES = [
    os.path.join(FONT_DIR, "Sekuya.ttf"),
    os.path.join(FONT_DIR, "Sekuya.otf"),
    os.path.join(FONT_DIR, "OpenSans.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]
W, H = 1600, 1120
BOX_W, ROW_H = 300, 38
BOX_H = ROW_H * 2
GAP = 26
COL_X = [40, 420, 800, 1180]
TOP = 200
BG = (8, 16, 40)
PANEL = (18, 34, 78)
LINE = (95, 135, 210)
TEXT = (238, 244, 255)
DIM = (125, 150, 200)
ACCENT = (120, 190, 255)

def font(size):
    for path in FONT_CANDIDATES:
        if not os.path.isfile(path):
            continue
        try:
            f = ImageFont.truetype(path, size)
        except OSError:
            continue
        try:
            axes = f.get_variation_axes()
        except OSError:
            axes = []  # police statique (ex. Sekuya) : pas d'axes à régler
        if axes:
            values = []
            for axis in axes:
                name = axis.get("name", b"")
                name = name.decode() if isinstance(name, bytes) else str(name)
                values.append(700 if "eight" in name else axis["default"])
            f.set_variation_by_axes(values)
        return f
    # Dernier recours : police par défaut de Pillow (intégrée, Pillow >= 10.1)
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()

def fit(draw, text, f, max_w):
    if draw.textlength(text, font=f) <= max_w:
        return text
    while text and draw.textlength(text + "…", font=f) > max_w:
        text = text[:-1]
    return text + "…"

def render(teams, title, out_path):
    assert len(teams) == 16
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    f_title = font(54)
    f_sub = font(26)
    f_head = font(20)
    f_team = font(24)

    d.text((40, 38), title, font=f_title, fill=TEXT)
    d.text((40, 100), "Random draw · Single elimination · Third place game", font=f_sub, fill=DIM)

    heads = ["ROUND 1", "QUARTER-FINALS", "SEMI-FINALS", "FINAL"]
    for x, h in zip(COL_X, heads):
        d.text((x, TOP - 46), h, font=f_head, fill=ACCENT)

    def box(x, y, a, b, winner=None):
        d.rounded_rectangle([x, y, x + BOX_W, y + BOX_H], radius=6, fill=PANEL, outline=(60, 66, 88), width=2)
        d.line([x, y + ROW_H, x + BOX_W, y + ROW_H], fill=(48, 78, 150), width=2)
        for i, name in enumerate([a, b]):
            ty = y + i * ROW_H
            label = name if name else "TBD"
            color = TEXT if name else DIM
            d.text((x + 14, ty + ROW_H / 2), fit(d, label, f_team, BOX_W - 28), font=f_team, fill=color, anchor="lm")

    def connect(xr, ya, yb, xnext, ynext, xmid):
        d.line([xr, ya, xmid, ya], fill=LINE, width=2)
        d.line([xr, yb, xmid, yb], fill=LINE, width=2)
        d.line([xmid, ya, xmid, yb], fill=LINE, width=2)
        d.line([xmid, ynext, xnext, ynext], fill=LINE, width=2)

    # Round 1
    r1_centers = []
    for i in range(8):
        y = TOP + i * (BOX_H + GAP)
        box(COL_X[0], y, teams[2 * i], teams[2 * i + 1])
        r1_centers.append(y + BOX_H / 2)

    prev = r1_centers
    for col in range(1, 4):
        centers = []
        count = len(prev) // 2
        for j in range(count):
            c1, c2 = prev[2 * j], prev[2 * j + 1]
            cm = (c1 + c2) / 2
            centers.append(cm)
            y = cm - BOX_H / 2
            box(COL_X[col], y, None, None)
            xr = COL_X[col - 1] + BOX_W
            connect(xr, c1, c2, COL_X[col], cm, xr + 40)
        prev = centers

    # Petite finale sous la finale
    final_y = prev[0] - BOX_H / 2
    third_y = final_y + BOX_H + 120
    d.text((COL_X[3], third_y - 34), "THIRD PLACE GAME", font=f_head, fill=ACCENT)
    box(COL_X[3], third_y, None, None)

    img.save(out_path)
    return out_path

if __name__ == "__main__":
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    render(data["teams"], data.get("title", "PRISSCUP"), sys.argv[2])
    print("ok", sys.argv[2])
