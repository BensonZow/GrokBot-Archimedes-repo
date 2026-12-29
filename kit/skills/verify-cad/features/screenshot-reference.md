# Screenshot reference

The live part matches the screenshot packet and the request.

## Sub-features

- Stated or visible sizes kept as given.
- Missing sizes assumed only as named parameters with stated defaults.

## How to get to it (user POV)

Benson attaches a drawing or screenshot, sometimes with dimensions in text. He compares the Onshape part with the image.

## Driving it with the kit CLI

```bash
node /workspace/archimedes-grok/kit/archimedes.ts check --doc <documentUrl> --run <run>
node /workspace/archimedes-grok/kit/archimedes.ts shaded-view --doc <documentUrl> --views isometric,front,top --run <run>
```

Open the saved shaded views with native image viewing and compare them with the screenshot packet: envelope, hole and boss layout, proportions, and orientation.

## Proof

PASS only when all hold:

- Every stated or visible size used by the rendered part matches the screenshot packet or the request.
- Each assumed missing size is a named parameter, inserted with a default, and stated in the reply.
- Visible holes, bosses, and envelope sizes are named parameters used by the body.
- The request did not forbid assumptions.
- The shaded views match that packet plus the stated assumptions.

FAIL when a stated or visible size was replaced, an assumed size is baked, unnamed, or unstated, a named hole or envelope parameter is unused, the request forbade assumptions and one was used, the live named parameters contradict the packet, or the screenshot packet is missing.

## Gotchas

- Shaded views are private evidence. Do not attach them to the reply.
- Sizes come from the pixels, never from a filename.
