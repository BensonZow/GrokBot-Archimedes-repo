---
name: verify-cad
description: Use after an Onshape part claims done, to prove the live part in AI-Sandbox against Benson's request before replying. Covers Onshape parts, screenshot references, STEP replicates, STEP fits, and sandbox-write refusal.
---

# Verify CAD work

Prove the live Onshape part. The live document is the only measurement. The feature file is the only proof recipe. This skill replaces the old completion step: run it after every CAD write, before the chat reply.

Verification reads. It does not create a second document, and it never deletes anything. Fixes happen in `onshape-part`, not inside the proof.

## Launch

Take Benson's original request for this part, as written, including any "do not assume" instruction. Do not replace it with a later paraphrase.

Pick a run id: `<YYYYMMDD-HHMM>-<short-name>`. The run folder is `/workspace/archimedes-grok/runs/<run>/`. Put `feature.fs`, the STEP packet, and the screenshot packet there.

Identify the matching features from `features/README.md`. Every CAD job includes `onshape-part` and `sandbox-write`. Add `screenshot-reference`, `step-replicate`, or `step-fit` when the request has that input. Load each matching feature file. A surface with no feature file is a FAIL. When more than one applies, keep the strictest result.

## Doctor

`build` checks readiness itself and reports `stage: "status"` if the keys are missing or `AI-Sandbox` does not resolve. For a part made by `build`, or after an edit, do not run `status` or `open` again: `check` reports the sandbox parent, document name, Feature Studios, and inserted features.

Only when verifying a document that was not just built or checked, and readiness is in doubt, run `status`. Ready means `ok: true`. If it is not ok, the proof fails with that error.

## Drive

The verification pass is one command. Do not follow it with `status`, `open`, a second `check`, or a second export.

1. If the part was just made with `build` and `build` returned `stage: "done"` or failed at `check` or `compare-step`, its `check` (and `comparison`) is the pass. Grade that. Do not run `check` again.
2. Otherwise, including after a fix, run one live check, passing every named parameter the geometry job used. For a STEP job include the comparison in the same call:

```bash
node /workspace/archimedes-grok/kit/archimedes.ts check --doc <documentUrl> --expect <name> --expect <name> --run <run>
node /workspace/archimedes-grok/kit/archimedes.ts check --doc <documentUrl> --compare-reference <original.step> --mode replicate --run <run>
```

3. Follow each matching feature file's "Driving it" steps. `shaded-view` is for screenshot jobs. Run `compare-step` separately only when the comparison was not already part of `build` or `check`.
4. Grade against the original request, the reference packets, and the `onshape-part` intent.

## Evidence

`check` and `compare-step` save their JSON in the run folder. `shaded-view` saves PNGs there. Also write `/workspace/archimedes-grok/runs/<run>/verdict.md`: the original request, the features driven, PASS or FAIL, each gap, and the evidence file paths.

A PASS needs every required live read to match its feature file. A summary with no live id is not evidence. The executor's own claim is not evidence.

## Cleanup

Nothing to tear down. Never delete the document, its elements, or its features to make a proof pass. Evidence stays in the run folder. Shaded views are private evidence: do not attach them to the reply.

## On failure

- If the result has `needsUser: true` (local syntax/semantic checks passed and code was committed, but Onshape failed to compile, insert, or regenerate a valid solid — non-OK feature status, 0 bodies, or unexpected extra bodies): **stop immediately without auto-fixing** and ask Benson to inspect the document, sharing the document link, stage, feature status, body count, and any notices. Do not say the part is done. If Benson replies with a correction, edit that same document in place.
- If the result has `needsUser: false` (the part rendered OK in Onshape, but missed a requirement such as STEP overlap below threshold or a missing/unused parameter): go back to `onshape-part`, fix the gap in the same document (`write-fs --fs`, then `update-feature`), and re-verify at most 2 times. If it still fails, reply with the document link and the remaining gaps, and do not say the part is done.

Reply about the part itself. Do not mention verify-cad or a verdict unless Benson asks about verification.

## Helpers

All helpers are subcommands of `node /workspace/archimedes-grok/kit/archimedes.ts`. Run `help` for the full list.

- `lint-fs --file <path.fs>`: local FeatureScript syntax + `std` semantic check (offline, no Onshape calls).
- `status`: read-only readiness.
- `open --doc <url|id>`: document ids, Feature Studios, inserted custom features, and whether the document is in `AI-Sandbox`.
- `build`: a new part. Its result already includes this verification pass.
- `check --doc <url|id> [--fs <id>] [--expect <name> ...] [--compare-reference <file.step> [--mode replicate|fit]] --run <run>`: the whole live pass in one call: sandbox parent, document name, Feature Studios, inserted custom features, Feature Studio source and named parameters, inserted feature, parameter values, feature status and notices, stale Feature Studio version, duplicate inserts, body count, and optionally the STEP comparison.
- `compare-step --reference <file.step> --doc <url|id> --mode replicate|fit --run <run>`: exports the live Part Studio to STEP once and compares it with the reference in CadQuery. `liveStep` is the exported STEP path. `referenceGeometry` and `liveGeometry` are the `summarize-step` measurements.
- `shaded-view --doc <url|id> [--views isometric,front,top] --run <run>`: saves shaded views for private comparison.
- `summarize-step --file <path.step>`: the compact inch packet measured from the solid. Do not write separate measurement scripts.
