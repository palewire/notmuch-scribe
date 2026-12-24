# Security Policy

## Reporting a Vulnerability

If you have found a vulnerability in this project, please contact the project's maintainers via the email addresses on their GitHub profiles.

## Scope

This plugin reads private email, so these reports matter most:

- A way to make it run a notmuch subcommand other than `--version`, `search` or `show`.
- A way to run a command on the local machine or the SSH host that the plugin did not build itself.
- A way to read mail the settings should hide, such as an excluded tag.
- Message text or the SSH host name appearing in an error.

Please do not include real mail in a report.
