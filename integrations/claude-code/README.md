# Claude Code integration

- [Publish before archiving](#publish-before-archiving): required fields, item writing, hooks, Termux setup.
- `/push-session`: send the transcript only (below).

`/push-session` sends the current Claude Code session to command-center as `session-export/v1`.
`push-session.mjs` needs Node 22+ and no packages.

## Install

From the repository root:

```sh
mkdir -p ~/.claude/command-center ~/.claude/commands
cp integrations/claude-code/push-session.mjs ~/.claude/command-center/
cp integrations/claude-code/push-session.md ~/.claude/commands/
```

In the web app, open Settings, API tokens, and create a token with source `claude-code-local`.
The token is shown once. Set it where you start Claude Code (do not commit it):

```sh
export COMMAND_CENTER_TOKEN=cc_...
export COMMAND_CENTER_URL=https://sessions.example.com   # default http://localhost:3000
export COMMAND_CENTER_SOURCE=claude-code-local           # must match the token's source
```

The script refuses to send the token over plain HTTP to a host other than localhost; set
`CC_ALLOW_HTTP=1` to override on a network you trust.

## Use

In Claude Code: `/push-session`, or from a shell:

```sh
node ~/.claude/command-center/push-session.mjs --dry-run     # newest transcript of this directory
node ~/.claude/command-center/push-session.mjs path/to/transcript.jsonl
```

Options: `--session <id>`, `--no-tools`, `--archived`, `--force`, `--dry-run`, `--help`.

## What is sent

**Read this before pushing:** nothing is redacted. Prompts, replies and (unless `--no-tools`) tool
inputs and results are sent as they are, including any secret that appeared in them.

| Transcript                                           | Message role |
| ---------------------------------------------------- | ------------ |
| `user` text, and prompts typed while Claude was busy | `user`       |
| `assistant` text (blocks of one reply are joined)    | `assistant`  |
| `tool_use` blocks, input cut at 2,000 characters     | `tool`       |
| `tool_result` blocks, cut at 4,000 characters        | `tool`       |

Left out: thinking, subagent (`isSidechain`) lines, meta lines, compaction summaries, other
attachments. Images and documents become `[image]` / `[document]`. A message over 200 KB is cut.

Session fields: `external_id` is the transcript's session id; `title` is the custom or generated
title, else the first prompt line; `project` is the working directory's folder name (the full path is
not sent); tag `claude-code`. Rewound branches that are still in the file are included in file order.

The format of Claude Code transcripts is internal and can change between versions. Check
`--dry-run` after an upgrade.

## Revisions

The revision is the number of transcript lines × 1000, so a longer transcript replaces the stored
session and an unchanged one is a no-op. A conflict (HTTP 409) means the server holds something
different at an equal or higher revision, for example after switching `--no-tools` or `--archived`
without new activity. `--force` overwrites it.

Sessions over 2,000 messages or about 8 MB are sent as several `patch` requests. A patch cannot
shorten a session: to change `--no-tools` on such a session, delete it in the web app and push again.

Tags added in the web app are kept. A removed tag that the source sends comes back with the next new revision.

## Publish before archiving

`command-center.mjs` (Node 22+, no packages, needs `push-session.mjs` next to it):
`fields`, `publish`, `items list|add|update`, `status`, `dismiss`, `hook`. Run it with `--help` for arguments.
A publish sends the transcript (see "What is sent" above) plus the fields, and marks the session
archived unless `--active` is given. Edit the field list in the web app under Settings, Publish fields.

### Setup on Android (Termux)

The app and Claude Code run in Termux on the same phone, with the app at `http://localhost:3000`.

1. `pkg install nodejs git` and check `node --version` is 22 or newer. Start the app as in the main
   README and keep it running (`termux-wake-lock` stops Android from suspending it).
2. From the repository root:

   ```sh
   mkdir -p ~/.claude/command-center ~/.claude/commands
   cp integrations/claude-code/push-session.mjs integrations/claude-code/command-center.mjs ~/.claude/command-center/
   cp integrations/claude-code/publish-session.md integrations/claude-code/push-session.md ~/.claude/commands/
   ```

3. In the web app: Settings, create a token with source `claude-code-local`. Tick "Allow writing items"
   only if Claude should create or change items. Then add to `~/.bashrc` and open a new shell:

   ```sh
   export COMMAND_CENTER_TOKEN=cc_...
   ```

4. Check: `node ~/.claude/command-center/command-center.mjs fields`.
5. Paste [CLAUDE-snippet.md](CLAUDE-snippet.md) into `~/.claude/CLAUDE.md`.
6. Optional but recommended, merge into `~/.claude/settings.json` (keep any hooks you already have):

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node ~/.claude/command-center/command-center.mjs hook", "timeout": 10 }] }],
       "Stop": [{ "hooks": [{ "type": "command", "command": "node ~/.claude/command-center/command-center.mjs hook", "timeout": 10 }] }],
       "SessionEnd": [{ "hooks": [{ "type": "command", "command": "node ~/.claude/command-center/command-center.mjs hook", "timeout": 10 }] }]
     }
   }
   ```

Use: type `/publish-session`, or send just "archive this session" / "wrap up this session", before closing.

### What the hooks enforce, and what they cannot

Claude Code has no archive event ([hooks reference](https://code.claude.com/docs/en/hooks)).

| Hook               | Does                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UserPromptSubmit` | When the whole prompt is `/publish-session` or `archive`/`end`/`wrap up this session` (optionally with `please` or `now`), adds the publish steps to Claude's context. |
| `Stop`             | If that request is still unpublished when Claude finishes, blocks the stop **once** and repeats the steps.                                                             |
| `SessionEnd`       | Warns you when a session ends never published, or with a publish still pending.                                                                                        |

Not enforced:

- Nothing can stop a session from closing. `/exit`, `/clear`, closing Termux or Android killing it give
  Claude no turn, and `SessionEnd` cannot make Claude write anything. A killed process runs no hook.
- After the one block, Claude can end its turn without publishing.
- A request inside a longer message, other wording or another language is not detected; use `/publish-session`.
- Messages added after a publish do not raise a new warning.
- The server checks that the current field-list version was sent. It cannot check that Claude read the
  descriptions or filled the fields truthfully.
- Archiving from the claude.ai web or mobile app runs none of this.

The hook keeps only timestamps per session in `~/.command-center`
(`COMMAND_CENTER_STATE` overrides it).
