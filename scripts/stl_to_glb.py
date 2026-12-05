#!/usr/bin/env python3
"""Convert the Curiosity rover STL into the GLB the drive mode loads.

    python3 scripts/stl_to_glb.py scripts/source/Curiosity_Rover.stl public/models/curiosity.glb

Download the STL into scripts/source/ first (it is not kept in git).

Source model: "Curiosity Rover.stl" by Fac-tory-o, own work, CC BY-SA 4.0,
via Wikimedia Commons: https://commons.wikimedia.org/wiki/File%3ACuriosity%20Rover.stl
The GLB is a derivative and stays CC BY-SA 4.0.

What changes:
- axes: the STL is Z-up with the arm reaching toward -Y. The GLB is written in
  the frame RoverDrive uses directly (loaded with upAxis Z, forwardAxis X, so
  Cesium applies no correction): +X right, +Y forward, +Z up. That is a 180°
  turn about Z, so the winding is kept.
- scale: x0.5 gives a ~3 m track and a ~2 m mast, close to the real rover.
- origin: centred between the wheels, wheels touching z = 0.
- normals: STL has only face normals; corners are smoothed where neighbouring
  faces are within CREASE degrees, hard elsewhere, then deduplicated.
"""
import json
import struct
import sys

import numpy as np

SCALE = 0.5
CREASE = 35.0


def read_stl(path):
    b = open(path, 'rb').read()
    n = struct.unpack('<I', b[80:84])[0]
    if 84 + 50 * n != len(b):
        sys.exit('only binary STL is supported')
    dt = np.dtype([('n', '<f4', 3), ('v', '<f4', (3, 3)), ('a', '<u2')])
    return np.frombuffer(b, dt, count=n, offset=84)['v'].astype(np.float64)  # (n, 3, 3)


def main(src, dst):
    tri = read_stl(src)
    # STL (X, Y, Z) -> (right, forward, up) = (-X, -Y, Z)
    tri = tri * np.array([-1.0, -1.0, 1.0])
    pts = tri.reshape(-1, 3)
    wheels = pts[pts[:, 2] < pts[:, 2].min() + 0.3]
    centre = (wheels.min(0) + wheels.max(0)) / 2
    centre[2] = pts[:, 2].min()
    tri = (tri - centre) * SCALE

    # face normals (area-weighted for the average, unit for the crease test)
    fn = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    area = np.linalg.norm(fn, axis=1, keepdims=True)
    keep = area[:, 0] > 1e-12
    tri, fn, area = tri[keep], fn[keep], area[keep]
    fu = fn / area

    pos = tri.reshape(-1, 3)
    key = np.round(pos / 1e-5).astype(np.int64)
    _, pid, = np.unique(key, axis=0, return_inverse=True)[:2]
    pid = pid.reshape(-1)
    acc = np.zeros((pid.max() + 1, 3))
    np.add.at(acc, pid, np.repeat(fn, 3, axis=0))
    acc /= np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-12)
    corner_face = np.repeat(fu, 3, axis=0)
    smooth = acc[pid]
    use_smooth = (smooth * corner_face).sum(1) > np.cos(np.radians(CREASE))
    nrm = np.where(use_smooth[:, None], smooth, corner_face)

    # dedupe (position, normal)
    vk = np.concatenate([key, np.round(nrm * 1000).astype(np.int64)], axis=1)
    _, first, inv = np.unique(vk, axis=0, return_index=True, return_inverse=True)
    inv = inv.reshape(-1)
    P = pos[first].astype(np.float32)
    N = nrm[first]
    N = (N / np.linalg.norm(N, axis=1, keepdims=True)).astype(np.float32)
    I = inv.astype(np.uint32)
    print(f'{len(tri)} triangles, {len(P)} vertices, size {P.max(0) - P.min(0)} m')

    def pad(b, fill=b'\0'):
        return b + fill * (-len(b) % 4)

    pb, nb, ib = P.tobytes(), N.tobytes(), I.tobytes()
    bin_ = pad(pb) + pad(nb) + pad(ib)
    o_n = len(pad(pb))
    o_i = o_n + len(pad(nb))
    gltf = {
        'asset': {
            'version': '2.0',
            'generator': 'mars-explorer stl_to_glb.py',
            'copyright': '"Curiosity Rover.stl" by Fac-tory-o, CC BY-SA 4.0, via Wikimedia Commons',
        },
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [{'mesh': 0, 'name': 'Curiosity'}],
        'meshes': [{'primitives': [{'attributes': {'POSITION': 0, 'NORMAL': 1}, 'indices': 2, 'material': 0}]}],
        'materials': [{
            'name': 'rover',
            'pbrMetallicRoughness': {'baseColorFactor': [0.78, 0.76, 0.72, 1], 'metallicFactor': 0.35, 'roughnessFactor': 0.55},
            'doubleSided': True,
        }],
        'buffers': [{'byteLength': len(bin_)}],
        'bufferViews': [
            {'buffer': 0, 'byteOffset': 0, 'byteLength': len(pb), 'target': 34962},
            {'buffer': 0, 'byteOffset': o_n, 'byteLength': len(nb), 'target': 34962},
            {'buffer': 0, 'byteOffset': o_i, 'byteLength': len(ib), 'target': 34963},
        ],
        'accessors': [
            {'bufferView': 0, 'componentType': 5126, 'count': len(P), 'type': 'VEC3',
             'min': P.min(0).tolist(), 'max': P.max(0).tolist()},
            {'bufferView': 1, 'componentType': 5126, 'count': len(N), 'type': 'VEC3'},
            {'bufferView': 2, 'componentType': 5125, 'count': len(I), 'type': 'SCALAR'},
        ],
    }
    js = pad(json.dumps(gltf, separators=(',', ':')).encode(), b' ')
    out = struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(bin_))
    out += struct.pack('<II', len(js), 0x4E4F534A) + js
    out += struct.pack('<II', len(bin_), 0x004E4942) + bin_
    open(dst, 'wb').write(out)
    print(f'wrote {dst} ({len(out) / 1e6:.1f} MB)')


if __name__ == '__main__':
    main(*sys.argv[1:3])
