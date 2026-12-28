# PayLite

**Test mode: no real money moves.**

PayLite is a UPI-style payment product for small Indian merchants built around one promise: **a customer is never charged twice.** It runs against a simulated bank so you can safely trigger timeouts, dropped requests, duplicate webhooks, contradictory callbacks, and 100-request bursts on demand.

## Architecture

This repository ships both:
1. **React + TypeScript + Vite web app** (`src/`) with an included **Node.js/Express demo server** (`server.ts`, `server/`) for instant local runs without Docker or Java.
2. **Spring Boot 4.2 + Java 25 + PostgreSQL 18 + Flyway** multi-module backend (`backend/paylite-api` and `backend/paylite-bank`) with **Docker Compose** and **nginx** reverse proxy matching the full PRD architecture.

```mermaid
flowchart LR
  Customer["Customer Browser (Checkout)"] --> Nginx["nginx / Express"]
  Merchant["Merchant Console (React)"] --> Nginx
  Server["Merchant Server (X-API-Key + Idempotency-Key)"] --> Api["paylite-api"]
  Nginx -- "/api/* (same-origin cookie + CSRF)" --> Api
  Api -- "debit / status (no DB tx open)" --> Bank["paylite-bank (Mock Bank)"]
  Bank -- "signed HMAC webhook" --> Api
  Api --> PayliteDB[("PostgreSQL: paylite DB")]
  Bank --> BankDB[("PostgreSQL: bank DB")]
```

## One-Command Start (Full Stack with Docker)

```bash
docker compose up --build
```

Open `http://localhost:8080`. Compose starts:
- `postgres` (`postgres:18-alpine`) with two separate databases (`paylite`, `bank`)
- `paylite-bank` (mock bank on internal port `8081` with health check)
- `paylite-api` (payments, webhooks, retry worker, console & checkout API on internal port `8080` with health check)
- `web` (nginx serving the React build and proxying `/api/` same-origin on port `8080`)

## Quick Local Start (Node.js only)

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. Seeded demo merchant:
- Email: `anupriyaa@lotusbooks.in`
- Password: `paylite-demo-password`

Run all unit, state-machine, reliability, and crash-recovery checks:

```bash
npm run lint
npm test
npm run build
```

Run Spring Boot + Testcontainers integration tests (requires JDK 25, Maven, and Docker daemon):

```bash
cd backend
mvn verify
```

## 3-Minute Demo Script

1. **Create & pay a payment link**: Open **Payment links**, create a link (or open `ORD-1043`), and pay with `success@paylite`. Refresh or double-click — the server reuses the derived idempotency key from `(token, attemptNumber)`.
2. **Watch silent-bank recovery**: Open a link and pay with `silent@paylite`. Checkout displays *"We are checking with your bank. Please do not pay again."* with no Retry button and nothing red. The retry worker checks status and moves the payment to **Succeeded** with **1 debit**.
3. **Send a contradiction to the Review queue**: Pay with `flip@paylite` (approved, then declined webhook). Status stays **Succeeded**, the payment is flagged **Needs review**, and both bank messages appear side by side in **Review queue**. Add a note and close the case — payment status remains unchanged.
4. **Run the 100-request Proof Lab burst**: Open **Proof lab** and click **Run** on *100 identical requests*. The server fires 100 concurrent HTTP requests over loopback and verifies **100 sent -> 1 payment -> 1 bank debit request -> 1 debit taken -> 0 server errors**.

## The 9 Invariants

1. At most one bank debit per `(merchant_id, idempotency_key)` and at most one live/successful payment per `(merchant_id, order_id)`.
2. Both are enforced with database constraints (`UNIQUE (merchant_id, idempotency_key)` and partial unique index `WHERE status <> 'FAILED'`), not Java locks or check-then-insert.
3. `PENDING` is committed before calling the bank; no database transaction stays open across a network call.
4. Every status transition is conditional (`UPDATE ... WHERE id = ? AND status = ?`) with an append-only history row in the same transaction.
5. A timeout, lost packet, or error from the bank never marks a payment `FAILED`. Only an explicit decline does.
6. Money is integer paise (`BIGINT` / `long`). Decimals (including `100.0` and `100.5`) are rejected rather than truncated.
7. Webhook HMAC-SHA256 signatures are verified over the raw request bytes in constant time (5-minute timestamp window) before parsing JSON.
8. Every merchant query filters by `merchant_id`; another merchant's record returns `404`.
9. No API keys or webhook secrets are stored in code or shipped in the browser bundle.

## Test Matrix (T1–T14)

| ID | Scenario | Expected | Node/Express (`npm test`) | Spring Boot (`mvn verify`) |
| --- | --- | --- | --- | --- |
| T1 | 100 identical requests at once | 1 payment, 1 bank call, 1 debit, 0 5xx | Passed (`server/engine.test.ts` + HTTP smoke) | Implemented (`PayLiteIntegrationTest`) |
| T2 | Same key, changed amount | `422`, no new debit | Passed | Implemented |
| T3 | 100 different keys for one order | 1 payment, 1 debit, 99× `409` | Passed | Implemented |
| T4 | Bank takes money and goes silent | `PENDING` -> `SUCCEEDED` via worker, 1 debit | Passed | Covered by `RetryWorker` |
| T5 | Request lost before bank | Resent with same reference, 1 debit | Passed | Covered by `RetryWorker` |
| T6 | Bad or stale webhook signature | `401`, nothing changes | Passed | Implemented |
| T7 | Same webhook 5 times | 1 status change, 4 duplicates | Passed | Implemented |
| T8 | Contradictory bank results | Status unchanged, flagged for review | Passed | Implemented |
| T9 | Webhook races bank response (200×) | Exactly 1 transition | Passed | Guarded by conditional SQL |
| T10 | Service crash at each crash point | Recovers per crash table | Passed (fault injection) | Handled by DB + `RetryWorker` |
| T11 | Amount `100.5` (or `100.0`) paise | `400`, no payment | Passed (`engine.test.ts` + HTTP smoke) | Implemented (`ACCEPT_FLOAT_AS_INT` off) |
| T12 | Another merchant reads a payment | `404` | Passed | Implemented |
| T13 | Two workers at once | No payment checked twice in one round | Passed | Implemented (`FOR UPDATE SKIP LOCKED`) |
| T14 | All 16 status-event pairs | 4 succeed, 12 rejected | Passed (`src/core/engine.test.ts`) | Implemented (`PaymentStateMachineTest`) |

## What This Does Not Do

- Does **not** move real money or connect to real UPI / NPCI rails.
- Does **not** handle KYC, refunds, settlements, chargebacks, or currencies other than `INR`.
- Does **not** include native mobile apps.
- In local Node.js mode (`npm run dev`), state is kept in memory with atomic persistence to `.paylite-data/store.json` (no PostgreSQL). Use `docker compose up --build` for PostgreSQL 18 constraint enforcement and the separate `paylite-bank` service.
- The `backend/` Spring Boot 4.2 + Java 25 modules were authored with verified Maven coordinates but could not be compiled in this environment because only JDK 17 was installed locally (no JDK 25, Maven, or running Docker daemon).
