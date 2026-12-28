package in.paylite.api.web;

import in.paylite.api.domain.Status;
import in.paylite.api.security.SecurityUtils;
import in.paylite.api.service.ConsoleService;
import in.paylite.api.service.PaymentService;
import in.paylite.api.service.RetryWorker;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.*;

@RestController
@RequestMapping("/console")
public class ConsoleController {

    private static final String SESSION_COOKIE = "paylite_session";
    private final ConsoleService console;
    private final PaymentService payments;
    private final RetryWorker worker;
    private final JdbcClient jdbc;
    private final Clock clock;
    private final String sessionSecret;

    public ConsoleController(
        ConsoleService console,
        PaymentService payments,
        RetryWorker worker,
        JdbcClient jdbc,
        Clock clock,
        @Value("${paylite.session-secret}") String sessionSecret
    ) {
        this.console = console;
        this.payments = payments;
        this.worker = worker;
        this.jdbc = jdbc;
        this.clock = clock;
        this.sessionSecret = sessionSecret;
    }

    @GetMapping("/session")
    public Map<String, Object> session(HttpServletRequest req) {
        String merchantId = resolveMerchant(req);
        if (merchantId == null) {
            return Map.of("authenticated", false, "csrfToken", "", "isDemo", true, "needsReviewCount", 0);
        }
        var m = console.findMerchantById(merchantId).orElse(null);
        if (m == null) {
            return Map.of("authenticated", false, "csrfToken", "", "isDemo", true, "needsReviewCount", 0);
        }
        long reviewCount = jdbc.sql("SELECT COUNT(*) FROM payments WHERE merchant_id = :mid AND needs_review = TRUE")
            .param("mid", merchantId).query(Long.class).single();
        return Map.of(
            "authenticated", true,
            "merchant", Map.of("id", m.id(), "name", m.name(), "email", m.email(), "createdAt", m.createdAt().toString()),
            "userName", m.userName(),
            "needsReviewCount", reviewCount,
            "isDemo", true,
            "csrfToken", SecurityUtils.csrfToken(merchantId, sessionSecret)
        );
    }

    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody Map<String, String> body, HttpServletResponse resp) {
        var mOpt = console.authenticate(body.get("email"), body.get("password"));
        if (mOpt.isEmpty()) {
            return ResponseEntity.status(401).body(Map.of("error", "Invalid email or password."));
        }
        var m = mOpt.get();
        attachCookie(resp, m.id());
        return ResponseEntity.ok(Map.of(
            "authenticated", true,
            "merchant", Map.of("id", m.id(), "name", m.name(), "email", m.email(), "createdAt", m.createdAt().toString()),
            "userName", m.userName(),
            "needsReviewCount", 0,
            "isDemo", true,
            "csrfToken", SecurityUtils.csrfToken(m.id(), sessionSecret)
        ));
    }

    @PostMapping("/signup")
    public ResponseEntity<?> signup(@RequestBody Map<String, String> body, HttpServletResponse resp) {
        String name = body.getOrDefault("businessName", "").trim();
        String email = body.getOrDefault("email", "").trim();
        String password = body.getOrDefault("password", "");
        if (name.length() < 2 || !email.contains("@") || password.length() < 8) {
            return ResponseEntity.badRequest().body(Map.of("error", "Provide a business name, valid email, and password (8+ chars)."));
        }
        try {
            var created = console.createMerchant(name, email, password);
            @SuppressWarnings("unchecked")
            Map<String, Object> merchant = (Map<String, Object>) created.get("merchant");
            String mid = String.valueOf(merchant.get("id"));
            attachCookie(resp, mid);
            var out = new LinkedHashMap<>(created);
            out.put("csrfToken", SecurityUtils.csrfToken(mid, sessionSecret));
            return ResponseEntity.status(201).body(out);
        } catch (DuplicateKeyException ex) {
            return ResponseEntity.status(409).body(Map.of("error", "An account with this email already exists."));
        }
    }

    @PostMapping("/logout")
    public ResponseEntity<?> logout(HttpServletRequest req, HttpServletResponse resp, @RequestHeader(value = "X-CSRF-Token", required = false) String csrf) {
        String mid = resolveMerchant(req);
        if (mid != null && !SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) {
            return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        }
        ResponseCookie clear = ResponseCookie.from(SESSION_COOKIE, "").path("/").httpOnly(true).sameSite("Lax").maxAge(0).build();
        resp.addHeader("Set-Cookie", clear.toString());
        return ResponseEntity.ok(Map.of("ok", true));
    }

    @GetMapping("/payments")
    public ResponseEntity<?> listPayments(HttpServletRequest req, @RequestParam(required = false) String status, @RequestParam(required = false) String search) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        return ResponseEntity.ok(Map.of("payments", payments.listForMerchant(mid, status, search).stream().map(payments::toPaymentMap).toList()));
    }

    @GetMapping("/payments/{id}")
    public ResponseEntity<?> paymentDetail(HttpServletRequest req, @PathVariable String id) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var pOpt = payments.findForMerchant(mid, id);
        if (pOpt.isEmpty()) return ResponseEntity.status(404).body(Map.of("error", "Payment not found."));
        var webhooks = jdbc.sql("SELECT event_id, merchant_id, payment_id, outcome, amount_paise, signature_status, disposition, timestamp_header, raw_payload, received_at FROM webhook_events WHERE payment_id = :pid AND merchant_id = :mid ORDER BY received_at DESC")
            .param("pid", id).param("mid", mid).query().listOfRows();
        return ResponseEntity.ok(Map.of("payment", payments.toPaymentMap(pOpt.get()), "history", payments.listHistory(id), "webhooks", webhooks));
    }

    @PostMapping("/payments/{id}/check-status")
    public ResponseEntity<?> checkStatus(HttpServletRequest req, @RequestHeader(value = "X-CSRF-Token", required = false) String csrf, @PathVariable String id) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        if (!SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        var pOpt = payments.findForMerchant(mid, id);
        if (pOpt.isEmpty()) return ResponseEntity.status(404).body(Map.of("error", "Payment not found."));
        worker.checkSingle(pOpt.get());
        return paymentDetail(req, id);
    }

    @GetMapping("/links")
    public ResponseEntity<?> listLinks(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var rows = jdbc.sql("SELECT token, merchant_id, order_id, amount_paise, note, expires_at, attempt_number, latest_payment_id, created_at FROM payment_links WHERE merchant_id = :mid ORDER BY created_at DESC")
            .param("mid", mid).query().listOfRows();
        return ResponseEntity.ok(Map.of("links", rows));
    }

    @PostMapping("/links")
    public ResponseEntity<?> createLink(HttpServletRequest req, @RequestHeader(value = "X-CSRF-Token", required = false) String csrf, @RequestBody Map<String, Object> body) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        if (!SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        try {
            long amountPaise = ((Number) body.get("amountPaise")).longValue();
            int hours = body.get("expiresHours") instanceof Number n ? n.intValue() : 24;
            var link = console.createLink(mid, String.valueOf(body.getOrDefault("orderId", "")), amountPaise, hours,
                body.get("note") == null ? null : String.valueOf(body.get("note")));
            return ResponseEntity.status(201).body(Map.of("link", link));
        } catch (DuplicateKeyException ex) {
            return ResponseEntity.status(409).body(Map.of("error", "This order already has a link"));
        } catch (Exception ex) {
            return ResponseEntity.badRequest().body(Map.of("error", ex.getMessage()));
        }
    }

    @GetMapping("/review-queue")
    public ResponseEntity<?> reviewQueue(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var open = payments.listForMerchant(mid, "NEEDS_REVIEW", "").stream().map(payments::toPaymentMap).toList();
        var actions = jdbc.sql("""
                SELECT r.id, r.payment_id, r.note, r.actor, r.at, p.order_id, p.status
                FROM review_actions r JOIN payments p ON p.id = r.payment_id
                WHERE p.merchant_id = :mid ORDER BY r.at DESC
                """).param("mid", mid).query().listOfRows();
        return ResponseEntity.ok(Map.of("openCases", open, "resolvedActions", actions));
    }

    @PostMapping("/review-queue/{paymentId}/close")
    public ResponseEntity<?> closeReview(HttpServletRequest req, @RequestHeader(value = "X-CSRF-Token", required = false) String csrf, @PathVariable String paymentId, @RequestBody Map<String, String> body) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        if (!SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        String note = body.getOrDefault("note", "").trim();
        if (note.isEmpty()) return ResponseEntity.badRequest().body(Map.of("error", "Enter a resolution note."));
        var m = console.findMerchantById(mid).orElseThrow();
        if (!console.closeReviewCase(mid, paymentId, note, m.userName())) {
            return ResponseEntity.status(404).body(Map.of("error", "Review case not found."));
        }
        return reviewQueue(req);
    }

    @GetMapping("/api-keys")
    public ResponseEntity<?> listKeys(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var rows = jdbc.sql("SELECT id, prefix, created_at, revoked_at FROM api_keys WHERE merchant_id = :mid ORDER BY created_at DESC")
            .param("mid", mid).query().listOfRows();
        return ResponseEntity.ok(Map.of("keys", rows));
    }

    @PostMapping("/api-keys")
    public ResponseEntity<?> createKey(HttpServletRequest req, @RequestHeader(value = "X-CSRF-Token", required = false) String csrf) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        if (!SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        return ResponseEntity.status(201).body(console.createApiKey(mid));
    }

    @DeleteMapping("/api-keys/{keyId}")
    public ResponseEntity<?> revokeKey(HttpServletRequest req, @RequestHeader(value = "X-CSRF-Token", required = false) String csrf, @PathVariable String keyId) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        if (!SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        return console.revokeApiKey(mid, keyId)
            ? ResponseEntity.ok(Map.of("ok", true))
            : ResponseEntity.status(404).body(Map.of("error", "API key not found."));
    }

    @GetMapping("/webhooks")
    public ResponseEntity<?> listWebhooks(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var rows = jdbc.sql("SELECT event_id, merchant_id, payment_id, outcome, amount_paise, signature_status, disposition, timestamp_header, raw_payload, received_at FROM webhook_events WHERE merchant_id = :mid ORDER BY received_at DESC LIMIT 200")
            .param("mid", mid).query().listOfRows();
        return ResponseEntity.ok(Map.of("webhooks", rows));
    }

    @GetMapping("/settings")
    public ResponseEntity<?> getSettings(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var m = console.findMerchantById(mid).orElseThrow();
        return ResponseEntity.ok(Map.of(
            "merchant", Map.of("id", m.id(), "name", m.name(), "email", m.email(), "createdAt", m.createdAt().toString()),
            "theme", Map.of("accentColor", m.accentColor())
        ));
    }

    @PutMapping("/settings/theme")
    public ResponseEntity<?> updateTheme(HttpServletRequest req, @RequestHeader(value = "X-CSRF-Token", required = false) String csrf, @RequestBody Map<String, String> body) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        if (!SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        String raw = body.getOrDefault("accentColor", "").trim();
        if (!raw.matches("^#[0-9a-fA-F]{6}$")) {
            return ResponseEntity.badRequest().body(Map.of("error", "Enter a valid 6-digit hex color (for example #3D52A0)."));
        }
        jdbc.sql("UPDATE merchants SET checkout_accent_color = :color WHERE id = :mid")
            .param("color", raw.toUpperCase()).param("mid", mid).update();
        return ResponseEntity.ok(Map.of("theme", Map.of("accentColor", raw.toUpperCase())));
    }

    @GetMapping("/overview")
    public ResponseEntity<?> overview(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var all = payments.listForMerchant(mid, "ALL", "");
        Instant dayAgo = clock.instant().minus(Duration.ofHours(24));
        long collectedToday = all.stream().filter(p -> p.status() == Status.SUCCEEDED && p.createdAt().isAfter(dayAgo)).mapToLong(PaymentService.PaymentRow::amountPaise).sum();
        long pending = all.stream().filter(p -> p.status() == Status.PENDING).count();
        long needsReview = all.stream().filter(PaymentService.PaymentRow::needsReview).count();
        long finalized = all.stream().filter(p -> p.status() == Status.SUCCEEDED || p.status() == Status.FAILED).count();
        long succeeded = all.stream().filter(p -> p.status() == Status.SUCCEEDED).count();
        double rate = finalized == 0 ? 100.0 : Math.round((succeeded * 1000.0) / finalized) / 10.0;
        return ResponseEntity.ok(Map.of(
            "collectedTodayPaise", collectedToday,
            "successRatePct", rate,
            "pendingCount", pending,
            "needsReviewCount", needsReview,
            "totalPayments", all.size(),
            "recentPayments", all.stream().limit(6).map(payments::toPaymentMap).toList()
        ));
    }

    private void attachCookie(HttpServletResponse resp, String merchantId) {
        String signed = SecurityUtils.signSessionToken(merchantId, sessionSecret, clock.instant());
        ResponseCookie cookie = ResponseCookie.from(SESSION_COOKIE, signed)
            .path("/").httpOnly(true).sameSite("Lax").maxAge(Duration.ofDays(7)).build();
        resp.addHeader("Set-Cookie", cookie.toString());
    }

    private String resolveMerchant(HttpServletRequest req) {
        Cookie[] cookies = req.getCookies();
        if (cookies == null) return null;
        for (Cookie c : cookies) {
            if (SESSION_COOKIE.equals(c.getName())) {
                return SecurityUtils.verifySessionToken(c.getValue(), sessionSecret, clock.instant());
            }
        }
        return null;
    }
}
