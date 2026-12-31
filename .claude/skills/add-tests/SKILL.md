---
name: add-tests
description: Write tests that prove a request's acceptance items, following the test setup already in the project. Use on "add tests", "write tests for X", or when an implementation lacks the tests it needs.
---

# Add tests

1. Find the runner, location, naming and helpers already used; match them.
2. Map each acceptance item to at least one test and say which covers which.
3. Right level: unit for pure logic; integration against a real test database when behaviour depends on queries or
   constraints (do not mock what the project owns); component tests for UI behaviour and states.
4. Cover permissions (someone else's record), boundaries, time zones, empty and invalid input.
5. Deterministic: controlled clock, no sleeps, no order dependence, isolated data.
6. A bug fix starts with a failing test.
7. Never delete, skip or weaken a test to pass. No real credentials or personal data in fixtures.
