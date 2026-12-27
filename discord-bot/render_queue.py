"""Carte animée de la file Ascension To Heaven : python3 render_queue.py in.json out.gif"""
import json, math, os, random, sys
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

W, ROW, TOP, FRAMES = 800, 76, 196, 36
NAVY, WHITE, GOLD = (18, 22, 62), (255, 255, 255), (255, 222, 130)
HERE = os.path.dirname(os.path.abspath(__file__))
SEKUYA = os.path.join(HERE, 'Sekuya-Regular.ttf')
FALLBACK = ['/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']
RANKS = {'Abyss': (178, 140, 255), 'Ruins': (222, 182, 148), 'Citadel': (122, 180, 255),
         'Eclipse': (255, 152, 120), 'Summit': (110, 232, 220), 'Heaven': (255, 214, 92)}

def font(size, text=''):
    # Sekuya ne couvre pas tous les alphabets : repli sur DejaVu pour ces pseudos
    if any(ord(c) > 0x24F and c not in '’“”…' for c in text):
        for p in FALLBACK:
            if os.path.exists(p):
                return ImageFont.truetype(p, size)
    return ImageFont.truetype(SEKUYA, size)

def fit(draw, text, size, width):
    f = font(size, text)
    while draw.textlength(text, font=f) > width and size > 18:
        size -= 2
        f = font(size, text)
    while draw.textlength(text, font=f) > width and len(text) > 2:
        text = text[:-2] + '…'
    return text, f

def avatar(path, name, color):
    s = 4
    try:
        face = Image.open(path).convert('RGBA').resize((52 * s, 52 * s), Image.LANCZOS)
    except (OSError, TypeError, AttributeError):
        face = Image.new('RGBA', (52 * s, 52 * s), (60, 70, 140, 255))
        ImageDraw.Draw(face).text((26 * s, 26 * s), name[:1].upper(), font=font(28 * s, name[:1]), fill=WHITE, anchor='mm')
    mask = Image.new('L', face.size)
    ImageDraw.Draw(mask).ellipse((0, 0, 52 * s - 1, 52 * s - 1), fill=255)
    im = Image.new('RGBA', (58 * s, 58 * s), color + (0,))
    ImageDraw.Draw(im).ellipse((0, 0, 58 * s - 1, 58 * s - 1), fill=color + (255,))
    im.paste(face, (3 * s, 3 * s), mask)
    return im.resize((58, 58), Image.LANCZOS)

def sky(h):
    # nuit céleste en bas, lumière dorée en haut : on « monte » vers la clarté
    stops = ((0, (255, 236, 190)), (0.16, (176, 160, 232)), (0.45, (66, 74, 168)), (1, (14, 16, 52)))
    col = Image.new('RGB', (1, h))
    for y in range(h):
        t = y / (h - 1)
        for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
            if t0 <= t <= t1:
                k = (t - t0) / (t1 - t0)
                col.putpixel((0, y), tuple(round(a + (b - a) * k) for a, b in zip(c0, c1)))
    base = col.resize((W, h)).convert('RGBA')
    pillar = Image.new('RGBA', base.size, (255, 244, 214, 0))
    ImageDraw.Draw(pillar).polygon([(W / 2 - 90, 0), (W / 2 + 90, 0), (W / 2 + 270, h), (W / 2 - 270, h)], fill=(255, 244, 214, 62))
    base.alpha_composite(pillar.filter(ImageFilter.GaussianBlur(45)))
    rng = random.Random(3)
    grain = Image.frombytes('L', base.size, bytes(rng.randrange(0, 9) for _ in range(W * h)))
    base = ImageChops.add(base.convert('RGB'), Image.merge('RGB', (grain,) * 3), 1, -4).convert('RGBA')
    return base

def wings(size):
    s = 3  # dessiné en grand puis réduit : bords de plumes nets
    im = Image.new('RGBA', (size[0] * s, size[1] * s), (255, 255, 255, 0))
    for side in (-1, 1):
        for i, angle in enumerate((58, 45, 32, 19, 6, -7)):
            length = 158 - i * 14
            rad = math.radians(angle)
            x0, y0 = W / 2 + side * 248, 160 + i * 5
            ux, uy = side * math.cos(rad), -math.sin(rad)
            top, bottom = [], []
            for k in range(21):
                t = k / 20
                half = 13 * math.sin(math.pi * min(t * 0.92 + 0.04, 1)) ** 0.7
                x, y = x0 + ux * length * t, y0 + uy * length * t
                top.append(((x - uy * half) * s, (y + ux * half) * s))
                bottom.append(((x + uy * half) * s, (y - ux * half) * s))
            d = ImageDraw.Draw(im)
            d.polygon(top + bottom[::-1], fill=(255, 251, 236, 245), outline=(214, 170, 90, 255), width=2 * s)
            d.line((x0 * s, y0 * s, (x0 + ux * length * .8) * s, (y0 + uy * length * .8) * s), fill=(226, 190, 112, 255), width=s)
    im = im.resize(size, Image.LANCZOS)
    halo = Image.new('RGBA', size, (255, 226, 150, 0))
    halo.putalpha(im.getchannel('A').filter(ImageFilter.GaussianBlur(10)))
    halo.alpha_composite(im)
    return halo

def particles(h):
    rng = random.Random(7)
    return [(rng.randrange(20, W - 20), rng.randrange(h), rng.choice((5, 8, 12, 18)), rng.random()) for _ in range(34)]

def background(base, dots, t):
    im = base.copy()
    light = Image.new('RGBA', im.size, (255, 240, 200, 0))
    d = ImageDraw.Draw(light)
    for i in range(14):
        a = i * 360 / 14 + t * 360 / 14
        d.pieslice((W / 2 - 800, -720, W / 2 + 800, 880), a, a + 7, fill=(255, 240, 200, 26))
    for r, n, turn in ((170, 12, 1), (250, 18, -1)):
        d.ellipse((W / 2 - r, 80 - r, W / 2 + r, 80 + r), outline=(255, 232, 165, 85), width=2)
        for i in range(n):
            a = 2 * math.pi * (i + turn * t) / n
            x, y = W / 2 + r * math.cos(a), 80 + r * math.sin(a)
            d.polygon([(x, y - 7), (x + 7, y), (x, y + 7), (x - 7, y)], fill=(255, 236, 180, 150))
    # blocs lumineux qui s'élèvent, clin d'oeil à Geometry Dash
    h = im.height
    for x, y0, size, phase in dots:
        y = (y0 - t * h) % h if size > 10 else (y0 - 2 * t * h) % h
        a = int(110 + 100 * math.sin(2 * math.pi * (t + phase)))
        turn = math.radians(90 * t + 90 * phase)
        pts = [(x + size * math.cos(turn + k * math.pi / 2), y + size * math.sin(turn + k * math.pi / 2)) for k in range(4)]
        d.polygon(pts, outline=(255, 250, 230, a), width=2)
    im.alpha_composite(light)
    return im

def glow(size, xy, text, f, color, radius):
    im = Image.new('RGBA', size, color[:3] + (0,))
    ImageDraw.Draw(im).text(xy, text, font=f, fill=color, anchor='mm', stroke_width=12, stroke_fill=color)
    im = im.filter(ImageFilter.GaussianBlur(radius))
    im.putalpha(im.getchannel('A').point(lambda a: min(255, int(a * 1.5))))
    return im

def render(data, out):
    players, size = data['players'], data.get('size', 6)
    h = TOP + size * ROW + 92
    base = sky(h)
    dots = particles(h)
    wing = wings((W, h))

    fg = Image.new('RGBA', (W, h))
    d = ImageDraw.Draw(fg)
    title, tf = fit(d, 'Ascension To Heaven', 54, W - 90)
    d.ellipse((W / 2 - 66, 12, W / 2 + 66, 38), outline=GOLD, width=5)
    d.text((W / 2, 80), title, font=tf, fill=WHITE, anchor='mm', stroke_width=4, stroke_fill=NAVY)
    n = len(players)
    missing = max(0, size - n)
    status = f'{n}/{size} players, ' + (f'{missing} more to start' if missing else 'match starting!')
    d.rounded_rectangle((150, 130, W - 150, 174), 22, fill=NAVY, outline=GOLD, width=2)
    text, sf = fit(d, status, 26, W - 340)
    d.text((W / 2, 152), text, font=sf, fill=GOLD, anchor='mm')

    for i in range(size):
        y = TOP + i * ROW
        box = (48, y, W - 48, y + ROW - 10)
        mid = y + (ROW - 10) / 2
        if i < n:
            p = players[i]
            rank = p.get('rank') if p.get('rank') in RANKS else 'Abyss'
            d.rounded_rectangle(box, 33, fill=(22, 26, 74, 228), outline=RANKS[rank], width=2)
            fg.alpha_composite(avatar(p.get('avatar'), p.get('name') or '?', RANKS[rank]), (52, int(mid) - 29))
            name, nf = fit(d, p.get('name') or 'Player', 32, 400)
            d.text((134, mid), name, font=nf, fill=WHITE, anchor='lm')
            d.text((W - 72, mid), rank, font=font(28), fill=RANKS[rank], anchor='rm')
        else:
            d.rounded_rectangle(box, 33, fill=(18, 22, 62, 120), outline=(255, 236, 180, 150), width=2)
            d.text((W / 2, mid), 'Waiting for a player', font=font(24), fill=(226, 228, 255), anchor='mm')
    d.text((W / 2, h - 44), 'Type !join to play', font=font(32), fill=WHITE, anchor='mm', stroke_width=4, stroke_fill=NAVY)

    halo = glow((W, h), (W / 2, 80), title, tf, (255, 214, 100, 255), 10)
    frames = []
    for i in range(FRAMES):
        t = i / FRAMES
        im = background(base, dots, t)
        shine = wing.copy()
        shine.putalpha(wing.getchannel('A').point(lambda a: int(a * (0.82 + 0.18 * math.sin(2 * math.pi * t)))))
        im.alpha_composite(shine)
        k = 0.55 + 0.45 * math.sin(2 * math.pi * t)
        pulse = halo.copy()
        pulse.putalpha(halo.getchannel('A').point(lambda a: int(a * k)))
        im.alpha_composite(pulse)
        im.alpha_composite(fg)
        frames.append(im.convert('RGB'))

    # Palette commune à toutes les images pour éviter le scintillement
    sample = Image.new('RGB', (W * 3, h))
    for j, idx in enumerate((0, FRAMES // 4, FRAMES // 2)):
        sample.paste(frames[idx], (j * W, 0))
    palette = sample.quantize(255, method=Image.Quantize.MEDIANCUT)
    frames = [f.quantize(palette=palette, dither=Image.Dither.NONE) for f in frames]
    frames[0].save(out, save_all=True, append_images=frames[1:], duration=90, loop=0, disposal=1)

if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as fh:
        render(json.load(fh), sys.argv[2])
