"""Rendu du bracket (Pillow). Entrée JSON :
  {"title": "...", "matches": [{"round": 1, "idx": 0, "a": "Équipe", "b": "Équipe", "winner": "a"|"b"|null}, ...]}
ou (tirage initial) {"title": "...", "teams": [16 noms]}.
Rounds : 1 (8 matchs), 2 (4), 3 (2), 4 (finale), 5 (petite finale).
"""
import json
import os
import sys
from PIL import Image, ImageDraw, ImageFont

FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "fonts")
NAME_FONT_CANDIDATES = [
    os.path.join(FONT_DIR, "Sekuya.ttf"),
    os.path.join(FONT_DIR, "OpenSans.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
]
THIN_FONT_CANDIDATES = [
    os.path.join(FONT_DIR, "OpenSans.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

W, H = 1600, 1120
BOX_W, ROW_H = 300, 38
BOX_H = ROW_H * 2
GAP = 26
COL_X = [40, 420, 800, 1180]
TOP = 200
ROUND_SIZES = {1: 8, 2: 4, 3: 2, 4: 1, 5: 1}
HEADS = ["ROUND 1", "QUARTER-FINALS", "SEMI-FINALS", "FINAL"]

BG = (8, 16, 40)
PANEL = (18, 34, 78)
OUTLINE = (48, 78, 150)
LINE = (95, 135, 210)
TEXT = (238, 244, 255)
WINNER = (150, 220, 255)
LOSER = (110, 130, 170)
ACCENT = (120, 190, 255)
DIM = (125, 150, 200)
TBD = (70, 96, 150)  # TBD : plus discret


def load_font(candidates, size, weight=None):
    for path in candidates:
        if not os.path.isfile(path):
            continue
        try:
            f = ImageFont.truetype(path, size)
        except OSError:
            continue
        if weight is not None:
            try:
                values = []
                for axis in f.get_variation_axes():
                    name = axis.get("name", b"")
                    name = name.decode() if isinstance(name, bytes) else str(name)
                    values.append(weight if "eight" in name else axis["default"])
                f.set_variation_by_axes(values)
            except OSError:
                pass  # police statique : pas d'axe à régler
        return f
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def fit(draw, text, font, max_w):
    if draw.textlength(text, font=font) <= max_w:
        return text
    while text and draw.textlength(text + "…", font=font) > max_w:
        text = text[:-1]
    return text + "…"


def render(matches, title, out_path):
    index = {(m["round"], m["idx"]): m for m in matches}
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    f_title = load_font(NAME_FONT_CANDIDATES, 54)
    f_sub = load_font(NAME_FONT_CANDIDATES, 24)
    f_head = load_font(NAME_FONT_CANDIDATES, 20)
    f_team = load_font(NAME_FONT_CANDIDATES, 24)
    f_tbd = load_font(THIN_FONT_CANDIDATES, 22, weight=300)

    d.text((40, 38), title, font=f_title, fill=TEXT)
    d.text((40, 100), "Random draw · Single elimination · Third place game", font=f_sub, fill=DIM)
    for x, h in zip(COL_X, HEADS):
        d.text((x, TOP - 46), h, font=f_head, fill=ACCENT)

    def box(x, y, match):
        d.rounded_rectangle([x, y, x + BOX_W, y + BOX_H], radius=6, fill=PANEL, outline=OUTLINE, width=2)
        d.line([x, y + ROW_H, x + BOX_W, y + ROW_H], fill=OUTLINE, width=2)
        winner = match.get("winner") if match else None
        for i, side in enumerate(["a", "b"]):
            ty = y + i * ROW_H
            name = match.get(side) if match else None
            cy = ty + ROW_H / 2
            if name:
                color = WINNER if winner == side else (LOSER if winner in ("a", "b") else TEXT)
                d.text((x + 14, cy), fit(d, name, f_team, BOX_W - 28), font=f_team, fill=color, anchor="lm")
                if winner == side:
                    d.rectangle([x, ty + 4, x + 4, ty + ROW_H - 4], fill=ACCENT)
            else:
                d.text((x + 14, cy), "TBD", font=f_tbd, fill=TBD, anchor="lm")

    def connect(xr, ya, yb, xnext, ynext, xmid):
        d.line([xr, ya, xmid, ya], fill=LINE, width=2)
        d.line([xr, yb, xmid, yb], fill=LINE, width=2)
        d.line([xmid, ya, xmid, yb], fill=LINE, width=2)
        d.line([xmid, ynext, xnext, ynext], fill=LINE, width=2)

    # Round 1
    centers = []
    for i in range(ROUND_SIZES[1]):
        y = TOP + i * (BOX_H + GAP)
        box(COL_X[0], y, index.get((1, i)))
        centers.append(y + BOX_H / 2)

    prev = centers
    for col in range(1, 4):
        nxt = []
        for j in range(len(prev) // 2):
            c1, c2 = prev[2 * j], prev[2 * j + 1]
            cm = (c1 + c2) / 2
            nxt.append(cm)
            box(COL_X[col], cm - BOX_H / 2, index.get((col + 1, j)))
            xr = COL_X[col - 1] + BOX_W
            connect(xr, c1, c2, COL_X[col], cm, xr + 40)
        prev = nxt

    final_y = prev[0] - BOX_H / 2
    third_y = final_y + BOX_H + 120
    d.text((COL_X[3], third_y - 34), "THIRD PLACE GAME", font=f_head, fill=ACCENT)
    box(COL_X[3], third_y, index.get((5, 0)))

    img.save(out_path)
    return out_path


def matches_from_teams(teams):
    out = []
    for i in range(8):
        out.append({"round": 1, "idx": i, "a": teams[2 * i], "b": teams[2 * i + 1], "winner": None})
    return out


if __name__ == "__main__":
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    matches = data.get("matches") or matches_from_teams(data["teams"])
    render(matches, data.get("title", "PRISSCUP"), sys.argv[2])
    print("ok", sys.argv[2])
