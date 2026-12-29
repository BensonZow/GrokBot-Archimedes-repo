# Read STEP

Use when the Onshape skill has a STEP or STP file and needs the compact inch geometry packet.

Run this one command:

```bash
node /workspace/archimedes-grok/kit/archimedes.ts summarize-step --file <path.step>
```

Do not read or paste raw STEP text. Do not write your own measurement scripts (CadQuery, Python, or otherwise). This command already measures the solid with CadQuery.

The packet is in inches and has `"reader": "cadquery"`. For each solid it gives:

- `bboxIn`: the true solid bounding box (min, max, size). Use this for overall size.
- `volumeIn3`, and `thicknessIn` when two large opposite planar faces define a plate thickness.
- `cylinders`: radius, diameter, `origin` at the start of the axis extent, axis, `extentStart`, `extentEnd`, length, sweep, and whether the face is concave.
- `holes`: through or round holes from full concave cylinders, with center, diameter, and axis.
- `planes`: normal, a point on the plane, and area.
- `profile`: outline edges of the main planar face (lines and arcs with centers and radii), plus inner loops. `profile.otherFaces` holds the largest planar faces facing other directions, so side features such as slots are included.

Large parts are capped; the packet says when a list was cut.

If CadQuery is unavailable or the file has no solid, the command falls back to the old text parser and returns `"reader": "text"` with `fallbackReason`. A text bounding box can include STEP reference points, and text holes have no centers, so treat those sizes as hints.

Save the packet in the run folder so verify-cad can use it. `compare-step` also returns these measurements as `referenceGeometry` and `liveGeometry`.

The request decides whether the FeatureScript replicates the STEP or builds a part that fits it. Mating sizes for a fit come from this packet. The STEP solid itself is not the finished FeatureScript part.

If `summarize-step` fails or the file exceeds the 1 MiB cap, say so and do not invent geometry.
