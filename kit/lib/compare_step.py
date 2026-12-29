"""Compare a reference STEP with a live part STEP. Prints JSON.

replicate: same solid, allowing a rigid move (tries the 24 axis-aligned rotations, aligns centroids).
fit: the live part is a new part that mates with the reference; reports both shapes' measurements only.
"""
import json
import sys

import cadquery as cq
from cadquery import importers
from OCP.BRepAlgoAPI import BRepAlgoAPI_Common
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps

MM_PER_INCH = 25.4


def volume(shape):
    g = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, g)
    return g.Mass()


def centroid(shape):
    g = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, g)
    return g.CentreOfMass()


def load(path):
    wp = importers.importStep(path)
    solids = wp.solids().vals()
    if not solids:
        raise ValueError(f"no solids in {path}")
    shape = cq.Compound.makeCompound(solids) if len(solids) > 1 else solids[0]
    bb = shape.BoundingBox()
    return {"solids": len(solids), "volumeMm3": volume(shape.wrapped), "bboxMm": [bb.xlen, bb.ylen, bb.zlen], "shape": shape}


def inch(values):
    return [round(v / MM_PER_INCH, 4) for v in values]


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def axis_rotations():
    axes = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
    return [(x, y) for x in axes for y in axes if abs(sum(a * b for a, b in zip(x, y))) == 0]


def best_iou(ref, live):
    va, vb = volume(ref.wrapped), volume(live.wrapped)
    if va <= 0 or vb <= 0:
        return None, None
    ca = centroid(ref.wrapped)
    best, best_rot = 0.0, None
    for x, y in axis_rotations():
        # Map the live shape's local frame so its axes land on x and cross(x, y).
        frame = cq.Location(cq.Plane(origin=(0, 0, 0), xDir=x, normal=cross(x, y)))
        moved = live.moved(frame.inverse)
        cm = centroid(moved.wrapped)
        moved = moved.translate((ca.X() - cm.X(), ca.Y() - cm.Y(), ca.Z() - cm.Z()))
        vi = volume(BRepAlgoAPI_Common(ref.wrapped, moved.wrapped).Shape())
        union = va + vb - vi
        iou = vi / union if union > 0 else 0.0
        if iou > best:
            best, best_rot = iou, {"xDir": list(x), "yDir": list(y)}
    return round(best, 4), best_rot


def main():
    reference, live, mode = sys.argv[1], sys.argv[2], sys.argv[3]
    a = load(reference)
    b = load(live)
    result = {
        "mode": mode,
        "reference": {"solids": a["solids"], "volumeIn3": round(a["volumeMm3"] / MM_PER_INCH**3, 5), "bboxIn": inch(a["bboxMm"])},
        "live": {"solids": b["solids"], "volumeIn3": round(b["volumeMm3"] / MM_PER_INCH**3, 5), "bboxIn": inch(b["bboxMm"])},
    }
    if mode == "replicate":
        iou, rot = best_iou(a["shape"], b["shape"])
        result["iou"] = iou
        result["bestRotation"] = rot
        result["volumeRatio"] = round(b["volumeMm3"] / a["volumeMm3"], 4) if a["volumeMm3"] > 0 else None
        result["ok"] = iou is not None and iou >= 0.98 and a["solids"] == b["solids"]
        result["threshold"] = "iou >= 0.98 and equal solid count"
    else:
        result["ok"] = None
        result["note"] = "fit mode reports measurements only; compare mating sizes against the reference summary and the request."
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # keep CLI output JSON
        print(json.dumps({"ok": False, "error": str(e)}))
        sys.exit(1)
