package in.paylite.api.service;

import in.paylite.api.domain.MoneyValidator;
import in.paylite.api.domain.PaymentStateMachine;
import in.paylite.api.domain.Status;
import in.paylite.api.security.SecurityUtils;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.regex.Pattern;

@Service
public class ConsoleService {

    private static final Pattern ORDER_ID_PATTERN = Pattern.compile("^[a-zA-Z0-9_-]{3,64}$");
    private static final Pattern CSV_FORMULA_PREFIX = Pattern.compile("^[=+\\-@\\t\\r].*");
    private static final DateTimeFormatter HOUR_LABEL_FMT = DateTimeFormatter.ofPattern("HH:00", Locale.ENGLISH).withZone(ZoneOffset.UTC);
    private static final DateTimeFormatter DAY_KEY_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd", Locale.ENGLISH).withZone(ZoneOffset.UTC);
    private static final DateTimeFormatter DAY_LABEL_FMT = DateTimeFormatter.ofPattern("dd MMM", Locale.ENGLISH).withZone(ZoneOffset.UTC);
    private static final List<String> RECONCILIATION_HEADERS = List.of(
        "Payment ID", "Order ID", "Idempotency Key", "Amount (INR)", "Amount (Paise)",
        "Currency", "Payer ID", "Status", "Needs Review", "Review Reason",
        "Bank Debit Ref", "Bank Requests", "Debits Count", "Status Checks",
        "Webhooks Received", "Verified Webhooks", "Created At", "Updated At"
    );

    public record MerchantRecord(String id, String name, String email, String userName, String passwordHash, String accentColor, Instant createdAt) {}
    public record LinkRecord(String token, String merchantId, String orderId, long amountPaise, String note, Instant expiresAt, int attemptNumber, String latestPaymentId, Instant createdAt) {}

    private final JdbcClient jdbc;
    private final TransactionTemplate tx;
    private final PaymentService payments;
    private final Clock clock;

    public ConsoleService(JdbcClient jdbc, TransactionTemplate tx, PaymentService payments, Clock clock) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.payments = payments;
        this.clock = clock;
    }

    public Optional<MerchantRecord> findMerchantById(String id) {
        return jdbc.sql("SELECT * FROM merchants WHERE id = :id")
            .param("id", id)
            .query((rs, _i) -> new MerchantRecord(
                rs.getString("id"), rs.getString("name"), rs.getString("email"),
                rs.getString("user_name"), rs.getString("password_hash"),
                rs.getString("checkout_accent_color"), rs.getTimestamp("created_at").toInstant()
            ))
            .optional();
    }

    public Optional<MerchantRecord> authenticate(String email, String password) {
        return jdbc.sql("SELECT * FROM merchants WHERE LOWER(email) = LOWER(:email)")
            .param("email", email == null ? "" : email.trim())
            .query((rs, _i) -> new MerchantRecord(
                rs.getString("id"), rs.getString("name"), rs.getString("email"),
                rs.getString("user_name"), rs.getString("password_hash"),
                rs.getString("checkout_accent_color"), rs.getTimestamp("created_at").toInstant()
            ))
            .optional()
            .filter(m -> password != null && SecurityUtils.verifyPassword(password, m.passwordHash()));
    }

    public Optional<String> resolveMerchantIdByApiKey(String rawKey) {
        if (rawKey == null || !rawKey.startsWith("sk_test_")) return Optional.empty();
        String hash = SecurityUtils.sha256Hex(rawKey.trim());
        return jdbc.sql("SELECT merchant_id FROM api_keys WHERE key_hash = :hash AND revoked_at IS NULL")
            .param("hash", hash)
            .query(String.class)
            .optional();
    }

    public long countNeedsReview(String merchantId) {
        return jdbc.sql("SELECT COUNT(*) FROM payments WHERE merchant_id = :mid AND needs_review = TRUE")
            .param("mid", merchantId)
            .query(Long.class)
            .single();
    }

    public Map<String, Object> createMerchant(String businessName, String email, String password) {
        String id = "mrc_" + SecurityUtils.randomHex(6);
        String userName = businessName.trim().split("\\s+")[0];
        String hash = SecurityUtils.hashPassword(password);
        Instant now = clock.instant();
        String rawKey = "sk_test_" + SecurityUtils.randomHex(32); // 256-bit random key
        tx.executeWithoutResult(_s -> {
            jdbc.sql("""
                    INSERT INTO merchants (id, name, email, user_name, password_hash, created_at)
                    VALUES (:id, :name, LOWER(:email), :userName, :hash, :now)
                    """)
                .param("id", id).param("name", businessName.trim()).param("email", email.trim())
                .param("userName", userName).param("hash", hash).param("now", Timestamp.from(now))
                .update();
            jdbc.sql("""
                    INSERT INTO api_keys (id, merchant_id, prefix, key_hash, created_at)
                    VALUES (:id, :merchantId, :prefix, :keyHash, :now)
                    """)
                .param("id", "key_" + SecurityUtils.randomHex(6)).param("merchantId", id)
                .param("prefix", rawKey.substring(0, 14) + "...").param("keyHash", SecurityUtils.sha256Hex(rawKey))
                .param("now", Timestamp.from(now))
                .update();
        });
        return Map.of(
            "merchant", Map.of("id", id, "name", businessName.trim(), "email", email.trim().toLowerCase(), "createdAt", now.toString()),
            "userName", userName,
            "rawApiKey", rawKey
        );
    }

    public List<Map<String, Object>> listApiKeys(String merchantId) {
        return jdbc.sql("""
                SELECT id, prefix, created_at, revoked_at
                FROM api_keys
                WHERE merchant_id = :mid AND id NOT LIKE 'key_proof_%'
                ORDER BY created_at DESC
                """)
            .param("mid", merchantId)
            .query((rs, _i) -> {
                Timestamp revoked = rs.getTimestamp("revoked_at");
                var map = new LinkedHashMap<String, Object>();
                map.put("id", rs.getString("id"));
                map.put("prefix", rs.getString("prefix"));
                map.put("createdAt", rs.getTimestamp("created_at").toInstant().toString());
                map.put("revokedAt", revoked != null ? revoked.toInstant().toString() : null);
                return (Map<String, Object>) map;
            })
            .list();
    }

    public Map<String, Object> createApiKey(String merchantId) {
        String id = "key_" + SecurityUtils.randomHex(6);
        String rawKey = "sk_test_" + SecurityUtils.randomHex(32); // 256-bit random key
        String prefix = rawKey.substring(0, 14) + "...";
        Instant now = clock.instant();
        jdbc.sql("INSERT INTO api_keys (id, merchant_id, prefix, key_hash, created_at) VALUES (:id, :mid, :prefix, :hash, :now)")
            .param("id", id).param("mid", merchantId).param("prefix", prefix)
            .param("hash", SecurityUtils.sha256Hex(rawKey)).param("now", Timestamp.from(now))
            .update();
        var keyMap = new LinkedHashMap<String, Object>();
        keyMap.put("id", id);
        keyMap.put("prefix", prefix);
        keyMap.put("createdAt", now.toString());
        keyMap.put("revokedAt", null);
        return Map.of("key", keyMap, "rawKey", rawKey);
    }

    /**
     * Reuses a single server-only internal API key per merchant for demo Proof Lab bursts.
     * Only the SHA-256 hash is persisted; the raw key is derived from the server secret in memory.
     */
    public String getOrCreateInternalProofApiKey(String merchantId, String serverSecret) {
        String keyId = "key_proof_" + SecurityUtils.sha256Hex(merchantId).substring(0, 12);
        String rawKey = "sk_test_" + SecurityUtils.hmacSha256Hex("proof-internal:" + merchantId, serverSecret);
        String prefix = rawKey.substring(0, 14) + "...";
        String keyHash = SecurityUtils.sha256Hex(rawKey);
        Instant now = clock.instant();
        jdbc.sql("""
                INSERT INTO api_keys (id, merchant_id, prefix, key_hash, created_at, revoked_at)
                VALUES (:id, :mid, :prefix, :hash, :now, NULL)
                ON CONFLICT (id) DO UPDATE
                    SET key_hash = EXCLUDED.key_hash,
                        prefix = EXCLUDED.prefix,
                        revoked_at = NULL
                """)
            .param("id", keyId)
            .param("mid", merchantId)
            .param("prefix", prefix)
            .param("hash", keyHash)
            .param("now", Timestamp.from(now))
            .update();
        return rawKey;
    }

    public Optional<Map<String, Object>> revokeApiKey(String merchantId, String keyId) {
        return jdbc.sql("""
                UPDATE api_keys
                SET revoked_at = :now
                WHERE id = :id AND merchant_id = :mid AND id NOT LIKE 'key_proof_%' AND revoked_at IS NULL
                RETURNING id, prefix, created_at, revoked_at
                """)
            .param("now", Timestamp.from(clock.instant()))
            .param("id", keyId)
            .param("mid", merchantId)
            .query((rs, _i) -> {
                var map = new LinkedHashMap<String, Object>();
                map.put("id", rs.getString("id"));
                map.put("prefix", rs.getString("prefix"));
                map.put("createdAt", rs.getTimestamp("created_at").toInstant().toString());
                map.put("revokedAt", rs.getTimestamp("revoked_at").toInstant().toString());
                return (Map<String, Object>) map;
            })
            .optional();
    }

    public LinkRecord createLink(String merchantId, String orderId, long amountPaise, int expiresHours, String note) {
        String normOrder = orderId == null ? "" : orderId.trim();
        if (!ORDER_ID_PATTERN.matcher(normOrder).matches()) {
            throw new IllegalArgumentException("orderId must be 3-64 characters using letters, numbers, hyphens, or underscores.");
        }
        var err = MoneyValidator.validateAmountPaise(amountPaise);
        if (err.isPresent()) throw new IllegalArgumentException(err.get());
        int hours = Math.max(1, Math.min(168, expiresHours));
        String token = "lnk_" + SecurityUtils.randomHex(16);
        Instant now = clock.instant();
        Instant expiresAt = now.plus(Duration.ofHours(hours));
        String normNote = (note == null || note.isBlank()) ? "Order " + normOrder : note.trim();
        jdbc.sql("""
                INSERT INTO payment_links (token, merchant_id, order_id, amount_paise, note, expires_at, created_at)
                VALUES (:token, :mid, :orderId, :amt, :note, :exp, :now)
                """)
            .param("token", token).param("mid", merchantId).param("orderId", normOrder)
            .param("amt", amountPaise).param("note", normNote)
            .param("exp", Timestamp.from(expiresAt)).param("now", Timestamp.from(now))
            .update();
        return new LinkRecord(token, merchantId, normOrder, amountPaise, normNote, expiresAt, 1, null, now);
    }

    public List<Map<String, Object>> listLinks(String merchantId) {
        var links = jdbc.sql("""
                SELECT token, merchant_id, order_id, amount_paise, note, expires_at, attempt_number, latest_payment_id, created_at
                FROM payment_links
                WHERE merchant_id = :mid
                ORDER BY created_at DESC
                """)
            .param("mid", merchantId)
            .query((rs, _i) -> new LinkRecord(
                rs.getString("token"), rs.getString("merchant_id"), rs.getString("order_id"),
                rs.getLong("amount_paise"), rs.getString("note"),
                rs.getTimestamp("expires_at").toInstant(), rs.getInt("attempt_number"),
                rs.getString("latest_payment_id"), rs.getTimestamp("created_at").toInstant()
            ))
            .list();
        return links.stream().map(this::toLinkMap).toList();
    }

    public Map<String, Object> toLinkMap(LinkRecord link) {
        boolean expired = !link.expiresAt().isAfter(clock.instant());
        String state;
        if (link.latestPaymentId() != null) {
            var pOpt = payments.findForMerchant(link.merchantId(), link.latestPaymentId());
            if (pOpt.isPresent()) {
                state = switch (pOpt.get().status()) {
                    case SUCCEEDED -> "PAID";
                    case CREATED, PENDING -> "PAYMENT_IN_PROGRESS";
                    case FAILED -> expired ? "EXPIRED" : "UNPAID";
                };
            } else {
                state = expired ? "EXPIRED" : "UNPAID";
            }
        } else {
            state = expired ? "EXPIRED" : "UNPAID";
        }
        var map = new LinkedHashMap<String, Object>();
        map.put("token", link.token());
        map.put("merchantId", link.merchantId());
        map.put("orderId", link.orderId());
        map.put("amountPaise", link.amountPaise());
        map.put("note", link.note());
        map.put("expiresAt", link.expiresAt().toString());
        map.put("attemptNumber", link.attemptNumber());
        map.put("latestPaymentId", link.latestPaymentId());
        map.put("createdAt", link.createdAt().toString());
        map.put("state", state);
        map.put("url", "/checkout/" + link.token());
        return map;
    }

    public Optional<LinkRecord> findLink(String token) {
        return jdbc.sql("SELECT * FROM payment_links WHERE token = :token")
            .param("token", token)
            .query((rs, _i) -> new LinkRecord(
                rs.getString("token"), rs.getString("merchant_id"), rs.getString("order_id"),
                rs.getLong("amount_paise"), rs.getString("note"),
                rs.getTimestamp("expires_at").toInstant(), rs.getInt("attempt_number"),
                rs.getString("latest_payment_id"), rs.getTimestamp("created_at").toInstant()
            ))
            .optional();
    }

    public PaymentService.CreatePaymentResult payLink(String token, String payerVpa) {
        var link = findLink(token).orElseThrow(() -> new NoSuchElementException("Payment link not found."));
        if (link.latestPaymentId() == null && !link.expiresAt().isAfter(clock.instant())) {
            return new PaymentService.CreatePaymentResult(410, false, Map.of("error", "This payment link has expired."));
        }
        String derivedKey = PaymentStateMachine.deriveCheckoutIdempotencyKey(link.token(), link.attemptNumber());
        var res = payments.createPayment(
            link.merchantId(), derivedKey, link.amountPaise(), "INR", link.orderId(), payerVpa, link.note(), false
        );
        if (res.httpStatus() == 201 || res.httpStatus() == 200) {
            jdbc.sql("UPDATE payment_links SET latest_payment_id = :pid WHERE token = :token AND latest_payment_id IS NULL")
                .param("pid", String.valueOf(res.body().get("id")))
                .param("token", token)
                .update();
            return res;
        }
        if (res.httpStatus() == 409 && res.body().get("existingPaymentId") != null) {
            String existingPid = String.valueOf(res.body().get("existingPaymentId"));
            jdbc.sql("UPDATE payment_links SET latest_payment_id = :pid WHERE token = :token AND latest_payment_id IS NULL")
                .param("pid", existingPid)
                .param("token", token)
                .update();
            var existingOpt = payments.findForMerchant(link.merchantId(), existingPid);
            if (existingOpt.isPresent()) {
                return new PaymentService.CreatePaymentResult(200, true, payments.toPaymentMap(existingOpt.get()));
            }
        }
        return res;
    }

    public void retryDeclinedLink(String token) {
        tx.executeWithoutResult(_s -> {
            var linkOpt = findLink(token);
            if (linkOpt.isEmpty() || linkOpt.get().latestPaymentId() == null) return;
            String latestPid = linkOpt.get().latestPaymentId();
            var pOpt = payments.findForMerchant(linkOpt.get().merchantId(), latestPid);
            if (pOpt.isEmpty() || pOpt.get().status() != Status.FAILED) return;
            jdbc.sql("""
                    UPDATE payment_links
                    SET attempt_number = attempt_number + 1, latest_payment_id = NULL
                    WHERE token = :token AND latest_payment_id = :pid
                    """)
                .param("token", token)
                .param("pid", latestPid)
                .update();
        });
    }

    public List<Map<String, Object>> listWebhooksForMerchant(String merchantId) {
        return jdbc.sql("""
                SELECT event_id, merchant_id, payment_id, outcome, amount_paise,
                       signature_status, disposition, timestamp_header, raw_payload, received_at
                FROM webhook_events
                WHERE merchant_id = :mid
                ORDER BY received_at DESC
                LIMIT 200
                """)
            .param("mid", merchantId)
            .query((rs, _i) -> mapWebhookRow(rs))
            .list();
    }

    public List<Map<String, Object>> listWebhooksForPayment(String merchantId, String paymentId) {
        return jdbc.sql("""
                SELECT event_id, merchant_id, payment_id, outcome, amount_paise,
                       signature_status, disposition, timestamp_header, raw_payload, received_at
                FROM webhook_events
                WHERE payment_id = :pid AND merchant_id = :mid
                ORDER BY received_at DESC
                """)
            .param("pid", paymentId)
            .param("mid", merchantId)
            .query((rs, _i) -> mapWebhookRow(rs))
            .list();
    }

    public List<Map<String, Object>> listBankCallsForPayment(String merchantId, String paymentId) {
        return payments.listBankCallsForMerchant(merchantId, paymentId).stream()
            .map(c -> {
                var map = new LinkedHashMap<String, Object>();
                map.put("id", c.id());
                map.put("paymentId", c.paymentId());
                map.put("merchantId", c.merchantId());
                map.put("kind", c.kind());
                map.put("httpStatus", c.httpStatus());
                map.put("outcome", c.outcome());
                map.put("debitRef", c.debitRef());
                map.put("durationMs", c.durationMs());
                map.put("at", c.at().toString());
                return (Map<String, Object>) map;
            })
            .toList();
    }

    public Map<String, Object> buildReviewQueue(String merchantId) {
        var openPayments = payments.listForMerchant(merchantId, "NEEDS_REVIEW", "");
        var openCases = new ArrayList<Map<String, Object>>();
        for (var p : openPayments) {
            var history = payments.listHistory(p.id());
            var webhooks = listWebhooksForPayment(merchantId, p.id());
            var actions = listReviewActionsForPayment(merchantId, p.id());

            var firstEvt = history.stream()
                .filter(h -> "BANK_APPROVED".equals(h.event()) || "BANK_DECLINED".equals(h.event()) || "SENT_TO_BANK".equals(h.event()))
                .findFirst()
                .orElse(null);
            var secondEvt = history.stream()
                .filter(h -> "CONTRADICTION_FLAGGED".equals(h.event()) || "AMOUNT_MISMATCH".equals(h.event()) || "MAX_CHECKS_FLAGGED".equals(h.event()))
                .reduce((_a, b) -> b)
                .orElse(null);
            var latestWebhook = webhooks.isEmpty() ? null : webhooks.get(0);

            String firstTone = p.status() == Status.SUCCEEDED ? "success" : p.status() == Status.FAILED ? "error" : "neutral";
            String firstLabel = p.status() == Status.SUCCEEDED
                ? "First result · Approved"
                : p.status() == Status.FAILED
                    ? "First result · Declined"
                    : "Current status · Pending";
            String firstPayload = "{\"reference\":\"" + p.id() + "\",\"status\":\"" + p.status().name()
                + "\",\"amountPaise\":" + p.amountPaise()
                + (p.debitRef() != null ? ",\"debitRef\":\"" + p.debitRef() + "\"" : "") + "}";

            String secondLabel = secondEvt != null ? "Flagged · " + secondEvt.title() : "Second result · Contradiction";
            String secondTone = (secondEvt != null && "AMOUNT_MISMATCH".equals(secondEvt.event())) ? "neutral" : "error";
            String secondPayload = latestWebhook != null && latestWebhook.get("rawPayload") != null
                ? String.valueOf(latestWebhook.get("rawPayload"))
                : (secondEvt != null ? secondEvt.detail() : (p.reviewReason() != null ? p.reviewReason() : "Conflicting bank result"));

            var firstMsg = new LinkedHashMap<String, Object>();
            firstMsg.put("label", firstLabel);
            firstMsg.put("tone", firstTone);
            firstMsg.put("at", firstEvt != null ? firstEvt.at().toString() : p.createdAt().toString());
            firstMsg.put("payload", firstPayload);

            var secondMsg = new LinkedHashMap<String, Object>();
            secondMsg.put("label", secondLabel);
            secondMsg.put("tone", secondTone);
            secondMsg.put("at", secondEvt != null ? secondEvt.at().toString() : p.updatedAt().toString());
            secondMsg.put("payload", secondPayload);

            var reviewCase = new LinkedHashMap<String, Object>();
            reviewCase.put("payment", payments.toPaymentMap(p));
            reviewCase.put("firstMessage", firstMsg);
            reviewCase.put("secondMessage", secondMsg);
            reviewCase.put("actions", actions);
            openCases.add(reviewCase);
        }

        var resolvedActions = jdbc.sql("""
                SELECT r.id, r.payment_id, r.note, r.actor, r.at, p.order_id, p.status
                FROM review_actions r
                JOIN payments p ON p.id = r.payment_id
                WHERE p.merchant_id = :mid
                ORDER BY r.at DESC
                """)
            .param("mid", merchantId)
            .query((rs, _i) -> {
                var map = new LinkedHashMap<String, Object>();
                map.put("id", rs.getString("id"));
                map.put("paymentId", rs.getString("payment_id"));
                map.put("note", rs.getString("note"));
                map.put("actor", rs.getString("actor"));
                map.put("at", rs.getTimestamp("at").toInstant().toString());
                map.put("orderId", rs.getString("order_id"));
                map.put("status", rs.getString("status"));
                return (Map<String, Object>) map;
            })
            .list();

        var out = new LinkedHashMap<String, Object>();
        out.put("openCases", openCases);
        out.put("resolvedActions", resolvedActions);
        return out;
    }

    public Map<String, Object> buildOverview(String merchantId) {
        var all = payments.listForMerchant(merchantId, "ALL", "");
        Instant now = clock.instant();
        Instant dayAgo = now.minus(Duration.ofHours(24));
        Instant fiveMinAgo = now.minus(Duration.ofMinutes(5));

        long collectedTodayPaise = 0L;
        long succeededTodayCount = 0L;
        long pendingCount = 0L;
        long pendingOverFiveMinCount = 0L;
        long needsReviewCount = 0L;
        long succeededTotal = 0L;
        long finalizedTotal = 0L;

        for (var p : all) {
            if (p.status() == Status.SUCCEEDED) {
                succeededTotal++;
                finalizedTotal++;
                if (!p.createdAt().isBefore(dayAgo)) {
                    collectedTodayPaise += p.amountPaise();
                    succeededTodayCount++;
                }
            } else if (p.status() == Status.FAILED) {
                finalizedTotal++;
            } else if (p.status() == Status.PENDING) {
                pendingCount++;
                if (!p.createdAt().isAfter(fiveMinAgo)) {
                    pendingOverFiveMinCount++;
                }
            }
            if (p.needsReview()) {
                needsReviewCount++;
            }
        }
        double successRatePct = finalizedTotal == 0 ? 100.0 : Math.round((succeededTotal * 1000.0) / finalizedTotal) / 10.0;

        // 6 hourly buckets ending at current UTC hour
        Instant currentHourStart = now.truncatedTo(ChronoUnit.HOURS);
        var hourlyBuckets = new LinkedHashMap<Instant, long[]>();
        for (int i = 5; i >= 0; i--) {
            hourlyBuckets.put(currentHourStart.minus(Duration.ofHours(i)), new long[3]); // [succeeded, pending, failed]
        }
        for (var p : all) {
            Instant bucketKey = p.createdAt().truncatedTo(ChronoUnit.HOURS);
            long[] counts = hourlyBuckets.get(bucketKey);
            if (counts == null) continue;
            if (p.status() == Status.SUCCEEDED) counts[0]++;
            else if (p.status() == Status.PENDING || p.status() == Status.CREATED) counts[1]++;
            else if (p.status() == Status.FAILED) counts[2]++;
        }
        var hourly = new ArrayList<Map<String, Object>>();
        hourlyBuckets.forEach((hour, counts) -> hourly.add(Map.of(
            "hourLabel", HOUR_LABEL_FMT.format(hour),
            "succeeded", counts[0],
            "pending", counts[1],
            "failed", counts[2]
        )));

        // 7 UTC daily trend buckets ending today
        LocalDate todayUtc = ZonedDateTime.ofInstant(now, ZoneOffset.UTC).toLocalDate();
        var dayBuckets = new LinkedHashMap<String, long[]>(); // [volPaise, total, succ, fail, pend]
        var dayLabels = new HashMap<String, String>();
        for (int i = 6; i >= 0; i--) {
            Instant dayStart = todayUtc.minusDays(i).atStartOfDay(ZoneOffset.UTC).toInstant();
            String key = DAY_KEY_FMT.format(dayStart);
            dayBuckets.put(key, new long[5]);
            dayLabels.put(key, DAY_LABEL_FMT.format(dayStart));
        }
        for (var p : all) {
            String key = DAY_KEY_FMT.format(p.createdAt());
            long[] d = dayBuckets.get(key);
            if (d == null) continue;
            d[1]++;
            if (p.status() == Status.SUCCEEDED) {
                d[0] += p.amountPaise();
                d[2]++;
            } else if (p.status() == Status.FAILED) {
                d[3]++;
            } else if (p.status() == Status.PENDING) {
                d[4]++;
            }
        }
        var dailyTrend = new ArrayList<Map<String, Object>>();
        dayBuckets.forEach((key, d) -> {
            long fin = d[2] + d[3];
            Double dayRate = fin == 0 ? null : Math.round((d[2] * 1000.0) / fin) / 10.0;
            var point = new LinkedHashMap<String, Object>();
            point.put("dateKey", key);
            point.put("label", dayLabels.get(key));
            point.put("volumePaise", d[0]);
            point.put("volumeRupees", d[0] / 100.0);
            point.put("totalCount", d[1]);
            point.put("succeededCount", d[2]);
            point.put("failedCount", d[3]);
            point.put("pendingCount", d[4]);
            point.put("successRatePct", dayRate);
            dailyTrend.add(point);
        });

        var attentionCases = new ArrayList<Map<String, Object>>();
        for (var p : all) {
            if (attentionCases.size() >= 5) break;
            if (p.needsReview()) {
                attentionCases.add(Map.of(
                    "id", "att_" + p.id(),
                    "kind", "contradiction",
                    "orderId", p.orderId(),
                    "paymentId", p.id(),
                    "amountPaise", p.amountPaise(),
                    "title", p.reviewReason() != null ? p.reviewReason() : "Contradictory bank result",
                    "subtitle", "Status kept at " + p.status().name()
                ));
            } else if (p.status() == Status.PENDING && !p.createdAt().isAfter(fiveMinAgo)) {
                attentionCases.add(Map.of(
                    "id", "att_" + p.id(),
                    "kind", "pending_long",
                    "orderId", p.orderId(),
                    "paymentId", p.id(),
                    "amountPaise", p.amountPaise(),
                    "title", "Pending for over 5 minutes",
                    "subtitle", "Worker checked " + p.checkCount() + " time(s); never marked Failed"
                ));
            }
        }

        var out = new LinkedHashMap<String, Object>();
        out.put("collectedTodayPaise", collectedTodayPaise);
        out.put("succeededTodayCount", succeededTodayCount);
        out.put("successRatePct", successRatePct);
        out.put("pendingCount", pendingCount);
        out.put("pendingOverFiveMinCount", pendingOverFiveMinCount);
        out.put("needsReviewCount", needsReviewCount);
        out.put("totalPayments", all.size());
        out.put("hourly", hourly);
        out.put("dailyTrend", dailyTrend);
        out.put("recentPayments", all.stream().limit(6).map(payments::toPaymentMap).toList());
        out.put("attentionCases", attentionCases);
        return out;
    }

    public String buildReconciliationCsv(String merchantId, String status, String search, String range) {
        var rows = payments.listForMerchant(merchantId, status, search, range);
        var debitCallCounts = payments.countDebitCallsByPaymentForMerchant(merchantId);
        var sb = new StringBuilder();
        sb.append(String.join(",", RECONCILIATION_HEADERS.stream().map(ConsoleService::escapeCsv).toList())).append("\r\n");
        for (var p : rows) {
            long bankRequests = debitCallCounts.getOrDefault(p.id(), 0L);
            long debitsCount = (p.status() == Status.SUCCEEDED || (p.debitRef() != null && p.status() != Status.FAILED)) ? 1L : 0L;
            var cells = List.of(
                escapeCsv(p.id()),
                escapeCsv(p.orderId()),
                escapeCsv(p.idempotencyKey()),
                escapeCsv(paiseToDecimalString(p.amountPaise())),
                String.valueOf(p.amountPaise()),
                escapeCsv(p.currency()),
                escapeCsv(p.payerVpa()),
                escapeCsv(p.status().name()),
                p.needsReview() ? "Yes" : "No",
                escapeCsv(p.reviewReason()),
                escapeCsv(p.debitRef()),
                String.valueOf(bankRequests),
                String.valueOf(debitsCount),
                String.valueOf(p.checkCount()),
                String.valueOf(p.webhookCount()),
                String.valueOf(p.verifiedWebhookCount()),
                escapeCsv(p.createdAt().toString()),
                escapeCsv(p.updatedAt().toString())
            );
            sb.append(String.join(",", cells)).append("\r\n");
        }
        return sb.toString();
    }

    public boolean closeReviewCase(String merchantId, String paymentId, String note, String actor) {
        return Boolean.TRUE.equals(tx.execute(_s -> {
            var pOpt = payments.findForMerchant(merchantId, paymentId);
            if (pOpt.isEmpty()) return false;
            var p = pOpt.get();
            Instant now = clock.instant();
            jdbc.sql("UPDATE payments SET needs_review = FALSE, updated_at = :now WHERE id = :id AND merchant_id = :mid")
                .param("now", Timestamp.from(now)).param("id", paymentId).param("mid", merchantId)
                .update();
            jdbc.sql("INSERT INTO review_actions (id, payment_id, note, actor, at) VALUES (:id, :pid, :note, :actor, :at)")
                .param("id", "rev_" + SecurityUtils.randomHex(6)).param("pid", paymentId)
                .param("note", note.trim()).param("actor", actor).param("at", Timestamp.from(now))
                .update();
            payments.insertHistory(paymentId, p.status(), p.status(), "REVIEW_CLOSED", "system",
                "Review case closed", actor + ": " + note.trim() + ". Status remained " + p.status() + ".", null, now);
            return true;
        }));
    }

    private List<Map<String, Object>> listReviewActionsForPayment(String merchantId, String paymentId) {
        return jdbc.sql("""
                SELECT r.id, r.payment_id, r.note, r.actor, r.at
                FROM review_actions r
                JOIN payments p ON p.id = r.payment_id
                WHERE r.payment_id = :pid AND p.merchant_id = :mid
                ORDER BY r.at DESC
                """)
            .param("pid", paymentId)
            .param("mid", merchantId)
            .query((rs, _i) -> {
                var map = new LinkedHashMap<String, Object>();
                map.put("id", rs.getString("id"));
                map.put("paymentId", rs.getString("payment_id"));
                map.put("note", rs.getString("note"));
                map.put("actor", rs.getString("actor"));
                map.put("at", rs.getTimestamp("at").toInstant().toString());
                return (Map<String, Object>) map;
            })
            .list();
    }

    private static Map<String, Object> mapWebhookRow(java.sql.ResultSet rs) throws java.sql.SQLException {
        long rawAmt = rs.getLong("amount_paise");
        Long amountPaise = rs.wasNull() ? null : rawAmt;
        var map = new LinkedHashMap<String, Object>();
        map.put("eventId", rs.getString("event_id"));
        map.put("merchantId", rs.getString("merchant_id"));
        map.put("paymentId", rs.getString("payment_id"));
        map.put("outcome", rs.getString("outcome"));
        map.put("amountPaise", amountPaise);
        map.put("signatureStatus", rs.getString("signature_status"));
        map.put("disposition", rs.getString("disposition"));
        map.put("timestampHeader", rs.getString("timestamp_header"));
        map.put("rawPayload", rs.getString("raw_payload"));
        map.put("receivedAt", rs.getTimestamp("received_at").toInstant().toString());
        return map;
    }

    private static String paiseToDecimalString(long paise) {
        long abs = Math.abs(paise);
        long rupees = abs / 100L;
        long rem = abs % 100L;
        return (paise < 0 ? "-" : "") + rupees + "." + (rem < 10 ? "0" + rem : String.valueOf(rem));
    }

    private static String escapeCsv(String value) {
        if (value == null) return "";
        String str = value;
        if (CSV_FORMULA_PREFIX.matcher(str).matches()) {
            str = "'" + str;
        }
        if (str.contains(",") || str.contains("\"") || str.contains("\n") || str.contains("\r")) {
            return "\"" + str.replace("\"", "\"\"") + "\"";
        }
        return str;
    }
}
