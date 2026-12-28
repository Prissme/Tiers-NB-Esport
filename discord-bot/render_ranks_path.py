"""Infographie fixe « Ascension To Heaven » dans la direction artistique des overlays !queue / !profile.

Usage bot   : python3 render_ranks_path.py in.json out.png
Aperçu rapide : python3 render_ranks_path.py --ap 230 out.png

JSON : {"ranks": [{"name", "label"}] (Abyss → Heaven), "current": 0..5 | null, "ap": 230,
        "title", "subtitle", "here", "footer"}

Calques : 1) décor fixe (mis en cache)  2) chemin  3) arches et médaillons  4) textes.
"""
import json
import math
import os
import random
import sys

from PIL import Image, ImageDraw, ImageFilter

# Tout vient des overlays : même toile, mêmes couleurs, mêmes polices, mêmes formes.
from render_queue import (GOLD, H, NAVY, PALE, RANKS, W, WHITE, arch_mask, cached, cloud_sea, flourish,
                          gradient, halo_of, island, rays, serif, sky, spaced)

# ===================== CONSTANTES DE LAYOUT =====================
# Toile W×H = 1200×760 · NAVY (46,24,30) · GOLD (240,196,112) · PALE (255,242,214)
# Polices : Marcellus (serif, via serif()) · couleurs de palier : RANKS (render_queue.py)
SS = 3                                            # sur-échantillonnage (anti-aliasing)
TITLE_Y, TITLE_SIZE, SUBTITLE_Y = 90, 64, 148
CARD_W, CARD_H = 162, 148                         # arche d'un palier
CARD_X = [115, 309, 503, 697, 891, 1085]          # centre de chaque arche (1 → 6)
CARD_TOP = [430, 404, 378, 352, 326, 300]         # sommet : le chemin monte
MEDAL_R = 27
PATH_ARC = 24                                     # hauteur des courbes du chemin
SCENE_BASE = [y - 72 for y in CARD_TOP[:5]] + [CARD_TOP[5] - 112]   # sol de chaque décor
NIGHT_BOX = (500, 130, 960, 470)                  # zone éclipse / nuit
FOOTER_BOX = (230, 624, 970, 718)
BAR_BOX = (330, 679, 870, 695)
TIERS = [("Abyss", 0), ("Ruins", 100), ("Citadel", 200), ("Eclipse", 300), ("Summit", 400), ("Heaven", 500)]

STONE, STONE_SHADE = (255, 224, 172, 255), (184, 122, 92, 255)   # pierre des temples
ROCK, ROCK_LIT, ROCK_DARK = (84, 44, 44, 255), (132, 70, 52, 255), (62, 32, 40, 255)
SOIL, SAND, CYPRESS = (150, 112, 56, 255), (214, 166, 80, 255), (92, 74, 40, 255)
PANEL = (48, 22, 34, 232)
HAIR = (255, 226, 170, 90)
# ================================================================


def blank(size=(W, H)):
    return Image.new("RGBA", size, (0, 0, 0, 0))


def scaled(values):
    return [v * SS for v in values]


def smooth(img, box, paint):
    """Dessine la zone `box` en ×SS puis réduit. paint(d, P) : P convertit des points en coordonnées toile."""
    x0, y0, x1, y1 = box
    big = blank(((x1 - x0) * SS, (y1 - y0) * SS))

    def P(*points):
        return [((x - x0) * SS, (y - y0) * SS) for x, y in points]

    paint(ImageDraw.Draw(big), P)
    img.alpha_composite(big.resize((x1 - x0, y1 - y0), Image.LANCZOS), (x0, y0))


def soft_shadow(img, layer, color=(30, 10, 18), radius=12, strength=0.7, offset=(0, 6)):
    halo = halo_of(layer, color, radius, strength)
    moved = blank()
    moved.paste(halo, offset)
    img.alpha_composite(moved)
    img.alpha_composite(layer)


# ---------- Calque 1 : décor fixe ----------

def rock(d, P, cx, base, half, seed):
    """Petit socle flottant : mêmes facettes que les îles des overlays."""
    rng = random.Random(seed)
    under = [(cx - half, base)]
    for i in range(1, 9):
        t = i / 9
        depth = math.sin(math.pi * t) ** 1.3 * 38
        under.append((cx - half + 2 * half * t, base + depth * rng.uniform(0.6, 1)))
    under.append((cx + half, base))
    d.polygon(P(*under), fill=ROCK)
    for i in range(1, len(under) - 2):
        d.polygon(P((under[i][0], base + 3), under[i], (under[i][0] + half * 0.16, base + 3)),
                  fill=rng.choice((ROCK_LIT, ROCK_DARK)))
    for top, bottom, color in ((base - 8, base + 6, SOIL), (base - 8, base + 2, SAND)):
        (x0, y0), (x1, y1) = P((cx - half - 2, top), (cx + half + 2, bottom))
        d.ellipse((x0, y0, x1, y1), fill=color)


def box(P, x0, y0, x1, y1):
    (a, b), (c, e) = P((x0, y0), (x1, y1))
    return (a, b, c, e)


def scene_abyss(d, P, cx, base):
    violet = RANKS["Abyss"]
    d.polygon(P((cx - 62, base), (cx - 50, base - 46), (cx - 38, base - 34), (cx - 24, base - 62), (cx - 10, base - 4)),
              fill=ROCK_DARK)
    d.polygon(P((cx + 62, base), (cx + 52, base - 34), (cx + 36, base - 58), (cx + 26, base - 36), (cx + 10, base - 4)),
              fill=ROCK_DARK)
    d.ellipse(box(P, cx - 30, base - 12, cx + 30, base + 2), fill=(26, 10, 24, 255))
    for x, h, w in ((-12, 30, 7), (2, 44, 8), (15, 24, 6)):
        d.polygon(P((cx + x - w, base - 4), (cx + x, base - 4 - h), (cx + x + w, base - 4)), fill=violet + (255,))
        d.polygon(P((cx + x, base - 4 - h), (cx + x + w, base - 4), (cx + x, base - 4)), fill=(112, 78, 170, 255))


def scene_ruins(d, P, cx, base):
    for x, h, tilt in ((-44, 66, 6), (-18, 34, -5), (40, 54, 5)):
        d.polygon(P((cx + x - 6, base - 2), (cx + x - 6, base - h + tilt), (cx + x + 6, base - h - tilt),
                    (cx + x + 6, base - 2)), fill=STONE)
        d.rectangle(box(P, cx + x + 2, base - h + 8, cx + x + 6, base - 2), fill=STONE_SHADE)
        d.rectangle(box(P, cx + x - 9, base - 6, cx + x + 9, base), fill=STONE_SHADE)
    for x in (2, 24):
        d.rectangle(box(P, cx + x - 5, base - 62, cx + x + 5, base - 2), fill=STONE)
        d.rectangle(box(P, cx + x + 1, base - 62, cx + x + 5, base - 2), fill=STONE_SHADE)
    d.polygon(P((cx - 6, base - 70), (cx + 32, base - 70), (cx + 28, base - 62), (cx - 3, base - 62)), fill=STONE)


def scene_citadel(d, P, cx, base):
    d.rectangle(box(P, cx - 46, base - 30, cx + 46, base - 2), fill=STONE)
    for x in range(-46, 40, 13):
        d.rectangle(box(P, cx + x, base - 36, cx + x + 7, base - 29), fill=STONE)
    for x, top, w in ((-58, 46, 20), (38, 46, 20), (-30, 62, 18), (12, 62, 18), (-10, 78, 20)):
        d.rectangle(box(P, cx + x, base - top, cx + x + w, base), fill=STONE)
        d.rectangle(box(P, cx + x + w * 0.62, base - top, cx + x + w, base), fill=STONE_SHADE)
        d.polygon(P((cx + x - 3, base - top), (cx + x + w / 2, base - top - w * 1.15), (cx + x + w + 3, base - top)),
                  fill=(174, 88, 70, 255))
        d.rectangle(box(P, cx + x + w / 2 - 2, base - top + 8, cx + x + w / 2 + 2, base - top + 18), fill=(110, 58, 52, 255))
    d.ellipse(box(P, cx - 8, base - 24, cx + 8, base - 8), fill=ROCK_DARK)
    d.rectangle(box(P, cx - 8, base - 16, cx + 8, base), fill=ROCK_DARK)


def scene_eclipse(d, P, cx, base):
    cy = base - 74
    d.ellipse(box(P, cx - 37, cy - 37, cx + 37, cy + 37), fill=(255, 226, 170, 255))
    d.ellipse(box(P, cx - 34, cy - 35, cx + 34, cy + 33), fill=(30, 12, 28, 255))
    d.ellipse(box(P, cx + 21, cy - 31, cx + 29, cy - 23), fill=(255, 250, 232, 255))
    d.polygon(P((cx - 16, base - 2), (cx - 8, base - 34), (cx + 8, base - 34), (cx + 16, base - 2)), fill=ROCK_DARK)
    d.pieslice(box(P, cx - 10, base - 44, cx + 10, base - 24), 180, 360, fill=ROCK_DARK)


def scene_summit(d, P, cx, base):
    d.polygon(P((cx - 60, base), (cx - 36, base - 38), (cx - 24, base - 28), (cx + 2, base - 92), (cx + 28, base - 44),
                (cx + 38, base - 52), (cx + 60, base)), fill=(150, 92, 84, 255))
    d.polygon(P((cx + 2, base - 92), (cx + 28, base - 44), (cx + 38, base - 52), (cx + 60, base), (cx + 8, base),
                (cx + 14, base - 46)), fill=(104, 58, 66, 255))
    d.polygon(P((cx + 2, base - 92), (cx - 12, base - 58), (cx - 3, base - 64), (cx + 4, base - 54),
                (cx + 10, base - 66), (cx + 17, base - 62)), fill=(255, 240, 220, 255))
    d.line(P((cx + 2, base - 92), (cx + 2, base - 108)), fill=STONE, width=2 * SS)
    d.polygon(P((cx + 3, base - 108), (cx + 21, base - 103), (cx + 3, base - 98)), fill=GOLD + (255,))


SCENES = (scene_abyss, scene_ruins, scene_citadel, scene_eclipse, scene_summit)


def night(img):
    """Transition douce vers la nuit, en prune (palette des overlays, pas de bleu)."""
    veil = blank()
    ImageDraw.Draw(veil).ellipse(NIGHT_BOX, fill=(34, 12, 40, 225))
    img.alpha_composite(veil.filter(ImageFilter.GaussianBlur(52)))
    rng = random.Random(12)
    x0, y0, x1, y1 = NIGHT_BOX

    def paint(d, P):
        for _ in range(58):
            x = rng.gauss((x0 + x1) / 2, (x1 - x0) / 6)
            y = rng.gauss((y0 + y1) / 2 - 50, (y1 - y0) / 7)
            r = rng.choice((0.8, 1.1, 1.4, 3.5))
            color = PALE + (rng.randrange(130, 240),)
            if r > 3:  # étoile à quatre branches
                d.polygon(P((x, y - 6), (x + 1.3, y - 1.3), (x + 6, y), (x + 1.3, y + 1.3), (x, y + 6),
                            (x - 1.3, y + 1.3), (x - 6, y), (x - 1.3, y - 1.3)), fill=color)
            else:
                d.ellipse(box(P, x - r, y - r, x + r, y + r), fill=color)

    smooth(img, (0, 0, W, H), paint)


def background():
    img = sky()
    soft = rays()
    soft.putalpha(soft.getchannel("A").point(lambda a: int(a * 0.7)))
    img.alpha_composite(soft)
    night(img)
    img.alpha_composite(island(132, 8, True, 0.45), (24, 112))       # temple lointain, à gauche
    img.alpha_composite(cloud_sea(9, 690, 96, (70, 32, 44), (214, 122, 86), 7))

    for k, scene in enumerate(SCENES):
        part = blank()
        cx, base = CARD_X[k], SCENE_BASE[k]

        def paint(d, P, scene=scene, cx=cx, base=base, seed=k):
            rock(d, P, cx, base, 64, seed + 40)
            scene(d, P, cx, base)

        smooth(part, (0, 0, W, H), paint)
        soft_shadow(img, part)

    # Heaven : l'île à temple des overlays, baignée d'un halo doux
    cx, base = CARD_X[5], SCENE_BASE[5]
    glow = blank()
    ImageDraw.Draw(glow).ellipse((cx - 85, base - 95, cx + 85, base + 45), fill=(255, 232, 176, 150))
    img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(30)))
    isle = island(148, 2)
    part = blank()
    part.paste(isle, (cx - 74, base - int(int(148 * 1.2) * 0.42)))
    soft_shadow(img, part)
    smooth(img, (cx - 60, base - 80, cx + 60, base - 40), lambda d, P: d.ellipse(
        box(P, cx - 30, base - 66, cx + 30, base - 54), outline=GOLD + (255,), width=3 * SS))
    return img


# ---------- Calque 2 : chemin ----------

def catmull(p0, p1, p2, p3, t):
    return tuple(
        0.5 * (2 * p1[i] + (p2[i] - p0[i]) * t + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t * t
               + (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t ** 3)
        for i in (0, 1)
    )


def path_layer(cur, steps=24):
    nodes = [(CARD_X[0], CARD_TOP[0])]
    for x, y in zip(CARD_X[1:], CARD_TOP[1:]):      # un point relevé entre deux arches : courbe en guirlande
        px, py = nodes[-1]
        nodes += [((px + x) / 2, (py + y) / 2 - PATH_ARC), (x, y)]
    ext = [(2 * nodes[0][0] - nodes[1][0], 2 * nodes[0][1] - nodes[1][1])] + nodes + \
          [(2 * nodes[-1][0] - nodes[-2][0], 2 * nodes[-1][1] - nodes[-2][1])]
    line = []
    for seg in range(len(nodes) - 1):
        line += [catmull(*ext[seg: seg + 4], i / steps) for i in range(steps)]
    line.append(nodes[-1])
    done = (cur or 0) * 2 * steps

    def paint(d, P):
        for i in range(done + 4, len(line), 6):     # à venir : pointillés
            x, y = line[i]
            d.ellipse(box(P, x - 3.6, y - 3.6, x + 3.6, y + 3.6), fill=NAVY + (220,))
            d.ellipse(box(P, x - 2.4, y - 2.4, x + 2.4, y + 2.4), fill=PALE + (255,))
        if done:                                    # parcouru : double filet doré
            solid = P(*line[: done + 1])
            d.line(solid, fill=NAVY + (255,), width=10 * SS, joint="curve")
            d.line(solid, fill=GOLD + (255,), width=6 * SS, joint="curve")
            d.line(solid, fill=PALE + (255,), width=2 * SS, joint="curve")

    layer = blank()
    smooth(layer, (0, 0, W, H), paint)
    return layer


# ---------- Calque 3 : arches et médaillons ----------

def arch_card(active, reached):
    """Arche translucide à liseré doré, comme les cartes de !queue."""
    size = (CARD_W, CARD_H)
    outer = arch_mask(*size)
    edge = 4 if active else 2
    im = blank(size)
    stops = ((0, (140, 76, 60)), (0.55, (76, 36, 46)), (1, (40, 19, 33))) if active else \
            ((0, (112, 60, 56)), (0.55, (62, 30, 42)), (1, (34, 16, 30)))
    body = gradient(size, stops)
    body.putalpha(outer.point(lambda a: a * (244 if reached else 205) // 255))
    im.alpha_composite(body)

    def stroke(inset, width, color):
        ring = Image.new("L", size, 0)
        ring.paste(arch_mask(*size, inset=inset), (0, 0))
        inner = arch_mask(*size, inset=inset + width)
        ring = Image.composite(Image.new("L", size, 0), ring, inner)
        paint = Image.new("RGBA", size, color[:3] + (0,))
        paint.putalpha(ring.point(lambda a: a * color[3] // 255))
        im.alpha_composite(paint)

    stroke(0, edge, GOLD + (255 if reached else 170,))
    stroke(edge + 4, 1, (255, 226, 170, 170 if active else 90))
    return im


def cards(img, cur):
    for k in range(6):
        reached = cur is not None and k <= cur
        active = k == cur
        part = blank()
        part.alpha_composite(arch_card(active, reached), (CARD_X[k] - CARD_W // 2, CARD_TOP[k]))
        if active:
            img.alpha_composite(halo_of(part, GOLD, 9, 0.9))
        soft_shadow(img, part)


def medals(img, names, cur):
    def paint(d, P):
        for k in range(6):
            x, y = CARD_X[k], CARD_TOP[k]
            reached = cur is not None and k <= cur
            color = RANKS.get(names[k], GOLD)
            d.ellipse(box(P, x - MEDAL_R, y - MEDAL_R, x + MEDAL_R, y + MEDAL_R), fill=GOLD + (255,))
            d.ellipse(box(P, x - MEDAL_R + 3, y - MEDAL_R + 3, x + MEDAL_R - 3, y + MEDAL_R - 3), fill=NAVY + (255,))
            inner = MEDAL_R - 7
            d.ellipse(box(P, x - inner, y - inner, x + inner, y + inner), outline=(color if reached else (150, 108, 96)) + (255,),
                      width=3 * SS)

    smooth(img, (0, 0, W, H), paint)


# ---------- Calque 4 : textes dynamiques ----------

def diamond(d, x, y, r=4, fill=GOLD):
    d.polygon([(x, y - r), (x + r, y), (x, y + r), (x - r, y)], fill=fill)


def card_texts(img, ranks, cur):
    d = ImageDraw.Draw(img)
    for k, rank in enumerate(ranks):
        x, top = CARD_X[k], CARD_TOP[k]
        name = str(rank["name"])
        d.text((x, top + 1), str(k + 1), font=serif(30), fill=PALE, anchor="mm")
        spaced(d, x, top + 66, name.upper(), serif(28), RANKS.get(name, PALE), 2)
        d.line((x - 42, top + 92, x + 42, top + 92), fill=GOLD, width=1)
        diamond(d, x, top + 92, 5)
        d.text((x, top + 117), str(rank["label"]), font=serif(24), fill=PALE, anchor="mm")


def here_marker(img, cur, text):
    if cur is None or not text:
        return
    x, y = CARD_X[cur], CARD_TOP[cur] + CARD_H + 24
    d = ImageDraw.Draw(img)
    half = max(62, (sum(d.textlength(ch, font=serif(22)) for ch in text) + 3 * len(text)) / 2 + 14)
    diamond(d, x, y - 17, 6)
    d.rounded_rectangle((x - half, y - 14, x + half, y + 14), 14, fill=NAVY, outline=GOLD, width=2)
    spaced(d, x, y, text, serif(22), PALE, 3)


def header(img, title, subtitle):
    mask = Image.new("L", (W, H))
    spaced(ImageDraw.Draw(mask), W / 2, TITLE_Y, title, serif(TITLE_SIZE), 255, 6)
    fill = blank()
    fill.paste(gradient((W, 80), ((0, (255, 244, 236)), (0.45, (255, 232, 214)), (0.6, (255, 244, 190)),
                                  (0.9, (255, 214, 96)), (1, (255, 240, 170)))), (0, TITLE_Y - 36))
    fill.putalpha(mask)
    img.alpha_composite(halo_of(fill, (72, 28, 30), 11, 1.6))
    img.alpha_composite(halo_of(fill, (255, 204, 120), 4, 0.6))
    img.alpha_composite(fill)
    d = ImageDraw.Draw(img)
    flourish(d, W / 2, 34, PALE)
    if subtitle:
        font = serif(27)
        half = (sum(d.textlength(c, font=font) for c in subtitle) + 5 * len(subtitle)) / 2 + 26
        for side in (-1, 1):
            d.line((W / 2 + side * half, SUBTITLE_Y, W / 2 + side * (half + 80), SUBTITLE_Y), fill=PALE, width=2)
            diamond(d, W / 2 + side * half, SUBTITLE_Y, 5, PALE)
        spaced(d, W / 2, SUBTITLE_Y, subtitle, font, PALE, 5, stroke_width=3, stroke_fill=NAVY)


def footer(img, text, ap, cur, names):
    if not text:
        return
    x0, y0, x1, y1 = FOOTER_BOX
    part = blank()
    pd = ImageDraw.Draw(part)
    pd.rounded_rectangle(FOOTER_BOX, 26, fill=PANEL, outline=GOLD, width=3)
    pd.rounded_rectangle((x0 + 8, y0 + 8, x1 - 8, y1 - 8), 19, outline=HAIR, width=1)
    soft_shadow(img, part)
    d = ImageDraw.Draw(img)
    has_bar = ap is not None and cur is not None
    size = 34
    while d.textlength(text, font=serif(size)) > x1 - x0 - 60 and size > 18:
        size -= 1
    d.text((W / 2, y0 + 31 if has_bar else (y0 + y1) / 2), text, font=serif(size), fill=PALE, anchor="mm")
    if has_bar:
        bx0, by0, bx1, by1 = BAR_BOX
        low = TIERS[cur][1]
        high = TIERS[cur + 1][1] if cur < 5 else low
        done = 1.0 if high == low else min(1.0, max(0.0, (ap - low) / (high - low)))
        d.rounded_rectangle(BAR_BOX, 8, fill=NAVY, outline=GOLD, width=2)
        if done > 0.03:
            d.rounded_rectangle((bx0 + 4, by0 + 4, bx0 + 4 + (bx1 - bx0 - 8) * done, by1 - 4), 4,
                                fill=RANKS.get(names[cur], GOLD))
        if high != low:
            mid = (by0 + by1) / 2
            d.text((bx0 - 14, mid), str(low), font=serif(24), fill=GOLD, anchor="rm")
            d.text((bx1 + 14, mid), str(high), font=serif(24), fill=GOLD, anchor="lm")
    flourish(d, W / 2, 740, PALE)


def motes(img):
    rng = random.Random(7)

    def paint(d, P):
        for _ in range(40):
            x, y, r = rng.randrange(W), rng.randrange(H), rng.choice((1, 1, 1.5, 2))
            d.ellipse(box(P, x - r, y - r, x + r, y + r), fill=(255, 224, 164, rng.randrange(90, 190)))

    smooth(img, (0, 0, W, H), paint)


# ---------- Assemblage ----------

def render(data, out_path):
    ranks = list(data.get("ranks") or [])[:6]
    if len(ranks) != 6:
        raise ValueError("6 paliers attendus")
    names = [str(r["name"]) for r in ranks]
    cur = data.get("current")
    if not isinstance(cur, int) or not 0 <= cur < 6:
        cur = None

    img = cached(f"ranks-bg-{int(os.path.getmtime(__file__))}", background).copy()
    motes(img)
    img.alpha_composite(path_layer(cur))
    cards(img, cur)
    medals(img, names, cur)
    card_texts(img, ranks, cur)
    here_marker(img, cur, str(data.get("here") or ""))
    header(img, str(data.get("title") or "ASCENSION TO HEAVEN"), str(data.get("subtitle") or "").upper())
    footer(img, str(data.get("footer") or ""), data.get("ap"), cur, names)
    img.convert("RGB").save(out_path, "PNG", compress_level=6)


def demo_payload(ap):
    """Données d'aperçu (le bot fournit les siennes)."""
    cur = max(i for i, (_, floor) in enumerate(TIERS) if ap >= floor or i == 0)
    labels = ["< 100 AP", "100–199 AP", "200–299 AP", "300–399 AP", "400–499 AP", "500+ AP"]
    footer_text = "Top rank reached: Heaven" if cur == 5 else \
        f"Next rank: {TIERS[cur + 1][0]} ({TIERS[cur + 1][1] - ap} AP to go)"
    return {"ranks": [{"name": n, "label": l} for (n, _), l in zip(TIERS, labels)], "current": cur, "ap": ap,
            "title": "ASCENSION TO HEAVEN", "subtitle": f"Your AP: {ap}", "here": "YOU ARE HERE", "footer": footer_text}


if __name__ == "__main__":
    if sys.argv[1] == "--ap":
        render(demo_payload(int(sys.argv[2])), sys.argv[3])
    else:
        with open(sys.argv[1], encoding="utf-8") as fh:
            render(json.load(fh), sys.argv[2])
