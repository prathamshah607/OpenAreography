#!/usr/bin/env python3
"""Convert the Phobos and Deimos map TIFFs into the JPEGs MarsMoons loads.

    python3 scripts/moon_textures.py scripts/source/mar1kuu2.tif scripts/source/mar2kuu2.tif public/moons

The TIFFs live in scripts/source/, which is not kept in git.

mar1 is Phobos (Mars I: Stickney crater left of centre, grooves), mar2 is
Deimos (Mars II). Each is a 1440 x 720 greyscale simple-cylindrical map,
centred on longitude 0 (the point facing Mars), east to the right, north up.
Cesium's EllipsoidGeometry puts s = 0 at longitude 0 (it measures from the
negated normal), so each map is rolled half a turn: longitude 0 at the left
edge, 180° in the middle. Browsers cannot show TIFF, hence JPEG.
The colour is applied in the renderer (MarsMoons), not here.

Repairs, so nothing shows as a line on the moon:
- the last column and last row of both maps are dark: copied from their
  neighbours (they would draw a seam down the far side and a dot at a pole);
- the Deimos map is a mosaic whose strips meet with brightness steps (rows
  160 and 560): each step is evened out per column, with the correction
  fading over RAMP rows either side, so detail is untouched, and the two
  pixel rows on the join are interpolated across.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

RAMP = 20
SEAMS = {'deimos': [160, 560]}


def level_seam(a, row):
    """Remove the brightness step between rows row-1 and row."""
    above = a[row - 6 : row].mean(0)
    below = a[row : row + 6].mean(0)
    # per-column step, smoothed along the row so craters at the seam do not leak
    k = np.ones(31) / 31
    step = np.convolve(np.pad(below - above, 15, mode='wrap'), k, mode='valid')
    w = np.linspace(0.5, 0, RAMP)[:, None]  # half the step each side, fading out
    a[row : row + RAMP] -= step * w
    a[row - RAMP : row] += step * w[::-1]
    # the strips' edges themselves are a pixel line: bridge them from the rows beyond
    a[row - 1] = a[row - 2] * 2 / 3 + a[row + 1] / 3
    a[row] = a[row - 2] / 3 + a[row + 1] * 2 / 3


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    phobos, deimos, out = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    out.mkdir(parents=True, exist_ok=True)
    for src, name in ((phobos, 'phobos'), (deimos, 'deimos')):
        a = np.asarray(Image.open(src).convert('L'), dtype=np.float64).copy()
        a[:, -1] = a[:, -2]
        a[-1, :] = a[-2, :]
        for row in SEAMS.get(name, []):
            level_seam(a, row)
        a = np.roll(a, a.shape[1] // 2, axis=1)  # longitude 0 to the left edge
        im = Image.fromarray(np.clip(a.round(), 0, 255).astype(np.uint8))
        dst = out / f'{name}.jpg'
        im.save(dst, quality=90, optimize=True)
        print(f'{src} -> {dst} {im.size}')


if __name__ == '__main__':
    main()
