package in.paylite.api.service;

import in.paylite.api.security.SecurityUtils;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClient;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;

@Service
@Profile("demo")
public class ProofLabService {

    public record BankMetrics(String reference, long debitRequests, long debitsTaken) {}

    private final RestClient bankClient;
    private final ConsoleService console;
    private final PaymentService payments;
    private final String webhookSecret;

    public ProofLabService(
        RestClient bankRestClient,
        ConsoleService console,
        PaymentService payments,
        @Value("${paylite.webhook-secret}") String webhookSecret
    ) {
        this.bankClient = bankRestClient;
        this.console = console;
        this.payments = payments;
        this.webhookSecret = webhookSecret;
    }

    /**
     * Fires 100 identical HTTP POST /payments requests concurrently from the server
     * (never from the browser, which caps parallel connections per host) and queries
     * bank counts via the bank's demo-only HTTP endpoint (never the bank's database).
     */
    public Map<String, Object> runBurst100(String merchantId, String apiBaseUrl, String apiKey) throws Exception {
        String suffix = SecurityUtils.randomHex(3).toUpperCase();
        String orderId = "PRF-" + suffix;
        String idemKey = "proof-burst-" + suffix;
        String payload = """
            {"amountPaise":49900,"currency":"INR","orderId":"%s","payerVpa":"success@paylite"}""".formatted(orderId).trim();

        HttpClient client = HttpClient.newHttpClient();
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
                    HttpResponse<String> resp = client.send(req, HttpResponse.BodyHandlers.ofString());
                    boolean replayed = "true".equalsIgnoreCase(resp.headers().firstValue("Idempotent-Replayed").orElse("false"));
                    String pid = extractJsonField(resp.body(), "id");
                    return Map.of("index", idx, "httpStatus", resp.statusCode(), "replayed", replayed, "paymentId", pid == null ? "" : pid);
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
            BankMetrics metrics = paymentId.isBlank()
                ? new BankMetrics("", 0, 0)
                : bankClient.get().uri("/bank/metrics/{ref}", paymentId).retrieve().body(BankMetrics.class);
            boolean passed = uniqueIds.size() == 1
                && metrics != null && metrics.debitRequests() == 1 && metrics.debitsTaken() == 1
                && created == 1 && replayed == 99 && errors == 0;
            long durationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("scenarioId", "burst_100");
            result.put("title", "100 identical requests");
            result.put("passed", passed);
            result.put("ranAt", Instant.now().toString());
            result.put("durationMs", durationMs);
            result.put("requestsSent", 100);
            result.put("paymentsCreated", uniqueIds.size());
            result.put("debitRequestsToBank", metrics != null ? metrics.debitRequests() : 0);
            result.put("debitsTaken", metrics != null ? metrics.debitsTaken() : 0);
            result.put("paymentId", paymentId);
            result.put("orderId", orderId);
            result.put("summaryLine", created + "x 201 Created · " + replayed + "x 200 Idempotent-Replayed");
            result.put("tiles", tiles);
            return result;
        } finally {
            pool.shutdownNow();
        }
    }

    public Map<String, Object> fetchBankConfig() {
        return bankClient.get().uri("/bank/config").retrieve().body(Map.class);
    }

    public Map<String, Object> updateBankConfig(Map<String, Object> body) {
        return bankClient.put().uri("/bank/config").contentType(MediaType.APPLICATION_JSON).body(body).retrieve().body(Map.class);
    }

    public Map<String, Object> resetBankConfig() {
        return bankClient.post().uri("/bank/config/reset").retrieve().body(Map.class);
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
