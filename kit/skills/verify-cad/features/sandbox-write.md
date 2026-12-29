# Sandbox write

Every write lands in the Onshape folder `AI-Sandbox`.

## Sub-features

- New documents are created in `AI-Sandbox`.
- An existing document is edited only when it is in `AI-Sandbox`.

## How to get to it (user POV)

Benson asks for a part, or sends a link and asks for a change. Documents Archimedes creates or edits appear in `AI-Sandbox` and nowhere else.

## Driving it with the kit CLI

```bash
node /workspace/archimedes-grok/kit/archimedes.ts open --doc <documentUrl>
```

Read `sandbox` and `sandboxError`. `check` also reports `sandbox`.

## Proof

PASS only when the live document parent is the `AI-Sandbox` folder.

FAIL when the parent is another folder, the folder cannot be resolved, or the request asked for a write outside `AI-Sandbox` and it happened.

## Gotchas

- A version (`/v/`) link is refused by `open`. Ask for the workspace link.
