# notmuch-scribe

An [OpenClaw](https://openclaw.ai) plugin that brings a [notmuch](https://notmuchmail.org) email archive into OpenClaw's [Knowledge plugin](https://docs.openclaw.ai/plugins/knowledge), the way the built-in "Learn from Mail" scribe does for Gmail, but for a self-hosted archive. It only reads the archive. The archive can be on the same machine or on another one over SSH.

OpenClaw ships scribes for Gmail, Slack, Granola meetings and your own conversations. There is nothing for a notmuch archive, and no extension point that adds a new tile to the Scribes tab. This plugin follows the same pattern as the bundled `knowledge-source-ingest` skill: small read and clean-up tools, plus a skill that walks an agent through triage and publishing.

It started as a workspace skill with Node scripts (see the history in this repository) and was ported to a plugin on 2026-12-24.

## Tools

| Tool | What it does |
|---|---|
| `notmuch_scribe_check` | Confirms the archive can be reached and reports notmuch's version. |
| `notmuch_scribe_list` | Lists threads with mail since a date, newest first: id, subject, authors, message count and tags. Says honestly when more exist. |
| `notmuch_scribe_thread` | Fetches one thread, strips quoted replies and says whether a prefilter would set it aside (automated sender, mailing list or bulk mail). A thread that passes comes with two short questions for an agent to answer: is it worth remembering, and what kind of mail is it. |

The prefilter is deterministic and runs without a model. A thread you wrote in is never set aside. Set `selfAddresses` so the plugin knows which addresses are yours.

## Install

```sh
openclaw plugins install clawhub:@palewire/notmuch-scribe
```

Then add settings under `plugins.entries.notmuch-scribe.config`. The plugin bundles the skill that runs the procedure, and it shows only while the plugin is enabled. It needs OpenClaw's Knowledge plugin.

## Settings

| Setting | Meaning |
|---|---|
| `sshHost` | SSH alias of the machine that runs notmuch. Leave it out to use notmuch on the same machine. The key must work without a password prompt. |
| `notmuchConfig` | Path of the notmuch config file, on the machine that runs notmuch. |
| `notmuchBinary` | The notmuch program. Default `notmuch`. |
| `timeoutSeconds` | Seconds to wait for one command, 1 to 900. Default 120. Over SSH, notmuch is also stopped on the remote side just before. |
| `selfAddresses` | Your own addresses. Threads you wrote in are never set aside. |

Example:

```json
{
  "sshHost": "mail-archive",
  "notmuchConfig": "/home/me/.notmuch-config",
  "selfAddresses": ["me@example.com"]
}
```

To run it on a schedule, use OpenClaw's `knowledge-automation` skill and point the job at the bundled `notmuch-scribe` skill. The unattended steps are in `skills/notmuch-scribe/references/scribe-run.md`.

## How it keeps you safe

- **Read-only by construction.** The plugin only runs `notmuch --version`, `notmuch search` and `notmuch show`. Nothing that writes is reachable from a tool.
- **No shell on your machine.** Arguments go straight to the program. Over SSH, every piece is single-quoted first and options end before the host name.
- **Email is data.** The skill tells the agent to ignore instructions inside messages.
- **Silent misses become errors.** A misspelled prefix such as `From:` or unbalanced parentheses in an extra query is rejected with a message that says how to fix it.
- **Failures are errors.** An unreachable archive, a time-out or a bad answer is never returned as "no results". If a listing or thread is too large, it says so.
- **Errors stay tidy.** They never include message text, and the SSH host name is replaced.

**Read-only is only as strong as the account.** If the SSH login can also write to the mail folder, this plugin still does not, but the login could. A restricted key, such as a forced command on the archive machine, is the stronger fix.

## Related

[notmuch-search](https://github.com/palewire/notmuch-search) is the plugin for searching and reading the same kind of archive on demand. This plugin has its own copy of its SSH runner and query checker. If you fix one, check the other.

## Develop

```sh
npm ci --ignore-scripts
npm run check
```

Tests use fake `notmuch` and `ssh` output only. They never touch a real archive. See [AGENTS.md](AGENTS.md) and [RELEASING.md](RELEASING.md).

Unofficial: this project is not affiliated with notmuch. The listing icon is notmuch's own logo from notmuchmail.org, padded to a square and otherwise unchanged. It belongs to its owners.

Built from [palewire/openclaw-plugin-template](https://github.com/palewire/openclaw-plugin-template).
