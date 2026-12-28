package in.paylite.api.web;

import in.paylite.api.service.ConsoleService;
import in.paylite.api.service.PaymentService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.Clock;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.NoSuchElementException;

@RestController
@RequestMapping("/checkout")
public class CheckoutController {

    private final ConsoleService console;
    private final PaymentService payments;
    private final Clock clock;

    public CheckoutController(ConsoleService console, PaymentService payments, Clock clock) {
        this.console = console;
        this.payments = payments;
        this.clock = clock;
    }

    @GetMapping("/{token}")
    public ResponseEntity<?> view(@PathVariable String token) {
        return console.findLink(token)
            .<ResponseEntity<?>>map(link -> ResponseEntity.ok(toCheckoutView(link)))
            .orElseGet(() -> ResponseEntity.status(404).body(Map.of("error", "Payment link not found.")));
    }

    @PostMapping("/{token}/pay")
    public ResponseEntity<?> pay(@PathVariable String token, @RequestBody Map<String, String> body) {
        try {
            var res = console.payLink(token, body.getOrDefault("payerVpa", ""));
            if (res.httpStatus() >= 400) {
                return res.body().containsKey("type")
                    ? ProblemResponses.fromMap(res.httpStatus(), res.body())
                    : ResponseEntity.status(res.httpStatus()).body(res.body());
            }
            var link = console.findLink(token).orElseThrow();
            var builder = ResponseEntity.ok();
            if (res.replayed()) builder.header("Idempotent-Replayed", "true");
            return builder.body(Map.of("view", toCheckoutView(link), "replayed", res.replayed()));
        } catch (NoSuchElementException ex) {
            return ResponseEntity.status(404).body(Map.of("error", ex.getMessage()));
        }
    }

    @PostMapping("/{token}/retry")
    public ResponseEntity<?> retry(@PathVariable String token) {
        if (console.findLink(token).isEmpty()) {
            return ResponseEntity.status(404).body(Map.of("error", "Payment link not found."));
        }
        console.retryDeclinedLink(token);
        var refreshed = console.findLink(token).orElseThrow();
        return ResponseEntity.ok(Map.of("view", toCheckoutView(refreshed)));
    }

    private Map<String, Object> toCheckoutView(ConsoleService.LinkRecord link) {
        var merchant = console.findMerchantById(link.merchantId()).orElse(null);
        boolean expired = !link.expiresAt().isAfter(clock.instant());
        var payment = link.latestPaymentId() == null
            ? null
            : payments.findForMerchant(link.merchantId(), link.latestPaymentId()).orElse(null);
        String state = payment != null
            ? switch (payment.status()) {
                case SUCCEEDED -> "SUCCEEDED";
                case FAILED -> "FAILED";
                case CREATED, PENDING -> "PENDING";
            }
            : (expired ? "EXPIRED" : "READY");
        var map = new LinkedHashMap<String, Object>();
        map.put("token", link.token());
        map.put("merchantName", merchant != null ? merchant.name() : "PayLite Merchant");
        map.put("accentColor", merchant != null ? merchant.accentColor() : "#3D52A0");
        map.put("orderId", link.orderId());
        map.put("amountPaise", link.amountPaise());
        map.put("note", link.note());
        map.put("expiresAt", link.expiresAt().toString());
        map.put("expired", expired);
        map.put("attemptNumber", link.attemptNumber());
        map.put("state", state);
        map.put("payment", payment == null ? null : payments.toPaymentMap(payment));
        return map;
    }
}
