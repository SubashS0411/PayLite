package in.paylite.api.service;

import in.paylite.api.domain.BankOutcome;
import in.paylite.api.security.SecurityUtils;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.Map;

@Service
public class WebhookService {

    public record WebhookResult(int httpStatus, Map<String, Object> body) {}

    private final JdbcClient jdbc;
    private final TransactionTemplate tx;
    private final PaymentService payments;
    private final JsonMapper jsonMapper;
    private final Clock clock;
    private final String webhookSecret;

    public WebhookService(
        JdbcClient jdbc,
        TransactionTemplate tx,
        PaymentService payments,
        JsonMapper jsonMapper,
        Clock clock,
        @Value("${paylite.webhook-secret}") String webhookSecret
    ) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.payments = payments;
        this.jsonMapper = jsonMapper;
        this.clock = clock;
        this.webhookSecret = webhookSecret;
    }

    public WebhookResult receive(byte[] rawBody, String timestampHeader, String signatureHeader) {
        Instant now = clock.instant();
        String rejectReason = SecurityUtils.verifyWebhookSignature(rawBody, timestampHeader, signatureHeader, webhookSecret, now);
        String rawText = new String(rawBody, StandardCharsets.UTF_8);

        if (rejectReason != null) {
            jdbc.sql("""
                    INSERT INTO webhook_events (
                        event_id, merchant_id, payment_id, outcome, amount_paise,
                        signature_status, disposition, timestamp_header, raw_payload, received_at
                    ) VALUES (
                        :eventId, 'unknown', NULL, NULL, NULL,
                        'REJECTED', :disposition, :ts, :raw, :now
                    )
                    """)
                .param("eventId", "evt_rej_" + SecurityUtils.randomHex(4))
                .param("disposition", rejectReason)
                .param("ts", timestampHeader == null ? "" : timestampHeader)
                .param("raw", rawText)
                .param("now", Timestamp.from(now))
                .update();
            return new WebhookResult(401, Map.of(
                "title", "Webhook signature rejected",
                "status", 401,
                "reason", rejectReason
            ));
        }

        JsonNode node;
        try {
            node = jsonMapper.readTree(rawBody);
        } catch (Exception ex) {
            return new WebhookResult(400, Map.of("title", "Malformed JSON webhook body", "status", 400));
        }

        String eventId = node.hasNonNull("eventId") ? node.get("eventId").asText() : "evt_" + SecurityUtils.randomHex(4);
        String reference = node.hasNonNull("reference") ? node.get("reference").asText() : null;
        String outcomeRaw = node.hasNonNull("outcome") ? node.get("outcome").asText() : "";
        String debitRef = node.hasNonNull("debitRef") ? node.get("debitRef").asText() : null;
        String merchantId = node.hasNonNull("merchantId") ? node.get("merchantId").asText() : null;
        JsonNode amountNode = node.get("amountPaise");

        BankOutcome outcome;
        try {
            outcome = BankOutcome.valueOf(outcomeRaw.toUpperCase());
        } catch (IllegalArgumentException ex) {
            return new WebhookResult(400, Map.of("title", "Invalid webhook outcome", "status", 400));
        }

        // Record eventId and apply state decision in ONE database transaction.
        return tx.execute(_s -> {
            int inserted = jdbc.sql("""
                    INSERT INTO webhook_events (
                        event_id, merchant_id, payment_id, outcome, amount_paise,
                        signature_status, disposition, timestamp_header, raw_payload, received_at
                    ) VALUES (
                        :eventId, :merchantId, :paymentId, :outcome, :amountPaise,
                        'VERIFIED', 'PENDING', :ts, :raw, :now
                    )
                    ON CONFLICT (event_id) DO NOTHING
                    """)
                .param("eventId", eventId)
                .param("merchantId", merchantId != null ? merchantId : "unknown")
                .param("paymentId", reference)
                .param("outcome", outcome.name())
                .param("amountPaise", amountNode != null && amountNode.isIntegralNumber() ? amountNode.asLong() : null)
                .param("ts", timestampHeader)
                .param("raw", rawText)
                .param("now", Timestamp.from(now))
                .update();

            if (reference != null) {
                jdbc.sql("UPDATE payments SET webhook_count = webhook_count + 1 WHERE id = :id")
                    .param("id", reference)
                    .update();
            }

            if (inserted == 0) {
                if (reference != null) {
                    payments.findByIdInternal(reference).ifPresent(p ->
                        payments.insertHistory(p.id(), p.status(), p.status(), "WEBHOOK_DUPLICATE", "webhook",
                            "Duplicate webhook ignored", "Event " + eventId + " already processed.", null, now)
                    );
                }
                return new WebhookResult(200, Map.of("eventId", eventId, "disposition", "DUPLICATE"));
            }

            var paymentOpt = reference == null ? java.util.Optional.<PaymentService.PaymentRow>empty() : payments.findByIdInternal(reference);
            if (paymentOpt.isEmpty() || (merchantId != null && !merchantId.equals(paymentOpt.get().merchantId()))) {
                jdbc.sql("UPDATE webhook_events SET disposition = 'UNKNOWN_PAYMENT' WHERE event_id = :id")
                    .param("id", eventId)
                    .update();
                return new WebhookResult(200, Map.of("eventId", eventId, "disposition", "UNKNOWN_PAYMENT"));
            }

            var payment = paymentOpt.get();
            jdbc.sql("UPDATE payments SET verified_webhook_count = verified_webhook_count + 1 WHERE id = :id")
                .param("id", payment.id())
                .update();
            jdbc.sql("UPDATE webhook_events SET merchant_id = :mid WHERE event_id = :id")
                .param("mid", payment.merchantId())
                .param("id", eventId)
                .update();

            if (amountNode == null || !amountNode.isIntegralNumber() || amountNode.asLong() != payment.amountPaise()) {
                String reason = "Webhook amount mismatch: expected " + payment.amountPaise() + " paise";
                jdbc.sql("UPDATE payments SET needs_review = TRUE, review_reason = :reason, updated_at = :now WHERE id = :id")
                    .param("reason", reason)
                    .param("now", Timestamp.from(now))
                    .param("id", payment.id())
                    .update();
                jdbc.sql("UPDATE webhook_events SET disposition = 'AMOUNT_MISMATCH' WHERE event_id = :id")
                    .param("id", eventId)
                    .update();
                payments.insertHistory(payment.id(), payment.status(), payment.status(), "AMOUNT_MISMATCH", "webhook",
                    "Webhook amount mismatch", reason, null, now);
                return new WebhookResult(200, Map.of("eventId", eventId, "disposition", "AMOUNT_MISMATCH"));
            }

            payments.insertHistory(payment.id(), payment.status(), payment.status(), "WEBHOOK_VERIFIED", "webhook",
                "Webhook received, signature verified", "HMAC-SHA256 verified over raw bytes. Event " + eventId + " recorded.", null, now);

            String disposition = payments.applyBankResultInTx(payment.id(), outcome, "webhook", debitRef, eventId);
            if (disposition == null) {
                disposition = "DUPLICATE";
            }
            jdbc.sql("UPDATE webhook_events SET disposition = :disp WHERE event_id = :id")
                .param("disp", disposition)
                .param("id", eventId)
                .update();
            return new WebhookResult(200, Map.of("eventId", eventId, "disposition", disposition));
        });
    }
}
