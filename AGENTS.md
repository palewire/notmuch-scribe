# AGENTS.md

This repository is one OpenClaw plugin, `@palewire/notmuch-scribe`, with the
skill it bundles. Read this file before changing anything.

## Layout

- `src/scribe-client.ts` holds the logic: a `ScribeClient` class that builds
  notmuch arguments and shapes the answers. It takes an injectable `Runner`, so
  tests never start a real program.
- `src/normalize.ts` cleans one thread and runs the prefilter. It is pure apart
  from an injected header fetcher. `src/fixtures/` holds made-up threads.
- `src/runner.ts` runs notmuch on this machine or over SSH. It is the only file
  that starts a process, and it quotes every piece it sends to a remote shell.
- `src/query.ts` checks queries. `src/runner.ts`, `src/query.ts` and `src/errors.ts` are copies of the files in `notmuch-search`. Keep them in step.
- `src/settings.ts` checks the plugin config. `src/factory.ts` keeps one client per config.
- `src/index.ts` is wiring only: it declares the tools and calls the client.
- `src/*.test.ts` are the tests (`vitest`).
- `skills/notmuch-scribe/SKILL.md` and `references/scribe-run.md` are the bundled skill. It is text only and is
  shown to an agent only when the plugin is enabled.
- `openclaw.plugin.json` is **generated** by `openclaw plugins build`. The fields
  `skills`, `categories`, `recommendedPrompts`, `toolMetadata` and `uiHints` are
  kept by hand and survive a rebuild. Do not edit the rest. Run
  `npm run plugin:build` and commit the result.
- `assets/icon.png` is the listing thumbnail: a square PNG, 512×512 recommended. Do not invent a logo for a brand. Use the owner's own mark.
- `scripts/pack-clawpack.sh` builds the archive that is published. Both CI and the
  release use it.

## Rules

- Everything is read-only. The only notmuch subcommands the client may run are
  `--version`, `search` and `show`. Never add a tool that sends, tags,
  moves, deletes, drafts, exports or syncs. That is a promise to users.
- Never use a shell on this machine. Over SSH, quote every argument and end the
  options with `--` before the host.
- Keep runtime dependencies to `typebox`. Adding one needs a reason.
- A failed command must throw. It must never return an empty result.
- Errors must not contain message text, and must not contain the SSH host.
- Keep this repository free of any employer or customer names. Use
  `example.com` in examples and tests.
- Write plain language in the skill and the docs. Add a doc comment to every
  exported function and say what it throws.
- Tests use fake `notmuch` and `ssh` output with made-up addresses only. No test may touch a real archive.

## Commands

- `npm ci --ignore-scripts` installs the locked tools.
- `npm run check` runs lint, format check, manifest validation, tests and the
  coverage floor. Run it before opening a pull request.
- `npm run format` formats the source.
- `npm run plugin:build` rebuilds the manifest after changing a tool.

## Workflows and releasing

- Pin every action to a commit, and pin ClawHub's reusable workflow to an exact
  commit. Review the diff before moving a pin.
- Publishing needs the `CLAWHUB_TOKEN` repository secret. Do not create, read,
  print or rotate it. A person does that. See `RELEASING.md`.
- `plugins build` never lowers the version floors. Set `openclaw.compat.pluginApi`, `openclaw.build.openclawVersion` and `install.minHostVersion` to the version you tested, and pin the `openclaw` dev dependency to it.
- Never push a version tag or publish without explicit human approval.
