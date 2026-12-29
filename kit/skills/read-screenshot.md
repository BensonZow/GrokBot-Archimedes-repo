# Read screenshot

Use when the Onshape skill has images or screenshots and needs views, envelope, holes, bosses, visible dimensions, and missing sizes.

Open every png, jpeg, and webp image attached to this request with native image viewing. Look at the pixels.

Do not take dimensions from the filename, from a claim that a screenshot exists, or from prompt text that is not visible on the image.

Extract:

- views present
- overall envelope
- hole and boss layout
- visible dimensions
- placement, orientation, and likely datums when the views show them
- which sizes are missing

Return only sizes that are visible on the image. If a size is not labeled or clearly measurable from the image, list it as missing. Do not fill a missing size in this packet.

The Onshape skill uses this packet as reference evidence. verify-cad checks the later Onshape render against the same packet, the original prompt, and any assumed named parameters the Onshape skill stated. For that check it may save shaded views of the live part as private evidence.
