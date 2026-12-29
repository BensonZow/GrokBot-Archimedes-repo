# Archimedes kit

Read this file on every CAD request. It is the entry point for building and verifying Onshape parts.

- CLI: `node /workspace/archimedes-grok/kit/archimedes.ts <command> [options]` (`help` lists every command)
- Skills: `/workspace/archimedes-grok/kit/skills/`
- Runs and evidence: `/workspace/archimedes-grok/runs/<run>/`
- Credentials: `ONSHAPE_ACCESS_KEY` and `ONSHAPE_SECRET_KEY` from the environment. Base URL is `https://cad.onshape.com`, folder is `AI-Sandbox`. Never print key values.
- All Onshape access is REST with those keys. There is no FeatureScript MCP.

## Workflow

1. Pick a run id `<YYYYMMDD-HHMM>-<short-name>` and make `/workspace/archimedes-grok/runs/<run>/`.
2. Read the inputs. Images: `skills/read-screenshot.md`. STEP: `skills/read-step.md` (one `summarize-step` call; do not write measurement scripts).
3. Build with `skills/onshape-part.md`. A new part is one `build` call.
4. Prove it with `skills/verify-cad/SKILL.md`. `build` already ran that verification pass, so read its result instead of running `check` again. If it fails, fix in place and re-verify at most 2 times.
5. Reply with short text: the document link, named parameters and values, and any assumed sizes. No images.

## New part

Write `/workspace/archimedes-grok/runs/<run>/feature.fs` and the parameter values, then build once:

```bash
CLI="node /workspace/archimedes-grok/kit/archimedes.ts"
$CLI build --name "bracket" --file /workspace/archimedes-grok/runs/<run>/feature.fs --params '{"width":"3 in","height":"1.5 in","thickness":"0.25 in"}' --run <run>
# STEP job: add the reference so the same call also compares
$CLI build --name "bracket" --file /workspace/archimedes-grok/runs/<run>/feature.fs --params /workspace/archimedes-grok/runs/<run>/params.json --reference <original.step> --mode replicate --run <run>
```

`build` validates the FeatureScript and parameters first. If they are bad it refuses and creates nothing. Otherwise it resolves `AI-Sandbox` once, creates the document, writes the Feature Studio, inserts the feature, and runs the verification pass (`check`, plus `compare-step` when `--reference` is given). `--params` takes JSON or a JSON file path; `--params-file` and repeated `--param name=expr` also work.

On success it returns `stage: "done"`, the document URL and ids, and the check (and comparison). On failure it returns `ok: false`, the `stage` that failed (`validate`, `status`, `create`, `write-fs`, `insert`, `check`, or `compare-step`), and whatever ids exist. Fix that document in place. Do not run `build` again for the same part, because that creates a second document.

- `validate` (`needsUser: false`): local syntax/semantic checks or parameter guards failed and nothing was created. Fix `feature.fs` or parameters and recheck/retry (at most 2 fix attempts).
- `write-fs`, `insert`, or `check` with `needsUser: true`: local checks passed and the code was written/committed, but Onshape failed to compile, insert, or regenerate a valid solid (non-OK feature status, 0 bodies, or unexpected extra bodies). **Stop the run without auto-fixing** and ask Benson to inspect the document link, sharing the stage, feature status, body count, and notices. If Benson replies with a correction, edit that same document in place.
- `check` or `compare-step` with `needsUser: false`: the part rendered OK in Onshape, but has a requirement gap (e.g. STEP overlap below threshold, missing/unused parameter). Fix in place with `write-fs --fs` and `update-feature`, then re-check (at most 2 fix attempts).

## Change an existing part

Only when Benson asks to change the part just made or gives a link, and only if it is in `AI-Sandbox`. Use the individual commands, not `build`.

```bash
$CLI open --doc <url or documentId>          # continue only if "sandbox": true
$CLI write-fs --doc <url> --fs <featureStudioElementId> --file /workspace/archimedes-grok/runs/<run>/feature.fs
$CLI update-feature --doc <url> --feature-id <featureId> --param thickness "0.375 in"
$CLI check --doc <url> --run <run>
```

`update-feature` replaces the inserted feature in place and points it at the current Feature Studio version. Parameters you omit keep their current values. `insert` refuses to add a second copy of a feature that is already inserted.

## Verification

One pass. `check` reports what `status` and `open` used to add afterwards: sandbox parent, document name, Feature Studios, inserted custom features, source parameters, insert count, feature status, stale namespace, and bodies. Do not follow it with `status` or `open`.

For a STEP job, either pass `--reference` to `build`, or run one `check` with the comparison included:

```bash
$CLI check --doc <documentUrl> --expect width --compare-reference <original.step> --mode replicate --run <run>
$CLI compare-step --reference <original.step> --doc <documentUrl> --mode replicate --run <run>   # only if the comparison was not already run
$CLI shaded-view --doc <documentUrl> --views isometric,front,top --run <run>   # screenshot jobs; private evidence, never attached
$CLI summarize-step --file <path.step>
```

`compare-step` exports the live part once. Its `liveStep` field is that exported STEP path, and `referenceGeometry` and `liveGeometry` are the same measurements `summarize-step` returns, so no second export or measurement is needed.

## Guards in the CLI

- `lint-fs --file <path.fs>` runs the local FeatureScript checker (`fscript` strict syntax parser + FRCDesignApp semantic checker against `std`) offline. Hard errors (syntax, undefined `std` symbols, missing imports) block with exact `line:col`; warnings (style, unused imports) do not block. If the checker itself is missing or crashes, it fails loudly with a fix hint.
- `write-fs` and `build` run the local FeatureScript checker plus baked-dimension and `defineFeature` guards before any Onshape call.
- `write-fs` and `build` refuse a malformed custom feature declaration before touching Onshape: `defineFeature` not written as `export const <name> = defineFeature(function(...)`, a missing `(` after `defineFeature`, or a `defineFeature(...)` call that is never closed with `});`. The error names the line and the fix.
- `check` reports a named parameter that is unused in the feature body as a gap. `write-fs` still writes it, as the original Archimedes did.
- `insert`, `update-feature`, and `build` refuse empty parameter lists or blank values.
- Every write, and `open`, checks that the document's parent folder is `AI-Sandbox`.
- The HTTP layer only sends GET and POST, so the kit cannot delete documents, elements, or features.
- `write-fs` without `--fs` refuses to add a second Feature Studio to a document that already has one.

## Compile feedback

Working example of a complete feature ending with `});`: `examples/hubbed-spur-gear.fs`.

`write-fs` and `build` pin FeatureScript to version `2960`, rewriting the `FeatureScript <n>;` header and `onshape/std` import versions to `2960` / `2960.0` consistently before writing. After writing, they check `featurespecs`. If Onshape still fails to compile, insert, or regenerate after local checks passed, the CLI returns `needsUser: true` with the document URL, stage, feature status, and notices so Archimedes stops and hands off to Benson rather than guessing at Onshape engine errors.

## Output

Every command prints JSON and exits 0 when `ok` is true, 1 otherwise. A guard refusal returns `"refused": true` with `errors`.
