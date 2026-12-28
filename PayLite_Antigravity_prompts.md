# PayLite: Antigravity prompts

## Setup (once)
1. Put `AGENTS.md` in the PayLite root folder.
2. Export the PRD as Markdown and save it as `docs/PRD.md`.
3. Install JDK 25, Maven, Docker and Node.js.
4. In Settings > General, set Plan Review Policy to **Request Review**.
5. Commit your current code to Git, so any step can be undone.

## How to use
- Send prompt 0 first. It tells you which of the later prompts you can skip.
- Start a new conversation for each prompt. Type `/plan`, then paste the prompt.
- Read the implementation plan, comment on anything wrong, then proceed.
- Commit after each step passes its gate.

---

## Prompt 0: audit what exists (changes nothing)

```
Read AGENTS.md and docs/PRD.md, then inspect the whole repository, including
backend/, server.ts, server/, src/, docker/ and docker-compose.yml.
Do not change, create or delete any project file.

Report:
1. A table of every PRD requirement: screens, endpoints, the 8 reliability
   rules, the security and quality table, and tests T1-T14. Mark each Done,
   Partial or Missing, with the file that proves it.
2. What server.ts and server/ do. Does the web app call them, the Spring Boot
   backend, or an in-browser mock? What is stored in .paylite-data/?
3. Whether backend/ compiles and its tests pass. Run them and show the output.
4. Every place that breaks an invariant in AGENTS.md, ranked by money at risk.
5. Which of these steps still have work: core, bank and webhooks, retry worker,
   console API, web app, packaging.

A file existing is not proof. Mark Done only if the code or a passing test
shows the behaviour.
```

---

## Prompt 1: core (state machine, API, idempotency)

```
STEP 1: core. Build only what the audit marked Missing or Partial.

1. Pure Java state machine: CREATED, PENDING, SUCCEEDED, FAILED, with the four
   valid status/event pairs from the PRD, and decide(status, bankOutcome)
   returning APPLY, IGNORE or FLAG_FOR_REVIEW.
2. Flyway migrations for the PRD data model, including UNIQUE (merchant_id,
   idempotency_key), a partial unique index on (merchant_id, order_id) WHERE
   status <> 'FAILED', and CHECK (amount_paise > 0).
3. API key auth (store only a SHA-256 hash), POST /payments, GET /payments/{id}
   and GET /payments, with the PRD status codes and application/problem+json.
4. Create flow: INSERT ... ON CONFLICT DO NOTHING RETURNING. If nothing was
   inserted: same fingerprint gives 200 with Idempotent-Replayed: true,
   different gives 422, order already taken gives 409. Only the inserting
   request commits PENDING and calls the bank (reference = payment id, 3 s
   read timeout).
5. paylite-bank: debit and status endpoints, unique reference, and a log row
   for every request received, duplicates included.
6. Tests: T1, T2, T3, T11, T12, T14, over a real HTTP port against real
   PostgreSQL. For T1 release 100 requests together and assert 1 payment, 1
   bank request, 1 debit, one payment id and no 5xx.

Gate: these tests pass 20 runs in a row. Then break the replay path on purpose,
show T1 failing, and restore it.
```

---

## Prompt 2: bank faults and signed webhooks

```
STEP 2: bank faults and webhooks. Build only what is Missing or Partial.

1. All test payer IDs from the PRD, PUT /bank/config for the random mix, and
   callbacks signed with HMAC-SHA256 over timestamp + "." + rawBody. Redeliver
   until a 2xx, signing afresh each time with the same eventId.
2. POST /webhooks/bank: verify raw bytes in constant time with a 5-minute
   window. Save eventId and apply the result in one transaction. Flag
   contradictions. A wrong amount or unknown payment changes no status.
3. The bank response and the webhook use one applyBankResult method. If the
   conditional update changes no row, reread and decide again.
4. Tests: T6, T7, T8, T9. For T9 force the webhook to arrive first, and also
   race the two 200 times.

Gate: all earlier tests still pass.
```

---

## Prompt 3: retry worker and crash recovery

```
STEP 3: retry worker. Build only what is Missing or Partial.

1. Every 1 s claim due payments (PENDING past next_check_at, or CREATED older
   than 30 s) with FOR UPDATE SKIP LOCKED, move next_check_at forward, commit,
   then call the bank outside the transaction.
2. Handle APPROVED, DECLINED, PROCESSING and NOT_FOUND (resend with the same
   reference).
3. Demo and UPI-like timing profiles from the PRD. Inject java.time.Clock so
   tests do not sleep. The worker never sets FAILED on its own.
4. Test-only fault points for each row of the PRD crash table.
5. Tests: T4, T5, T10, and T13 with two workers on one database.

Gate: T1-T14 all pass.
```

---

## Prompt 4: console, checkout and demo API

```
STEP 4: APIs the web app needs. Build only what is Missing or Partial.

1. Read the web app's API client first and list the calls it makes. Where it
   and the PRD differ, the PRD wins. List each difference.
2. /console: sign-up and login (BCrypt, HttpOnly SameSite cookie, CSRF), API
   keys (create, show once, revoke), payment links, review queue, metrics,
   webhook log.
3. /checkout/{token}: long random token with an expiry. The server derives the
   idempotency key from link and attempt number.
4. /demo: only in the demo profile. Simulator settings and a Proof Lab that
   fires its burst from the server and reads bank counts from a demo-only bank
   endpoint, never from the bank database.
5. Per-API-key rate limit (burst at least 200), structured logs with payment ID
   and no secrets or full payer IDs, health endpoints for both services.
6. The payment detail screen needs bank calls, webhooks and signature results.
   If the PRD data model cannot supply one of these, propose the smallest
   change and ask me first.

Gate: tests prove two tabs on one link create one payment, one merchant cannot
read or close another's records, and /demo is absent outside the demo profile.
```

---

## Prompt 5: connect and finish the web app

```
STEP 5: web app on the real backend.

1. Point every call in the API client at Spring Boot. Keep an in-browser mock
   only behind VITE_API_MODE=mock, with a "Simulated data" badge.
2. Once nothing depends on server.ts and server/, list what you will remove
   (including their packages) and remove it after I approve.
3. Build any PRD screen that is Missing or Partial, with loading, empty and
   error states. Reuse the existing design and components.
4. Checkout: the browser never makes an idempotency key per click; poll pending
   payments with backoff; never show a timeout as failure; Retry only after a
   decline.
5. Parse rupees to paise from the text, format with en-IN, show "Test mode: no
   real money" everywhere, status as text plus colour, usable at 360 px and by
   keyboard. No UPI or NPCI logos.

Gate: run the app with VITE_API_MODE=real and use the browser to walk the demo
script: create a link and pay it, pay as silent@paylite, pay as flip@paylite,
run the 100-request proof. Show screenshots of each result.
```

---

## Prompt 6: package and document

```
STEP 6: ship it.

1. Dockerfiles for api, bank and web (nginx serves the build and proxies the
   API, so cookies are same-origin). docker compose up --build runs everything
   with seeded demo data. Keep one JavaScript lockfile and remove the other.
2. Check .gitignore and .dockerignore cover .env, .paylite-data/, dist/ and
   node_modules/.
3. README: one-command start, a Mermaid flow diagram, the 3-minute demo script,
   the invariants, the test list and an honest "What this does not do" section.
4. Measure POST /payments p95 with a fast bank and record the real number.

Gate: from a fresh clone, the demo script works start to finish.
```

---

## Prompt 7: final review (new conversation)

```
Act as a sceptical reviewer who did not write this code. Change nothing.
For each invariant in AGENTS.md, cite the file and lines that enforce it, then
describe the worst crash or interleaving that could break it. Also look for
check-then-insert, transactions around bank calls, @Transactional
self-invocation, floating point near money, missing merchant_id filters,
secrets in Git history, and tests that would still pass if the feature were
removed. Rank findings by money at risk.
```

---

## Fix-it prompt (whenever something fails)

```
This failed. Find the root cause before changing code and explain it in two
sentences. Then fix it and rerun. Do not weaken or remove any test or invariant.

<paste the command and its full output>
```
