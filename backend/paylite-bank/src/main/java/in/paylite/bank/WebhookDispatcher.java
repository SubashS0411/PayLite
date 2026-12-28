package in.paylite.bank;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HexFormat;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

@Component
public class WebhookDispatcher {

    private static final Logger log = LoggerFactory.getLogger(WebhookDispatcher.class);
    private final RestClient restClient;
    private final String webhookUrl;
    private final String webhookSecret;
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor(Thread.ofVirtual().factory());

    public WebhookDispatcher(
        RestClient.Builder restClientBuilder,
        @Value("${paylite.bank.webhook-url}") String webhookUrl,
        @Value("${paylite.bank.webhook-secret}") String webhookSecret
    ) {
        this.restClient = restClientBuilder.build();
        this.webhookUrl = webhookUrl;
        this.webhookSecret = webhookSecret;
    }

    public static String sign(String timestamp, String rawBody, String secret) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] digest = mac.doFinal((timestamp + "." + rawBody).getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to sign bank webhook", ex);
        }
    }

    public void schedule(String eventId, String reference, String outcome, long amountPaise, String debitRef, String merchantId, long delayMs, int repeatCount) {
        String rawBody = """
            {"eventId":"%s","reference":"%s","outcome":"%s","amountPaise":%d,"debitRef":"%s","merchantId":"%s"}"""
            .formatted(
                escapeJson(eventId),
                escapeJson(reference),
                escapeJson(outcome),
                amountPaise,
                escapeJson(debitRef),
                escapeJson(merchantId)
            ).trim();

        for (int i = 0; i < repeatCount; i++) {
            long offset = delayMs + (i * 50L);
            scheduler.schedule(() -> deliverWithRetry(eventId, reference, rawBody, 1), offset, TimeUnit.MILLISECONDS);
        }
    }

    private void deliverWithRetry(String eventId, String reference, String rawBody, int attempt) {
        String timestamp = String.valueOf(Instant.now().getEpochSecond());
        String signature = sign(timestamp, rawBody, webhookSecret);
        try {
            var response = restClient.post()
                .uri(webhookUrl)
                .contentType(MediaType.APPLICATION_JSON)
                .header("X-Bank-Timestamp", timestamp)
                .header("X-Bank-Signature", signature)
                .body(rawBody)
                .retrieve()
                .toBodilessEntity();
            if (response.getStatusCode().is2xxSuccessful()) {
                return;
            }
        } catch (Exception ex) {
            log.warn("Webhook delivery failed for paymentId={} eventId={} attempt={}", reference, eventId, attempt);
        }
        if (attempt < 6) {
            long backoffMs = Math.min(30_000L, 1_000L * (1L << (attempt - 1)));
            scheduler.schedule(() -> deliverWithRetry(eventId, reference, rawBody, attempt + 1), backoffMs, TimeUnit.MILLISECONDS);
        }
    }

    private static String escapeJson(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\"", "\\\"");
    }
}
