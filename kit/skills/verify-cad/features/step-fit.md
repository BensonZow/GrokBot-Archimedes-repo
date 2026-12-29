# STEP fit

A new parameterized part whose mating sizes fit the STEP solid.

## Sub-features

- Mating diameters and envelope sizes taken from the STEP summary.
- The STEP solid itself is not the new part.

## How to get to it (user POV)

Benson attaches a STEP file and asks for a part that fits, mates with, or mounts to it.

## Driving it with the kit CLI

```bash
node /workspace/archimedes-grok/kit/archimedes.ts check --doc <documentUrl> --compare-reference <original.step> --mode fit --run <run>
```

Fit mode reports both shapes' solids, volume, and bounding box. Compare the mating sizes in the live named parameters and the STEP summary.

That one call is the whole pass. If `build --reference` just made the part, its `check` and `comparison` are this pass; do not run them again. The comparison is under `comparison`. Use `compare-step` only when the comparison was not already run. `comparison.liveStep` is the exported STEP path, and `referenceGeometry` and `liveGeometry` hold the solid measurements (bounding box, thickness, holes, cylinders, profiles) for the envelope and hole checks.

## Proof

PASS only when all hold:

- Mating sizes on the new rendered part match the STEP summary.
- The output is a new parameterized FeatureScript feature.
- The STEP solid itself is not claimed as the new part.

FAIL when a mating diameter or envelope size does not match the summary, the imported STEP is claimed as the finished part, or named parameters for the mate are missing.

## Gotchas

- Fit mode never returns a pass by itself (`ok: null`). The judgment comes from the mating sizes.
- If the reference STEP has no solid, `compare-step` returns `ok: null` with `comparison: "unavailable"` and the `summarize-step` packets `referenceSummary` and `liveSummary`. Use those for the mating sizes.
