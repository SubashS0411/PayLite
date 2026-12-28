package in.paylite.api.web;

import in.paylite.api.security.SecurityUtils;
import in.paylite.api.service.ConsoleService;
import in.paylite.api.service.PaymentService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@RestController
public class PaymentController {

    public record CreatePaymentPayload(Long amountPaise, String currency, String orderId, String payerVpa, String note) {}

    private static final double RATE_LIMIT_BURST = 250.0;
    private static final double REFILL_PER_SEC = 50.0;
    private final ConcurrentHashMap<String, double[]> buckets = new ConcurrentHashMap<>();

    private final PaymentService payments;
    private final ConsoleService console;

    public PaymentController(PaymentService payments, ConsoleService console) {
        this.payments = payments;
        this.console = console;
    }

    @GetMapping("/health")
    public Map<String, Object> health() {
        return Map.of("ok", true, "currency", "INR");
    }

    @PostMapping("/payments")
    public ResponseEntity<?> create(
        @RequestHeader(value = "X-API-Key", required = false) String apiKey,
        @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
        @RequestBody CreatePaymentPayload payload
    ) {
        var merchantOpt = console.resolveMerchantIdByApiKey(apiKey);
        if (merchantOpt.isEmpty()) {
            return ProblemResponses.problem(401, "unauthorized", "Invalid or revoked API key",
                "Provide an active sk_test_... key in the X-API-Key header.");
        }
        if (!allowRequest(SecurityUtils.sha256Hex(apiKey.trim()))) {
            return ProblemResponses.problem(429, "rate-limited", "Too many requests",
                "Rate limit exceeded for this API key.");
        }
        if (payload.amountPaise() == null) {
            return ProblemResponses.problem(400, "invalid-amount", "Invalid payment amount",
                "amountPaise is required and must be a whole integer.");
        }
        var res = payments.createPayment(
            merchantOpt.get(),
            idempotencyKey,
            payload.amountPaise(),
            payload.currency(),
            payload.orderId(),
            payload.payerVpa(),
            payload.note(),
            false
        );
        if (res.httpStatus() >= 400) {
            return ProblemResponses.fromMap(res.httpStatus(), res.body());
        }
        var builder = ResponseEntity.status(res.httpStatus());
        if (res.replayed()) {
            builder.header("Idempotent-Replayed", "true");
        }
        return builder.body(res.body());
    }

    @GetMapping("/payments")
    public ResponseEntity<?> list(
        @RequestHeader(value = "X-API-Key", required = false) String apiKey,
        @RequestParam(required = false) String status,
        @RequestParam(required = false) String search
    ) {
        var merchantOpt = console.resolveMerchantIdByApiKey(apiKey);
        if (merchantOpt.isEmpty()) {
            return ProblemResponses.problem(401, "unauthorized", "Invalid or revoked API key",
                "Provide an active sk_test_... key in the X-API-Key header.");
        }
        var rows = payments.listForMerchant(merchantOpt.get(), status, search).stream()
            .map(payments::toPaymentMap)
            .toList();
        return ResponseEntity.ok(Map.of("payments", rows));
    }

    @GetMapping("/payments/{id}")
    public ResponseEntity<?> detail(
        @RequestHeader(value = "X-API-Key", required = false) String apiKey,
        @PathVariable String id
    ) {
        var merchantOpt = console.resolveMerchantIdByApiKey(apiKey);
        if (merchantOpt.isEmpty()) {
            return ProblemResponses.problem(401, "unauthorized", "Invalid or revoked API key",
                "Provide an active sk_test_... key in the X-API-Key header.");
        }
        var paymentOpt = payments.findForMerchant(merchantOpt.get(), id);
        if (paymentOpt.isEmpty()) {
            return ProblemResponses.problem(404, "not-found", "Payment not found",
                "No payment exists with this ID for the authenticated merchant.");
        }
        return ResponseEntity.ok(Map.of(
            "payment", payments.toPaymentMap(paymentOpt.get()),
            "history", payments.listHistory(id)
        ));
    }

    private boolean allowRequest(String keyHash) {
        long nowNanos = System.nanoTime();
        boolean[] allowed = {false};
        buckets.compute(keyHash, (_k, state) -> {
            if (state == null) {
                allowed[0] = true;
                return new double[]{RATE_LIMIT_BURST - 1.0, nowNanos};
            }
            double elapsedSec = Math.max(0.0, (nowNanos - state[1]) / 1_000_000_000.0);
            double tokens = Math.min(RATE_LIMIT_BURST, state[0] + elapsedSec * REFILL_PER_SEC);
            if (tokens < 1.0) {
                allowed[0] = false;
                return new double[]{tokens, nowNanos};
            }
            allowed[0] = true;
            return new double[]{tokens - 1.0, nowNanos};
        });
        return allowed[0];
    }
}
