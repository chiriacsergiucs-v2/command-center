## Publish before archiving or ending a session

Before a session is archived or ended (the user says so, or runs /publish-session):

1. Run `node ~/.claude/command-center/command-center.mjs fields` and read the list.
2. Fill the fields from this session, inventing nothing.
3. Show me the filled fields.
4. Send them with `node ~/.claude/command-center/command-center.mjs publish --session <session id>` and the `fields_version` from step 1.

Say plainly if publishing failed. Do not call the session finished until it is published.
