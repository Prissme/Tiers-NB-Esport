"""Rendu du bracket (Pillow).
Entrée JSON : {"title": "...", "matches": [{"round", "idx", "a", "b", "winner": "a"|"b"|null, "sa", "sb"}]}
ou {"title": "...", "teams": [16 noms]} pour le tirage initial.
"""
import json
import os
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "fonts")
NAME_FONT_CANDIDATES = [
    os.path.join(FONT_DIR, "Sekuya.ttf"),
    os.path.join(FONT_DIR, "OpenSans.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]
THIN_FONT_CANDIDATES = [
    os.path.join(FONT_DIR, "OpenSans.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

W, H = 1520, 960
BOX_W, ROW_H = 330, 38
BOX_H = ROW_H * 2
GAP = 26
COL_X = [40, 420, 800, 1180]
TOP = 130
ROUND_SIZES = {1: 8, 2: 4, 3: 2, 4: 1, 5: 1}
HEADS = ["ROUND 1", "QUARTER-FINALS", "SEMI-FINALS", "FINAL"]

BG = (8, 16, 40)
PANEL = (18, 34, 78)
OUTLINE = (48, 78, 150)
LINE = (95, 135, 210)
ACCENT = (120, 190, 255)
GLOW = (120, 190, 255)
WIN = (110, 230, 160)
LOSE = (240, 100, 100)
TEXT = (238, 244, 255)
TBD = (70, 96, 150)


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
                pass
        return f
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


SCORE_W = 46    # largeur de la case du score
NAME_MAX = 19   # taille de police normale d'un nom
NAME_MIN = 6    # en dessous, illisible : on coupe avec « … »


def fit(draw, text, max_w):
    """Plus grande police (et texte) qui tient dans max_w."""
    for size in range(NAME_MAX, NAME_MIN - 1, -1):
        font = load_font(NAME_FONT_CANDIDATES, size)
        if draw.textlength(text, font=font) <= max_w:
            return text, font
    while text and draw.textlength(text + "…", font=font) > max_w:
        text = text[:-1]
    return text + "…", font


def draw_box(d, x, y, match, f_score, f_tbd):
    d.rounded_rectangle([x, y, x + BOX_W, y + BOX_H], radius=6, fill=PANEL, outline=OUTLINE, width=2)
    d.line([x, y + ROW_H, x + BOX_W, y + ROW_H], fill=OUTLINE, width=2)
    d.line([x + BOX_W - SCORE_W, y, x + BOX_W - SCORE_W, y + BOX_H], fill=OUTLINE, width=2)
    winner = match.get("winner") if match else None
    for i, side in enumerate(["a", "b"]):
        ty = y + i * ROW_H
        cy = ty + ROW_H / 2
        name = match.get(side) if match else None
        score = match.get("s" + side) if match else None
        if not name:
            d.text((x + 14, cy), "TBD", font=f_tbd, fill=TBD, anchor="lm")
            continue
        if winner == side:
            color = WIN
        elif winner in ("a", "b"):
            color = LOSE
        else:
            color = TEXT
        label, font = fit(d, name, BOX_W - SCORE_W - 24)
        d.text((x + 14, cy), label, font=font, fill=color, anchor="lm")
        if score is not None:
            d.text((x + BOX_W - SCORE_W / 2, cy), str(score), font=f_score, fill=color, anchor="mm")
        if winner == side:
            d.rectangle([x, ty + 4, x + 4, ty + ROW_H - 4], fill=WIN)


def render(matches, out_path):
    index = {(m["round"], m["idx"]): m for m in matches}
    f_score = load_font(NAME_FONT_CANDIDATES, 20)
    f_head = load_font(NAME_FONT_CANDIDATES, 15)
    f_tbd = load_font(THIN_FONT_CANDIDATES, 20, weight=300)

    # Positions de tous les matchs et connecteurs
    boxes, connectors, headers = [], [], []
    centers = []
    for i in range(ROUND_SIZES[1]):
        y = TOP + i * (BOX_H + GAP)
        boxes.append((COL_X[0], y, index.get((1, i))))
        centers.append(y + BOX_H / 2)
    prev = centers
    for col in range(1, 4):
        nxt = []
        for j in range(len(prev) // 2):
            c1, c2 = prev[2 * j], prev[2 * j + 1]
            cm = (c1 + c2) / 2
            nxt.append(cm)
            boxes.append((COL_X[col], cm - BOX_H / 2, index.get((col + 1, j))))
            xr = COL_X[col - 1] + BOX_W
            connectors.append((xr, c1, c2, COL_X[col], cm, xr + 25))
        prev = nxt
    final_y = prev[0] - BOX_H / 2
    third_y = final_y + BOX_H + 120
    boxes.append((COL_X[3], third_y, index.get((5, 0))))
    for col, text in enumerate(HEADS):
        headers.append((COL_X[col], TOP - 46, text))
    headers.append((COL_X[3], third_y - 34, "THIRD PLACE GAME"))

    # Halo lumineux sur les coins
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for x, y, _ in boxes:
        for cx, cy in [(x, y), (x + BOX_W, y), (x, y + BOX_H), (x + BOX_W, y + BOX_H)]:
            gd.ellipse([cx - 7, cy - 7, cx + 7, cy + 7], fill=GLOW + (230,))
    glow = glow.filter(ImageFilter.GaussianBlur(9))
    img = Image.alpha_composite(Image.new("RGBA", (W, H), BG + (255,)), glow)
    d = ImageDraw.Draw(img)

    # Noms de round soulignés
    for x, y, text in headers:
        d.text((x, y), text, font=f_head, fill=ACCENT)
        w = d.textlength(text, font=f_head)
        d.line([x, y + 24, x + w, y + 24], fill=ACCENT, width=2)

    for xr, ya, yb, xn, yn, xm in connectors:
        d.line([xr, ya, xm, ya], fill=LINE, width=2)
        d.line([xr, yb, xm, yb], fill=LINE, width=2)
        d.line([xm, ya, xm, yb], fill=LINE, width=2)
        d.line([xm, yn, xn, yn], fill=LINE, width=2)

    for x, y, m in boxes:
        draw_box(d, x, y, m, f_score, f_tbd)

    img.convert("RGB").save(out_path)
    return out_path


def matches_from_teams(teams):
    return [{"round": 1, "idx": i, "a": teams[2 * i], "b": teams[2 * i + 1], "winner": None} for i in range(8)]


if __name__ == "__main__":
    data = json.load(open(sys.argv[1], encoding="utf-8"))
    matches = data.get("matches") or matches_from_teams(data["teams"])
    render(matches, sys.argv[2])
    print("ok", sys.argv[2])
