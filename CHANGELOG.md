# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1]

### Fixed

- A thread lookup with no `threadId` now says what is missing, not "Cannot read properties of undefined".

## [0.1.0]

First release as a plugin. It replaces the earlier workspace skill and its Node scripts.

### Added

- Three read-only tools: `notmuch_scribe_check`, `notmuch_scribe_list` and `notmuch_scribe_thread`.
- A deterministic prefilter that sets aside automated senders, mailing lists and bulk mail, and never sets aside a thread the owner wrote in.
- Local mode, or SSH mode through an `sshHost` setting, with `BatchMode`, a time limit that also stops notmuch on the remote side, and quoted remote arguments.
- Query checks on the optional extra query, and honest "more results" and size-limit errors.
- A `selfAddresses` setting.
- A bundled skill for the scribe procedure and an unattended-run reference.

### Changed

- Results use camelCase field names (`wroteInThread`, `triageRequest`, `messageCount`).
- Settings come from the plugin config instead of `NOTMUCH_SSH_HOST` and `NOTMUCH_CONFIG_PATH`.
- The Knowledge plugin's `source-manifest.mjs` is found with `openclaw skills info knowledge-source-ingest --json`, so the path-finder script is gone.
- The license holder is Ben Welsh.
