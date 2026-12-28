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
    private static final Set<String> BANK_LOST_ONCE = ConcurrentHashMap.newKeySet();
    private static volatile CountDownLatch BANK_ENTERED_LATCH = new CountDownLatch(1);
    private static volatile CountDownLatch BANK_HOLD_LATCH = new CountDownLatch(1);
    private static volatile String HELD_REFERENCE = "";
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
                    if ("lost@paylite".equals(vpa) && BANK_LOST_ONCE.add(ref)) {
                        sendJson(exchange, 200, "{\"status\":\"LOST\",\"debitRef\":null}");
                        return;
                    }
                    BANK_DEBIT_CALLS.computeIfAbsent(ref, _k -> new AtomicInteger()).incrementAndGet();
                    if ("silent@paylite".equals(vpa)) {
                        BANK_DEBITS.putIfAbsent(ref, "APPROVED");
                        sendJson(exchange, 200, "{\"status\":\"TIMED_OUT\",\"debitRef\":\"bnk_silent\"}");
                    } else if ("repeat@paylite".equals(vpa)) {
                        BANK_DEBITS.putIfAbsent(ref, "APPROVED");
                        sendJson(exchange, 200, "{\"status\":\"TIMED_OUT\",\"debitRef\":\"bnk_repeat\"}");
                    } else if ("slow_race@paylite".equals(vpa)) {
                        BANK_DEBITS.putIfAbsent(ref, "APPROVED");
                        HELD_REFERENCE = ref;
                        BANK_ENTERED_LATCH.countDown();
                        try {
                            BANK_HOLD_LATCH.await(10, TimeUnit.SECONDS);
                        } catch (InterruptedException ignored) {
                            Thread.currentThread().interrupt();
                        }
                        sendJson(exchange, 200, "{\"status\":\"APPROVED\",\"debitRef\":\"bnk_slow_race\"}");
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
            server.createContext("/bank/metrics/", exchange -> {
                String path = exchange.getRequestURI().getPath();
                String ref = path.substring(path.lastIndexOf('/') + 1);
                long reqs = BANK_DEBIT_CALLS.getOrDefault(ref, new AtomicInteger()).get();
                long debits = "APPROVED".equals(BANK_DEBITS.get(ref)) ? 1L : 0L;
                sendJson(exchange, 200, "{\"reference\":\"" + ref + "\",\"debitRequests\":" + reqs + ",\"debitsTaken\":" + debits + "}");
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
        BANK_LOST_ONCE.clear();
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

        ExecutorService pool = Executors.newFixedThreadPool(100);
        try {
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
        } finally {
            pool.shutdownNow();
        }

        assertEquals(1, created201.get(), "Expected exactly 1 HTTP 201 Created");
        assertEquals(99, replayed200.get(), "Expected exactly 99 HTTP 200 Idempotent-Replayed");
        assertEquals(0, serverErrors.get(), "Expected 0 server errors");
        assertEquals(1, ids.size(), "Expected all 100 replies to return the same payment ID");
        String paymentId = ids.iterator().next();
        long dbCount = jdbc.sql("SELECT COUNT(*) FROM payments WHERE merchant_id = :mid AND idempotency_key = :k")
            .param("mid", merchantId).param("k", idemKey).query(Long.class).single();
        assertEquals(1L, dbCount, "Expected exactly 1 payment row in PostgreSQL");
        assertEquals(1, BANK_DEBIT_CALLS.getOrDefault(paymentId, new AtomicInteger()).get(), "Expected exactly 1 debit request reaching the bank");
        assertEquals("APPROVED", BANK_DEBITS.get(paymentId), "Expected exactly 1 bank debit");
    }

    @Test
    void t2T3T11T12ContractChecks() throws Exception {
        var r1 = postPayment(apiKey, "idem-1", "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-T2\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(201, r1.statusCode());
        String paymentId = extractField(r1.body(), "id");
        assertEquals(1, BANK_DEBIT_CALLS.getOrDefault(paymentId, new AtomicInteger()).get());

        // T2: Same key, changed amount -> 422 problem+json and no new debit
        var r2 = postPayment(apiKey, "idem-1", "{\"amountPaise\":60000,\"currency\":\"INR\",\"orderId\":\"ORD-T2\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(422, r2.statusCode());
        assertTrue(r2.headers().firstValue("Content-Type").orElse("").contains("application/problem+json"));
        assertEquals(1, BANK_DEBIT_CALLS.getOrDefault(paymentId, new AtomicInteger()).get());

        // T3: 100 concurrent different keys for one order -> 1x 201, 99x 409, 1 payment, 1 bank call, 1 debit
        CountDownLatch t3Gate = new CountDownLatch(1);
        AtomicInteger t3Created = new AtomicInteger();
        AtomicInteger t3Conflict = new AtomicInteger();
        AtomicInteger t3Errors = new AtomicInteger();
        Set<String> t3Ids = ConcurrentHashMap.newKeySet();
        String t3Body = "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-T3-100\",\"payerVpa\":\"success@paylite\"}";
        ExecutorService t3Pool = Executors.newFixedThreadPool(100);
        try {
            List<Future<?>> t3Futures = new ArrayList<>();
            for (int i = 0; i < 100; i++) {
                final String key = "t3-key-" + i;
                t3Futures.add(t3Pool.submit(() -> {
                    t3Gate.await();
                    var resp = postPayment(apiKey, key, t3Body);
                    if (resp.statusCode() == 201) {
                        t3Created.incrementAndGet();
                        t3Ids.add(extractField(resp.body(), "id"));
                    } else if (resp.statusCode() == 409) {
                        t3Conflict.incrementAndGet();
                    } else if (resp.statusCode() >= 500) {
                        t3Errors.incrementAndGet();
                    }
                    return null;
                }));
            }
            t3Gate.countDown();
            for (var f : t3Futures) f.get();
        } finally {
            t3Pool.shutdownNow();
        }
        assertEquals(1, t3Created.get(), "T3 expected exactly 1 HTTP 201 Created");
        assertEquals(99, t3Conflict.get(), "T3 expected exactly 99 HTTP 409 Conflict");
        assertEquals(0, t3Errors.get(), "T3 expected 0 server errors");
        String t3PaymentId = t3Ids.iterator().next();
        long t3DbCount = jdbc.sql("SELECT COUNT(*) FROM payments WHERE merchant_id = :mid AND order_id = 'ORD-T3-100'")
            .param("mid", merchantId).query(Long.class).single();
        assertEquals(1L, t3DbCount);
        assertEquals(1, BANK_DEBIT_CALLS.getOrDefault(t3PaymentId, new AtomicInteger()).get());
        assertEquals("APPROVED", BANK_DEBITS.get(t3PaymentId));

        // T11: Decimal amounts 100.5 and 100.0 paise -> 400 problem+json and 0 rows
        var r11a = postPayment(apiKey, "idem-dec-half", "{\"amountPaise\":100.5,\"currency\":\"INR\",\"orderId\":\"ORD-T11-A\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(400, r11a.statusCode());
        assertTrue(r11a.headers().firstValue("Content-Type").orElse("").contains("application/problem+json"));
        var r11b = postPayment(apiKey, "idem-dec-zero", "{\"amountPaise\":100.0,\"currency\":\"INR\",\"orderId\":\"ORD-T11-B\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(400, r11b.statusCode());
        assertTrue(r11b.headers().firstValue("Content-Type").orElse("").contains("application/problem+json"));
        long t11Count = jdbc.sql("SELECT COUNT(*) FROM payments WHERE merchant_id = :mid AND order_id IN ('ORD-T11-A', 'ORD-T11-B')")
            .param("mid", merchantId).query(Long.class).single();
        assertEquals(0L, t11Count);

        // T12: Another merchant reads payment -> 404 problem+json and cannot see it in list
        var other = console.createMerchant("Other " + SecurityUtils.randomHex(3), "other-" + SecurityUtils.randomHex(3) + "@paylite.test", "password123");
        String otherKey = String.valueOf(other.get("rawApiKey"));
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/payments/" + paymentId))
            .header("X-API-Key", otherKey)
            .GET().build();
        var otherDetail = http.send(req, HttpResponse.BodyHandlers.ofString());
        assertEquals(404, otherDetail.statusCode());
        assertTrue(otherDetail.headers().firstValue("Content-Type").orElse("").contains("application/problem+json"));

        var listReq = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/payments"))
            .header("X-API-Key", otherKey)
            .GET().build();
        var otherList = http.send(listReq, HttpResponse.BodyHandlers.ofString());
        assertEquals(200, otherList.statusCode());
        assertFalse(otherList.body().contains(paymentId), "Other merchant list must not include first merchant payment");
    }

    @Test
    void t6T7T8WebhookSecurityDedupAndContradiction() throws Exception {
        var r = postPayment(apiKey, "wh-key", "{\"amountPaise\":70000,\"currency\":\"INR\",\"orderId\":\"ORD-WH\",\"payerVpa\":\"silent@paylite\"}");
        String pid = extractField(r.body(), "id");
        String body = "{\"eventId\":\"evt_same\",\"reference\":\"" + pid + "\",\"outcome\":\"APPROVED\",\"amountPaise\":70000,\"merchantId\":\"" + merchantId + "\"}";
        String ts = String.valueOf(Instant.now().getEpochSecond());
        String staleTs = String.valueOf(Instant.now().getEpochSecond() - 600L);

        // T6: bad signature and stale timestamp (>5 min) -> 401 and status stays PENDING
        assertEquals(401, postWebhook(ts, "00".repeat(32), body).statusCode());
        String staleSig = SecurityUtils.hmacSha256Hex(staleTs + "." + body, WEBHOOK_SECRET);
        assertEquals(401, postWebhook(staleTs, staleSig, body).statusCode());
        assertEquals("PENDING", payments.findForMerchant(merchantId, pid).orElseThrow().status().name());

        // T8 (isolation): wrong merchantId does NOT mutate real merchant payment or history
        String wrongMidBody = "{\"eventId\":\"evt_wrong_mid\",\"reference\":\"" + pid + "\",\"outcome\":\"APPROVED\",\"amountPaise\":70000,\"merchantId\":\"mrc_other_fake\"}";
        String wrongMidSig = SecurityUtils.hmacSha256Hex(ts + "." + wrongMidBody, WEBHOOK_SECRET);
        var wrongMidResp = postWebhook(ts, wrongMidSig, wrongMidBody);
        assertEquals(200, wrongMidResp.statusCode());
        assertTrue(wrongMidResp.body().contains("\"disposition\":\"UNKNOWN_PAYMENT\""));
        assertEquals(0, payments.findForMerchant(merchantId, pid).orElseThrow().webhookCount());

        // T8 (unknown payment): recorded with no failure
        String unknownBody = "{\"eventId\":\"evt_unknown_pay\",\"reference\":\"pay_does_not_exist\",\"outcome\":\"APPROVED\",\"amountPaise\":70000,\"merchantId\":\"" + merchantId + "\"}";
        String unknownSig = SecurityUtils.hmacSha256Hex(ts + "." + unknownBody, WEBHOOK_SECRET);
        var unknownResp = postWebhook(ts, unknownSig, unknownBody);
        assertEquals(200, unknownResp.statusCode());
        assertTrue(unknownResp.body().contains("\"disposition\":\"UNKNOWN_PAYMENT\""));

        // T8 (wrong amount): changes no status and flags for review
        String badAmtBody = "{\"eventId\":\"evt_bad_amt\",\"reference\":\"" + pid + "\",\"outcome\":\"APPROVED\",\"amountPaise\":99900,\"merchantId\":\"" + merchantId + "\"}";
        String badAmtSig = SecurityUtils.hmacSha256Hex(ts + "." + badAmtBody, WEBHOOK_SECRET);
        var badAmtResp = postWebhook(ts, badAmtSig, badAmtBody);
        assertEquals(200, badAmtResp.statusCode());
        assertTrue(badAmtResp.body().contains("\"disposition\":\"AMOUNT_MISMATCH\""));
        var afterBadAmt = payments.findForMerchant(merchantId, pid).orElseThrow();
        assertEquals("PENDING", afterBadAmt.status().name());
        assertTrue(afterBadAmt.needsReview());

        // T7: same eventId 5x signed afresh -> 1 APPLIED, 4 DUPLICATE, 1 transition to SUCCEEDED
        int applied = 0;
        int duplicate = 0;
        for (int i = 0; i < 5; i++) {
            String freshTs = String.valueOf(Instant.now().getEpochSecond());
            String freshSig = SecurityUtils.hmacSha256Hex(freshTs + "." + body, WEBHOOK_SECRET);
            var whResp = postWebhook(freshTs, freshSig, body);
            assertEquals(200, whResp.statusCode());
            if (whResp.body().contains("\"disposition\":\"APPLIED\"")) applied++;
            if (whResp.body().contains("\"disposition\":\"DUPLICATE\"")) duplicate++;
        }
        assertEquals(1, applied);
        assertEquals(4, duplicate);
        long succeededTransitions = jdbc.sql("SELECT COUNT(*) FROM payment_status_history WHERE payment_id = :id AND from_status = 'PENDING' AND to_status = 'SUCCEEDED'")
            .param("id", pid).query(Long.class).single();
        assertEquals(1L, succeededTransitions);
        long duplicateAuditRows = jdbc.sql("SELECT COUNT(*) FROM payment_status_history WHERE payment_id = :id AND event = 'WEBHOOK_DUPLICATE'")
            .param("id", pid).query(Long.class).single();
        assertEquals(4L, duplicateAuditRows);

        // T8: contradiction keeps SUCCEEDED and flags needs_review
        String flip = "{\"eventId\":\"evt_flip\",\"reference\":\"" + pid + "\",\"outcome\":\"DECLINED\",\"amountPaise\":70000,\"merchantId\":\"" + merchantId + "\"}";
        String flipSig = SecurityUtils.hmacSha256Hex(ts + "." + flip, WEBHOOK_SECRET);
        var flipResp = postWebhook(ts, flipSig, flip);
        assertEquals(200, flipResp.statusCode());
        assertTrue(flipResp.body().contains("\"disposition\":\"CONTRADICTION\""));
        var detail = payments.findForMerchant(merchantId, pid).orElseThrow();
        assertEquals("SUCCEEDED", detail.status().name());
        assertTrue(detail.needsReview());
    }

    @Test
    void t9WebhookArrivesBeforeBankResponseAnd200ConcurrentRaces() throws Exception {
        // Part A: Force signed webhook to arrive BEFORE the bank HTTP response completes
        BANK_ENTERED_LATCH = new CountDownLatch(1);
        BANK_HOLD_LATCH = new CountDownLatch(1);
        HELD_REFERENCE = "";
        ExecutorService single = Executors.newFixedThreadPool(1);
        try {
            var createFuture = single.submit(() ->
                postPayment(apiKey, "t9-first", "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-T9-FIRST\",\"payerVpa\":\"slow_race@paylite\"}")
            );
            assertTrue(BANK_ENTERED_LATCH.await(5, TimeUnit.SECONDS), "Bank should receive debit request");
            String heldPid = HELD_REFERENCE;
            assertFalse(heldPid.isBlank());

            String whBody = "{\"eventId\":\"evt_t9_first\",\"reference\":\"" + heldPid + "\",\"outcome\":\"APPROVED\",\"amountPaise\":49900,\"merchantId\":\"" + merchantId + "\"}";
            String ts = String.valueOf(Instant.now().getEpochSecond());
            String sig = SecurityUtils.hmacSha256Hex(ts + "." + whBody, WEBHOOK_SECRET);
            var whResp = postWebhook(ts, sig, whBody);
            assertEquals(200, whResp.statusCode());
            assertTrue(whResp.body().contains("\"disposition\":\"APPLIED\""));

            BANK_HOLD_LATCH.countDown();
            var createResp = createFuture.get(10, TimeUnit.SECONDS);
            assertEquals(201, createResp.statusCode());
            var p = payments.findForMerchant(merchantId, heldPid).orElseThrow();
            assertEquals("SUCCEEDED", p.status().name());
            assertFalse(p.needsReview());
            long transitions = jdbc.sql("SELECT COUNT(*) FROM payment_status_history WHERE payment_id = :id AND from_status = 'PENDING' AND to_status = 'SUCCEEDED'")
                .param("id", heldPid).query(Long.class).single();
            assertEquals(1L, transitions);
            assertEquals(1, BANK_DEBIT_CALLS.getOrDefault(heldPid, new AtomicInteger()).get());
        } finally {
            BANK_HOLD_LATCH.countDown();
            single.shutdownNow();
        }

        // Part B: Race webhook and bank response 200 times concurrently
        ExecutorService racers = Executors.newFixedThreadPool(2);
        try {
            for (int i = 0; i < 200; i++) {
                final int idx = i;
                String orderId = "ORD-T9-R-" + idx;
                var r = postPayment(apiKey, "t9-r-" + idx, "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"" + orderId + "\",\"payerVpa\":\"silent@paylite\"}");
                String pid = extractField(r.body(), "id");
                String whBody = "{\"eventId\":\"evt_t9_r_" + idx + "\",\"reference\":\"" + pid + "\",\"outcome\":\"APPROVED\",\"amountPaise\":49900,\"merchantId\":\"" + merchantId + "\"}";
                String ts = String.valueOf(Instant.now().getEpochSecond());
                String sig = SecurityUtils.hmacSha256Hex(ts + "." + whBody, WEBHOOK_SECRET);
                CountDownLatch gate = new CountDownLatch(1);
                var fWh = racers.submit(() -> { gate.await(); return postWebhook(ts, sig, whBody); });
                var fResp = racers.submit(() -> { gate.await(); return payments.applyBankResult(pid, in.paylite.api.domain.BankOutcome.APPROVED, "bank_response", "bnk_r_" + idx, null); });
                gate.countDown();
                assertEquals(200, fWh.get(10, TimeUnit.SECONDS).statusCode());
                fResp.get(10, TimeUnit.SECONDS);

                var p = payments.findForMerchant(merchantId, pid).orElseThrow();
                assertEquals("SUCCEEDED", p.status().name());
                assertFalse(p.needsReview());
                long transitions = jdbc.sql("SELECT COUNT(*) FROM payment_status_history WHERE payment_id = :id AND from_status = 'PENDING' AND to_status = 'SUCCEEDED'")
                    .param("id", pid).query(Long.class).single();
                assertEquals(1L, transitions, "Expected exactly 1 transition on race #" + idx);
            }

            // Part C: Contradictory race (DECLINED bank response vs APPROVED webhook) must ALWAYS flag review
            var rc = postPayment(apiKey, "t9-contra", "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-T9-CONTRA\",\"payerVpa\":\"silent@paylite\"}");
            String cPid = extractField(rc.body(), "id");
            String cWhBody = "{\"eventId\":\"evt_t9_contra\",\"reference\":\"" + cPid + "\",\"outcome\":\"APPROVED\",\"amountPaise\":49900,\"merchantId\":\"" + merchantId + "\"}";
            String cTs = String.valueOf(Instant.now().getEpochSecond());
            String cSig = SecurityUtils.hmacSha256Hex(cTs + "." + cWhBody, WEBHOOK_SECRET);
            CountDownLatch cGate = new CountDownLatch(1);
            var cfWh = racers.submit(() -> { cGate.await(); return postWebhook(cTs, cSig, cWhBody); });
            var cfResp = racers.submit(() -> { cGate.await(); return payments.applyBankResult(cPid, in.paylite.api.domain.BankOutcome.DECLINED, "bank_response", "bnk_dec", null); });
            cGate.countDown();
            assertEquals(200, cfWh.get(10, TimeUnit.SECONDS).statusCode());
            cfResp.get(10, TimeUnit.SECONDS);

            var cp = payments.findForMerchant(merchantId, cPid).orElseThrow();
            assertTrue(cp.needsReview(), "Contradictory race must always flag needs_review");
            long cTransitions = jdbc.sql("SELECT COUNT(*) FROM payment_status_history WHERE payment_id = :id AND from_status = 'PENDING' AND to_status IN ('SUCCEEDED', 'FAILED')")
                .param("id", cPid).query(Long.class).single();
            assertEquals(1L, cTransitions);
        } finally {
            racers.shutdownNow();
        }
    }

    @Test
    void t13TwoWorkersNeverCheckSamePaymentTwiceInOneRound() throws Exception {
        var r = postPayment(apiKey, "t13-key", "{\"amountPaise\":85000,\"currency\":\"INR\",\"orderId\":\"ORD-T13\",\"payerVpa\":\"silent@paylite\"}");
        String pid = extractField(r.body(), "id");
        jdbc.sql("UPDATE payments SET next_check_at = NOW() - INTERVAL '5 seconds' WHERE id = :id").param("id", pid).update();

        CountDownLatch gate = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            var f1 = pool.submit(() -> { gate.await(); return retryWorker.runOnce(); });
            var f2 = pool.submit(() -> { gate.await(); return retryWorker.runOnce(); });
            gate.countDown();
            f1.get();
            f2.get();
        } finally {
            pool.shutdownNow();
        }
        assertEquals(1, BANK_STATUS_CHECKS.getOrDefault(pid, new AtomicInteger()).get());
    }

    @Test
    void step4TwoTabsOnOneCheckoutLinkCreateOnePaymentAndSafeRetry() throws Exception {
        var sessionA = signupConsole("Checkout Merchant " + SecurityUtils.randomHex(3));
        var createLinkResp = consolePost("/console/links", sessionA,
            "{\"orderId\":\"ORD-LNK-1\",\"amountPaise\":49900,\"expiresHours\":24,\"note\":\"Test link\"}");
        assertEquals(201, createLinkResp.statusCode());
        assertTrue(createLinkResp.body().contains("\"state\":\"UNPAID\""));
        assertTrue(createLinkResp.body().contains("\"url\":\"/checkout/lnk_"));
        String token = extractField(createLinkResp.body(), "token");
        assertTrue(token.length() >= 36, "Checkout token must be long and random");

        // Decimal link amount rejected with 400 application/problem+json
        var decA = consolePost("/console/links", sessionA,
            "{\"orderId\":\"ORD-LNK-DEC1\",\"amountPaise\":100.5,\"expiresHours\":24}");
        assertEquals(400, decA.statusCode());
        assertTrue(decA.headers().firstValue("Content-Type").orElse("").contains("application/problem+json"));
        var decB = consolePost("/console/links", sessionA,
            "{\"orderId\":\"ORD-LNK-DEC2\",\"amountPaise\":100.0,\"expiresHours\":24}");
        assertEquals(400, decB.statusCode());
        assertTrue(decB.headers().firstValue("Content-Type").orElse("").contains("application/problem+json"));

        // Two tabs hit POST /checkout/{token}/pay simultaneously
        CountDownLatch gate = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            var f1 = pool.submit(() -> { gate.await(); return postRaw("/checkout/" + token + "/pay", "{\"payerVpa\":\"success@paylite\"}"); });
            var f2 = pool.submit(() -> { gate.await(); return postRaw("/checkout/" + token + "/pay", "{\"payerVpa\":\"success@paylite\"}"); });
            gate.countDown();
            var r1 = f1.get(10, TimeUnit.SECONDS);
            var r2 = f2.get(10, TimeUnit.SECONDS);
            assertEquals(200, r1.statusCode());
            assertEquals(200, r2.statusCode());

            String pid1 = extractNestedPaymentId(r1.body());
            String pid2 = extractNestedPaymentId(r2.body());
            assertFalse(pid1.isBlank());
            assertEquals(pid1, pid2, "Both tabs must return the same payment ID");
            int replayedCount = (r1.body().contains("\"replayed\":true") ? 1 : 0)
                + (r2.body().contains("\"replayed\":true") ? 1 : 0);
            assertEquals(1, replayedCount, "Exactly one tab should be marked replayed");
            assertEquals(1, BANK_DEBIT_CALLS.getOrDefault(pid1, new AtomicInteger()).get());
            assertEquals("APPROVED", BANK_DEBITS.get(pid1));
            long rowCount = jdbc.sql("SELECT COUNT(*) FROM payments WHERE order_id = 'ORD-LNK-1' AND merchant_id = :mid")
                .param("mid", sessionA.merchantId()).query(Long.class).single();
            assertEquals(1L, rowCount);

            // Retry on SUCCEEDED link must NOT bump attemptNumber
            var noRetryResp = postRaw("/checkout/" + token + "/retry", "{}");
            assertEquals(200, noRetryResp.statusCode());
            assertTrue(noRetryResp.body().contains("\"view\":"), "Retry response must wrap view");
            assertTrue(noRetryResp.body().contains("\"attemptNumber\":1"));
            assertTrue(noRetryResp.body().contains("\"state\":\"SUCCEEDED\""));
        } finally {
            pool.shutdownNow();
        }

        // Declined link allows exactly ONE attempt increment even under concurrent retry calls
        var decLinkResp = consolePost("/console/links", sessionA,
            "{\"orderId\":\"ORD-LNK-FAIL\",\"amountPaise\":25000,\"expiresHours\":24,\"note\":\"Decline test\"}");
        assertEquals(201, decLinkResp.statusCode());
        String failToken = extractField(decLinkResp.body(), "token");
        var payFailResp = postRaw("/checkout/" + failToken + "/pay", "{\"payerVpa\":\"decline@paylite\"}");
        assertEquals(200, payFailResp.statusCode());
        assertTrue(payFailResp.body().contains("\"state\":\"FAILED\""));

        CountDownLatch rGate = new CountDownLatch(1);
        ExecutorService rPool = Executors.newFixedThreadPool(2);
        try {
            var rf1 = rPool.submit(() -> { rGate.await(); return postRaw("/checkout/" + failToken + "/retry", "{}"); });
            var rf2 = rPool.submit(() -> { rGate.await(); return postRaw("/checkout/" + failToken + "/retry", "{}"); });
            rGate.countDown();
            assertEquals(200, rf1.get(10, TimeUnit.SECONDS).statusCode());
            assertEquals(200, rf2.get(10, TimeUnit.SECONDS).statusCode());
        } finally {
            rPool.shutdownNow();
        }
        int attempts = jdbc.sql("SELECT attempt_number FROM payment_links WHERE token = :t")
            .param("t", failToken).query(Integer.class).single();
        assertEquals(2, attempts, "Concurrent retries on a declined link must only bump attempt_number once");
    }

    @Test
    void step4ConsoleIsolationShapesCsvRateLimitAndDemoProof() throws Exception {
        var sessionA = signupConsole("Merchant A " + SecurityUtils.randomHex(3));
        var sessionB = signupConsole("Merchant B " + SecurityUtils.randomHex(3));

        // Merchant A creates API key, link, payment, bankCalls, and contradiction review case
        var newKeyResp = consolePost("/console/api-keys", sessionA, "{}");
        assertEquals(201, newKeyResp.statusCode());
        String keyAId = extractField(newKeyResp.body(), "id");
        String keyARaw = extractField(newKeyResp.body(), "rawKey");

        var linkAResp = consolePost("/console/links", sessionA,
            "{\"orderId\":\"ORD-ISO-LNK\",\"amountPaise\":49900,\"expiresHours\":24,\"note\":\"=SUM(1,1)\"}");
        assertEquals(201, linkAResp.statusCode());
        String linkAToken = extractField(linkAResp.body(), "token");

        var payAResp = postPayment(keyARaw, "iso-idem-1",
            "{\"amountPaise\":49900,\"currency\":\"INR\",\"orderId\":\"ORD-ISO-1\",\"payerVpa\":\"success@paylite\"}");
        assertEquals(201, payAResp.statusCode());
        String payAId = extractField(payAResp.body(), "id");

        String whEventId = "evt_iso_" + SecurityUtils.randomHex(3);
        String whBody = "{\"eventId\":\"" + whEventId + "\",\"reference\":\"" + payAId + "\",\"outcome\":\"DECLINED\",\"amountPaise\":49900,\"merchantId\":\"" + sessionA.merchantId() + "\"}";
        String ts = String.valueOf(Instant.now().getEpochSecond());
        String sig = SecurityUtils.hmacSha256Hex(ts + "." + whBody, WEBHOOK_SECRET);
        assertEquals(200, postWebhook(ts, sig, whBody).statusCode());

        // Merchant A detail includes bankCalls and camelCase webhooks
        var detailA = consoleGet("/console/payments/" + payAId, sessionA);
        assertEquals(200, detailA.statusCode());
        assertTrue(detailA.body().contains("\"bankCalls\":["));
        assertTrue(detailA.body().contains("\"kind\":\"DEBIT\""));
        assertTrue(detailA.body().contains("\"signatureStatus\":\"VERIFIED\""));
        assertTrue(detailA.body().contains("\"eventId\":\"" + whEventId + "\""));

        // Overview shape includes charts & counts
        var overviewA = consoleGet("/console/overview", sessionA);
        assertEquals(200, overviewA.statusCode());
        assertTrue(overviewA.body().contains("\"succeededTodayCount\":1"));
        assertTrue(overviewA.body().contains("\"pendingOverFiveMinCount\":0"));
        assertTrue(overviewA.body().contains("\"hourly\":["));
        assertTrue(overviewA.body().contains("\"dailyTrend\":["));
        assertTrue(overviewA.body().contains("\"attentionCases\":["));

        // Review queue returns ReviewCase shape with firstMessage / secondMessage / actions
        var rqA = consoleGet("/console/review-queue", sessionA);
        assertEquals(200, rqA.statusCode());
        assertTrue(rqA.body().contains("\"firstMessage\":{"));
        assertTrue(rqA.body().contains("\"secondMessage\":{"));
        assertTrue(rqA.body().contains("\"actions\":["));

        // CSV export contains exact integer-derived rupees string
        var csvA = consoleGet("/console/payments/export.csv?range=today", sessionA);
        assertEquals(200, csvA.statusCode());
        assertTrue(csvA.headers().firstValue("Content-Type").orElse("").contains("text/csv"));
        assertTrue(csvA.body().contains("Payment ID,Order ID,Idempotency Key"));
        assertTrue(csvA.body().contains("499.00"));

        // Merchant B CANNOT read, list, export, revoke, or close any of Merchant A's records
        assertEquals(404, consoleGet("/console/payments/" + payAId, sessionB).statusCode());
        assertEquals(404, consolePost("/console/payments/" + payAId + "/check-status", sessionB, "{}").statusCode());
        assertFalse(consoleGet("/console/payments", sessionB).body().contains(payAId));
        assertFalse(consoleGet("/console/payments/export.csv", sessionB).body().contains(payAId));
        assertFalse(consoleGet("/console/links", sessionB).body().contains(linkAToken));
        assertFalse(consoleGet("/console/webhooks", sessionB).body().contains(whEventId));
        assertFalse(consoleGet("/console/review-queue", sessionB).body().contains(payAId));
        assertEquals(404, consolePost("/console/review-queue/" + payAId + "/close", sessionB, "{\"note\":\"Sneaky close\"}").statusCode());
        assertTrue(payments.findForMerchant(sessionA.merchantId(), payAId).orElseThrow().needsReview());
        assertEquals(404, consoleDelete("/console/api-keys/" + keyAId, sessionB).statusCode());

        // Merchant A can close its own review case and revoke its own key
        var closeA = consolePost("/console/review-queue/" + payAId + "/close", sessionA, "{\"note\":\"Bank confirmed\"}");
        assertEquals(200, closeA.statusCode());
        assertTrue(closeA.body().contains("\"payment\":{"));
        assertTrue(closeA.body().contains("\"resolvedActions\":["));
        assertFalse(payments.findForMerchant(sessionA.merchantId(), payAId).orElseThrow().needsReview());

        var revokeA = consoleDelete("/console/api-keys/" + keyAId, sessionA);
        assertEquals(200, revokeA.statusCode());
        assertTrue(revokeA.body().contains("\"key\":{"));
        assertTrue(revokeA.body().contains("\"revokedAt\":\""));

        // Per-API-key rate limit allows burst of 200 without 429
        var burstKeyResp = consolePost("/console/api-keys", sessionA, "{}");
        String burstRawKey = extractField(burstKeyResp.body(), "rawKey");
        AtomicInteger rateLimited = new AtomicInteger();
        ExecutorService rlPool = Executors.newFixedThreadPool(20);
        try {
            List<Future<?>> fs = new ArrayList<>();
            for (int i = 0; i < 200; i++) {
                final int idx = i;
                fs.add(rlPool.submit(() -> {
                    var resp = postPayment(burstRawKey, "rl-idem-" + idx,
                        "{\"amountPaise\":1000,\"currency\":\"INR\",\"orderId\":\"ORD-RL-" + idx + "\",\"payerVpa\":\"success@paylite\"}");
                    if (resp.statusCode() == 429) rateLimited.incrementAndGet();
                    return null;
                }));
            }
            for (var f : fs) f.get(15, TimeUnit.SECONDS);
        } finally {
            rlPool.shutdownNow();
        }
        assertEquals(0, rateLimited.get(), "Burst of 200 requests must not trigger 429");

        // Demo Proof Lab runs all 5 scenarios and reuses 1 internal key row
        for (String scenario : List.of("burst_100", "silent_bank", "lost_request", "repeat_webhook", "flip_contradiction")) {
            var proofResp = consolePost("/demo/proof/" + scenario, sessionA, "{}");
            assertEquals(200, proofResp.statusCode(), "Expected 200 for demo scenario " + scenario + ": " + proofResp.body());
            assertTrue(proofResp.body().contains("\"passed\":true"), "Expected passed=true for " + scenario + ": " + proofResp.body());
            assertTrue(proofResp.body().contains("\"eventLog\":["));
        }
        long proofKeysCount = jdbc.sql("SELECT COUNT(*) FROM api_keys WHERE merchant_id = :mid AND id LIKE 'key_proof_%'")
            .param("mid", sessionA.merchantId()).query(Long.class).single();
        assertEquals(1L, proofKeysCount, "Demo Proof Lab must reuse one internal API key per merchant");

        // Demo bad-signature test and health endpoints
        var badSigResp = consolePost("/demo/webhooks/bad-signature-test", sessionA, "{}");
        assertEquals(200, badSigResp.statusCode());
        assertTrue(badSigResp.body().contains("\"rejectedStatus\":401"));
        assertEquals(200, getRaw("/health").statusCode());
        assertEquals(200, getRaw("/actuator/health").statusCode());
    }

    private record ConsoleSession(String merchantId, String cookie, String csrf) {}

    private ConsoleSession signupConsole(String businessName) throws Exception {
        String email = "owner-" + SecurityUtils.randomHex(4) + "@paylite.test";
        var resp = postRaw("/console/signup",
            "{\"businessName\":\"" + businessName + "\",\"email\":\"" + email + "\",\"password\":\"password123\"}");
        assertEquals(201, resp.statusCode(), resp.body());
        String setCookie = resp.headers().firstValue("Set-Cookie").orElseThrow();
        String cookiePair = setCookie.split(";")[0];
        String mid = extractField(resp.body(), "id");
        String csrf = extractField(resp.body(), "csrfToken");
        return new ConsoleSession(mid, cookiePair, csrf);
    }

    private HttpResponse<String> consoleGet(String path, ConsoleSession s) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .header("Cookie", s.cookie())
            .GET().build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> consolePost(String path, ConsoleSession s, String json) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .header("Content-Type", "application/json")
            .header("Cookie", s.cookie())
            .header("X-CSRF-Token", s.csrf())
            .POST(HttpRequest.BodyPublishers.ofString(json)).build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> consoleDelete(String path, ConsoleSession s) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .header("Cookie", s.cookie())
            .header("X-CSRF-Token", s.csrf())
            .DELETE().build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> postRaw(String path, String json) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString(json)).build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> getRaw(String path) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .GET().build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private static String extractNestedPaymentId(String json) {
        int idx = json.indexOf("\"payment\":{");
        if (idx < 0) return "";
        return extractField(json.substring(idx), "id");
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
