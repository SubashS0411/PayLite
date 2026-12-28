package in.paylite.api;

import com.sun.net.httpserver.HttpServer;
import in.paylite.api.security.SecurityUtils;
import in.paylite.api.service.ConsoleService;
import in.paylite.api.service.PaymentService;
import in.paylite.api.service.RetryWorker;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Testcontainers
class PayLiteIntegrationTest {

    private static final String WEBHOOK_SECRET = "test-webhook-secret-value";
    private static final ConcurrentHashMap<String, AtomicInteger> BANK_DEBIT_CALLS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, String> BANK_DEBITS = new ConcurrentHashMap<>();
    private static final ConcurrentHashMap<String, AtomicInteger> BANK_STATUS_CHECKS = new ConcurrentHashMap<>();
    private static final HttpServer FAKE_BANK = startFakeBank();

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        registry.add("paylite.bank-base-url", () -> "http://127.0.0.1:" + FAKE_BANK.getAddress().getPort());
        registry.add("paylite.webhook-secret", () -> WEBHOOK_SECRET);
        registry.add("paylite.session-secret", () -> "test-session-secret-value");
    }

    @LocalServerPort
    int port;

    @Autowired
    ConsoleService console;

    @Autowired
    PaymentService payments;

    @Autowired
    RetryWorker retryWorker;

    @Autowired
    JdbcClient jdbc;

    private final HttpClient http = HttpClient.newHttpClient();
    private String apiKey;
    private String merchantId;

    private static HttpServer startFakeBank() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/bank/debits", exchange -> {
                String method = exchange.getRequestMethod();
                String path = exchange.getRequestURI().getPath();
                if ("POST".equals(method)) {
                    String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                    String ref = extractField(body, "reference");
                    String vpa = extractField(body, "payerVpa");
                    BANK_DEBIT_CALLS.computeIfAbsent(ref, _k -> new AtomicInteger()).incrementAndGet();
                    if ("silent@paylite".equals(vpa)) {
                        BANK_DEBITS.putIfAbsent(ref, "APPROVED");
                        sendJson(exchange, 200, "{\"status\":\"TIMED_OUT\",\"debitRef\":\"bnk_silent\"}");
                    } else if ("decline@paylite".equals(vpa)) {
                        BANK_DEBITS.putIfAbsent(ref, "DECLINED");
                        sendJson(exchange, 200, "{\"status\":\"DECLINED\",\"debitRef\":\"bnk_dec\"}");
                    } else {
                        BANK_DEBITS.putIfAbsent(ref, "APPROVED");
                        sendJson(exchange, 200, "{\"status\":\"APPROVED\",\"debitRef\":\"bnk_ok\"}");
                    }
                } else {
                    String ref = path.substring(path.lastIndexOf('/') + 1);
                    BANK_STATUS_CHECKS.computeIfAbsent(ref, _k -> new AtomicInteger()).incrementAndGet();
                    String outcome = BANK_DEBITS.getOrDefault(ref, "NOT_FOUND");
                    sendJson(exchange, 200, "{\"outcome\":\"" + outcome + "\",\"debitRef\":\"bnk_chk\"}");
                }
            });
            server.start();
            return server;
        } catch (IOException ex) {
            throw new IllegalStateException(ex);
        }
    }

    @AfterAll
    static void stopFakeBank() {
        FAKE_BANK.stop(0);
    }

    @BeforeEach
    void setupMerchant() {
        BANK_DEBIT_CALLS.clear();
        BANK_DEBITS.clear();
        BANK_STATUS_CHECKS.clear();
        String suffix = SecurityUtils.randomHex(4);
        var created = console.createMerchant("Test Store " + suffix, "owner-" + suffix + "@paylite.test", "password123");
        @SuppressWarnings("unchecked")
        Map<String, Object> merchant = (Map<String, Object>) created.get("merchant");
        merchantId = String.valueOf(merchant.get("id"));
        apiKey = String.valueOf(created.get("rawApiKey"));
    }

    @Test
    void t1HundredIdenticalRequestsGiveOnePaymentOneBankCallOneDebit() throws Exception {
        String idemKey = "t1-key-" + SecurityUtils.randomHex(3);
        String body = "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-T1\",\"payerVpa\":\"success@paylite\"}";
        CountDownLatch gate = new CountDownLatch(1);
        Set<String> ids = ConcurrentHashMap.newKeySet();
        AtomicInteger created201 = new AtomicInteger();
        AtomicInteger replayed200 = new AtomicInteger();
        AtomicInteger serverErrors = new AtomicInteger();

        try (ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>();
            for (int i = 0; i < 100; i++) {
                futures.add(pool.submit(() -> {
                    gate.await();
                    var resp = postPayment(apiKey, idemKey, body);
                    if (resp.statusCode() == 201) created201.incrementAndGet();
                    if (resp.statusCode() == 200 && "true".equalsIgnoreCase(resp.headers().firstValue("Idempotent-Replayed").orElse("false"))) {
                        replayed200.incrementAndGet();
                    }
                    if (resp.statusCode() >= 500) serverErrors.incrementAndGet();
                    ids.add(extractField(resp.body(), "id"));
                    return null;
                }));
            }
            gate.countDown();
            for (var f : futures) f.get();
        }

        assertEquals(1, created201.get());
        assertEquals(99, replayed200.get());
        assertEquals(0, serverErrors.get());
        assertEquals(1, ids.size());
        String paymentId = ids.iterator().next();
        assertEquals(1, BANK_DEBIT_CALLS.getOrDefault(paymentId, new AtomicInteger()).get());
        assertEquals("APPROVED", BANK_DEBITS.get(paymentId));
    }

    @Test
    void t2T3T11T12ContractChecks() throws Exception {
        var r1 = postPayment(apiKey, "idem-1", "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-T2\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(201, r1.statusCode());
        String paymentId = extractField(r1.body(), "id");

        // T2: Same key, changed amount -> 422
        var r2 = postPayment(apiKey, "idem-1", "{\"amountPaise\":60000,\"currency\":\"INR\",\"orderId\":\"ORD-T2\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(422, r2.statusCode());

        // T3: Different key, same live order -> 409
        var r3 = postPayment(apiKey, "idem-2", "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-T2\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(409, r3.statusCode());

        // T11: Decimal amount 100.5 -> 400
        var r11 = postPayment(apiKey, "idem-dec", "{\"amountPaise\":100.5,\"currency\":\"INR\",\"orderId\":\"ORD-T11\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(400, r11.statusCode());

        // T12: Another merchant reads payment -> 404
        var other = console.createMerchant("Other " + SecurityUtils.randomHex(3), "other-" + SecurityUtils.randomHex(3) + "@paylite.test", "password123");
        String otherKey = String.valueOf(other.get("rawApiKey"));
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/payments/" + paymentId))
            .header("X-API-Key", otherKey)
            .GET().build();
        assertEquals(404, http.send(req, HttpResponse.BodyHandlers.ofString()).statusCode());
    }

    @Test
    void t6T7T8WebhookSecurityDedupAndContradiction() throws Exception {
        var r = postPayment(apiKey, "wh-key", "{\"amountPaise\":70000,\"currency\":\"INR\",\"orderId\":\"ORD-WH\",\"payerVpa\":\"silent@paylite\"}");
        String pid = extractField(r.body(), "id");
        String body = "{\"eventId\":\"evt_same\",\"reference\":\"" + pid + "\",\"outcome\":\"APPROVED\",\"amountPaise\":70000,\"merchantId\":\"" + merchantId + "\"}";
        String ts = String.valueOf(Instant.now().getEpochSecond());

        // T6: bad signature -> 401
        assertEquals(401, postWebhook(ts, "00".repeat(32), body).statusCode());

        // T7: same event 5x -> 1 APPLIED, 4 DUPLICATE
        String sig = SecurityUtils.hmacSha256Hex(ts + "." + body, WEBHOOK_SECRET);
        for (int i = 0; i < 5; i++) {
            assertEquals(200, postWebhook(ts, sig, body).statusCode());
        }
        long succeededRows = jdbc.sql("SELECT COUNT(*) FROM payment_status_history WHERE payment_id = :id AND to_status = 'SUCCEEDED'")
            .param("id", pid).query(Long.class).single();
        assertEquals(1L, succeededRows);

        // T8: contradiction keeps SUCCEEDED and flags needs_review
        String flip = "{\"eventId\":\"evt_flip\",\"reference\":\"" + pid + "\",\"outcome\":\"DECLINED\",\"amountPaise\":70000,\"merchantId\":\"" + merchantId + "\"}";
        String flipSig = SecurityUtils.hmacSha256Hex(ts + "." + flip, WEBHOOK_SECRET);
        assertEquals(200, postWebhook(ts, flipSig, flip).statusCode());
        var detail = payments.findForMerchant(merchantId, pid).orElseThrow();
        assertEquals("SUCCEEDED", detail.status().name());
        assertTrue(detail.needsReview());
    }

    @Test
    void t13TwoWorkersNeverCheckSamePaymentTwiceInOneRound() throws Exception {
        var r = postPayment(apiKey, "t13-key", "{\"amountPaise\":85000,\"currency\":\"INR\",\"orderId\":\"ORD-T13\",\"payerVpa\":\"silent@paylite\"}");
        String pid = extractField(r.body(), "id");
        jdbc.sql("UPDATE payments SET next_check_at = NOW() - INTERVAL '5 seconds' WHERE id = :id").param("id", pid).update();

        CountDownLatch gate = new CountDownLatch(1);
        try (ExecutorService pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var f1 = pool.submit(() -> { gate.await(); return retryWorker.runOnce(); });
            var f2 = pool.submit(() -> { gate.await(); return retryWorker.runOnce(); });
            gate.countDown();
            f1.get();
            f2.get();
        }
        assertEquals(1, BANK_STATUS_CHECKS.getOrDefault(pid, new AtomicInteger()).get());
    }

    private HttpResponse<String> postPayment(String key, String idemKey, String json) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/payments"))
            .header("Content-Type", "application/json")
            .header("X-API-Key", key)
            .header("Idempotency-Key", idemKey)
            .POST(HttpRequest.BodyPublishers.ofString(json)).build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> postWebhook(String ts, String sig, String json) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/webhooks/bank"))
            .header("Content-Type", "application/json")
            .header("X-Bank-Timestamp", ts)
            .header("X-Bank-Signature", sig)
            .POST(HttpRequest.BodyPublishers.ofString(json)).build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private static void sendJson(com.sun.net.httpserver.HttpExchange exchange, int status, String json) throws IOException {
        byte[] bytes = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    private static String extractField(String json, String field) {
        String marker = "\"" + field + "\":\"";
        int idx = json.indexOf(marker);
        if (idx < 0) return "";
        int start = idx + marker.length();
        int end = json.indexOf('"', start);
        return end < 0 ? "" : json.substring(start, end);
    }
}
