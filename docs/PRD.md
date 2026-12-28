PayLite: product requirements
Dec 25, 2026 · @Anupriyaa
Product overview
PayLite is a UPI-style payment product for small merchants with one promise: a customer is never charged twice. It runs against a fake bank, so no real money moves.
The problem is ordinary. A customer taps Pay again because the screen stalled, or a bank takes the money and then goes silent. A careless system charges twice, or reports a paid order as failed.
Goal	How it is measured	Target
No double charge	Bank debits per order across all failure tests	Never more than 1
No lost payment	Pending payments with neither a next check nor a review flag	0
Honest status	Payments marked Failed without a bank decline	0
Visible proof	100 identical requests fired from the console	1 payment, 1 bank call, 1 debit
Easy start	New merchant from sign-up to first test payment	Under 5 minutes
What makes it a product rather than a CRUD demo:
A hosted checkout page that is safe to refresh and double-click
A merchant console with a payment timeline and a review queue
Test payer IDs that trigger each bank failure on demand
A Proof Lab that shows the no-double-charge evidence on screen
Not in version 1: real money, a real UPI or NPCI connection, KYC, refunds, settlement, other currencies, native mobile apps.
Users and product experience
PayLite serves a merchant, the merchant’s customer, and a reviewer who wants proof that it holds up.
Screen	For	What it does
Sign-up and onboarding	Merchant	Create the business, see a test API key once, make a first payment link
Overview	Merchant	Amount collected today, success rate, payments pending, payments needing review
Payments	Merchant	Search and filter by status, date and order ID
Payment detail	Merchant	Timeline of every status change, bank call and webhook, with signature result
Payment links	Merchant	Fix the order ID and amount, then share a link or QR code
Hosted checkout	Customer	Pay once, watch confirmation, get a receipt
Review queue	Merchant	See contradictory bank results, add a note, close the case
Developers	Merchant	Create and revoke API keys, quickstart, webhook log
Bank Simulator	Reviewer	Set how often the bank approves, declines, delays or repeats
Proof Lab	Reviewer	Run failure scenarios and see counts of payments, bank calls and debits
Rules for the checkout experience:
The server derives the idempotency key from the link and attempt number, so refresh, double-click and a second tab reuse it.
The Pay button disables on click, but safety never depends on the button.
A pending payment reads: “We are checking with your bank. Please do not pay again.”
A timeout is never shown as a failure.
Retry appears only after the bank has declined.
Across the product:
Every screen shows “Test mode: no real money”.
Amounts use Indian grouping, such as ₹1,23,456.78.
Status is always a text label as well as a colour, meeting WCAG 2.1 AA.
Checkout is designed for phones first, the console for desktop first.
PayLite uses its own brand, with no UPI or NPCI logos.
Payment lifecycle
A payment has four states, and only four state and event pairs are valid. The other twelve are rejected.
![Diagram: Only a bank answer can finish a payment (payment states · 4 states, 4 valid moves)](images/chart-7312f71bb82a1978.png)
Created
Pending
Succeeded 🟢
Failed 🔴
worker rechecks until answered
Created → Pending: sent to bank
Pending → Succeeded: approved
Pending → Failed: declined
Pending → Pending: timed out: stays Pending
Save the payment as Created and commit.
Move it to Pending and commit, before calling the bank.
Call the bank, using the payment ID as the reference. No database transaction stays open during the call.
Apply the answer. The response, the webhook and the worker all use the same code path.
Payment is	Bank says	PayLite does
Pending	Approved	Moves to Succeeded
Pending	Declined	Moves to Failed
Pending	Nothing yet, or timeout	Stays Pending and schedules a check
Succeeded or Failed	The same result again	Ignores it and logs a duplicate
Succeeded	Declined	Keeps the status and flags for review
Failed	Approved	Keeps the status and flags for review
Created	Any result	Keeps the status and flags for review
Review is a flag on the payment, not a fifth status.
Reliability rules: no double charge
Eight rules carry the promise, and the database enforces the critical ones so a code bug cannot quietly break them.
Rule	How it is enforced
1. One payment per key	`UNIQUE (merchant_id, idempotency_key)` with `ON CONFLICT DO NOTHING`. Only the request that inserted the row calls the bank.
2. Same key means same request	Store a SHA-256 fingerprint of amount, currency, order ID and payer ID. A match returns the original. A mismatch is an error.
3. One live payment per order	Partial unique index on `(merchant_id, order_id) WHERE status <> 'FAILED'`. A retry under a new key cannot charge again.
4. Record intent first	Commit Pending before the bank is called.
5. Conditional updates	`UPDATE ... WHERE id = ? AND status = ?`, with the history row in the same transaction. If no row changes, reread and apply the result table again.
6. The bank removes duplicates too	The mock bank allows one debit per reference, so a resend cannot debit twice.
7. Silence is not failure	Only an explicit decline from the bank sets Failed.
8. Whole paise only	Amounts are `BIGINT`. Decimals are rejected, not truncated. React converts typed rupees to paise from the text, never through floating point.
Rule 3 goes beyond your brief. Idempotency keys alone do not stop a merchant who sends a new key for the same order.
A crash at any step has a defined recovery:
Crash happens	Left behind	Recovery
After saving, before Pending	Created, never sent	Worker claims it after 30 seconds and sends it
After Pending, before the bank call	Pending, bank has no record	Status check returns not found, so resend the same reference
After the bank call, before saving	Pending, bank has a result	Status check applies the result
While handling a webhook	Nothing committed	Bank redelivers until it gets a success reply
Resending is safe here only because the mock bank rejects duplicate references. With a real bank, confirm that guarantee first.
API, webhooks and data model
Merchant servers use API keys, the console uses a login session, and the bank signs every callback.
Endpoint	Caller	Purpose
`POST /payments`	Merchant server	Create a payment. Needs `X-API-Key` and `Idempotency-Key`.
`GET /payments/{id}`	Merchant	Status and history
`GET /payments`	Merchant	List and filter
`POST /webhooks/bank`	Bank	Signed result
`/console/**`	Merchant console	Sign-up, login, keys, links, review queue, metrics
`/checkout/{token}`	Customer	Show a payment link and pay it
`/demo/**`	Demo profile only	Simulator settings and Proof Lab runs
```http
POST /payments
X-API-Key: sk_test_...
Idempotency-Key: ORD-1042-attempt-1
Content-Type: application/json

{"amountPaise": 49900, "currency": "INR", "orderId": "ORD-1042", "payerVpa": "success@paylite"}
```
Reply	When
201	New payment. The body carries its current status.
200	Same key and same body. Returns the original with `Idempotent-Replayed: true`.
400	Missing key, decimal amount, or amount outside 100 to 10,000,000 paise (₹1 to ₹1,00,000)
401	Bad or revoked API key
404	No such payment, or it belongs to another merchant
409	The order already has a live or successful payment
422	Same key with a different body
The IETF Idempotency-Key draft also uses 422 for a changed body. It suggests 409 while the first request is still running. PayLite instead returns the existing payment, so identical requests always get the same answer.
Webhook rules
Headers are `X-Bank-Timestamp` and `X-Bank-Signature`, an HMAC-SHA256 of `timestamp + "." + raw body`.
Verify the raw bytes before parsing, compare in constant time, and reject timestamps older than 5 minutes.
The bank signs each redelivery afresh and keeps the same `eventId`.
Save the `eventId` in the same transaction as the status change.
A wrong amount or unknown payment is recorded for investigation and changes no status.
Reply 200 once recorded, 401 for a bad signature, and 5xx to ask for redelivery.
Data model
Table	Key columns	Constraint
`merchants`	id, name, email, password_hash	Unique email
`api_keys`	merchant_id, prefix, key_hash, revoked_at	Unique key hash
`payments`	id, merchant_id, idempotency_key, request_hash, order_id, amount_paise, payer_vpa, status, needs_review, review_reason, check_count, next_check_at	Rules 1 and 3, amount above zero
`payment_status_history`	payment_id, from_status, to_status, event, source, at	Append only
`webhook_events`	event_id, payment_id, disposition, received_at	Primary key event_id
`payment_links`	token, merchant_id, order_id, amount_paise, expires_at	Unique order per merchant
`review_actions`	payment_id, note, actor, at	Append only
`bank_debits` (bank)	reference, amount_paise, outcome	Unique reference
`bank_request_log` (bank)	reference, received_at	One row per request received
Architecture, mock bank and retry worker
Two Spring Boot services, one PostgreSQL server and a React app start with `docker compose up --build`.
![Diagram: Every payment goes through one service and one database (architecture · web app, API, mock bank, database)](images/chart-061778ceea7219a8.png)
React web app · console, checkout, lab
Merchant server · API key, idempotency key
PayLite API (highlighted) · payments, webhooks · retry worker
Mock bank · debits, status · fault injection
PostgreSQL · one database per service
React web app → PayLite API: session
Merchant server → PayLite API: POST /payments
PayLite API → Mock bank: debit, status
Mock bank → PayLite API: signed webhook
PayLite API → PostgreSQL
Mock bank → PostgreSQL
Part	Choice
Web app	React, TypeScript, Vite
Services	Spring Boot 4.2 with Spring Web and Validation, Java 25, virtual threads
Data	PostgreSQL 18, Flyway, Spring Data JDBC. The bank has its own database.
Retry worker	`@Scheduled`
Tests and build	JUnit 5, Testcontainers, Maven, Docker Compose
Test payer IDs make every bank failure repeatable on demand:
Payer ID	What the bank does	Expected result
`success@paylite`	Approves at once	Succeeded
`decline@paylite`	Declines at once	Failed
`slow@paylite`	Answers too late, then sends a webhook	Succeeded
`silent@paylite`	Takes the money and never calls back	Succeeded through the worker
`lost@paylite`	Never receives the first request	Succeeded after a resend, one debit
`repeat@paylite`	Sends the same webhook 5 times	Succeeded, one status change
`flip@paylite`	Sends approved, then declined	Succeeded and flagged
Any other payer ID follows the random mix set in the Bank Simulator. PayLite waits 3 seconds for the bank, and slow replies take 6.
Retry worker. Every second it claims due payments with `FOR UPDATE SKIP LOCKED` and moves their next check time forward. It then calls the bank outside that transaction. The bank answers approved, declined, processing or not found.
Timing profile	First check	Later checks	If still unknown
Demo	5 seconds	10, 20, 40, 80 seconds, then every 5 minutes, with ±20% jitter	Flag after 10 checks, keep checking
UPI-like	90 seconds	About 10 and 60 minutes	Flag for review after the third check
The UPI-like profile follows NPCI’s 2025 rule for status checks: first one after 90 seconds, at most three in two hours. The first delay was expected to drop to 45–60 seconds later. Neither profile ever marks an unknown payment as Failed.
Security and quality requirements
PayLite handles no real money, but it is built as if it did.
Area	Requirement
API keys	Random 256-bit, shown once, stored only as a hash, revocable
Console login	BCrypt passwords, HttpOnly SameSite session cookie, CSRF protection
Browser code	No API key or webhook secret is ever in the React bundle
Merchant isolation	Every query filters by merchant. Another merchant’s data returns 404.
Secrets	Read from environment variables, with a sample `.env.example`
Checkout links	Long random token with an expiry
Demo controls	Exist only in the `demo` profile
Rate limit	Per API key, with a burst of at least 200 so the proof test is not blocked
Logs	Structured, with payment ID on every line, and no secrets or full payer IDs
Health	Health endpoints for each service, used by Docker Compose
Speed	`POST /payments` under 500 ms at the 95th percentile with a fast bank
Load	100 identical requests at once produce no server errors
Accessibility	WCAG 2.1 AA, keyboard friendly, works at 360 px width
Test plan and acceptance criteria
The release gate is T1: 100 identical requests at once give one payment and one bank debit.
Test	Scenario	Pass when
T1	100 identical requests at once	1 payment, 1 debit request reaching the bank, 1 debit, 100 replies with one payment ID, 0 server errors
T2	Same key, changed amount	422 and no new debit
T3	100 different keys for one order	1 payment, 1 debit, 99 replies of 409
T4	Bank takes money and goes silent	Pending, then Succeeded by the worker, 1 debit
T5	Request lost before the bank	Resent, 1 debit
T6	Bad or stale signature	401 and nothing changes
T7	Same webhook 5 times	1 status change
T8	Contradictory results	Status unchanged and flagged
T9	Webhook races the response	Exactly one transition
T10	Service killed at each crash point	Recovers as the crash table says
T11	Amount of 100.5 paise	400 and no payment
T12	Another merchant reads a payment	404
T13	Two workers at once	No payment checked twice in one round
T14	All 16 status and event pairs	4 succeed and 12 are rejected
Three rules keep the tests honest:
Run T1 over a real HTTP port against real PostgreSQL, releasing all 100 requests together.
Count requests at the bank, not only debits. A bank that removes duplicates would hide 100 calls.
Prove T1 can fail: temporarily let replays call the bank, watch it fail, then revert.
The Proof Lab sends its burst from the server. Browsers limit parallel connections to one host, so a browser-side burst is not a true test.
Build plan, risks and decisions
Plan on six part-time weeks. Your 4 to 6 week estimate was for the core, and this plan adds a product interface.
Week	Build	Done when	Prompt
1	Project skeleton and state machine	T14 passes	1
2	API, database, idempotency, minimal bank	T1–T3, T11 and T12 pass	2
3	Bank faults and signed webhooks	T6–T9 pass	3
4	Retry worker and crash recovery	T4, T5, T10 and T13 pass	4
5	Console, checkout, Simulator, Proof Lab screens	Refresh and double-click are safe in the mock	5
6	Console and checkout API, Docker Compose, README with flow diagram	The full demo runs from one command	6, 7, then 8
Demo script (3 minutes): make a payment link and pay it. Pay as `silent@paylite` and watch the worker settle it. Send `flip@paylite` to the review queue. Finish with the 100-request proof.
Risk	Response
AI Studio runs web app servers on Node.js, so it cannot run Spring Boot	Generate the backend there, then compile and test on your computer after every prompt
Generated code uses outdated Spring or Jackson calls	Versions are pinned in the prompts. Paste compiler errors back.
The model weakens a test to make it pass	Read every test change before accepting it
The interface swallows the schedule	Finish weeks 1–4 as a working backend first
Decisions taken here, which you can change:
The backend is Spring Boot and the frontend is React. Your Haskell code defines the behaviour.
One live payment per order is added to your rules.
Amounts run from ₹1 to ₹1,00,000.
The console uses email login, so API keys never reach the browser.