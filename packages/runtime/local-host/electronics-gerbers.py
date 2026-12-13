"""The Gerber readback of the electronics engineer (docs/eda-engineer.md § the Gerbers read back).

    python3 -I electronics-gerbers.py <our fab folder> <KiCad's gerber folder> <out folder>

Each of our Gerbers (`<stem>-F_Cu.gbr` …) is parsed and rendered by a Gerber viewer that is not ours (pygerber), and
KiCad's own plot of the same board (`kicad-cli pcb export gerbers --check-zones`, from the KiCad hand-off) is rendered
the same way. The two are put on one canvas by their extents and compared pixel for pixel: the share of the copper
(or mask, paste, silk, outline) that both draw, over what either draws. A layer reads back when the viewer parses it
(an empty layer too, where KiCad's is empty); it agrees with KiCad's when that share is at least 0.97 (silkscreen: our text is our own stroke
font, so its share is reported, not held). Prints JSON: one row per layer, and the composite picture of the board.
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageChops
from pygerber.gerberx3.api.v2 import GerberFile

DPMM = 20
HELD = ("F_Cu", "B_Cu", "In1_Cu", "In2_Cu", "F_Mask", "B_Mask", "F_Paste", "B_Paste", "Edge_Cuts")


def render(path, out):
    g = GerberFile.from_file(path).parse()
    info = g.get_info()
    g.render_raster(out, dpmm=DPMM)
    img = Image.open(out).convert("L").point(lambda v: 255 if v > 0 else 0)
    return img, (float(info.min_x_mm), float(info.max_y_mm), float(info.width_mm), float(info.height_mm))


def on_canvas(img, box, union):
    canvas = Image.new("L", (int(round(union[2] * DPMM)) + 2, int(round(union[3] * DPMM)) + 2), 0)
    canvas.paste(img, (int(round((box[0] - union[0]) * DPMM)), int(round((union[1] - box[1]) * DPMM))))
    return canvas


def count(img):
    return sum(1 for v in img.getdata() if v)


def main():
    ours, kicad, out = (Path(a) for a in sys.argv[1:4])
    out.mkdir(parents=True, exist_ok=True)
    rows = []
    for mine in sorted(ours.glob("*.gbr")):
        layer = mine.stem.split("-", 1)[1] if "-" in mine.stem else mine.stem
        row = {"layer": layer, "file": mine.name}
        try:
            a, abox = render(mine, out / f"ours-{layer}.png")
            row["parsed"] = True
            row["drawn"] = count(a) > 0
            row["extentMm"] = [round(abox[2], 3), round(abox[3], 3)]
        except Exception as e:  # the viewer refused the file: that is the readback's answer
            rows.append({**row, "parsed": False, "error": str(e)[:400], "ok": False})
            continue
        theirs = next(iter(sorted(kicad.glob(f"*-{layer}.gbr"))), None)
        if theirs is not None:
            try:
                b, bbox = render(theirs, out / f"kicad-{layer}.png")
                x0, y1 = min(abox[0], bbox[0]), max(abox[1], bbox[1])
                x1 = max(abox[0] + abox[2], bbox[0] + bbox[2])
                y0 = min(abox[1] - abox[3], bbox[1] - bbox[3])
                union = (x0, y1, x1 - x0, y1 - y0)
                ca, cb = on_canvas(a, abox, union), on_canvas(b, bbox, union)
                both = count(ImageChops.multiply(ca, cb).point(lambda v: 255 if v else 0))
                either = count(ImageChops.lighter(ca, cb))
                row["kicad"] = theirs.name
                row["agreement"] = round(both / either, 4) if either else 1.0
            except Exception as e:
                row["kicadError"] = str(e)[:400]
        held = layer in HELD
        row["held"] = held
        # An empty layer is a layer (no paste on a side with no parts): it reads back when KiCad's is empty too.
        row["ok"] = row["parsed"] and (not held or row.get("agreement", 0) >= 0.97)
        rows.append(row)
    # The board as a viewer draws our files: copper top over bottom, the outline on top.
    picture = None
    try:
        layers = {r["layer"]: Image.open(out / f"ours-{r['layer']}.png").convert("L") for r in rows if r.get("parsed")}
        boxes = {}
        for r in rows:
            if r.get("parsed"):
                g = GerberFile.from_file(ours / r["file"]).parse().get_info()
                boxes[r["layer"]] = (float(g.min_x_mm), float(g.max_y_mm), float(g.width_mm), float(g.height_mm))
        if "Edge_Cuts" in boxes:
            union = boxes["Edge_Cuts"]
            size = (int(round(union[2] * DPMM)) + 2, int(round(union[3] * DPMM)) + 2)
            rgb = Image.new("RGB", size, (16, 40, 24))
            for name, colour in (("B_Cu", (60, 90, 200)), ("F_Cu", (200, 120, 40)), ("F_Silkscreen", (235, 235, 235)), ("Edge_Cuts", (240, 220, 60))):
                if name in layers:
                    mask = on_canvas(layers[name], boxes[name], union)
                    rgb.paste(Image.new("RGB", size, colour), (0, 0), mask)
            picture = out / "board-from-gerbers.png"
            rgb.save(picture)
    except Exception as e:
        rows.append({"layer": "composite", "ok": False, "error": str(e)[:400]})
    print(json.dumps({"layers": rows, "picture": str(picture) if picture else None, "dpmm": DPMM}))


main()
