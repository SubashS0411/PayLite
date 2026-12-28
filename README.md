# PayLite

**Test mode: no real money moves.**

PayLite is a UPI-style payment product for small Indian merchants built around one promise: **a customer is never charged twice.** It runs against a simulated mock bank (`paylite-bank`) so you can safely trigger timeouts, dropped requests, duplicate webhooks, contradictory callbacks, and 100-request bursts on demand.

## Architecture

The only backend is Spring Boot (`backend/paylite-api` and `backend/paylite-bank`), backed by PostgreSQL 18 (one database per service) and Flyway. nginx serves the React + TypeScript + Vite build and proxies `/api/` to `paylite-api:8080` so `HttpOnly; SameSite=Lax` session cookies and CSRF tokens are same-origin.

```mermaid
flowchart LR
  Customer["Customer Browser (Checkout)"] --> Nginx["nginx (web:8080)"]
  Merchant["Merchant Console (React)"] --> Nginx
  Server["Merchant Server (X-API-Key + Idempotency-Key)"] --> Api["paylite-api (8080)"]
  Nginx -- "/api/* (same-origin cookie + CSRF)" --> Api
  Api -- "debit / status (no DB tx open)" --> Bank["paylite-bank (8081)"]
  Bank -- "signed HMAC-SHA256 webhook" --> Api
  Api --> PayliteDB[("PostgreSQL 18: paylite DB")]
  Bank --> BankDB[("PostgreSQL 18: bank DB")]
```

## One-Command Start

```bash
docker compose up --build
```

Open `http://localhost:8080`. Compose starts four health-checked containers:
- `postgres` (`postgres:18-alpine`) with two separate databases (`paylite` and `bank`)
- `paylite-bank` (mock bank, fault injection, HMAC webhook dispatcher with indefinite backoff retries)
- `paylite-api` (payments API, webhook verifier, retry worker, console/checkout APIs, demo-only Proof Lab)
- `web` (nginx serving the React build built with `VITE_API_MODE=real` and proxying `/api/` same-origin)

Seeded demo merchant (in `SPRING_PROFILES_ACTIVE=demo`):
- Email: `anupriyaa@lotusbooks.in`
- Password: `paylite-demo-password`
- Sample link: `/checkout/lnk_84c1a9f2` (`ORD-1043`, `₹1,199.00`)

Environment variables are documented in [`.env.example`](.env.example).

### Optional UI-Only Mock Mode

To explore the React screens without Docker or Spring Boot, set `VITE_API_MODE=mock` when running Vite (`npm run dev`). Every screen displays a **"Simulated data"** badge alongside **"Test mode: no real money"**. Production builds (`Dockerfile.web`) explicitly set `VITE_API_MODE=real`.

## 3-Minute Demo Script

1. **Create & pay a payment link:** Sign in as Lotus Books, open **Payment links**, create a link (e.g. `₹499.00`), open checkout, and pay with `success@paylite`. Refreshing or double-tapping reuses the server-derived idempotency key from `(token, attemptNumber)`.
2. **Watch silent-bank recovery:** Create a link and pay with `silent@paylite`. Checkout stays amber with *"We are checking with your bank. Please do not pay again."* (no Retry button, nothing red). Within seconds the retry worker polls `paylite-bank` and settles the payment to **Succeeded** with **1 debit**.
3. **Send a contradiction to the Review queue:** Create a link and pay with `flip@paylite` (bank approves, then sends a signed `DECLINED` webhook). Status stays **Succeeded**, **Needs review** is flagged alongside the status pill, **Bank calls** and **Webhook deliveries** (`Verified`) appear on Payment Detail, and both messages show side by side in **Review queue**. Closing the case records a note without changing status.
4. **Run the 100-request Proof Lab burst:** Open **Proof lab** and click **Run** on *100 identical requests*. The server fires 100 concurrent HTTP requests over loopback and reads bank counts from `GET /bank/metrics/{ref}` (never the bank database): **100 sent → 1 payment → 1 bank debit request → 1 debit taken → 0 server errors (`PASS`)**.

## The 9 Invariants

1. At most one bank debit per `(merchant_id, idempotency_key)` and at most one live or successful payment per `(merchant_id, order_id)`.
2. Both are enforced by PostgreSQL constraints (`UNIQUE (merchant_id, idempotency_key)` and partial unique index `WHERE status <> 'FAILED'`), not Java locks or check-then-insert.
3. `PENDING` is committed before calling the bank; no database transaction stays open during a network call.
4. Every status transition is conditional (`UPDATE ... WHERE id = ? AND status = ?`) with an append-only history row in the same transaction.
5. A timeout, lost packet, or bank error never marks a payment `FAILED`. Only an explicit decline does.
6. Money is integer paise (`BIGINT` / `long`). Decimals (including `100.0` and `100.5`) are rejected rather than truncated. React parses rupees from text with no floating-point math.
7. Webhook HMAC-SHA256 signatures are verified over raw request bytes in constant time (5-minute timestamp window) before parsing JSON.
8. Every query for merchant data filters by `merchant_id`; another merchant's record returns `404`.
9. No API keys or webhook secrets are stored in code or shipped in the browser bundle.

## Running Tests

Frontend checks (`package-lock.json` is the single JS lockfile):

```bash
npm ci
npm run lint
npm test
VITE_API_MODE=real npm run build
```

Spring Boot + Testcontainers PostgreSQL 18 integration tests (runs in Docker on JDK 17):

```powershell
$cmd = 'cp -r /workspace /tmp/build && cd /tmp/build && mvn -o -B test'
docker run --rm --add-host=host.docker.internal:host-gateway -e TESTCONTAINERS_HOST_OVERRIDE=host.docker.internal -v /var/run/docker.sock:/var/run/docker.sock -v "$($env:USERPROFILE)\.m2:/root/.m2" -v "$((Get-Location).Path)\backend:/workspace:ro" maven:3.9-eclipse-temurin-17 sh -c $cmd
```

*(For first-time runs without cached Maven artifacts, drop `-o`.)*

## Test Matrix (T1–T14)

All 14 PRD acceptance tests pass against real HTTP ports and PostgreSQL 18 (`paylite-bank`: **1/1**, `paylite-api`: **16/16**, frontend `npm test`: **16/16**):

| ID | Scenario | Expected | Status | Test |
| --- | --- | --- | --- | --- |
| T1 | 100 identical requests at once | 1 payment, 1 bank call, 1 debit, 1 ID, 0 5xx | Passing | `PayLiteIntegrationTest.t1HundredIdenticalRequestsGiveOnePaymentOneBankCallOneDebit` |
| T2 | Same key, changed amount | `422`, no new debit | Passing | `PayLiteIntegrationTest.t2T3T11T12ContractChecks` |
| T3 | 100 different keys for one order | 1 payment, 1 debit, 99× `409` | Passing | `PayLiteIntegrationTest.t2T3T11T12ContractChecks` |
| T4 | Bank takes money and goes silent | `PENDING` → `SUCCEEDED` via worker, 1 debit (and flags at check 10) | Passing | `PayLiteIntegrationTest.t4SilentBankSettledByWorkerAndFlagsAfterTenChecks` |
| T5 | Request lost before bank | Resent with same reference, 1 debit | Passing | `PayLiteIntegrationTest.t5LostRequestResentWithSameReferenceAndOneDebit` |
| T6 | Bad or stale webhook signature | `401`, nothing changes | Passing | `PayLiteIntegrationTest.t6T7T8WebhookSecurityDedupAndContradiction` |
| T7 | Same webhook 5 times | 1 status change, 4 duplicates | Passing | `PayLiteIntegrationTest.t6T7T8WebhookSecurityDedupAndContradiction` |
| T8 | Contradictory bank results / mismatch / unknown | Status unchanged, flagged when matched | Passing | `PayLiteIntegrationTest.t6T7T8WebhookSecurityDedupAndContradiction` |
| T9 | Webhook races bank response (200×) | Exactly 1 transition | Passing | `PayLiteIntegrationTest.t9WebhookArrivesBeforeBankResponseAnd200ConcurrentRaces` |
| T10 | Service killed at each crash point | Recovers per crash table (incl. mid-webhook tx rollback) | Passing | `PayLiteIntegrationTest.t10CrashRecoveryAtAllFourCrashPoints` |
| T11 | Amount `100.5` / `100.0` paise | `400`, no payment | Passing | `PayLiteIntegrationTest.t2T3T11T12ContractChecks` + `PaymentStateMachineTest` |
| T12 | Another merchant reads/closes records | `404`, no leakage | Passing | `PayLiteIntegrationTest.t2T3T11T12ContractChecks` + `step4ConsoleIsolation...` |
| T13 | Two workers at once | No payment checked twice in one round | Passing | `PayLiteIntegrationTest.t13TwoWorkersNeverCheckSamePaymentTwiceInOneRound` |
| T14 | All 16 status-event pairs | 4 succeed, 12 rejected | Passing | `PaymentStateMachineTest` + `src/core/engine.test.ts` |

Additional automated coverage:
- `WebhookDispatcherTest` (bank retries `500 → 500 → 200` with fresh signatures and same `eventId`).
- `ProdProfileIntegrationTest` (confirms `/demo/**` and `/console/demo-login` return `404` and `isDemo: false` under `prod`).
- Step 4 gate tests (concurrent checkout tabs, safe retry increment, `bankCalls`, CSV export, decimal link rejection, 200-request API-key rate-limit burst, all 5 Proof Lab scenarios).

## Measured `POST /payments` Latency

Measured against the live Docker Compose stack (`http://localhost:8080/api/payments`, nginx → `paylite-api` → `paylite-bank` → `postgres:18-alpine`) after 10 warmup calls with bank `responseDelayMs=0`, `n = 100` unique `success@paylite` payments:

| Min | p50 | p95 | p99 | Max | PRD target |
| --- | --- | --- | --- | --- | --- |
| `23.0 ms` | `33.3 ms` | **`42.3 ms`** | `60.5 ms` | `78.4 ms` | `< 500 ms` p95 |

## What This Does Not Do

- Does **not** move real money or connect to real UPI / NPCI rails.
- Does **not** handle KYC, refunds, settlements, chargebacks, or currencies other than `INR`.
- Does **not** include native mobile apps.
- Runs on **JDK 17** (`eclipse-temurin:17-jre` / `maven:3.9-eclipse-temurin-17`) without virtual threads per local environment choice, rather than the PRD's Java 25 target.
- `docker-compose.yml` and `application.yml` include clearly labeled dev fallback secrets (`dev-webhook-secret-change-me`, `dev-session-secret-change-me`) for one-command local startup; supply real secrets via environment variables before exposing any deployment outside localhost.
- The demo script was verified end to end over HTTP through nginx (`DEMO_OK`, `DEMO_SILENT`, `DEMO_FLIP`, `DEMO_BURST` all passing). Visual browser screenshots require enabling Chrome remote debugging (`chrome://inspect/#remote-debugging`) before running the automated browser walkthrough.
