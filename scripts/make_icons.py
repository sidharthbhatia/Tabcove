import struct, sys, zlib

def inside(x, y, x0, y0, x1, y1, r):
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    dx = max(x0 + r - x, 0, x - (x1 - r))
    dy = max(y0 + r - y, 0, y - (y1 - r))
    return dx * dx + dy * dy <= r * r

MINT, SAGE, DEEP, FOAM = (214, 240, 224), (156, 207, 172), (120, 188, 163), (183, 226, 208)

def colour(x, y):  # coordinates on a 128x128 canvas: a cove cradling a tab
    c = None
    if inside(x, y, 4, 4, 124, 124, 28): c = MINT
    d2 = (x - 64) ** 2 + (y - 60) ** 2
    if y >= 60 and 34 ** 2 <= d2 <= 50 ** 2: c = SAGE                      # cove
    if (x - 22) ** 2 + (y - 60) ** 2 <= 64 or (x - 106) ** 2 + (y - 60) ** 2 <= 64: c = SAGE
    if inside(x, y, 41, 32, 66, 62, 7) or inside(x, y, 41, 44, 87, 78, 7): c = DEEP   # tab
    if inside(x, y, 50, 55, 78, 60, 2.5) or inside(x, y, 50, 66, 68, 71, 2.5): c = FOAM
    return c

def png(size, path, ss=8):
    raw = bytearray()
    for py in range(size):
        raw.append(0)
        for px in range(size):
            hits = []
            for j in range(ss):
                for i in range(ss):
                    c = colour((px + (i + .5) / ss) * 128 / size, (py + (j + .5) / ss) * 128 / size)
                    if c: hits.append(c)
            n = len(hits)
            rgb = [round(sum(h[k] for h in hits) / n) for k in range(3)] if n else [0, 0, 0]
            raw += bytes(rgb + [round(255 * n / (ss * ss))])
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
                + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b''))

for s in (16, 19, 32, 38, 48, 96, 128, 512):
    png(s, f'{sys.argv[1]}/icon-{s}.png', ss=4 if s > 128 else 8)
