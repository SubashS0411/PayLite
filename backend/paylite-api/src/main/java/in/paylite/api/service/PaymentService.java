package in.paylite.api.service;

import in.paylite.api.domain.BankOutcome;
import in.paylite.api.domain.Decision;
import in.paylite.api.domain.Event;
import in.paylite.api.domain.MoneyValidator;
import in.paylite.api.domain.PaymentStateMachine;
import in.paylite.api.domain.Status;
import in.paylite.api.security.SecurityUtils;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientResponseException;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

@Service
public class PaymentService {

    private static final Logger log = LoggerFactory.getLogger(PaymentService.class);
    private static final Pattern ORDER_ID_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{3,64}$");
    private static final Pattern PAYER_VPA_PATTERN = Pattern.compile("^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9._-]{2,32}$");

    public record PaymentRow(
        String id,
        String merchantId,
        String idempotencyKey,
        String requestHash,
        String orderId,
        long amountPaise,
        String currency,
        String payerVpa,
        String note,
        Status status,
        boolean needsReview,
        String reviewReason,
        int checkCount,
        Instant nextCheckAt,
        int webhookCount,
        int verifiedWebhookCount,
        String debitRef,
        Instant createdAt,
        Instant updatedAt
    ) {}

    public record HistoryRow(
        String id,
        String paymentId,
        String fromStatus,
        String toStatus,
        String event,
        String source,
        String title,
        String detail,
        String badgeNote,
        Instant at
    ) {}

    public record BankCallRow(
        String id,
        String paymentId,
        String merchantId,
        String kind,
        Integer httpStatus,
        String outcome,
        String debitRef,
        int durationMs,
        Instant at
    ) {}

    public record BankDebitRequest(String reference, long amountPaise, String payerVpa, String merchantId, boolean suppressAutoWebhook) {}
    public record BankDebitResponse(String status, String debitRef, Boolean duplicate, String reason) {}
    public record BankStatusResponse(String outcome, String debitRef, Long amountPaise) {}
    public record CreatePaymentResult(int httpStatus, boolean replayed, Map<String, Object> body) {}

    public static final RowMapper<PaymentRow> PAYMENT_ROW_MAPPER = (rs, _i) -> {
        Timestamp nextCheck = rs.getTimestamp("next_check_at");
        return new PaymentRow(
            rs.getString("id"),
            rs.getString("merchant_id"),
            rs.getString("idempotency_key"),
            rs.getString("request_hash"),
            rs.getString("order_id"),
            rs.getLong("amount_paise"),
            rs.getString("currency"),
            rs.getString("payer_vpa"),
            rs.getString("note"),
            Status.valueOf(rs.getString("status")),
            rs.getBoolean("needs_review"),
            rs.getString("review_reason"),
            rs.getInt("check_count"),
            nextCheck != null ? nextCheck.toInstant() : null,
            rs.getInt("webhook_count"),
            rs.getInt("verified_webhook_count"),
            rs.getString("debit_ref"),
            rs.getTimestamp("created_at").toInstant(),
            rs.getTimestamp("updated_at").toInstant()
        );
    };

    private final JdbcClient jdbc;
    private final TransactionTemplate tx;
    private final RestClient bankClient;
    private final Clock clock;
    private final String timingProfile;

    public PaymentService(
        JdbcClient jdbc,
        TransactionTemplate tx,
        RestClient bankRestClient,
        Clock clock,
        @Value("${paylite.timing-profile:demo}") String timingProfile
    ) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.bankClient = bankRestClient;
        this.clock = clock;
        this.timingProfile = timingProfile;
    }

    public CreatePaymentResult createPayment(
        String merchantId,
        String idempotencyKey,
        long amountPaise,
        String currency,
        String orderId,
        String payerVpa,
        String note,
        boolean suppressAutoWebhook
    ) {
        if (idempotencyKey == null || idempotencyKey.isBlank()) {
            return problem(400, "missing-idempotency-key", "Missing Idempotency-Key header",
                "Every POST /payments request must include an Idempotency-Key header.");
        }
        var amountError = MoneyValidator.validateAmountPaise(amountPaise);
        if (amountError.isPresent()) {
            return problem(400, "invalid-amount", "Invalid payment amount", amountError.get());
        }
        String normCurrency = currency == null ? "INR" : currency.trim().toUpperCase();
        if (!"INR".equals(normCurrency)) {
            return problem(400, "unsupported-currency", "Unsupported currency", "PayLite v1 supports INR only.");
        }
        String normOrder = orderId == null ? "" : orderId.trim();
        if (!ORDER_ID_PATTERN.matcher(normOrder).matches()) {
            return problem(400, "invalid-order-id", "Invalid orderId",
                "orderId must be 3-64 characters using letters, numbers, hyphens, or underscores.");
        }
        String normVpa = payerVpa == null ? "" : payerVpa.trim().toLowerCase();
        if (!PAYER_VPA_PATTERN.matcher(normVpa).matches()) {
            return problem(400, "invalid-payer-vpa", "Invalid payerVpa",
                "Enter a valid payer ID like success@paylite.");
        }

        String normKey = idempotencyKey.trim();
        String normNote = (note == null || note.isBlank()) ? "Payment for order " + normOrder : note.trim();
        String requestHash = SecurityUtils.computeRequestHash(amountPaise, normCurrency, normOrder, normVpa);
        String newId = "pay_" + SecurityUtils.randomHex(6);
        Instant now = clock.instant();

        // Step 1: Atomic INSERT ... ON CONFLICT DO NOTHING RETURNING (no check-then-insert).
        // Omit conflict target so PostgreSQL cleanly suppresses conflicts on BOTH
        // uq_payments_merchant_idem AND uq_payments_merchant_live_order regardless of index check order.
        Optional<PaymentRow> inserted;
        try {
            inserted = tx.execute(_status -> {
                var row = jdbc.sql("""
                        INSERT INTO payments (
                            id, merchant_id, idempotency_key, request_hash, order_id,
                            amount_paise, currency, payer_vpa, note, status, created_at, updated_at
                        ) VALUES (
                            :id, :merchantId, :idemKey, :reqHash, :orderId,
                            :amountPaise, 'INR', :payerVpa, :note, 'CREATED', :now, :now
                        )
                        ON CONFLICT DO NOTHING
                        RETURNING *
                        """)
                    .param("id", newId)
                    .param("merchantId", merchantId)
                    .param("idemKey", normKey)
                    .param("reqHash", requestHash)
                    .param("orderId", normOrder)
                    .param("amountPaise", amountPaise)
                    .param("payerVpa", normVpa)
                    .param("note", normNote)
                    .param("now", Timestamp.from(now))
                    .query(PAYMENT_ROW_MAPPER)
                    .optional();
                row.ifPresent(r -> insertHistory(r.id(), null, Status.CREATED, "CREATED", "api",
                    "Created", "Payment row committed with idempotency key " + normKey + ".", null, now));
                return row;
            });
        } catch (DuplicateKeyException ex) {
            inserted = Optional.empty();
        }

        if (inserted.isEmpty()) {
            // Read by (merchant_id, idempotency_key) first: handles both index conflict orders cleanly.
            var existingByKey = jdbc.sql("""
                    SELECT * FROM payments
                    WHERE merchant_id = :merchantId AND idempotency_key = :idemKey
                    """)
                .param("merchantId", merchantId)
                .param("idemKey", normKey)
                .query(PAYMENT_ROW_MAPPER)
                .optional();
            if (existingByKey.isPresent()) {
                var existing = existingByKey.get();
                if (!existing.requestHash().equals(requestHash)) {
                    return problem(422, "idempotency-mismatch",
                        "Idempotency key reused with different request",
                        "This Idempotency-Key was already used with different payment parameters.");
                }
                return new CreatePaymentResult(200, true, toPaymentMap(existing));
            }
            // No row for this idempotency key means the partial unique index on (merchant_id, order_id) blocked it.
            var existingLive = jdbc.sql("""
                    SELECT * FROM payments
                    WHERE merchant_id = :merchantId AND order_id = :orderId AND status <> 'FAILED'
                    """)
                .param("merchantId", merchantId)
                .param("orderId", normOrder)
                .query(PAYMENT_ROW_MAPPER)
                .optional();
            var conflictBody = new java.util.LinkedHashMap<String, Object>();
            conflictBody.put("type", "https://paylite.test/errors/order-already-live");
            conflictBody.put("title", "Order already has a live payment");
            conflictBody.put("status", 409);
            conflictBody.put("detail", "Order " + normOrder + " already has a live or successful payment.");
            existingLive.map(PaymentRow::id).ifPresent(id -> conflictBody.put("existingPaymentId", id));
            return new CreatePaymentResult(409, false, conflictBody);
        }

        PaymentRow created = inserted.get();

        // Step 2: Move CREATED -> PENDING and COMMIT BEFORE calling the bank (Rule 4).
        double jitter = ThreadLocalRandom.current().nextDouble(-0.2, 0.2);
        Instant initialNextCheck = now.plus(PaymentStateMachine.computeRetrySchedule(timingProfile, 0, jitter).delay());
        boolean movedToPending = Boolean.TRUE.equals(tx.execute(_s ->
            conditionalTransition(created.id(), Status.CREATED, Event.SENT_TO_BANK, "api",
                "Pending, sent to bank",
                "Committed Pending before calling bank with reference " + created.id() + ".",
                null, null, initialNextCheck, false)
        ));

        // Step 3: Call the bank OUTSIDE any database transaction.
        if (movedToPending) {
            MDC.put("paymentId", created.id());
            try {
                BankDebitResponse bankResp = callBankDebit(new BankDebitRequest(
                    created.id(), created.amountPaise(), normVpa, merchantId, suppressAutoWebhook
                ));
                if (bankResp != null && "APPROVED".equals(bankResp.status())) {
                    applyBankResult(created.id(), BankOutcome.APPROVED, "bank_response", bankResp.debitRef(), null);
                } else if (bankResp != null && "DECLINED".equals(bankResp.status())) {
                    applyBankResult(created.id(), BankOutcome.DECLINED, "bank_response", bankResp.debitRef(), null);
                } else {
                    // Rule 7: Silence / timeout / lost is NEVER a failure.
                    applyBankResult(created.id(), BankOutcome.PROCESSING, "bank_response",
                        bankResp != null ? bankResp.debitRef() : null, null);
                }
                log.info("merchantId={} payerVpa={} action=create_completed",
                    merchantId, SecurityUtils.maskPayerVpa(normVpa));
            } finally {
                MDC.remove("paymentId");
            }
        }

        PaymentRow latest = findByIdInternal(created.id()).orElse(created);
        return new CreatePaymentResult(201, false, toPaymentMap(latest));
    }

    /**
     * Single unified state-application path shared by bank HTTP response, webhook, and retry worker.
     * Executes conditional UPDATE ... WHERE id = ? AND status = ? with history row in ONE transaction.
     */
    public String applyBankResult(String paymentId, BankOutcome outcome, String source, String debitRef, String eventId) {
        for (int attempt = 0; attempt < 5; attempt++) {
            String result = tx.execute(_s -> applyBankResultInTx(paymentId, outcome, source, debitRef, eventId));
            if (result != null) {
                return result;
            }
        }
        return "DUPLICATE";
    }

    public String applyBankResultInTx(String paymentId, BankOutcome outcome, String source, String debitRef, String eventId) {
        var opt = findByIdInternal(paymentId);
        if (opt.isEmpty()) return "DUPLICATE";
        PaymentRow current = opt.get();
        Decision decision = PaymentStateMachine.decide(current.status(), outcome);
        Instant now = clock.instant();

        if (decision == Decision.IGNORE) {
            if ("webhook".equals(source) && (outcome == BankOutcome.APPROVED || outcome == BankOutcome.DECLINED)) {
                insertHistory(paymentId, current.status(), current.status(), "DUPLICATE_IGNORED", source,
                    "Duplicate bank result ignored",
                    "Received " + outcome + (eventId != null ? " (" + eventId + ")" : "") + " while already " + current.status() + ".",
                    null, now);
            }
            return "DUPLICATE";
        }

        if (decision == Decision.FLAG_FOR_REVIEW) {
            String reason = (current.status() == Status.SUCCEEDED && outcome == BankOutcome.DECLINED)
                ? "Bank said approved, then declined"
                : (current.status() == Status.FAILED && outcome == BankOutcome.APPROVED)
                    ? "Bank said declined, then approved"
                    : "Unexpected bank result (" + outcome + ") while payment was " + current.status();
            jdbc.sql("""
                    UPDATE payments
                    SET needs_review = TRUE, review_reason = :reason, updated_at = :now
                    WHERE id = :id
                    """)
                .param("reason", reason)
                .param("now", Timestamp.from(now))
                .param("id", paymentId)
                .update();
            insertHistory(paymentId, current.status(), current.status(), "CONTRADICTION_FLAGGED", source,
                "Flagged for review",
                reason + (eventId != null ? " (event " + eventId + ")" : "") + ". Existing status preserved.",
                null, now);
            return "CONTRADICTION";
        }

        boolean fromWorker = "retry_worker".equals(source);
        if (outcome == BankOutcome.APPROVED) {
            boolean updated = conditionalTransition(paymentId, Status.PENDING, Event.BANK_APPROVED, source,
                "Succeeded",
                fromWorker ? "Retry worker confirmed bank debit (1 debit)." : "Conditional update applied; 1 bank debit confirmed.",
                null, debitRef, null, fromWorker);
            return updated ? "APPLIED" : null; // null triggers reread + re-decide
        }

        if (outcome == BankOutcome.DECLINED) {
            boolean updated = conditionalTransition(paymentId, Status.PENDING, Event.BANK_DECLINED, source,
                "Failed",
                "Bank explicitly declined the payment. No money was taken.",
                null, debitRef, null, fromWorker);
            return updated ? "APPLIED" : null;
        }

        int nextChecks = current.checkCount() + (fromWorker ? 1 : 0);
        double jitter = ThreadLocalRandom.current().nextDouble(-0.2, 0.2);
        var schedule = PaymentStateMachine.computeRetrySchedule(timingProfile, nextChecks, jitter);
        Instant nextCheckAt = now.plus(schedule.delay());
        boolean updated = conditionalTransition(paymentId, Status.PENDING, Event.BANK_TIMED_OUT, source,
            outcome == BankOutcome.NOT_FOUND ? "Not found at bank — scheduled resend" : "Status check " + Math.max(1, nextChecks) + ": still processing",
            outcome == BankOutcome.NOT_FOUND
                ? "Bank had no record for this reference. Resending with the exact same reference."
                : "No definitive response yet. A timeout is not a failure.",
            "A timeout is not a failure",
            debitRef,
            nextCheckAt,
            fromWorker);
        if (updated && schedule.shouldFlagForReview() && !current.needsReview()) {
            jdbc.sql("UPDATE payments SET needs_review = TRUE, review_reason = :reason, updated_at = :now WHERE id = :id")
                .param("reason", "Still pending after " + nextChecks + " status checks")
                .param("now", Timestamp.from(now))
                .param("id", paymentId)
                .update();
            insertHistory(paymentId, Status.PENDING, Status.PENDING, "MAX_CHECKS_FLAGGED", source,
                "Flagged for manual review",
                "Reached " + nextChecks + " checks under " + timingProfile + " profile. Never marked Failed.",
                null, now);
        }
        return updated ? "APPLIED" : null;
    }

    public boolean conditionalTransition(
        String paymentId,
        Status expectedFrom,
        Event event,
        String source,
        String title,
        String detail,
        String badgeNote,
        String debitRef,
        Instant nextCheckAt,
        boolean incrementCheck
    ) {
        Optional<Status> nextOpt = PaymentStateMachine.transition(expectedFrom, event);
        if (nextOpt.isEmpty()) return false;
        Status nextStatus = nextOpt.get();
        Instant now = clock.instant();
        int changed = jdbc.sql("""
                UPDATE payments
                SET status = :toStatus,
                    debit_ref = COALESCE(debit_ref, :debitRef),
                    check_count = check_count + :incCheck,
                    next_check_at = :nextCheckAt,
                    updated_at = :now
                WHERE id = :id AND status = :fromStatus
                """)
            .param("toStatus", nextStatus.name())
            .param("debitRef", debitRef)
            .param("incCheck", incrementCheck ? 1 : 0)
            .param("nextCheckAt", nextCheckAt != null ? Timestamp.from(nextCheckAt) : null)
            .param("now", Timestamp.from(now))
            .param("id", paymentId)
            .param("fromStatus", expectedFrom.name())
            .update();
        if (changed == 1) {
            insertHistory(paymentId, expectedFrom, nextStatus, event.name(), source, title, detail, badgeNote, now);
            return true;
        }
        return false;
    }

    public BankDebitResponse callBankDebit(BankDebitRequest req) {
        long startNs = System.nanoTime();
        Integer httpStatus = null;
        String outcome = "TIMEOUT";
        String debitRef = null;
        try {
            var entity = bankClient.post()
                .uri("/bank/debits")
                .contentType(MediaType.APPLICATION_JSON)
                .body(req)
                .retrieve()
                .toEntity(BankDebitResponse.class);
            httpStatus = entity.getStatusCode().value();
            BankDebitResponse body = entity.getBody();
            outcome = body != null && body.status() != null ? body.status() : "UNKNOWN";
            debitRef = body != null ? body.debitRef() : null;
            return body;
        } catch (RestClientResponseException ex) {
            httpStatus = ex.getStatusCode().value();
            outcome = "HTTP_ERROR";
            log.warn("paymentId={} action=bank_debit_http_error status={}", req.reference(), httpStatus);
            return null;
        } catch (Exception ex) {
            log.warn("paymentId={} action=bank_debit_timeout error={}", req.reference(), ex.getClass().getSimpleName());
            return null;
        } finally {
            int durationMs = (int) Math.min(Integer.MAX_VALUE, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs));
            recordBankCall(req.reference(), req.merchantId(), "DEBIT", httpStatus, outcome, debitRef, durationMs);
        }
    }

    public BankStatusResponse callBankStatus(String merchantId, String reference) {
        long startNs = System.nanoTime();
        Integer httpStatus = null;
        String outcome = "TIMEOUT";
        String debitRef = null;
        try {
            var entity = bankClient.get()
                .uri("/bank/debits/{ref}", reference)
                .retrieve()
                .toEntity(BankStatusResponse.class);
            httpStatus = entity.getStatusCode().value();
            BankStatusResponse body = entity.getBody();
            outcome = body != null && body.outcome() != null ? body.outcome() : "UNKNOWN";
            debitRef = body != null ? body.debitRef() : null;
            return body;
        } catch (RestClientResponseException ex) {
            httpStatus = ex.getStatusCode().value();
            outcome = "HTTP_ERROR";
            log.warn("paymentId={} action=bank_status_http_error status={}", reference, httpStatus);
            return null;
        } catch (Exception ex) {
            log.warn("paymentId={} action=bank_status_error error={}", reference, ex.getClass().getSimpleName());
            return null;
        } finally {
            int durationMs = (int) Math.min(Integer.MAX_VALUE, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs));
            recordBankCall(reference, merchantId, "STATUS_CHECK", httpStatus, outcome, debitRef, durationMs);
        }
    }

    private void recordBankCall(
        String paymentId,
        String merchantId,
        String kind,
        Integer httpStatus,
        String outcome,
        String debitRef,
        int durationMs
    ) {
        try {
            jdbc.sql("""
                    INSERT INTO bank_calls (
                        id, payment_id, merchant_id, kind, http_status, outcome, debit_ref, duration_ms, at
                    ) VALUES (
                        :id, :paymentId, :merchantId, :kind, :httpStatus, :outcome, :debitRef, :durationMs, :at
                    )
                    """)
                .param("id", "bcl_" + SecurityUtils.randomHex(6))
                .param("paymentId", paymentId)
                .param("merchantId", merchantId)
                .param("kind", kind)
                .param("httpStatus", httpStatus)
                .param("outcome", outcome)
                .param("debitRef", debitRef)
                .param("durationMs", durationMs)
                .param("at", Timestamp.from(clock.instant()))
                .update();
        } catch (Exception ex) {
            log.warn("paymentId={} action=bank_call_log_failed error={}", paymentId, ex.getClass().getSimpleName());
        }
    }

    public List<BankCallRow> listBankCallsForMerchant(String merchantId, String paymentId) {
        return jdbc.sql("""
                SELECT id, payment_id, merchant_id, kind, http_status, outcome, debit_ref, duration_ms, at
                FROM bank_calls
                WHERE payment_id = :paymentId AND merchant_id = :merchantId
                ORDER BY at ASC
                """)
            .param("paymentId", paymentId)
            .param("merchantId", merchantId)
            .query((rs, _i) -> {
                int rawStatus = rs.getInt("http_status");
                Integer httpStatus = rs.wasNull() ? null : rawStatus;
                return new BankCallRow(
                    rs.getString("id"),
                    rs.getString("payment_id"),
                    rs.getString("merchant_id"),
                    rs.getString("kind"),
                    httpStatus,
                    rs.getString("outcome"),
                    rs.getString("debit_ref"),
                    rs.getInt("duration_ms"),
                    rs.getTimestamp("at").toInstant()
                );
            })
            .list();
    }

    public Map<String, Long> countDebitCallsByPaymentForMerchant(String merchantId) {
        var counts = new java.util.HashMap<String, Long>();
        jdbc.sql("""
                SELECT payment_id, COUNT(*) AS cnt
                FROM bank_calls
                WHERE merchant_id = :merchantId AND kind = 'DEBIT'
                GROUP BY payment_id
                """)
            .param("merchantId", merchantId)
            .query((rs, _i) -> Map.entry(rs.getString("payment_id"), rs.getLong("cnt")))
            .list()
            .forEach(e -> counts.put(e.getKey(), e.getValue()));
        return counts;
    }

    public Optional<PaymentRow> findByIdInternal(String paymentId) {
        return jdbc.sql("SELECT * FROM payments WHERE id = :id")
            .param("id", paymentId)
            .query(PAYMENT_ROW_MAPPER)
            .optional();
    }

    public Optional<PaymentRow> findForMerchant(String merchantId, String paymentId) {
        return jdbc.sql("SELECT * FROM payments WHERE id = :id AND merchant_id = :merchantId")
            .param("id", paymentId)
            .param("merchantId", merchantId)
            .query(PAYMENT_ROW_MAPPER)
            .optional();
    }

    public List<PaymentRow> listForMerchant(String merchantId, String statusFilter, String search) {
        return listForMerchant(merchantId, statusFilter, search, null);
    }

    public List<PaymentRow> listForMerchant(String merchantId, String statusFilter, String search, String range) {
        String normStatus = statusFilter == null ? "ALL" : statusFilter.trim().toUpperCase();
        String normSearch = search == null ? "" : search.trim().toLowerCase();
        String normRange = range == null ? "all" : range.trim().toLowerCase();
        Instant cutoff = switch (normRange) {
            case "today" -> clock.instant().minus(Duration.ofHours(24));
            case "7d" -> clock.instant().minus(Duration.ofDays(7));
            default -> null;
        };
        return jdbc.sql("""
                SELECT * FROM payments
                WHERE merchant_id = :merchantId
                  AND (
                      :status = 'ALL'
                      OR (:status = 'NEEDS_REVIEW' AND needs_review = TRUE)
                      OR (:status <> 'NEEDS_REVIEW' AND status = :status)
                  )
                  AND (
                      :search = ''
                      OR LOWER(order_id) LIKE '%' || :search || '%'
                      OR LOWER(id) LIKE '%' || :search || '%'
                      OR LOWER(payer_vpa) LIKE '%' || :search || '%'
                  )
                  AND (:hasCutoff = FALSE OR created_at >= :cutoff)
                ORDER BY created_at DESC
                """)
            .param("merchantId", merchantId)
            .param("status", normStatus)
            .param("search", normSearch)
            .param("hasCutoff", cutoff != null)
            .param("cutoff", cutoff != null ? Timestamp.from(cutoff) : Timestamp.from(Instant.EPOCH))
            .query(PAYMENT_ROW_MAPPER)
            .list();
    }

    public List<HistoryRow> listHistory(String paymentId) {
        return jdbc.sql("SELECT * FROM payment_status_history WHERE payment_id = :id ORDER BY at ASC")
            .param("id", paymentId)
            .query((rs, _i) -> new HistoryRow(
                rs.getString("id"),
                rs.getString("payment_id"),
                rs.getString("from_status"),
                rs.getString("to_status"),
                rs.getString("event"),
                rs.getString("source"),
                rs.getString("title"),
                rs.getString("detail"),
                rs.getString("badge_note"),
                rs.getTimestamp("at").toInstant()
            ))
            .list();
    }

    public void insertHistory(String paymentId, Status fromStatus, Status toStatus, String event, String source, String title, String detail, String badgeNote, Instant at) {
        jdbc.sql("""
                INSERT INTO payment_status_history (
                    id, payment_id, from_status, to_status, event, source, title, detail, badge_note, at
                ) VALUES (
                    :id, :paymentId, :fromStatus, :toStatus, :event, :source, :title, :detail, :badgeNote, :at
                )
                """)
            .param("id", "hst_" + SecurityUtils.randomHex(6))
            .param("paymentId", paymentId)
            .param("fromStatus", fromStatus != null ? fromStatus.name() : null)
            .param("toStatus", toStatus.name())
            .param("event", event)
            .param("source", source)
            .param("title", title)
            .param("detail", detail)
            .param("badgeNote", badgeNote)
            .param("at", Timestamp.from(at))
            .update();
    }

    public Map<String, Object> toPaymentMap(PaymentRow p) {
        var map = new java.util.LinkedHashMap<String, Object>();
        map.put("id", p.id());
        map.put("merchantId", p.merchantId());
        map.put("idempotencyKey", p.idempotencyKey());
        map.put("requestHash", p.requestHash());
        map.put("orderId", p.orderId());
        map.put("amountPaise", p.amountPaise());
        map.put("currency", p.currency());
        map.put("payerVpa", p.payerVpa());
        map.put("note", p.note());
        map.put("status", p.status().name());
        map.put("needsReview", p.needsReview());
        map.put("reviewReason", p.reviewReason());
        map.put("checkCount", p.checkCount());
        map.put("nextCheckAt", p.nextCheckAt() != null ? p.nextCheckAt().toString() : null);
        map.put("webhookCount", p.webhookCount());
        map.put("verifiedWebhookCount", p.verifiedWebhookCount());
        map.put("debitRef", p.debitRef());
        map.put("createdAt", p.createdAt().toString());
        map.put("updatedAt", p.updatedAt().toString());
        return map;
    }

    private CreatePaymentResult problem(int status, String slug, String title, String detail) {
        return new CreatePaymentResult(status, false, Map.of(
            "type", "https://paylite.test/errors/" + slug,
            "title", title,
            "status", status,
            "detail", detail
        ));
    }
}
