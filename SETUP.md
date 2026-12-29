# Archimedes Grok Bot

- kit/persona.md is the Grok Bot description.
- kit/README.md describes the workflow and CLI.
- kit/archimedes.ts is the CLI; kit/lib holds the Onshape client, STEP measurement and checker glue.
- kit/skills holds the build, input-reading and verify-cad instructions.
- kit/examples holds working FeatureScript 2960 samples.
- fs-checker holds the local FeatureScript checker: fscript built from MIT yepher/feature-script-parser, FRCDesignApp checker code (MIT, frcdesign/FRCDesignApp), and the Onshape std library 2960. Licenses are in licenses/ and fs-checker/std/LICENSE.txt.

## Setup
1. Node 24.
2. From the repository root, run `./setup.sh`. It builds `fs-checker/bin/fscript` from https://github.com/yepher/feature-script-parser at commit `b25068ad0752fd3c627cb72808e62aa2a670373b` and creates `venv/` with `cadquery==2.8.0`. Needs git, a current Rust toolchain (`cargo` / `rustc` 1.85 or newer), and Python 3 with venv.
3. Set ONSHAPE_ACCESS_KEY and ONSHAPE_SECRET_KEY in the environment. No keys are included.
4. Onshape writes are limited to a folder named AI-Sandbox.
5. Tests: cd kit && node --test test/offline.test.ts

## Checkout location
The CLI, tests, runs directory, fs-checker paths, and CadQuery venv resolve relative to this repository, so they work from any clone location.

The persona, kit README, and skills still point at `/workspace/archimedes-grok`, which is the path the Grok Bot uses. To run the bot as written, put this checkout at `/workspace/archimedes-grok` (clone or symlink). To run it elsewhere, keep those markdown files as the record of the bot workflow and replace `/workspace/archimedes-grok` with your checkout path in `kit/persona.md`, `kit/README.md`, and `kit/skills/`.
