package in.paylite.api.service;

import in.paylite.api.security.SecurityUtils;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;

@Service
@Profile("demo")
public class ProofLabService {

    public record BankMetrics(String reference, long debitRequests, long debitsTaken) {}

    private static final ParameterizedTypeReference<Map<String, Object>> MAP_TYPE = new ParameterizedTypeReference<>() {};

    private final RestClient bankClient;
    private final PaymentService payments;
    private final RetryWorker retryWorker;
    private final WebhookService webhookService;
    private final JdbcClient jdbc;
    private final Clock clock;
    private final String webhookSecret;
    private final HttpClient httpClient = HttpClient.newHttpClient();

    public ProofLabService(
        RestClient bankRestClient,
        PaymentService payments,
        RetryWorker retryWorker,
        WebhookService webhookService,
        JdbcClient jdbc,
        Clock clock,
        @Value("${paylite.webhook-secret}") String webhookSecret
    ) {
        this.bankClient = bankRestClient;
        this.payments = payments;
        this.retryWorker = retryWorker;
        this.webhookService = webhookService;
        this.jdbc = jdbc;
        this.clock = clock;
        this.webhookSecret = webhookSecret;
    }

    public Map<String, Object> runScenario(String scenarioId, String merchantId, String apiBaseUrl, String apiKey) throws Exception {
        return switch (scenarioId) {
            case "burst_100" -> runBurst100(merchantId, apiBaseUrl, apiKey);
            case "silent_bank" -> runSilentBank(merchantId, apiBaseUrl, apiKey);
            case "lost_request" -> runLostRequest(merchantId, apiBaseUrl, apiKey);
            case "repeat_webhook" -> runRepeatWebhook(merchantId, apiBaseUrl);
            case "flip_contradiction" -> runFlipContradiction(merchantId, apiBaseUrl);
            default -> throw new IllegalArgumentException("Unknown proof scenario: " + scenarioId);
        };
    }

    /**
     * Fires 100 identical HTTP POST /payments requests concurrently from the server
     * (never from the browser, which caps parallel connections per host) and queries
     * bank counts via the bank's demo-only HTTP endpoint (never the bank's database).
     */
    public Map<String, Object> runBurst100(String merchantId, String apiBaseUrl, String apiKey) throws Exception {
        String suffix = SecurityUtils.randomHex(3).toUpperCase();
        String orderId = "PRF-B" + suffix;
        String idemKey = "proof-burst-" + suffix;
        String payload = "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"" + orderId + "\",\"payerVpa\":\"success@paylite\"}";

        List<Map<String, Object>> eventLog = new ArrayList<>();
        eventLog.add(logEntry("Started", "Releasing 100 concurrent POST /payments requests with key " + idemKey));

        CountDownLatch gate = new CountDownLatch(1);
        long startNs = System.nanoTime();
        List<Future<Map<String, Object>>> futures = new ArrayList<>();
        ExecutorService pool = Executors.newFixedThreadPool(100);
        try {
            for (int i = 0; i < 100; i++) {
                final int idx = i;
                futures.add(pool.submit(() -> {
                    gate.await();
                    HttpRequest req = HttpRequest.newBuilder(URI.create(apiBaseUrl + "/payments"))
                        .header("Content-Type", "application/json")
                        .header("X-API-Key", apiKey)
                        .header("Idempotency-Key", idemKey)
                        .POST(HttpRequest.BodyPublishers.ofString(payload))
                        .build();
                    HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
                    boolean replayed = "true".equalsIgnoreCase(resp.headers().firstValue("Idempotent-Replayed").orElse("false"));
                    String pid = extractJsonField(resp.body(), "id");
                    var tile = new LinkedHashMap<String, Object>();
                    tile.put("index", idx);
                    tile.put("httpStatus", resp.statusCode());
                    tile.put("replayed", replayed);
                    tile.put("paymentId", pid);
                    return (Map<String, Object>) tile;
                }));
            }
            gate.countDown();
            List<Map<String, Object>> tiles = new ArrayList<>();
            Set<String> uniqueIds = new HashSet<>();
            int created = 0;
            int replayed = 0;
            int errors = 0;
            for (var f : futures) {
                Map<String, Object> tile = f.get();
                tiles.add(tile);
                int status = (int) tile.get("httpStatus");
                if (status == 201) created++;
                if (status == 200 && Boolean.TRUE.equals(tile.get("replayed"))) replayed++;
                if (status >= 500) errors++;
                String pid = (String) tile.get("paymentId");
                if (pid != null && !pid.isBlank()) uniqueIds.add(pid);
            }
            String paymentId = uniqueIds.stream().findFirst().orElse("");
            BankMetrics metrics = fetchBankMetrics(paymentId);
            var latest = paymentId.isBlank() ? Optional.<PaymentService.PaymentRow>empty() : payments.findForMerchant(merchantId, paymentId);
            String finalStatus = latest.map(p -> p.status().name()).orElse("PENDING");
            boolean needsReview = latest.map(PaymentService.PaymentRow::needsReview).orElse(false);

            eventLog.add(logEntry("Burst complete", created + "x 201 Created, " + replayed + "x 200 Idempotent-Replayed, " + errors + " server error(s)."));
            eventLog.add(logEntry("Bank metrics", "GET /bank/metrics/" + paymentId + " -> debitRequests=" + metrics.debitRequests() + ", debitsTaken=" + metrics.debitsTaken()));

            boolean passed = uniqueIds.size() == 1
                && metrics.debitRequests() == 1 && metrics.debitsTaken() == 1
                && created == 1 && replayed == 99 && errors == 0;
            long durationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs);

            var result = baseResult("burst_100", "100 identical requests",
                "Server-side concurrent burst with one Idempotency-Key.",
                passed, durationMs, 100, uniqueIds.size(), metrics, finalStatus, needsReview, paymentId, orderId,
                created + "x 201 Created · " + replayed + "x 200 Idempotent-Replayed", eventLog);
            result.put("tiles", tiles);
            return result;
        } finally {
            pool.shutdownNow();
        }
    }

    private Map<String, Object> runSilentBank(String merchantId, String apiBaseUrl, String apiKey) throws Exception {
        long startNs = System.nanoTime();
        String suffix = SecurityUtils.randomHex(3).toUpperCase();
        String orderId = "PRF-S" + suffix;
        String idemKey = "proof-silent-" + suffix;
        List<Map<String, Object>> eventLog = new ArrayList<>();

        var resp = postPaymentHttp(apiBaseUrl, apiKey, idemKey,
            "{\"amountPaise\":64900,\"currency\":\"INR\",\"orderId\":\"" + orderId + "\",\"payerVpa\":\"silent@paylite\"}");
        String paymentId = Optional.ofNullable(extractJsonField(resp.body(), "id")).orElse("");
        var afterCreate = payments.findForMerchant(merchantId, paymentId).orElseThrow();
        eventLog.add(logEntry("Bank silent", "Initial HTTP " + resp.statusCode() + " left payment " + paymentId + " as " + afterCreate.status() + " (never marked Failed)."));

        retryWorker.checkSingle(afterCreate);
        var settled = payments.findForMerchant(merchantId, paymentId).orElseThrow();
        BankMetrics metrics = fetchBankMetrics(paymentId);
        eventLog.add(logEntry("Worker settled", "Status check moved payment to " + settled.status() + "."));
        eventLog.add(logEntry("Bank metrics", "GET /bank/metrics/" + paymentId + " -> debitRequests=" + metrics.debitRequests() + ", debitsTaken=" + metrics.debitsTaken()));

        boolean passed = "PENDING".equals(afterCreate.status().name())
            && "SUCCEEDED".equals(settled.status().name())
            && !settled.needsReview()
            && metrics.debitRequests() == 1
            && metrics.debitsTaken() == 1;
        long durationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs);
        return baseResult("silent_bank", "Bank takes money and goes silent",
            "Retry worker polls bank status and settles without a second debit.",
            passed, durationMs, 1, 1, metrics, settled.status().name(), settled.needsReview(), paymentId, orderId,
            "Initial PENDING -> worker settled SUCCEEDED (1 bank debit)", eventLog);
    }

    private Map<String, Object> runLostRequest(String merchantId, String apiBaseUrl, String apiKey) throws Exception {
        long startNs = System.nanoTime();
        String suffix = SecurityUtils.randomHex(3).toUpperCase();
        String orderId = "PRF-L" + suffix;
        String idemKey = "proof-lost-" + suffix;
        List<Map<String, Object>> eventLog = new ArrayList<>();

        var resp = postPaymentHttp(apiBaseUrl, apiKey, idemKey,
            "{\"amountPaise\":54900,\"currency\":\"INR\",\"orderId\":\"" + orderId + "\",\"payerVpa\":\"lost@paylite\"}");
        String paymentId = Optional.ofNullable(extractJsonField(resp.body(), "id")).orElse("");
        var afterCreate = payments.findForMerchant(merchantId, paymentId).orElseThrow();
        eventLog.add(logEntry("First request lost", "Initial HTTP " + resp.statusCode() + " left payment " + paymentId + " as " + afterCreate.status() + "."));

        retryWorker.checkSingle(afterCreate);
        var settled = payments.findForMerchant(merchantId, paymentId).orElseThrow();
        BankMetrics metrics = fetchBankMetrics(paymentId);
        eventLog.add(logEntry("Resent safely", "Worker got NOT_FOUND, resent exact same reference, got " + settled.status() + "."));
        eventLog.add(logEntry("Bank metrics", "GET /bank/metrics/" + paymentId + " -> debitRequests=" + metrics.debitRequests() + ", debitsTaken=" + metrics.debitsTaken()));

        boolean passed = "PENDING".equals(afterCreate.status().name())
            && "SUCCEEDED".equals(settled.status().name())
            && !settled.needsReview()
            && metrics.debitRequests() == 1
            && metrics.debitsTaken() == 1;
        long durationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs);
        return baseResult("lost_request", "Request lost before the bank",
            "Status check returns NOT_FOUND; worker resends with the same reference.",
            passed, durationMs, 1, 1, metrics, settled.status().name(), settled.needsReview(), paymentId, orderId,
            "First request lost -> safe resend settled SUCCEEDED (1 debit)", eventLog);
    }

    private Map<String, Object> runRepeatWebhook(String merchantId, String apiBaseUrl) throws Exception {
        long startNs = System.nanoTime();
        String suffix = SecurityUtils.randomHex(3).toUpperCase();
        String orderId = "PRF-R" + suffix;
        String idemKey = "proof-repeat-" + suffix;
        List<Map<String, Object>> eventLog = new ArrayList<>();

        var created = payments.createPayment(merchantId, idemKey, 79900, "INR", orderId, "repeat@paylite",
            "Proof Lab repeat webhook", true);
        String paymentId = String.valueOf(created.body().get("id"));
        String debitRef = created.body().get("debitRef") == null ? "bnk_rpt_" + suffix : String.valueOf(created.body().get("debitRef"));
        eventLog.add(logEntry("Payment created", "Payment " + paymentId + " waiting in PENDING."));

        String eventId = "evt_proof_rpt_" + suffix;
        String rawBody = "{\"eventId\":\"" + eventId + "\",\"reference\":\"" + paymentId
            + "\",\"outcome\":\"APPROVED\",\"amountPaise\":79900,\"debitRef\":\"" + debitRef
            + "\",\"merchantId\":\"" + merchantId + "\"}";

        int applied = 0;
        int duplicate = 0;
        for (int i = 0; i < 5; i++) {
            String ts = String.valueOf(clock.instant().getEpochSecond());
            String sig = SecurityUtils.hmacSha256Hex(ts + "." + rawBody, webhookSecret);
            var whResp = postWebhookHttp(apiBaseUrl, ts, sig, rawBody);
            String disp = Optional.ofNullable(extractJsonField(whResp.body(), "disposition")).orElse("");
            if ("APPLIED".equals(disp)) applied++;
            if ("DUPLICATE".equals(disp)) duplicate++;
            eventLog.add(logEntry("Webhook #" + (i + 1), "HTTP " + whResp.statusCode() + " -> disposition=" + disp + " (event " + eventId + ")."));
        }

        long transitions = jdbc.sql("""
                SELECT COUNT(*) FROM payment_status_history
                WHERE payment_id = :id AND from_status = 'PENDING' AND to_status = 'SUCCEEDED'
                """)
            .param("id", paymentId).query(Long.class).single();
        var settled = payments.findForMerchant(merchantId, paymentId).orElseThrow();
        BankMetrics metrics = fetchBankMetrics(paymentId);
        eventLog.add(logEntry("Bank metrics", "GET /bank/metrics/" + paymentId + " -> debitRequests=" + metrics.debitRequests() + ", debitsTaken=" + metrics.debitsTaken()));

        boolean passed = applied == 1 && duplicate == 4 && transitions == 1
            && "SUCCEEDED".equals(settled.status().name())
            && !settled.needsReview()
            && metrics.debitRequests() == 1
            && metrics.debitsTaken() == 1;
        long durationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs);
        return baseResult("repeat_webhook", "Same webhook 5 times",
            "Fresh HMAC signatures with the same eventId apply exactly once.",
            passed, durationMs, 5, 1, metrics, settled.status().name(), settled.needsReview(), paymentId, orderId,
            applied + " applied · " + duplicate + " duplicates ignored · " + transitions + " status change", eventLog);
    }

    private Map<String, Object> runFlipContradiction(String merchantId, String apiBaseUrl) throws Exception {
        long startNs = System.nanoTime();
        String suffix = SecurityUtils.randomHex(3).toUpperCase();
        String orderId = "PRF-F" + suffix;
        String idemKey = "proof-flip-" + suffix;
        List<Map<String, Object>> eventLog = new ArrayList<>();

        var created = payments.createPayment(merchantId, idemKey, 89900, "INR", orderId, "flip@paylite",
            "Proof Lab contradiction", true);
        String paymentId = String.valueOf(created.body().get("id"));
        String debitRef = created.body().get("debitRef") == null ? "bnk_flp_" + suffix : String.valueOf(created.body().get("debitRef"));
        eventLog.add(logEntry("Initial bank result", "Payment " + paymentId + " received APPROVED and moved to SUCCEEDED."));

        String eventId = "evt_proof_flip_" + suffix;
        String rawBody = "{\"eventId\":\"" + eventId + "\",\"reference\":\"" + paymentId
            + "\",\"outcome\":\"DECLINED\",\"amountPaise\":89900,\"debitRef\":\"" + debitRef
            + "\",\"merchantId\":\"" + merchantId + "\"}";
        String ts = String.valueOf(clock.instant().getEpochSecond());
        String sig = SecurityUtils.hmacSha256Hex(ts + "." + rawBody, webhookSecret);
        var whResp = postWebhookHttp(apiBaseUrl, ts, sig, rawBody);
        String disp = Optional.ofNullable(extractJsonField(whResp.body(), "disposition")).orElse("");
        eventLog.add(logEntry("Contradicting webhook", "Signed DECLINED webhook returned HTTP " + whResp.statusCode() + " -> disposition=" + disp + "."));

        var finalRow = payments.findForMerchant(merchantId, paymentId).orElseThrow();
        BankMetrics metrics = fetchBankMetrics(paymentId);
        eventLog.add(logEntry("Bank metrics", "GET /bank/metrics/" + paymentId + " -> debitRequests=" + metrics.debitRequests() + ", debitsTaken=" + metrics.debitsTaken()));

        boolean passed = "CONTRADICTION".equals(disp)
            && "SUCCEEDED".equals(finalRow.status().name())
            && finalRow.needsReview()
            && metrics.debitRequests() == 1
            && metrics.debitsTaken() == 1;
        long durationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs);
        return baseResult("flip_contradiction", "Approved then declined",
            "Keeps SUCCEEDED status unchanged and flags the payment for review.",
            passed, durationMs, 1, 1, metrics, finalRow.status().name(), finalRow.needsReview(), paymentId, orderId,
            "Status kept at SUCCEEDED · flagged for review queue", eventLog);
    }

    public Map<String, Object> runBadSignatureTest() {
        String raw = "{\"eventId\":\"evt_bad_sig_demo\",\"reference\":\"pay_bad_sig_demo\",\"outcome\":\"APPROVED\",\"amountPaise\":49900,\"merchantId\":\"mrc_lotus_books\"}";
        String ts = String.valueOf(clock.instant().getEpochSecond());
        var res = webhookService.receive(raw.getBytes(StandardCharsets.UTF_8), ts, "00".repeat(32));
        return Map.of("rejectedStatus", res.httpStatus(), "body", res.body());
    }

    public Map<String, Object> fetchBankConfig() {
        return bankClient.get().uri("/bank/config").retrieve().body(MAP_TYPE);
    }

    public Map<String, Object> updateBankConfig(Map<String, Object> body) {
        return bankClient.put().uri("/bank/config").contentType(MediaType.APPLICATION_JSON).body(body).retrieve().body(MAP_TYPE);
    }

    public Map<String, Object> resetBankConfig() {
        return bankClient.post().uri("/bank/config/reset").retrieve().body(MAP_TYPE);
    }

    private BankMetrics fetchBankMetrics(String paymentId) {
        if (paymentId == null || paymentId.isBlank()) return new BankMetrics("", 0, 0);
        BankMetrics m = bankClient.get().uri("/bank/metrics/{ref}", paymentId).retrieve().body(BankMetrics.class);
        return m != null ? m : new BankMetrics(paymentId, 0, 0);
    }

    private HttpResponse<String> postPaymentHttp(String apiBaseUrl, String apiKey, String idemKey, String json) throws Exception {
        HttpRequest req = HttpRequest.newBuilder(URI.create(apiBaseUrl + "/payments"))
            .header("Content-Type", "application/json")
            .header("X-API-Key", apiKey)
            .header("Idempotency-Key", idemKey)
            .POST(HttpRequest.BodyPublishers.ofString(json))
            .build();
        return httpClient.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> postWebhookHttp(String apiBaseUrl, String ts, String sig, String json) throws Exception {
        HttpRequest req = HttpRequest.newBuilder(URI.create(apiBaseUrl + "/webhooks/bank"))
            .header("Content-Type", "application/json")
            .header("X-Bank-Timestamp", ts)
            .header("X-Bank-Signature", sig)
            .POST(HttpRequest.BodyPublishers.ofString(json))
            .build();
        return httpClient.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private Map<String, Object> logEntry(String label, String detail) {
        return Map.of("at", clock.instant().toString(), "label", label, "detail", detail);
    }

    private Map<String, Object> baseResult(
        String scenarioId,
        String title,
        String subtitle,
        boolean passed,
        long durationMs,
        int requestsSent,
        int paymentsCreated,
        BankMetrics metrics,
        String finalStatus,
        boolean needsReview,
        String paymentId,
        String orderId,
        String summaryLine,
        List<Map<String, Object>> eventLog
    ) {
        var result = new LinkedHashMap<String, Object>();
        result.put("scenarioId", scenarioId);
        result.put("title", title);
        result.put("subtitle", subtitle);
        result.put("passed", passed);
        result.put("ranAt", clock.instant().toString());
        result.put("durationMs", durationMs);
        result.put("requestsSent", requestsSent);
        result.put("paymentsCreated", paymentsCreated);
        result.put("debitRequestsToBank", metrics.debitRequests());
        result.put("debitsTaken", metrics.debitsTaken());
        result.put("finalStatus", finalStatus);
        result.put("needsReview", needsReview);
        result.put("paymentId", paymentId);
        result.put("orderId", orderId);
        result.put("summaryLine", summaryLine);
        result.put("eventLog", eventLog);
        return result;
    }

    private static String extractJsonField(String json, String field) {
        String marker = "\"" + field + "\":\"";
        int idx = json.indexOf(marker);
        if (idx < 0) return null;
        int start = idx + marker.length();
        int end = json.indexOf('"', start);
        return end < 0 ? null : json.substring(start, end);
    }
}
