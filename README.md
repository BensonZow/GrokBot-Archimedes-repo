# Archimedes Grok Bot

Archimedes is a CAD assistant that lives as a Grok Bot. It builds and edits parameterized Onshape parts from text, dimensions, images, and STEP files, then checks each part against the live Onshape document before it replies.

## Layout

- `kit/persona.md` — Grok Bot instructions
- `kit/README.md` — workflow the bot follows on every CAD request
- `kit/archimedes.ts` — Node 24 TypeScript CLI over the Onshape REST API
- `kit/lib/` — Onshape client, STEP measurement, and FeatureScript checker glue
- `kit/skills/` — build, input-reading, and verify-cad instructions
- `kit/examples/` — FeatureScript 2960 samples
- `fs-checker/` — local FeatureScript checker (FRCDesignApp checker code and Onshape std library 2960)
- `licenses/` — MIT notices for the third-party checker pieces
- `setup.sh` — builds `fscript` and the CadQuery venv

## Setup

1. Clone this repository.
2. Use Node 24.
3. From the repository root, run `./setup.sh`. It builds `fs-checker/bin/fscript` from [yepher/feature-script-parser](https://github.com/yepher/feature-script-parser) at commit `b25068ad0752fd3c627cb72808e62aa2a670373b` and creates `venv/` with `cadquery==2.8.0`. You need git, a current Rust toolchain (`cargo` / `rustc` 1.85 or newer), and Python 3 with venv.
4. Set `ONSHAPE_ACCESS_KEY` and `ONSHAPE_SECRET_KEY` in the environment. No keys are included.
5. Onshape writes are limited to a folder named `AI-Sandbox`.
6. Offline tests (no Onshape calls): `cd kit && node --test test/offline.test.ts`

The CLI resolves `runs/`, `venv/`, and `fs-checker/` relative to this checkout, so it works from any clone location.

The Grok Bot persona and skills still name `/workspace/archimedes-grok`. To run the bot as written, clone or symlink this repository to that path. To run it from another checkout, keep the persona and skill markdown as the record of the bot workflow and substitute your checkout path wherever those files say `/workspace/archimedes-grok`. See `SETUP.md`.

## Licenses

Third-party MIT notices are in `licenses/` and `fs-checker/std/LICENSE.txt`.
