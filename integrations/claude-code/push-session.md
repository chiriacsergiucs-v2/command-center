---

description: Push this Claude Code session to command-center
argument-hint: "[--no-tools] [--archived] [--force] [--dry-run]"
allowed-tools: Bash(node ~/.claude/command-center/push-session.mjs:*)
---

Run exactly this command once, then report its output in one line:

```
node ~/.claude/command-center/push-session.mjs --session "${CLAUDE_SESSION_ID}" $ARGUMENTS
```

Do not read or print the transcript, and do not print any environment variable.
If it fails, show the error. Do not add `--force` unless the user asked for it.
