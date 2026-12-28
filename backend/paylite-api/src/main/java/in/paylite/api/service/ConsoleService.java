package in.paylite.api.service;

import in.paylite.api.domain.MoneyValidator;
import in.paylite.api.domain.PaymentStateMachine;
import in.paylite.api.security.SecurityUtils;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.*;

@Service
public class ConsoleService {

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
        return Map.of("merchant", Map.of("id", id, "name", businessName.trim(), "email", email.trim().toLowerCase(), "createdAt", now.toString()),
            "userName", userName, "rawApiKey", rawKey);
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
        return Map.of("key", Map.of("id", id, "prefix", prefix, "createdAt", now.toString()), "rawKey", rawKey);
    }

    public boolean revokeApiKey(String merchantId, String keyId) {
        return jdbc.sql("UPDATE api_keys SET revoked_at = :now WHERE id = :id AND merchant_id = :mid AND revoked_at IS NULL")
            .param("now", Timestamp.from(clock.instant())).param("id", keyId).param("mid", merchantId)
            .update() == 1;
    }

    public LinkRecord createLink(String merchantId, String orderId, long amountPaise, int expiresHours, String note) {
        var err = MoneyValidator.validateAmountPaise(amountPaise);
        if (err.isPresent()) throw new IllegalArgumentException(err.get());
        int hours = Math.max(1, Math.min(168, expiresHours));
        String token = "lnk_" + SecurityUtils.randomHex(16);
        Instant now = clock.instant();
        Instant expiresAt = now.plus(Duration.ofHours(hours));
        jdbc.sql("""
                INSERT INTO payment_links (token, merchant_id, order_id, amount_paise, note, expires_at, created_at)
                VALUES (:token, :mid, :orderId, :amt, :note, :exp, :now)
                """)
            .param("token", token).param("mid", merchantId).param("orderId", orderId.trim())
            .param("amt", amountPaise).param("note", note == null ? "Order " + orderId : note.trim())
            .param("exp", Timestamp.from(expiresAt)).param("now", Timestamp.from(now))
            .update();
        return new LinkRecord(token, merchantId, orderId.trim(), amountPaise, note == null ? "Order " + orderId : note.trim(), expiresAt, 1, null, now);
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
        var res = payments.createPayment(link.merchantId(), derivedKey, link.amountPaise(), "INR", link.orderId(), payerVpa, link.note(), false);
        if (res.httpStatus() == 201 || res.httpStatus() == 200) {
            jdbc.sql("UPDATE payment_links SET latest_payment_id = :pid WHERE token = :token")
                .param("pid", String.valueOf(res.body().get("id"))).param("token", token)
                .update();
        }
        return res;
    }

    public void retryDeclinedLink(String token) {
        tx.executeWithoutResult(_s -> {
            var linkOpt = findLink(token);
            if (linkOpt.isEmpty() || linkOpt.get().latestPaymentId() == null) return;
            var pOpt = payments.findByIdInternal(linkOpt.get().latestPaymentId());
            if (pOpt.isEmpty() || pOpt.get().status() != in.paylite.api.domain.Status.FAILED) return;
            jdbc.sql("UPDATE payment_links SET attempt_number = attempt_number + 1, latest_payment_id = NULL WHERE token = :token")
                .param("token", token)
                .update();
        });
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
}
