# Scribe run: notmuch-scribe

Run this unattended, the way OpenClaw's own "Learn from Mail" and "Learn from
Slack" scribes run `knowledge-source-ingest`. The settings below come from
whoever set up the scheduled automation (see `knowledge-automation`). Don't
ask questions; report a `Scribe status:` line and stop.

## Working files

Make a private folder with `mktemp -d` and run every command from inside it,
so relative paths land there. When
the run ends — finished, stopped early, or failed — remove the folder with
`rm -rf`. Never leave copies of mail anywhere else.

Before step 1, run `openclaw skills info knowledge-source-ingest --json`
once and keep its `baseDir`. Step 7 needs it. Don't search for it yourself
or guess an install-specific path.

## Steps

1. **Connection.** Call `notmuch_scribe_check`. On
   failure, stop with
   `Scribe status: failed — could not reach the notmuch archive (<error>)`.

2. **Checkpoint.** `knowledge_lookup` the page
   `Knowledge scribe checkpoint · notmuch-scribe` for this account. On a
   first run, create it with `knowledge_save_page` (type `note`): `Start:`
   (the run's configured start date), `Account:` (the configured address),
   and no `Listed through:` line yet. On a later run, read `Listed through:`
   as the new run's lower bound.

3. **List.** Note the current time, then run:

   Call `notmuch_scribe_list` with `since` set to the day before
   `Listed through` (or `Start`'s date on a first run, never before `Start`).
   If `moreResults` is true, list again from the date of the oldest thread
   returned until it is false. This gives one entry per thread with its
   message count (`total`). A thread
   already on the checkpoint with the same count is unchanged: skip it
   without refetching. This is a simpler change-detector than Gmail's
   history-ID comparison — notmuch doesn't expose a cheap per-thread revision
   marker — so a thread whose count is unchanged but whose tags changed
   (read, flagged) is also treated as unchanged. That's an accepted gap, not
   a bug.

4. **Fetch and normalize**, in batches of up to 20 threads:

   Call `notmuch_scribe_thread` with the thread id. The owner's address
   comes from the plugin's `selfAddresses` setting.

5. **Prefilter.** A thread with a non-null `prefilter`
   (`automated-sender`, `list-mail`, or `bulk-category`) is skipped with that
   reason, without further reading. A thread the account holder wrote in is
   never auto-filtered (the plugin already enforces this).

6. **Triage.** For each remaining record (it will have a `triageRequest`),
   call `decision_evaluate` with its `questions` unchanged. A `kind` answer of
   `routine` always means skip (`skipped (routine)`), even when `ingest` or
   `probabilityTrue` alone would say otherwise — a live test run showed these
   two fields can disagree (a newsletter digest came back `kind: routine`
   with `probabilityTrue: 0.99`), and `kind` is the more specific signal.
   Otherwise, an explicit `true` for `ingest`, or a `probabilityTrue` of at
   least 0.5, means ingest. Without a `decision_evaluate` tool, or an
   unavailable/abstaining result, decide yourself from the same excerpt and
   criteria, and write the reason as `skipped (rubric: <kind>)`. Write each
   decided thread's checkpoint line immediately.

7. **Ingest**, oldest first, one thread at a time:
   1. Note the source key `notmuch:<account>/<thread-id>`.
   2. Run `<baseDir>/scripts/source-manifest.mjs
      snapshot` (the `baseDir` from the working-files step above) over the
      thread's normalized messages, then `source-manifest.mjs plan` against
      any prior snapshots for this source key.
   3. Find or create the canonical `source` page
      (`source_key: notmuch:<account>`), then route the kept content through
      `knowledge-ingest` (and `knowledge-entities` for people, companies,
      projects), following `knowledge-source-ingest`'s own publication
      conventions — one event, many entities; State rewritten in place, not
      appended; stable source citations.
   4. Publish the snapshot page titled `Notmuch snapshot · <subject> · <date>`
      (subject, not the raw thread ID — see SKILL.md's contract).
   5. Update the checkpoint line for this thread to its final outcome.

8. **Finish.** Update `Listed through:` on the checkpoint page to the time
   noted in step 3. End with one line:

   ```
   Scribe status: on — <N> threads examined, <M> ingested, <K> skipped (prefilter), <J> skipped (routine)
   ```

## Failure handling

A single thread that fails to normalize (unreadable MIME, missing body) does
not stop the run: leave its checkpoint line unchanged so a later run retries
it, name it in the final report as `failed (unreadable)`, and continue with
the rest of the batch. A failure in `notmuch_scribe_check` or the SSH
connection itself does stop the run — that's a connectivity problem, not a
per-message one.
