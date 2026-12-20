"""Generate simple isometric-cube PNG icons (no dependencies)."""
import struct, zlib, sys, os

def png(w, h, rgba):
    raw = b''.join(b'\x00' + bytes(rgba[y*w*4:(y+1)*w*4]) for y in range(h))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')

def inside(px, py, poly):
    c = False
    for i in range(len(poly)):
        x1, y1 = poly[i]; x2, y2 = poly[i-1]
        if (y1 > py) != (y2 > py) and px < (x2-x1)*(py-y1)/(y2-y1) + x1: c = not c
    return c

def icon(n):
    s = 4  # supersample
    N = n * s
    c, r = N/2, N*0.46
    import math
    pts = [(c + r*math.cos(math.radians(a)), c + r*math.sin(math.radians(a))) for a in (-90, -30, 30, 90, 150, 210)]
    ctr = (c, c)
    top   = [pts[0], pts[1], ctr, pts[5]]
    right = [pts[1], pts[2], pts[3], ctr]
    left  = [pts[5], ctr, pts[3], pts[4]]
    faces = [(top, (138, 180, 248)), (right, (26, 115, 232)), (left, (66, 133, 244))]
    out = [0] * (n*n*4)
    for y in range(n):
        for x in range(n):
            acc = [0, 0, 0, 0]
            for sy in range(s):
                for sx in range(s):
                    px, py = x*s + sx + .5, y*s + sy + .5
                    for poly, col in faces:
                        if inside(px, py, poly):
                            acc[0] += col[0]; acc[1] += col[1]; acc[2] += col[2]; acc[3] += 255
                            break
            k = s*s
            a = acc[3] / k
            i = (y*n + x) * 4
            if a:
                out[i:i+4] = [int(acc[0]*255/acc[3]), int(acc[1]*255/acc[3]), int(acc[2]*255/acc[3]), int(a)]
    return png(n, n, out)

d = sys.argv[1]
for n in (16, 32, 48, 128):
    open(os.path.join(d, f'icon{n}.png'), 'wb').write(icon(n))
