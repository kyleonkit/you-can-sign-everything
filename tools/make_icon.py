"""Generate the app icon: a yellow PDF document with "PDF" on it and a signature stroke.

    python tools/make_icon.py      -> build/icon.png (1024), build/icon.ico (16-256), renderer/logo.png (256)
"""
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 1024
YELLOW = (255, 192, 0, 255)
FOLD = (201, 143, 0, 255)
INK = (26, 20, 0, 255)
SIG = (11, 31, 102, 255)


def font(size):
    for f in ('seguibl.ttf', 'segoeuib.ttf', 'arialbd.ttf'):
        try:
            return ImageFont.truetype(os.path.join(os.environ.get('WINDIR', r'C:\Windows'), 'Fonts', f), size)
        except OSError:
            pass
    return ImageFont.load_default()


def draw_icon():
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    # page: 120..904 wide, 40..984 tall, folded top-right corner
    x1, y1, x2, y2, r, fold = 150, 40, 874, 984, 70, 230
    page = Image.new('L', (S, S), 0)
    pd = ImageDraw.Draw(page)
    pd.rounded_rectangle((x1, y1, x2, y2), r, fill=255)
    pd.polygon([(x2 - fold, y1 - 2), (x2 + 2, y1 - 2), (x2 + 2, y1 + fold)], fill=0)  # cut corner
    # soft shadow
    sh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    sh.paste((0, 0, 0, 70), (12, 18), page)
    im = Image.alpha_composite(im, sh)
    body = Image.new('RGBA', (S, S), YELLOW)
    im.paste(body, (0, 0), page)
    d = ImageDraw.Draw(im)
    # fold flap
    flap = Image.new('L', (S, S), 0)
    ImageDraw.Draw(flap).polygon([(x2 - fold, y1), (x2, y1 + fold), (x2 - fold + 40, y1 + fold), (x2 - fold, y1 + fold - 40)], fill=255)
    flap.paste(0, (0, 0), Image.eval(page, lambda v: 255 - v))  # keep the flap inside the page outline
    im.paste(Image.new('RGBA', (S, S), FOLD), (0, 0), flap)
    d = ImageDraw.Draw(im)
    # "PDF"
    f = font(300)
    tw = d.textlength('PDF', font=f)
    d.text(((S - tw) / 2, 330), 'PDF', font=f, fill=INK)
    # signature stroke under the text
    pts = []
    import math
    for i in range(0, 101):
        t = i / 100
        x = 250 + t * 520
        y = 800 - math.sin(t * math.pi * 3.2) * 55 * (1 - t * 0.4) - t * 40
        pts.append((x, y))
    # smooth round-capped stroke: stamp discs densely along the curve (4x supersampled)
    big = Image.new('L', (S * 4, S * 4), 0)
    bd = ImageDraw.Draw(big)
    rr = 17 * 4
    for (ax, ay), (bx, by) in zip(pts, pts[1:]):
        n = max(1, int(math.hypot(bx - ax, by - ay) * 4 / 6))
        for k in range(n + 1):
            x = (ax + (bx - ax) * k / n) * 4
            y = (ay + (by - ay) * k / n) * 4
            bd.ellipse((x - rr, y - rr, x + rr, y + rr), fill=255)
    stroke = big.resize((S, S), Image.LANCZOS)
    im.paste(Image.new('RGBA', (S, S), SIG), (0, 0), stroke)
    return im


def main():
    os.makedirs(os.path.join(ROOT, 'build'), exist_ok=True)
    im = draw_icon()
    im.save(os.path.join(ROOT, 'build', 'icon.png'))
    im.resize((256, 256), Image.LANCZOS).save(
        os.path.join(ROOT, 'build', 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    im.resize((256, 256), Image.LANCZOS).save(os.path.join(ROOT, 'renderer', 'logo.png'))
    print('icon written')


if __name__ == '__main__':
    main()
