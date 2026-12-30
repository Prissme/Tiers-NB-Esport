"""Carte animée de la file Ascension To Heaven : python3 render_queue.py in.json out.gif"""
import glob, json, math, os, random, re, sys, tempfile
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

W, H, FRAMES, SCALE = 1200, 760, 18, 0.75
CARD_W, CARD_H, GRID_Y = 172, 270, 392
NAVY, WHITE, GOLD, PALE = (46, 24, 30), (255, 255, 255), (240, 196, 112), (255, 242, 214)
HERE = os.path.dirname(os.path.abspath(__file__))
SEKUYA = os.path.join(HERE, 'Sekuya-Regular.ttf')
MARCELLUS = os.path.join(HERE, 'Marcellus-Regular.ttf')
FALLBACK = ['/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf']
# Chinois, japonais, coréen (paquet font-noto-cjk)
CJK = sorted(glob.glob('/usr/share/fonts/**/NotoSansCJK*Bold*', recursive=True) + glob.glob('/usr/share/fonts/**/NotoSansCJK*', recursive=True))
RANKS = {'Abyss': (178, 140, 255), 'Ruins': (222, 182, 148), 'Citadel': (122, 180, 255),
         'Eclipse': (255, 152, 120), 'Summit': (110, 232, 220), 'Heaven': (255, 214, 92)}

def font(size, text=''):
    # Sekuya ne couvre pas tous les alphabets : repli sur DejaVu (aussi si le fichier manque)
    paths = [SEKUYA] + FALLBACK
    if any(ord(c) > 0x24F and c not in '’“”…' for c in text):
        paths = FALLBACK + [SEKUYA]
    if any('\u2e80' <= c <= '\u9fff' or '\uac00' <= c <= '\ud7af' or '\uf900' <= c <= '\ufaff' or '\uff00' <= c <= '\uffef' for c in text):
        paths = CJK + paths
    for p in paths:
        try:
            return ImageFont.truetype(p, size)
        except OSError:
            continue
    raise OSError(f'Aucune police lisible (attendue : {SEKUYA})')

def fit(draw, text, size, width, smallest=18):
    f = font(size, text)
    while draw.textlength(text, font=f) > width and size > smallest:
        size -= 2
        f = font(size, text)
    while draw.textlength(text, font=f) > width and len(text) > 2:
        text = text[:-2] + '…'
    return text, f

def short(name):
    # tous les comptes s'appellent « ATH … » : le préfixe mange la place et donne la même initiale
    return re.sub(r'^ATH\s+(?=\S)', '', str(name or ''), flags=re.I)

def avatar(path, name, color, size):
    s = 3
    big = size * s
    try:
        face = Image.open(path).convert('RGBA').resize((big, big), Image.LANCZOS)
    except (OSError, TypeError, AttributeError):
        face = gradient((big, big), ((0, (176, 104, 80)), (1, (84, 40, 52))))
        ImageDraw.Draw(face).text((big / 2, big / 2), short(name)[:1].upper(), font=font(big // 2, short(name)[:1]), fill=WHITE, anchor='mm')
    full = big + 16 * s
    ring = Image.new('RGBA', (full, full), color + (0,))
    d = ImageDraw.Draw(ring)
    d.ellipse((0, 0, full - 1, full - 1), fill=color + (255,))
    d.ellipse((5 * s, 5 * s, full - 5 * s, full - 5 * s), fill=NAVY + (255,))
    mask = Image.new('L', (big, big))
    ImageDraw.Draw(mask).ellipse((0, 0, big - 1, big - 1), fill=255)
    ring.paste(face, (8 * s, 8 * s), mask)
    return ring.resize((size + 16, size + 16), Image.LANCZOS)

def serif(size):
    try:
        return ImageFont.truetype(MARCELLUS, size)
    except OSError:
        return font(size)

def layer(color=WHITE):
    return Image.new('RGBA', (W, H), color + (0,))

def gradient(size, stops):
    col = Image.new('RGB', (1, size[1]))
    for y in range(size[1]):
        t = y / max(1, size[1] - 1)
        for (t0, c0), (t1, c1) in zip(stops, stops[1:]):
            if t0 <= t <= t1:
                k = (t - t0) / (t1 - t0)
                col.putpixel((0, y), tuple(round(a + (b - a) * k) for a, b in zip(c0, c1)))
    return col.resize(size).convert('RGBA')

def halo_of(img, color, radius, strength):
    out = Image.new('RGBA', img.size, color + (0,))
    out.putalpha(img.getchannel('A').filter(ImageFilter.GaussianBlur(radius)).point(lambda a: min(255, int(a * strength))))
    return out

def noise(seed, cell_w, cell_h):
    # bruit fractal qui se répète horizontalement (les nuages peuvent défiler sans raccord)
    rng = random.Random(seed)
    out = None
    for octave, weight in enumerate((1, .5, .34, .22, .14)):
        gw = max(2, W // max(1, cell_w >> octave))
        gh = max(2, H // max(1, cell_h >> octave)) + 2
        small = Image.frombytes('L', (gw, gh), rng.randbytes(gw * gh))
        wide = Image.new('L', (gw * 3, gh))
        for i in range(3):
            wide.paste(small, (i * gw, 0))
        big = wide.resize((W * 3, H), Image.BICUBIC).crop((W, 0, W * 2, H))
        out = big if out is None else Image.blend(out, big, weight / (1 + weight))
    return out

def cloud_sea(seed, y, radius, shadow, light, blur):
    # rang de volutes éclairées par le haut, raccordé horizontalement
    rng = random.Random(seed)
    im = Image.new('RGBA', (W, H), light + (0,))
    d = ImageDraw.Draw(im)
    puffs, x = [], 0
    while x < W:
        r = rng.uniform(radius * .5, radius * 1.3)
        puffs.append((x, y + rng.uniform(-radius * .35, radius * .35), r))
        x += r * .75
    d.rectangle((0, y + radius * .3, W, H), fill=shadow + (255,))
    for x, cy, r in puffs:
        for px in (x - W, x, x + W):
            for dx, dy, k in ((0, 0, 1), (-.55, .2, .62), (.5, .14, .7)):
                cx, yy, rr = px + dx * r, cy + dy * r, r * k
                d.ellipse((cx - rr, yy - rr * .7, cx + rr, yy + rr * .7), fill=light + (255,))
                d.ellipse((cx - rr * .94, yy - rr * .48, cx + rr * .94, yy + rr * .95), fill=tuple((a + b) // 2 for a, b in zip(light, shadow)) + (255,))
                d.ellipse((cx - rr * .8, yy - rr * .14, cx + rr * .8, yy + rr * 1.1), fill=shadow + (255,))
    im = im.filter(ImageFilter.GaussianBlur(blur))
    grain = noise(seed, 90, 46).point(lambda v: int(205 + v * .36))
    alpha = im.getchannel('A')
    im = ImageChops.multiply(im.convert('RGB'), Image.merge('RGB', (grain,) * 3))
    im.putalpha(alpha)
    return im

def sky():
    base = gradient((W, H), ((0, (58, 32, 48)), (0.2, (124, 66, 66)), (0.4, (214, 124, 78)),
                             (0.56, (255, 196, 108)), (0.72, (214, 122, 78)), (1, (78, 40, 46))))
    sun = layer((255, 236, 180))
    d = ImageDraw.Draw(sun)
    d.ellipse((W / 2 - 330, 150, W / 2 + 330, 470), fill=(255, 226, 150, 150))
    d.ellipse((W / 2 - 150, 250, W / 2 + 150, 400), fill=(255, 250, 220, 190))
    base.alpha_composite(sun.filter(ImageFilter.GaussianBlur(70)))
    wisps = noise(21, 520, 70).point(lambda v: int(max(0, v - 128) * 1.5))
    veil = Image.new('RGBA', (W, H), (255, 190, 130, 0))
    veil.putalpha(wisps)
    base.alpha_composite(veil.filter(ImageFilter.GaussianBlur(4)))
    for row in ((3, 418, 34, (206, 116, 80), (255, 216, 146), 4), (5, 466, 58, (174, 88, 70), (255, 196, 124), 5),
                (8, 540, 82, (134, 66, 60), (246, 166, 102), 6)):
        base.alpha_composite(cloud_sea(*row))
    grain = Image.frombytes('L', (W, H), random.Random(3).randbytes(W * H).translate(bytes(i % 5 for i in range(256))))
    return ImageChops.add(base.convert('RGB'), Image.merge('RGB', (grain,) * 3), 1, -2).convert('RGBA')

def rays():
    im = layer((255, 232, 190))
    d = ImageDraw.Draw(im)
    rng = random.Random(5)
    for i in range(13):
        a = 0.25 + i * 0.22 + rng.uniform(-.05, .05)
        w = rng.uniform(.018, .05)
        d.polygon([(W / 2, -90), (W / 2 + 1500 * math.cos(a - w), -90 + 1500 * math.sin(a - w)),
                   (W / 2 + 1500 * math.cos(a + w), -90 + 1500 * math.sin(a + w))], fill=(255, 232, 190, rng.randrange(30, 62)))
    return im.filter(ImageFilter.GaussianBlur(9))

def island(width, seed, temple=True, haze=0.0):
    # île flottante : roche, sommet éclairé, temple, cyprès et cascade (dessinée en x3)
    rng = random.Random(seed)
    s = 3
    w, h = width, int(width * 1.2)
    top = int(h * .42)
    im = Image.new('RGBA', (w * s, h * s), (70, 36, 40, 0))
    d = ImageDraw.Draw(im)
    P = lambda pts: [(x * s, y * s) for x, y in pts]
    under = [(w * .04, top)]
    for i in range(1, 14):
        t = i / 14
        depth = math.sin(math.pi * t) ** 1.4 * (h - top - 6)
        under.append((w * (.04 + .92 * t) + rng.uniform(-6, 6), top + depth * rng.uniform(.55, 1)))
    under.append((w * .96, top))
    d.polygon(P(under), fill=(84, 44, 44, 255))
    for i in range(2, len(under) - 2):  # facettes éclairées
        d.polygon(P([(under[i][0], top + 4), under[i], (under[i][0] + w * .05, top + 4)]),
                  fill=rng.choice(((132, 70, 52, 255), (108, 56, 48, 255), (62, 32, 40, 255))))
    d.ellipse(P([(w * .03, top - w * .05), (w * .97, top + w * .06)]), fill=(150, 112, 56, 255))
    d.ellipse(P([(w * .05, top - w * .05), (w * .95, top + w * .02)]), fill=(214, 166, 80, 255))
    for x in (.14, .22, .8, .87):
        tall = w * rng.uniform(.11, .2)
        d.ellipse(P([(w * x - w * .025, top - tall), (w * x + w * .025, top)]), fill=(92, 74, 40, 255))
    if temple:
        x0, x1, base_y = w * .32, w * .7, top - 2
        col_h = w * .2
        for i in range(5):
            x = x0 + (x1 - x0 - w * .035) * i / 4
            d.rectangle(P([(x, base_y - col_h), (x + w * .035, base_y)]), fill=(255, 224, 172, 255))
            d.rectangle(P([(x + w * .022, base_y - col_h), (x + w * .035, base_y)]), fill=(184, 122, 92, 255))
        d.rectangle(P([(x0 - w * .02, base_y - col_h - w * .03), (x1 + w * .02, base_y - col_h)]), fill=(255, 232, 186, 255))
        d.polygon(P([(x0 - w * .04, base_y - col_h - w * .03), ((x0 + x1) / 2, base_y - col_h - w * .13),
                     (x1 + w * .04, base_y - col_h - w * .03)]), fill=(232, 176, 118, 255))
    im = im.resize((w, h), Image.LANCZOS)
    fall = Image.new('RGBA', (w, h), (255, 236, 205, 0))
    fd = ImageDraw.Draw(fall)
    for k in range(5):
        x = w * .6 + k * 3
        fd.line([(x, top + 4), (x + rng.uniform(-3, 3), h * .92)], fill=(255, 236, 205, 150 - k * 14), width=2)
    fade = gradient((w, h), ((0, (255,) * 3), (.55, (255,) * 3), (1, (0,) * 3))).convert('L')
    fall.putalpha(ImageChops.multiply(fall.getchannel('A'), fade))
    im.alpha_composite(fall.filter(ImageFilter.GaussianBlur(1.2)))
    if haze:  # perspective atmosphérique pour les îles lointaines
        mist = Image.new('RGBA', (w, h), (232, 156, 108, 0))
        mist.putalpha(im.getchannel('A').point(lambda a: int(a * haze)))
        im.alpha_composite(mist)
    return im

def flourish(d, cx, cy, color):
    for side in (-1, 1):
        d.line([(cx + side * 14, cy), (cx + side * 120, cy)], fill=color, width=2)
        d.arc((cx + side * 36 - 16, cy - 14, cx + side * 36 + 16, cy + 14), 0 if side < 0 else 180, 300 if side < 0 else 120, fill=color, width=2)
        d.ellipse((cx + side * 126 - 3, cy - 3, cx + side * 126 + 3, cy + 3), fill=color)
    d.polygon([(cx, cy - 9), (cx + 9, cy), (cx, cy + 9), (cx - 9, cy)], outline=color, width=2)

def spaced(d, cx, y, text, f, fill, gap, **kw):
    widths = [d.textlength(c, font=f) for c in text]
    x = cx - (sum(widths) + gap * (len(text) - 1)) / 2
    for c, cw in zip(text, widths):
        d.text((x, y), c, font=f, fill=fill, anchor='lm', **kw)
        x += cw + gap

def title():
    mask = Image.new('L', (W, H))
    d = ImageDraw.Draw(mask)
    spaced(d, W / 2, 128, 'ASCENSION', serif(128), 255, 6)
    spaced(d, W / 2, 210, 'TO', serif(34), 255, 14)
    spaced(d, W / 2, 284, 'HEAVEN', serif(128), 255, 14)
    for side in (-1, 1):
        d.line([(W / 2 + side * 62, 210), (W / 2 + side * 210, 210)], fill=255, width=2)
    fill = layer()
    fill.paste(gradient((W, 260), ((0, (255, 240, 232)), (.4, (255, 226, 214)), (.55, (255, 244, 190)), (.85, (255, 214, 96)), (1, (255, 240, 170)))), (0, 70))
    fill.putalpha(mask)
    out = halo_of(fill, (72, 28, 30), 12, 1.3)
    out.alpha_composite(halo_of(fill, (255, 204, 120), 5, .8))
    out.alpha_composite(fill)
    return out, mask

def arch_mask(w, h, inset=0):
    s = 3
    m = Image.new('L', (w * s, h * s))
    d = ImageDraw.Draw(m)
    r = (w - 2 * inset) / 2
    d.ellipse((inset * s, inset * s, (w - inset) * s, (inset + 2 * r) * s), fill=255)
    d.rectangle((inset * s, (inset + r) * s, (w - inset) * s, (h - inset) * s), fill=255)
    return m.resize((w, h), Image.LANCZOS)

def card(player):
    size = (CARD_W, CARD_H)
    outer = arch_mask(*size)
    border = ImageChops.subtract(outer, arch_mask(*size, inset=3))
    hair = ImageChops.subtract(arch_mask(*size, inset=8), arch_mask(*size, inset=9))
    im = Image.new('RGBA', size, NAVY + (0,))
    color = None
    if player is None:
        im.paste((52, 26, 34, 128), (0, 0), outer)
        im.paste((255, 236, 200, 150), (0, 0), border)
        d = ImageDraw.Draw(im)
        d.ellipse((48, 48, 124, 124), outline=PALE + (150,), width=2)
        d.line((74, 86, 98, 86), fill=PALE, width=2)
        d.line((86, 74, 86, 98), fill=PALE, width=2)
        d.text((86, 198), 'Open spot', font=serif(24), fill=PALE, anchor='mm')
        return im
    rank = player.get('rank') if player.get('rank') in RANKS else 'Abyss'
    color = RANKS[rank]
    body = gradient(size, ((0, (118, 62, 56)), (.55, (64, 30, 42)), (1, (34, 16, 30))))
    im.paste(body, (0, 0), outer)
    im.paste(GOLD + (255,), (0, 0), border)
    im.paste((255, 226, 170, 110), (0, 0), hair)
    face = avatar(player.get('avatar'), player.get('name') or '?', color, 112)
    im.alpha_composite(face, (CARD_W // 2 - face.width // 2, 22))
    d = ImageDraw.Draw(im)
    name, nf = fit(d, short(player.get('name')) or 'Player', 26, CARD_W - 20, 17)
    d.text((CARD_W / 2, 180), name, font=nf, fill=WHITE, anchor='mm')
    flourish_y = 206
    d.line((46, flourish_y, CARD_W - 46, flourish_y), fill=GOLD, width=1)
    d.polygon([(86, 200), (92, 206), (86, 212), (80, 206)], fill=GOLD)
    spaced(d, CARD_W / 2, 236, rank.upper(), serif(22), color, 3)
    return im

def scene(players, size):
    fg = layer(NAVY)
    step = CARD_W + 18
    left = (W - (size * step - 18)) // 2
    for i in range(size):
        p = players[i] if i < len(players) else None
        c = card(p)
        shade = Image.new('RGBA', (CARD_W + 48, CARD_H + 48), (30, 10, 18, 0))
        shade.paste(c, (24, 24), c)
        glow = RANKS.get(p.get('rank'), GOLD) if p else (60, 24, 30)
        fg.alpha_composite(halo_of(shade, glow, 13, .75), (left + i * step - 24, GRID_Y - 24))
        fg.alpha_composite(c, (left + i * step, GRID_Y))
    d = ImageDraw.Draw(fg)
    n = len(players)
    status = f'{n} / {size} PLAYERS      ' + ('TYPE !JOIN TO PLAY' if n < size else 'MATCH STARTING')
    spaced(d, W / 2, 704, status, serif(27), PALE, 4, stroke_width=3, stroke_fill=NAVY)
    flourish(d, W / 2, 34, PALE)
    flourish(d, W / 2, 738, PALE)
    return fg

TEAMS = (('blue', 'BLUE TEAM', (96, 170, 255)), ('red', 'RED TEAM', (255, 104, 104)))

def match_scene(data):
    fg = layer(NAVY)
    mask = Image.new('L', (W, H))
    md = ImageDraw.Draw(mask)
    name, f = fit(md, str(data.get('map') or 'Unknown map'), 100, W - 420)
    md.text((W / 2, 188), name, font=serif(f.size) if name.isascii() else f, fill=255, anchor='mm')
    head = layer()
    head.paste(gradient((W, 130), ((0, (255, 246, 236)), (.5, (255, 232, 196)), (1, (255, 204, 96)))), (0, 122))
    head.putalpha(mask)
    fill = head
    head = halo_of(fill, (72, 28, 30), 12, 1.4)
    head.alpha_composite(fill)
    d = ImageDraw.Draw(head)
    spaced(d, W / 2, 80, f"MATCH #{data.get('matchId', '?')}", serif(30), PALE, 6, stroke_width=3, stroke_fill=NAVY)
    spaced(d, W / 2, 272, str(data.get('mode') or '').upper() + '  •  BEST OF 1', serif(30), PALE, 4, stroke_width=3, stroke_fill=NAVY)
    d = ImageDraw.Draw(fg)
    step = CARD_W + 14
    for side, (key, label, color) in enumerate(TEAMS):
        x0 = 24 if side == 0 else W - 24 - 3 * step + 14
        mid = x0 + (3 * step - 14) / 2
        d.rounded_rectangle((mid - 150, 330, mid + 150, 376), 23, fill=NAVY, outline=color, width=3)
        spaced(d, mid, 353, label, serif(28), color, 5)
        for i, player in enumerate(data['teams'][key][:3]):
            c = card(player)
            shade = Image.new('RGBA', (CARD_W + 48, CARD_H + 48), color + (0,))
            shade.paste(c, (24, 24), c)
            fg.alpha_composite(halo_of(shade, color, 12, 1.0), (x0 + i * step - 24, GRID_Y - 24))
            fg.alpha_composite(c, (x0 + i * step, GRID_Y))
    d.polygon([(W / 2, 496), (W / 2 + 30, 530), (W / 2, 564), (W / 2 - 30, 530)], fill=NAVY, outline=GOLD, width=3)
    d.text((W / 2, 530), 'VS', font=serif(28), fill=PALE, anchor='mm')
    spaced(d, W / 2, 704, 'SEND THE END SCREEN IN THE MATCH THREAD', serif(27), PALE, 4, stroke_width=3, stroke_fill=NAVY)
    flourish(d, W / 2, 34, PALE)
    flourish(d, W / 2, 738, PALE)
    return fg, head, mask

def profile_scene(data):
    p = data['profile']
    color = RANKS.get(p.get('rank'), RANKS['Abyss'])
    mask = Image.new('L', (W, H))
    md = ImageDraw.Draw(mask)
    name, f = fit(md, p.get('name') or 'Player', 82, 620)
    md.text((W / 2, 170), name, font=f, fill=255, anchor='mm')
    fill = layer()
    fill.paste(gradient((W, 110), ((0, (255, 246, 236)), (.5, (255, 232, 196)), (1, (255, 204, 96)))), (0, 115))
    fill.putalpha(mask)
    head = halo_of(fill, (72, 28, 30), 12, 1.4)
    head.alpha_composite(fill)
    spaced(ImageDraw.Draw(head), W / 2, 84, 'PROFILE', serif(30), PALE, 10, stroke_width=3, stroke_fill=NAVY)

    fg = layer(NAVY)
    d = ImageDraw.Draw(fg)
    d.rounded_rectangle((90, 268, W - 90, 690), 34, fill=(48, 22, 34, 232), outline=GOLD, width=3)
    d.rounded_rectangle((100, 278, W - 100, 680), 26, outline=(255, 226, 170, 90), width=1)
    face = avatar(p.get('avatar'), p.get('name') or '?', color, 210)
    fg.alpha_composite(halo_of(face.crop((-30, -30, face.width + 30, face.height + 30)), color, 15, .9), (155 - 8, 300 - 8 + 0))
    fg.alpha_composite(face, (169, 322))
    d = ImageDraw.Draw(fg)
    spaced(d, 282, 580, str(p.get('rank', 'Abyss')).upper(), serif(38), color, 6)
    stats = (('AP', p.get('ap')), ('RANKING', p.get('ranking')), ('HONOR', p.get('honor')),
             ('W / L', p.get('record')), ('RATING', p.get('rating')), ('STREAK', p.get('streak')))
    for i, (label, value) in enumerate(stats):
        x, y = 450 + (i % 3) * 206, 308 + (i // 3) * 130
        d.rounded_rectangle((x, y, x + 188, y + 112), 18, fill=(92, 46, 48, 210), outline=(240, 196, 112, 120), width=1)
        spaced(d, x + 94, y + 28, label, serif(20), GOLD, 4)
        text, vf = fit(d, str(value), 38, 170)
        d.text((x + 94, y + 73), text, font=vf, fill=WHITE, anchor='mm')
    # progression vers le rang suivant
    left, right = 450, 1050
    d.text((left, 590), p.get('goal', ''), font=serif(25), fill=PALE, anchor='lm')
    d.rounded_rectangle((left, 618, right, 646), 14, fill=NAVY, outline=GOLD, width=2)
    done = min(1, max(0, p.get('progress', 0)))
    if done > .03:
        d.rounded_rectangle((left + 4, 622, left + 4 + (right - left - 8) * done, 642), 10, fill=color)
    flourish(d, W / 2, 34, PALE)
    flourish(d, W / 2, 728, PALE)
    return fg, head, mask

def portrait(name):
    key = lambda v: re.sub(r'[^a-z0-9]', '', re.sub(r'^(bs_)?(portrait_)?|(_export.*?)?\.png$| \(\d+\)', '', v.lower()))
    wanted = {'ruffs': 'ruff', 'nova': 'starrnova'}.get(key(str(name)), key(str(name)))
    for file in sorted(glob.glob(os.path.join(HERE, 'assets', '*.png'))):
        if key(os.path.basename(file)) == wanted:
            return Image.open(file).convert('RGBA')
    return None

def results(data, out):
    im = cached('sky', sky).crop((0, 0, W, H)).convert('RGBA')
    im.alpha_composite(Image.new('RGBA', im.size, (24, 8, 16, 120)))
    d = ImageDraw.Draw(im)
    spaced(d, W / 2, 62, f"MATCH #{data.get('matchId', '?')}", serif(52), PALE, 6, stroke_width=3, stroke_fill=NAVY)
    sub_title = '  •  '.join(str(v).upper() for v in (data.get('mode'), data.get('map')) if v)
    spaced(d, W / 2, 116, sub_title, serif(26), GOLD, 3, stroke_width=2, stroke_fill=NAVY)
    players = data['results']
    best = max(players, key=lambda p: p['rating'])
    half, width = W // 2, W // 2 - 36
    for side, (team, label, color) in enumerate(TEAMS):
        x = 24 + side * (half - 12)
        group = sorted((p for p in players if p['team'] == team), key=lambda p: -p['rating'])
        won = any(p['won'] for p in group)
        spaced(d, x + width / 2, 170, label.replace(' TEAM', '') + ('  -  VICTORY' if won else '  -  DEFEAT'), serif(30), color, 3, stroke_width=2, stroke_fill=NAVY)
        for i, p in enumerate(group[:3]):
            y = 204 + i * 170
            d.rounded_rectangle((x, y, x + width, y + 156), 22, fill=(48, 22, 34), outline=GOLD if p is best else color, width=5 if p is best else 2)
            art = portrait(p['brawler'])
            if art:
                art.thumbnail((132, 132), Image.LANCZOS)
                im.paste(art, (x + 14 + (132 - art.width) // 2, y + 12 + (132 - art.height) // 2), art)
            else:
                d.text((x + 80, y + 78), '?', font=serif(64), fill=PALE, anchor='mm')
            name, nf = fit(d, short(p.get('name')).lstrip('| ') or 'Player', 34, width - 320, 20)
            d.text((x + 162, y + 40), name, font=nf, fill=WHITE, anchor='lm')
            d.text((x + 162, y + 82), str(p['brawler']), font=serif(25), fill=PALE, anchor='lm')
            kd = lambda v: '?' if v is None else v
            d.text((x + 162, y + 122), f"K/D  {kd(p.get('kills'))} / {kd(p.get('deaths'))}", font=serif(28), fill=GOLD, anchor='lm')
            d.text((x + width - 78, y + 68), f"{p['rating']:.1f}", font=font(52), fill=GOLD if p is best else WHITE, anchor='mm')
            d.text((x + width - 78, y + 118), 'MVP  /10' if p is best else '/ 10', font=serif(22), fill=PALE, anchor='mm')
    if data.get('provisional'):
        spaced(d, W / 2, 734, 'PROVISIONAL RATINGS', serif(18), PALE, 3)
    im.convert('RGB').save(out, 'PNG', compress_level=3)

def banner(out):
    # ciel et titre de !queue, sans les cartes de la file
    im = cached('sky', sky).copy()
    im.alpha_composite(cached('rays', rays))
    for width, seed, x, y in ((300, 2, 20, 120), (232, 8, 940, 84)):
        im.alpha_composite(island(width, seed), (x, y))
    im.alpha_composite(title()[0])
    im.crop((0, 0, W, 400)).convert('RGB').save(out, 'PNG', compress_level=3)

def cached(name, build):
    # les décors fixes sont calculés une fois puis relus (refaits si ce fichier change)
    path = os.path.join(tempfile.gettempdir(), f'ath-{name}-{int(os.path.getmtime(__file__))}.png')
    try:
        return Image.open(path).convert('RGBA')
    except OSError:
        image = build()
        image.save(path + f'.{os.getpid()}', 'PNG', compress_level=1)
        os.replace(path + f'.{os.getpid()}', path)
        return image

def render(data, out):
    if data.get('banner'):
        return banner(out)
    if data.get('results'):
        return results(data, out)
    still = data.get('still', False)  # aperçu immédiat : une seule image
    base, beams = cached('sky', sky), cached('rays', rays)
    near = cached('clouds', lambda: cloud_sea(9, 690, 96, (70, 32, 44), (214, 122, 86), 7))
    isles = [(island(300, 2), 20, 120, 0.0), (island(232, 8), 940, 84, 0.5), (island(110, 11, False, .45), 262, 52, 0.25),
             (island(96, 14, True, .45), 872, 290, 0.75)]
    if data.get('profile'):
        fg, head, mask = profile_scene(data)
    elif data.get('teams'):
        fg, head, mask = match_scene(data)
    else:
        size = data.get('size', 6)
        fg = scene(data['players'][:size], size)
        head, mask = title()
    rng = random.Random(7)
    motes = [(rng.randrange(W), rng.randrange(H), rng.choice((2, 2, 3, 4)), rng.random()) for _ in range(46)]
    frames = []
    for n in range(1 if still else FRAMES):
        t = n / FRAMES
        im = base.copy()
        pulse = beams.copy()
        k = .75 + .25 * math.sin(2 * math.pi * t)
        pulse.putalpha(beams.getchannel('A').point(lambda a: int(a * k)))
        im.alpha_composite(pulse)
        for img, x, y, phase in isles:
            im.alpha_composite(img, (x, y + int(round(6 * math.sin(2 * math.pi * (t + phase))))))
        im.alpha_composite(ImageChops.offset(near, int(round(14 * math.sin(2 * math.pi * t))), 0))
        im.alpha_composite(head)
        sweep = Image.new('L', (W, H))
        sx = -200 + t * (W + 400)
        ImageDraw.Draw(sweep).polygon([(sx, 60), (sx + 50, 60), (sx - 60, 350), (sx - 110, 350)], fill=190)
        im.paste(WHITE, (0, 0), ImageChops.multiply(sweep, mask))
        im.alpha_composite(fg)
        dust = layer((255, 224, 160))
        d = ImageDraw.Draw(dust)
        for x, y0, r, phase in motes:  # poussières dorées qui s'élèvent
            y = (y0 - t * H) % H
            px = x + 10 * math.sin(2 * math.pi * (t + phase))
            a = int(120 + 110 * math.sin(2 * math.pi * (t * 2 + phase)))
            d.ellipse((px - r, y - r, px + r, y + r), fill=(255, 232, 176, max(0, a)))
        im.alpha_composite(dust)
        frames.append(im.convert('RGB').resize((int(W * SCALE), int(H * SCALE)), Image.LANCZOS))

    if still:
        frames[0].save(out, 'PNG', compress_level=1)
        return

    # Palette commune à toutes les images pour éviter le scintillement
    fw, fh = frames[0].size
    sample = Image.new('RGB', (fw * 2, fh + 60))
    sample.paste(frames[0], (0, 0))
    sample.paste(frames[FRAMES // 2], (fw, 0))
    # réserve des teintes aux couleurs de rang, sinon le ciel orange les délave
    swatch = ImageDraw.Draw(sample)
    for i, color in enumerate(RANKS.values()):
        swatch.rectangle((i * fw // 3, fh, (i + 1) * fw // 3 - 1, fh + 59), fill=color)
    palette = sample.quantize(255, method=Image.Quantize.MEDIANCUT)
    frames = [f.quantize(palette=palette, dither=Image.Dither.NONE) for f in frames]
    frames[0].save(out, 'GIF', save_all=True, append_images=frames[1:], duration=170, loop=0, disposal=1)

if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as fh:
        render(json.load(fh), sys.argv[2])
