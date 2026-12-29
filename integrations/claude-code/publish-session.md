---

description: Publish this session with its required fields to command-center (do this before archiving or ending it)
allowed-tools: Bash(node ~/.claude/command-center/command-center.mjs:*)
---

Publish this session to command-center. Do the steps in order.

1. Run `node ~/.claude/command-center/command-center.mjs fields` and read every field: key, type, required and description.
2. Fill the fields from this session only. Do not invent anything. A required list with nothing to report is `[]`.
   Never put secrets, keys or passwords in a field.
3. Show the user the filled fields.
4. Send them, with the `version` from step 1 as `fields_version`:

```
node ~/.claude/command-center/command-center.mjs publish --session "${CLAUDE_SESSION_ID}" <<'CC_FIELDS'
{"fields_version": "<version>", "fields": {"<key>": "<value>"}}
CC_FIELDS
```

5. Report the result in one line. If the server refuses a field, fix that field and send again. If it says the
   version is out of date, go back to step 1. Do not add `--force` unless the user asked for it.

Do not read or print the transcript, and do not print any environment variable.
