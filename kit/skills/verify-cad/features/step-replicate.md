# STEP replicate

The live part recreates the STEP solid as a parameterized FeatureScript feature.

## Sub-features

- Envelope, hole sizes, and named parameters match the STEP summary.
- Geometry overlap with the reference.

## How to get to it (user POV)

Benson attaches a `.step` or `.stp` file and asks for the same part in Onshape, editable.

## Driving it with the kit CLI

```bash
node /workspace/archimedes-grok/kit/archimedes.ts check --doc <documentUrl> --compare-reference <original.step> --mode replicate --run <run>
```

That one call is the whole pass. If `build --reference` just made the part, its `check` and `comparison` are this pass; do not run them again. The comparison is under `comparison`. Use `compare-step` only when the comparison was not already run. `comparison.liveStep` is the exported STEP path, and `referenceGeometry` and `liveGeometry` hold the solid measurements (bounding box, thickness, holes, cylinders, profiles) for the envelope and hole checks.

## Proof

PASS only when all hold:

- The live envelope, hole sizes, and named parameters match the STEP summary in inches.
- `compare-step` reports `ok: true` (overlap ratio at least 0.98 and the same solid count), allowing a rigid move.
- The finished artifact is the rendered FeatureScript feature, not a raw STEP import.

FAIL when the envelope or hole sizes do not match, named parameters omit sizes the summary provided, a named parameter is unused, the overlap is below the threshold, or raw STEP was treated as the finished part.

## Gotchas

- If `compare-step` fails to export or read a solid, it is not a pass. Fall back to the envelope and hole comparison and say the geometry comparison was unavailable.
- A reference STEP with no solid (some tiny fixtures, such as `fixtures/box.step`) cannot be compared geometrically. `compare-step` then exits 0 with `ok: null`, `comparison: "unavailable"`, and `referenceSummary` plus `liveSummary` from `summarize-step`. Grade the envelope and hole sizes from those summaries, and record that the geometry comparison was unavailable. Do not treat `ok: null` as a pass.
