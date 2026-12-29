# Onshape part

A parameterized custom feature, written in a Feature Studio and inserted in the Part Studio with real values.

## Sub-features

- Named parameters for every size the geometry job uses, including assumed gap-fill sizes.
- Insert with those parameter values.
- Edit of an existing sandbox document without stacked duplicates.

## How to get to it (user POV)

Benson asks for a part from text, dimensions, files, images, or STEP, or asks to change the part just made or a linked sandbox document. He opens the document link and sees the custom feature in Part Studio 1 with editable parameters.

## Driving it with the kit CLI

```bash
node /workspace/archimedes-grok/kit/archimedes.ts check --doc <documentUrl> --expect <name> --expect <name> --run <run>
```

If `build` just made the part, grade the `check` inside its result instead of running `check` again.

Read `source`, `sourceParameters`, `feature`, `insertedCount`, `bodyCount`, `documentName`, `featureStudios`, `insertedCustomFeatures`, and `gaps`. `check` is the whole pass; do not follow it with `status` or `open`.

## Proof

PASS only when all hold:

- `sandbox` is true.
- The source contains `defineFeature` and the named parameters from the request.
- Every named parameter is used in the feature body.
- Assumed gap-fill sizes, if any, are named parameters and are stated in the reply.
- The custom feature is inserted once, with values for those parameters.
- `feature.status` is `OK`.
- `bodyCount` is not 0.
- `gaps` is empty.

FAIL when live ids are missing, dimensions are baked, a named parameter is unused, an assumed size is baked, unnamed, or unstated, the request forbade assumptions and one was used, the feature is not inserted, it is inserted more than once, inserted parameters do not match the request, a tapped hole is a plain cut instead of native `hole()`, the status is not OK, or the live part cannot be read.

## Gotchas

- After a Feature Studio update, the inserted feature can still point at the old version. `check` reports it as stale; `update-feature` fixes it.
- `compiledFeatures` comes from `featurespecs` and may be null. Missing compile feedback is not a pass or a fail by itself; the feature status and notices decide.
