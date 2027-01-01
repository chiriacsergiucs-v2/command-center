# Goal: run 9 audits of command-center (read-only), then one fix batch
| Task | Title | Files | Agents |
|---|---|---|---|
| A1 | security-review skill, security + dependency audit | src/server, package.json, Dockerfile | security-reviewer (sonnet) |
| A2 | error handling + bugs audit | src/server, src/shared, integrations | silent-failure-hunter (sonnet) |
| A3 | database + performance audit | migrations, src/server | general-purpose (sonnet) |
| A4 | fixing-accessibility + web-design-guidelines | src/web | react-reviewer (sonnet) |
| A5 | fixing-motion-performance + improve-animations | src/web | general-purpose (sonnet) |
| A6 | cleanup-sweep map: dead code, duplicates, architecture | whole repo | general-purpose (sonnet) |
| A7 | ledger-check + docs audit | docs, README, CLAUDE.md | general-purpose (sonnet) |
| A8 | design-review + break-ui with screenshots | src/web, built app | general-purpose (sonnet) |
