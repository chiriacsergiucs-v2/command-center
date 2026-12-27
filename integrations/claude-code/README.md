# Claude Code integration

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

Changing tags in the web app is undone by the next push that creates a new revision.
