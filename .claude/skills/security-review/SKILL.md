---
name: security-review
description: Review a change or area for security and privacy problems (authorization, input handling, data exposure, secrets, dependencies, personal data) and report by severity. Read-only unless asked. Use before shipping anything that touches users, authentication or personal data.
---

# Security review

Engineering guidance, not legal advice. Read the project's security and privacy rules in `CLAUDE.md` first.

1. **Scope** and say what is in and out.
2. **Trust boundaries:** who can call, with what identity, what data crosses, what leaves the system.
3. **Check:** authentication and brute force; authorization per record on the server (IDOR); input validation, raw
   queries, unsafe HTML, URL and file handling; response and error leakage; secrets in git and history; CORS, headers,
   cookies, CSRF; rate and size limits; personal data minimised, not logged, with a deletion path; dependencies;
   least-privilege infrastructure.
4. **Evidence:** read the path, write a demonstrating test or reproduce locally. Never test against production or other
   people's data.
5. **Report** by severity with `file:line`, exploitation in plain terms and a fix. A claim of "safe" names the test that
   would fail if it stopped being true; otherwise write "Not tested". Do not print secrets.
