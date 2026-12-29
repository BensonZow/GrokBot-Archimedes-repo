"""Measure STEP solids with CadQuery. Prints one compact JSON packet in inches.

Usage: measure_step.py <file.step>
Exit 3 when the file loads but has no solid, 4 when CadQuery cannot load it.
"""
import json
import math
import sys

import cadquery as cq
from cadquery import importers
from OCP.BRepAdaptor import BRepAdaptor_Curve, BRepAdaptor_Surface
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.TopAbs import TopAbs_REVERSED

MM = 25.4
MAX_SOLIDS = 4
MAX_CYLINDERS = 40
MAX_PLANES = 24
MAX_EDGES = 60
MAX_HOLES = 40


def r(v):
    return round(v / MM, 5) + 0.0


def pt(p):
    return [r(p[0]), r(p[1]), r(p[2])]


def vec(v):
    return [round(v, 5) + 0.0 for v in v]


def volume(shape):
    g = GProp_GProps()
    BRepGProp.VolumeProperties_s(shape, g)
    return g.Mass()


def unit(v):
    m = math.sqrt(sum(x * x for x in v))
    return tuple(x / m for x in v) if m else v


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def canonical_axis(a):
    # Same line direction regardless of face orientation sign.
    for x in a:
        if abs(x) > 1e-9:
            return tuple(-y for y in a) if x < 0 else tuple(a)
    return tuple(a)


def edge_info(e):
    t = e.geomType()
    d = {"type": t.lower(), "start": pt(e.startPoint().toTuple()), "end": pt(e.endPoint().toTuple())}
    if t == "CIRCLE":
        c = BRepAdaptor_Curve(e.wrapped).Circle()
        d["center"] = pt((c.Location().X(), c.Location().Y(), c.Location().Z()))
        d["radius"] = r(c.Radius())
        try:
            d["mid"] = pt(e.positionAt(0.5).toTuple())
        except Exception:
            pass
        if e.IsClosed():
            d["closed"] = True
    elif t not in ("LINE",):
        try:
            d["mid"] = pt(e.positionAt(0.5).toTuple())
        except Exception:
            pass
    return d


def face_normal(f):
    n = f.normalAt()
    return (n.x, n.y, n.z)


MAX_SIDE_PROFILES = 3


def face_profile(p):
    f = p["_face"]
    outer = [edge_info(e) for e in f.outerWire().Edges()]
    inner = [[edge_info(e) for e in w.Edges()] for w in f.innerWires()]
    out = {
        "planeNormal": p["normal"],
        "planePoint": p["point"],
        "outer": outer[:MAX_EDGES],
        "innerLoops": inner[:MAX_HOLES],
    }
    if len(outer) > MAX_EDGES:
        out["outerTruncated"] = len(outer)
    return out


def measure_solid(s, index):
    bb = s.BoundingBox()
    out = {
        "solid": index,
        "bboxIn": {
            "min": [r(bb.xmin), r(bb.ymin), r(bb.zmin)],
            "max": [r(bb.xmax), r(bb.ymax), r(bb.zmax)],
            "size": [r(bb.xlen), r(bb.ylen), r(bb.zlen)],
        },
        "volumeIn3": round(volume(s.wrapped) / MM**3, 5),
        "faceCount": len(s.Faces()),
    }
    cylinders = []
    planes = []
    for f in s.Faces():
        t = f.geomType()
        concave = f.wrapped.Orientation() == TopAbs_REVERSED
        if t == "CYLINDER":
            surf = BRepAdaptor_Surface(f.wrapped)
            c = surf.Cylinder()
            u0, u1, v0, v1 = surf.FirstUParameter(), surf.LastUParameter(), surf.FirstVParameter(), surf.LastVParameter()
            loc = (c.Location().X(), c.Location().Y(), c.Location().Z())
            ax = unit((c.Axis().Direction().X(), c.Axis().Direction().Y(), c.Axis().Direction().Z()))
            a = tuple(loc[i] + ax[i] * v0 for i in range(3))
            b = tuple(loc[i] + ax[i] * v1 for i in range(3))
            cylinders.append({
                "radius": r(c.Radius()),
                "diameter": r(2 * c.Radius()),
                "origin": pt(a),
                "axis": vec(canonical_axis(ax)),
                "extentStart": pt(a),
                "extentEnd": pt(b),
                "length": r(abs(v1 - v0)),
                "sweepDeg": round(math.degrees(u1 - u0), 2),
                "concave": concave,
                "_axis": ax,
                "_a": a,
                "_b": b,
            })
        elif t == "PLANE":
            n = face_normal(f)
            planes.append({
                "normal": vec(n),
                "point": pt(f.Center().toTuple()),
                "areaIn2": round(f.Area() / MM**2, 5),
                "_n": n,
                "_face": f,
            })

    # Holes: concave cylindrical faces that close on themselves (full 360 degrees).
    holes = []
    for c in cylinders:
        if c["concave"] and c["sweepDeg"] >= 359.5:
            mid = tuple((c["_a"][i] + c["_b"][i]) / 2 for i in range(3))
            holes.append({
                "center": pt(mid),
                "diameter": c["diameter"],
                "axis": c["axis"],
                "depth": c["length"],
                "from": c["extentStart"],
                "to": c["extentEnd"],
            })
    holes.sort(key=lambda h: -h["diameter"])

    # Thickness: distance between the largest planar face and the nearest parallel face facing the other way.
    thickness = None
    thickness_pair = None
    if planes:
        main = max(planes, key=lambda p: p["areaIn2"])
        best = None
        for p in planes:
            if p is main:
                continue
            if dot(p["_n"], main["_n"]) > -0.999:
                continue
            d = abs(dot(tuple(a - b for a, b in zip(p["_face"].Center().toTuple(), main["_face"].Center().toTuple())), main["_n"]))
            if d < 1e-6:
                continue
            # Largest opposite face, not the nearest: slot floors and steps are nearer than the far side.
            if best is None or p["areaIn2"] > best[1]["areaIn2"] + 1e-9:
                best = (d, p)
        if best:
            thickness = r(best[0])
            thickness_pair = [main["point"], best[1]["point"]]

    # Profile: outer wire and inner wires of the largest planar face, plus the matching opposite face is dropped.
    profile = None
    if planes:
        main = max(planes, key=lambda p: p["areaIn2"])
        f = main["_face"]
        outer = [edge_info(e) for e in f.outerWire().Edges()]
        inner = [[edge_info(e) for e in w.Edges()] for w in f.innerWires()]
        profile = face_profile(main)
        # Largest planar face in each other direction, so side features such as slots show up once.
        sides = []
        for p in planes:
            if abs(dot(p["_n"], main["_n"])) > 0.999:
                continue
            if any(abs(dot(p["_n"], q["_n"])) > 0.999 for q in sides):
                continue
            sides.append(p)
            if len(sides) == MAX_SIDE_PROFILES:
                break
        if sides:
            profile["otherFaces"] = [face_profile(p) for p in sides]

    def strip(d):
        return {k: v for k, v in d.items() if not k.startswith("_")}

    cylinders.sort(key=lambda c: -c["radius"])
    planes.sort(key=lambda p: -p["areaIn2"])
    out["cylinders"] = [strip(c) for c in cylinders[:MAX_CYLINDERS]]
    out["planes"] = [strip(p) for p in planes[:MAX_PLANES]]
    out["holes"] = holes[:MAX_HOLES]
    if thickness is not None:
        out["thicknessIn"] = thickness
        out["thicknessBetween"] = thickness_pair
    if profile:
        out["profile"] = profile
    truncated = {}
    if len(cylinders) > MAX_CYLINDERS:
        truncated["cylinders"] = len(cylinders)
    if len(planes) > MAX_PLANES:
        truncated["planes"] = len(planes)
    if truncated:
        out["truncated"] = truncated
    return out


def main():
    path = sys.argv[1]
    try:
        wp = importers.importStep(path)
    except Exception as e:
        print(json.dumps({"ok": False, "reason": "load-failed", "error": str(e)}))
        return 4
    solids = wp.solids().vals()
    if not solids:
        print(json.dumps({"ok": False, "reason": "no-solid"}))
        return 3
    result = {
        "ok": True,
        "reader": "cadquery",
        "outputUnits": "inch",
        "solidCount": len(solids),
        "solids": [measure_solid(s, i) for i, s in enumerate(solids[:MAX_SOLIDS])],
        "notes": [
            "Measured from the solid in CadQuery. Bounding box is the solid, not STEP reference points.",
            "Holes are concave cylindrical faces that sweep 360 degrees. Concave partial cylinders are slot ends or inside rounds.",
            "profile is the outline of the largest planar face; the opposite face is not repeated. profile.otherFaces holds the largest planar face in each other direction.",
            "thicknessIn is the distance from the largest planar face to the largest planar face facing the opposite way.",
        ],
    }
    if len(solids) > MAX_SOLIDS:
        result["solidsTruncated"] = len(solids)
    print(json.dumps(result, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
