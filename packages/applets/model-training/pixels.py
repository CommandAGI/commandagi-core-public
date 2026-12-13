"""What a pixel policy reads off a camera frame (docs/self-improvement.md § the pixel policy). Pure Python: the
poller's host has no numpy and no PIL.

- `jpeg_planes(data, crop)` decodes a baseline JPEG's components as screen-frames.js `jpegPlanes` does, step for step:
  every block's mean (its DC, no inverse DCT), and the samples of `crop` alone in full.
- `fit_encoder(frames)` finds where the frames differ (the cube's region), the background there (each sample's median
  over the frames) and the normalisation of the features.
- `features(encoder, planes)` is policy-loop.js `pixelFeatures`: the centroid of what differs from the background.
"""
import base64
import math
import statistics

ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
          35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63]
# COS[x * 8 + u] = C(u) / 2 * cos((2x + 1) u pi / 16): screen-frames.js's table.
COS = [(1 if u else math.sqrt(0.5)) / 2 * math.cos((2 * x + 1) * u * math.pi / 16) for x in range(8) for u in range(8)]
_tables = {}


def _huffman(bits, values):
    """A 16-bit lookup: the next 16 bits of the stream -> (code length, symbol)."""
    key = (tuple(bits), tuple(values))
    if key in _tables:
        return _tables[key]
    table = [None] * 65536
    code, k = 0, 0
    for length in range(1, 17):
        for _ in range(bits[length - 1]):
            lo = code << (16 - length)
            entry = (length, values[k])
            for i in range(lo, lo + (1 << (16 - length))):
                table[i] = entry
            code += 1
            k += 1
        code <<= 1
    _tables[key] = table
    return table


def jpeg_planes(data, crop=None):
    if data[:2] != b"\xff\xd8":
        raise ValueError("not a JPEG (no SOI)")
    quant, tables, frame, pos = {}, {}, None, 2
    while pos < len(data):
        if data[pos] != 0xFF:
            raise ValueError(f"a JPEG segment does not start with FF at {pos}")
        m = data[pos + 1]
        pos += 2
        if m == 0xFF:
            pos -= 1
            continue
        if m == 0x01 or 0xD0 <= m <= 0xD8:
            continue
        if m == 0xD9:
            break
        length = data[pos] << 8 | data[pos + 1]
        seg = data[pos + 2:pos + length]
        if m == 0xDB:
            i = 0
            while i < len(seg):
                wide, tid, q = seg[i] >> 4, seg[i] & 15, [0.0] * 64
                i += 1
                for k in range(64):
                    q[ZIGZAG[k]] = float(seg[i] << 8 | seg[i + 1] if wide else seg[i])
                    i += 2 if wide else 1
                quant[tid] = q
        elif m == 0xC4:
            i = 0
            while i < len(seg):
                key = ("a" if seg[i] >> 4 else "d") + str(seg[i] & 15)
                bits = list(seg[i + 1:i + 17])
                n = sum(bits)
                tables[key] = _huffman(bits, list(seg[i + 17:i + 17 + n]))
                i += 17 + n
        elif m in (0xC0, 0xC1):
            comps = [{"id": seg[6 + 3 * k], "h": seg[7 + 3 * k] >> 4, "v": seg[7 + 3 * k] & 15, "q": seg[8 + 3 * k]} for k in range(seg[5])]
            frame = {"height": seg[1] << 8 | seg[2], "width": seg[3] << 8 | seg[4], "comps": comps}
        elif 0xC2 <= m <= 0xCF and m not in (0xC4, 0xC8, 0xCC):
            raise ValueError("only baseline JPEG is read")
        elif m == 0xDD and (seg[0] << 8 | seg[1]):
            raise ValueError("a JPEG with restart intervals is not read")
        elif m == 0xDA:
            if frame is None:
                raise ValueError("a JPEG scan before its frame header")
            if seg[0] != len(frame["comps"]):
                raise ValueError("a JPEG scan of fewer components than its frame is not read")
            for k in range(seg[0]):
                c = next(x for x in frame["comps"] if x["id"] == seg[1 + 2 * k])
                c["dcT"], c["acT"] = tables["d" + str(seg[2 + 2 * k] >> 4)], tables["a" + str(seg[2 + 2 * k] & 15)]
            return _scan(data, pos + length, frame, quant, crop)
        pos += length
    raise ValueError("a JPEG with no scan")


def _scan(data, start, frame, quant, crop):
    # The entropy-coded bits up to the next marker, the stuffed 0x00 after each 0xFF dropped, then zeros.
    end = start
    while True:
        end = data.find(b"\xff", end)
        if end < 0 or end + 1 >= len(data) or data[end + 1] != 0:
            end = len(data) if end < 0 else end
            break
        end += 2
    raw = data[start:end].replace(b"\xff\x00", b"\xff")
    bits = (bin(int.from_bytes(raw, "big"))[2:].zfill(8 * len(raw)) if raw else "") + "0" * 32
    pos = 0

    hmax, vmax = max(c["h"] for c in frame["comps"]), max(c["v"] for c in frame["comps"])
    mcus_x, mcus_y = -(-frame["width"] // (8 * hmax)), -(-frame["height"] // (8 * vmax))
    if crop and (crop["x"] % (8 * hmax) or crop["y"] % (8 * vmax) or crop["width"] % (8 * hmax) or crop["height"] % (8 * vmax)):
        raise ValueError(f"a crop is whole MCUs of {8 * hmax}x{8 * vmax} pixels")
    comps = []
    for c in frame["comps"]:
        out = {"id": c["id"], "h": c["h"], "v": c["v"], "blocksW": mcus_x * c["h"], "blocksH": mcus_y * c["v"], "crop": None}
        out["dc"] = [0.0] * (out["blocksW"] * out["blocksH"])
        if crop:
            w, h = crop["width"] * c["h"] // hmax, crop["height"] * c["v"] // vmax
            out["crop"] = {"x": crop["x"] * c["h"] // hmax, "y": crop["y"] * c["v"] // vmax, "width": w, "height": h, "data": [0.0] * (w * h)}
        comps.append({**c, "out": out, "pred": 0, "qt": quant[c["q"]]})

    for my in range(mcus_y):
        for mx in range(mcus_x):
            for c in comps:
                dct, act, q, o = c["dcT"], c["acT"], c["qt"], c["out"]["crop"]
                for v in range(c["v"]):
                    for h in range(c["h"]):
                        bx, by = mx * c["h"] + h, my * c["v"] + v
                        full = o is not None and o["x"] <= bx * 8 < o["x"] + o["width"] and o["y"] <= by * 8 < o["y"] + o["height"]
                        ln, s = dct[int(bits[pos:pos + 16], 2)]
                        pos += ln
                        if s:
                            r = int(bits[pos:pos + s], 2)
                            pos += s
                            c["pred"] += r if r >= 1 << (s - 1) else r - (1 << s) + 1
                        c["out"]["dc"][by * c["out"]["blocksW"] + bx] = c["pred"] * q[0] / 8 + 128
                        coefs = [(0, c["pred"] * q[0])] if full and c["pred"] else []
                        k = 1
                        while k < 64:
                            ln, rs = act[int(bits[pos:pos + 16], 2)]
                            pos += ln
                            r, sz = rs >> 4, rs & 15
                            if not sz:
                                if r != 15:
                                    break
                                k += 16
                                continue
                            k += r
                            x = int(bits[pos:pos + sz], 2)
                            pos += sz
                            if full:
                                x = x if x >= 1 << (sz - 1) else x - (1 << sz) + 1
                                coefs.append((ZIGZAG[k], x * q[ZIGZAG[k]]))
                            k += 1
                        if not full:
                            continue
                        px = [128.0] * 64
                        for at, f in coefs:
                            u, w = at % 8, at >> 3
                            for y in range(8):
                                fy = f * COS[y * 8 + w]
                                row = y * 8
                                for x in range(8):
                                    px[row + x] += fy * COS[x * 8 + u]
                        width, d = o["width"], o["data"]
                        for y in range(8):
                            base = (by * 8 - o["y"] + y) * width + bx * 8 - o["x"]
                            for x in range(8):
                                d[base + x] = min(255.0, max(0.0, px[y * 8 + x]))
    return {"width": frame["width"], "height": frame["height"], "hmax": hmax, "vmax": vmax, "components": [c["out"] for c in comps]}


def _centroid(encoder, planes):
    crop, bg, level = encoder["crop"], [list(base64.b64decode(b)) for b in encoder["background"]], encoder["level"]
    comps, hmax, vmax = planes["components"], planes["hmax"], planes["vmax"]
    m = su = sv = 0.0
    for j in range(crop["height"]):
        for i in range(crop["width"]):
            d = 0.0
            for c, comp in enumerate(comps):
                o = comp["crop"]
                k = ((crop["y"] + j) * comp["v"] // vmax - o["y"]) * o["width"] + (crop["x"] + i) * comp["h"] // hmax - o["x"]
                d += abs(o["data"][k] - bg[c][k])
            w = d - level
            if w > 0:
                m += w
                su += w * (i + 0.5)
                sv += w * (j + 0.5)
    return m, su, sv


def features(encoder, planes):
    """policy-loop.js pixelFeatures."""
    if not encoder:
        return [0.0, 0.0]
    m, su, sv = _centroid(encoder, planes)
    if m < encoder["min_mass"]:
        return [0.0, 0.0]
    crop, mean, scale = encoder["crop"], encoder["mean"], encoder["scale"]
    return [(crop["x"] + su / m - mean[0]) / scale[0], (crop["y"] + sv / m - mean[1]) / scale[1]]


def fit_encoder(frames, level=30.0, min_mass=50.0, dc_level=20.0, margin=1):
    """The encoder of a set of frames (bytes): where they differ, at the MCU's block means, with `margin` MCUs round it;
    the background there; and the mean and spread of the features over the same frames."""
    if len(frames) < 3:
        raise ValueError(f"an encoder needs 3 frames or more, not {len(frames)}")
    grids = [jpeg_planes(f) for f in frames]
    g0 = grids[0]
    hmax, vmax = g0["hmax"], g0["vmax"]
    mcus_x, mcus_y = g0["components"][0]["blocksW"] // g0["components"][0]["h"], g0["components"][0]["blocksH"] // g0["components"][0]["v"]

    def cell(grid, mx, my):
        out = []
        for comp in grid["components"]:
            vals = [comp["dc"][(my * comp["v"] + v) * comp["blocksW"] + mx * comp["h"] + h] for v in range(comp["v"]) for h in range(comp["h"])]
            out.append(sum(vals) / len(vals))
        return out

    changed = []
    for my in range(mcus_y):
        for mx in range(mcus_x):
            cells = [cell(g, mx, my) for g in grids]
            med = [statistics.median(c[k] for c in cells) for k in range(len(cells[0]))]
            if max(sum(abs(c[k] - med[k]) for k in range(len(med))) for c in cells) > dc_level:
                changed.append((mx, my))
    if not changed:
        raise ValueError("the frames do not differ anywhere: nothing for a pixel policy to locate")
    x0 = max(0, min(c[0] for c in changed) - margin)
    x1 = min(mcus_x, max(c[0] for c in changed) + 1 + margin)
    y0 = max(0, min(c[1] for c in changed) - margin)
    y1 = min(mcus_y, max(c[1] for c in changed) + 1 + margin)
    crop = {"x": x0 * 8 * hmax, "y": y0 * 8 * vmax, "width": (x1 - x0) * 8 * hmax, "height": (y1 - y0) * 8 * vmax}
    planes = [jpeg_planes(f, crop) for f in frames]
    background = []
    for c in range(len(planes[0]["components"])):
        samples = [p["components"][c]["crop"]["data"] for p in planes]
        # Whole levels, as base64 of one byte a sample: the encoder rides in the train job's CAGI_ARGS.
        levels = bytes(min(255, max(0, int(math.floor(statistics.median(s[k] for s in samples) + 0.5)))) for k in range(len(samples[0])))
        background.append(base64.b64encode(levels).decode("ascii"))
    encoder = {"crop": crop, "background": background, "level": level, "min_mass": min_mass, "mean": [0.0, 0.0], "scale": [1.0, 1.0]}
    raw = [features(encoder, p) for p in planes]
    seen = [r for r, p in zip(raw, planes) if _centroid(encoder, p)[0] >= min_mass]
    if len(seen) < 3:
        raise ValueError(f"the cube stands out of the background in {len(seen)} frames: too few to normalise")
    for k in range(2):
        vals = [r[k] for r in seen]
        mu = sum(vals) / len(vals)
        encoder["mean"][k] = mu
        encoder["scale"][k] = max(1.0, math.sqrt(sum((v - mu) ** 2 for v in vals) / len(vals)))
    encoder["frames"] = len(frames)
    return encoder, planes
