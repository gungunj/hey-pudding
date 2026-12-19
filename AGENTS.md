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

## Commits and pull requests

1. For each implementation request, use a focused topic branch. Keep unrelated work intact. Use a separate worktree when another task shares the checkout. Never push directly to `main`.
2. After verification, review the staged diff and commit the completed work before handing it off. Include related tests and both languages of affected docs. Stage only your own changes. Skip empty commits and read-only tasks.
3. Use `type(scope): summary` for commits and PR titles. Name the behavior and outcome, for example `fix(memory): invalidate summaries when their last source is forgotten`. Split independent changes. Explain non-obvious reasons and trade-offs in the commit body.
4. When a module or independently reviewable milestone is complete, push the topic branch and open or update a draft PR targeting `main`. This includes a new module, a substantial feature or refactor, or a change to shared contracts, permissions or storage. Check the full commit list and diff against `origin/main` first. Exclude unrelated commits. Do not merge automatically.
5. Fill in the [PR template](.github/pull_request_template.md) even when using a CLI or API. Review the whole branch for architecture and documentation impact. Report the commit IDs, checks and PR link when applicable. If delivery is blocked, state what remains and why.

## Concurrent changes

Before parallel development, agree on ownership of shared interfaces. Run `pnpm arch:check` before delivery and after integrating main. If facts changed, run `pnpm arch:docs`, review the diff, update both architecture documents for behavior changes and rerun the check. Investigate new cycles instead of relaxing the check. See [architecture checks](docs/en/ARCHITECTURE.md#architecture-checks).
