# PayLite: rules for the agent

PayLite is a UPI-style payment product for small merchants with a fake bank. No real money moves.
The promise: a customer is never charged twice.

## Source of truth
- `docs/PRD.md`. If a request and the PRD disagree, or something is missing, ask before writing code.

## Repository
- `backend/`: the Java services `paylite-api` and `paylite-bank` (Maven multi-module).
- `src/`, `public/`, `index.html`, `vite.config.ts`: the React web app.
- `server.ts`, `server/`: not part of the target design. The only real backend is Spring Boot.
  Never add payment logic here. Do not delete them until a step says so.

## Stack (do not substitute)
- Java 25, Spring Boot 4.2.x, Spring Web MVC, Validation, virtual threads
- Spring Data JDBC (no JPA or Hibernate), Flyway (`spring-boot-starter-flyway`)
- Jackson 3 (`tools.jackson` packages), `RestClient` (not `RestTemplate`)
- PostgreSQL 18, JUnit 5, Testcontainers 2.x, Docker Compose
- React, TypeScript, Vite
- Many online examples are for Spring Boot 3. Check package and starter names before using them.

## Invariants (never break these, even to make a test pass)
1. At most one bank debit per (merchant_id, idempotency_key), and at most one live or
   successful payment per (merchant_id, order_id).
2. Enforce both with database constraints, not Java locks or check-then-insert.
3. Commit PENDING before calling the bank. No database transaction stays open during a network call.
4. Every status change is `UPDATE ... WHERE id = ? AND status = ?`, with a history row in the
   same transaction.
5. A timeout or bank error never means FAILED. Only an explicit decline does.
6. Money is `long` paise and `BIGINT`. No float, double or rupee decimals, including in React.
   Reject JSON decimals.
7. Verify the webhook HMAC over the raw bytes, in constant time, before parsing.
8. Every query for merchant data filters by merchant_id.
9. No secrets in code or in the browser bundle.

## How to work
- Do only the current step, then stop.
- Plan first and wait for my approval before changing files.
- Reuse code that already works. Do not rewrite it for style.
- No TODOs, stubs or placeholder logic.
- Never delete, skip or weaken a test. Fix the code, or explain why the test is wrong and wait.
- Do not invent library APIs or versions. If unsure one exists, check or say so.
- Run the build and tests yourself and show the real output. Never report a pass you did not run.
- Never commit `.env`, `.paylite-data/`, `dist/` or `node_modules/`.
- End each step with: files changed, commands run, results, and PRD tests (T1-T14) now passing.
