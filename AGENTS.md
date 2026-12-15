# Working agreements for Pudding

[简体中文](AGENTS.zh-CN.md) · [Overview](README.md)

Applies throughout this repository. See the [overview](README.md) for macOS prototype launch, build and test commands.

## Before editing

1. Read [product decisions](docs/en/PRODUCT.md) and [MVP acceptance](docs/en/MVP.md). Identify the user scenario you are improving. Architecture and visual choices are proposals.
2. Inspect the working tree and preserve unrelated changes. Keep each change focused on one topic. Test uncertain choices with small experiments.
3. Use original implementations and assets cleared for distribution. Use synthetic examples. Keep private conversations, internal paths, credentials and legacy project assets out of the repository.

## Implementation boundaries

- Follow the separation of observation, memory, knowledge and execution in the [architecture proposal](docs/en/ARCHITECTURE.md). Render public state through the UI. Keep domain decisions out of animations.
- Start observation disabled. Distinguish read, outbound and write permissions. Test document edits in temporary folders, including conflicts, rejection and retries.
- Keep clues, confirmed facts and model suggestions distinct. Preserve provenance. Flag unverified adapter capabilities.
- For UI changes, consult [interaction design](docs/en/DESIGN.md) and [localization](docs/en/I18N.md). Maintain both languages, keyboard access and reduced motion.

## Delivery checks

For docs, check relative links, translation parity and decision status. As code arrives, document actual setup, launch and test commands. Run affected tests and the relevant MVP scenario. Report the purpose, affected areas, checks performed and remaining gaps.
