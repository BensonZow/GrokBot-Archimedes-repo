# Feature map

One file per kind of CAD job. Every CAD job drives `onshape-part` and `sandbox-write`.

| Feature | When | File |
|---|---|---|
| Onshape part | every CAD job | `onshape-part.md` |
| Sandbox write | every CAD job | `sandbox-write.md` |
| Screenshot reference | the request includes an image or screenshot | `screenshot-reference.md` |
| STEP replicate | the request asks to recreate a STEP or STP file | `step-replicate.md` |
| STEP fit | the request asks for a part that fits or mates with a STEP or STP file | `step-fit.md` |

A surface with no feature file is a FAIL.

Shared FAIL rules: an assumed size that is baked, unnamed, or not stated in the reply; an assumption when the request forbade assumptions; missing live ids; a parent folder other than `AI-Sandbox`; a Feature Studio with no insert; baked dimensions.
