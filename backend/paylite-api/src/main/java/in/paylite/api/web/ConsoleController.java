package in.paylite.api.web;

import in.paylite.api.security.SecurityUtils;
import in.paylite.api.service.ConsoleService;
import in.paylite.api.service.PaymentService;
import in.paylite.api.service.RetryWorker;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.env.Environment;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.*;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.*;

@RestController
@RequestMapping("/console")
public class ConsoleController {

    public record CreateLinkPayload(String orderId, Long amountPaise, Integer expiresHours, String note) {}

    private static final String SESSION_COOKIE = "paylite_session";
    private final ConsoleService console;
    private final PaymentService payments;
    private final RetryWorker worker;
    private final JdbcClient jdbc;
    private final Clock clock;
    private final Environment env;
    private final String sessionSecret;

    public ConsoleController(
        ConsoleService console,
        PaymentService payments,
        RetryWorker worker,
        JdbcClient jdbc,
        Clock clock,
        Environment env,
        @Value("${paylite.session-secret}") String sessionSecret
    ) {
        this.console = console;
        this.payments = payments;
        this.worker = worker;
        this.jdbc = jdbc;
        this.clock = clock;
        this.env = env;
        this.sessionSecret = sessionSecret;
    }

    @GetMapping("/session")
    public Map<String, Object> session(HttpServletRequest req) {
        String merchantId = resolveMerchant(req);
        if (merchantId == null) {
            return unauthenticatedSession();
        }
        var m = console.findMerchantById(merchantId).orElse(null);
        if (m == null) {
            return unauthenticatedSession();
        }
        return authenticatedSession(m);
    }

    @PostMapping("/login")
    public ResponseEntity<?> login(@RequestBody Map<String, String> body, HttpServletRequest req, HttpServletResponse resp) {
        var mOpt = console.authenticate(body.get("email"), body.get("password"));
        if (mOpt.isEmpty()) {
            return ResponseEntity.status(401).body(Map.of("error", "Invalid email or password."));
        }
        var m = mOpt.get();
        attachCookie(req, resp, m.id());
        return ResponseEntity.ok(authenticatedSession(m));
    }

    @PostMapping("/signup")
    public ResponseEntity<?> signup(@RequestBody Map<String, String> body, HttpServletRequest req, HttpServletResponse resp) {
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
            attachCookie(req, resp, mid);
            var out = new LinkedHashMap<>(created);
            out.put("authenticated", true);
            out.put("needsReviewCount", 0);
            out.put("isDemo", isDemo());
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
        ResponseCookie clear = ResponseCookie.from(SESSION_COOKIE, "")
            .path("/")
            .httpOnly(true)
            .secure(isSecureRequest(req))
            .sameSite("Lax")
            .maxAge(0)
            .build();
        resp.addHeader("Set-Cookie", clear.toString());
        return ResponseEntity.ok(Map.of("ok", true));
    }

    @GetMapping("/payments")
    public ResponseEntity<?> listPayments(
        HttpServletRequest req,
        @RequestParam(required = false) String status,
        @RequestParam(required = false) String search,
        @RequestParam(required = false) String range
    ) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        return ResponseEntity.ok(Map.of(
            "payments", payments.listForMerchant(mid, status, search, range).stream().map(payments::toPaymentMap).toList()
        ));
    }

    @GetMapping("/payments/export.csv")
    public ResponseEntity<?> exportCsv(
        HttpServletRequest req,
        @RequestParam(required = false) String status,
        @RequestParam(required = false) String search,
        @RequestParam(required = false) String range
    ) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        String csv = console.buildReconciliationCsv(mid, status, search, range);
        String filename = "paylite-reconciliation-" + LocalDate.now(clock.withZone(ZoneOffset.UTC)) + ".csv";
        return ResponseEntity.ok()
            .contentType(new MediaType("text", "csv", StandardCharsets.UTF_8))
            .header("Content-Disposition", "attachment; filename=\"" + filename + "\"")
            .body(csv);
    }

    @GetMapping("/payments/{id}")
    public ResponseEntity<?> paymentDetail(HttpServletRequest req, @PathVariable String id) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        var pOpt = payments.findForMerchant(mid, id);
        if (pOpt.isEmpty()) return ResponseEntity.status(404).body(Map.of("error", "Payment not found."));
        var out = new LinkedHashMap<String, Object>();
        out.put("payment", payments.toPaymentMap(pOpt.get()));
        out.put("history", payments.listHistory(id));
        out.put("webhooks", console.listWebhooksForPayment(mid, id));
        out.put("bankCalls", console.listBankCallsForPayment(mid, id));
        return ResponseEntity.ok(out);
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
        return ResponseEntity.ok(Map.of("links", console.listLinks(mid)));
    }

    @PostMapping("/links")
    public ResponseEntity<?> createLink(
        HttpServletRequest req,
        @RequestHeader(value = "X-CSRF-Token", required = false) String csrf,
        @RequestBody CreateLinkPayload body
    ) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        if (!SecurityUtils.verifyCsrf(mid, csrf, sessionSecret)) return ProblemResponses.problem(403, "csrf-invalid", "Invalid CSRF token", "Missing or invalid X-CSRF-Token header.");
        if (body.amountPaise() == null) {
            return ProblemResponses.problem(400, "invalid-amount", "Invalid payment amount",
                "amountPaise is required and must be a whole integer.");
        }
        try {
            int hours = body.expiresHours() != null ? body.expiresHours() : 24;
            var link = console.createLink(mid, body.orderId(), body.amountPaise(), hours, body.note());
            return ResponseEntity.status(201).body(Map.of("link", console.toLinkMap(link)));
        } catch (DuplicateKeyException ex) {
            return ResponseEntity.status(409).body(Map.of("error", "This order already has a link"));
        } catch (IllegalArgumentException ex) {
            return ProblemResponses.problem(400, "invalid-link", "Invalid payment link request", ex.getMessage());
        }
    }

    @GetMapping("/review-queue")
    public ResponseEntity<?> reviewQueue(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        return ResponseEntity.ok(console.buildReviewQueue(mid));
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
        var updated = payments.findForMerchant(mid, paymentId).orElseThrow();
        var out = new LinkedHashMap<>(console.buildReviewQueue(mid));
        out.put("payment", payments.toPaymentMap(updated));
        return ResponseEntity.ok(out);
    }

    @GetMapping("/api-keys")
    public ResponseEntity<?> listKeys(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        return ResponseEntity.ok(Map.of("keys", console.listApiKeys(mid)));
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
            .<ResponseEntity<?>>map(key -> ResponseEntity.ok(Map.of("key", key)))
            .orElseGet(() -> ResponseEntity.status(404).body(Map.of("error", "API key not found.")));
    }

    @GetMapping("/webhooks")
    public ResponseEntity<?> listWebhooks(HttpServletRequest req) {
        String mid = resolveMerchant(req);
        if (mid == null) return ResponseEntity.status(401).body(Map.of("error", "Please sign in to continue."));
        return ResponseEntity.ok(Map.of("webhooks", console.listWebhooksForMerchant(mid)));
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
        return ResponseEntity.ok(console.buildOverview(mid));
    }

    boolean isDemo() {
        return Arrays.asList(env.getActiveProfiles()).contains("demo");
    }

    Map<String, Object> authenticatedSession(ConsoleService.MerchantRecord m) {
        var out = new LinkedHashMap<String, Object>();
        out.put("authenticated", true);
        out.put("merchant", Map.of("id", m.id(), "name", m.name(), "email", m.email(), "createdAt", m.createdAt().toString()));
        out.put("userName", m.userName());
        out.put("needsReviewCount", console.countNeedsReview(m.id()));
        out.put("isDemo", isDemo());
        out.put("csrfToken", SecurityUtils.csrfToken(m.id(), sessionSecret));
        return out;
    }

    private Map<String, Object> unauthenticatedSession() {
        var out = new LinkedHashMap<String, Object>();
        out.put("authenticated", false);
        out.put("merchant", null);
        out.put("userName", null);
        out.put("needsReviewCount", 0);
        out.put("isDemo", isDemo());
        out.put("csrfToken", "");
        return out;
    }

    void attachCookie(HttpServletRequest req, HttpServletResponse resp, String merchantId) {
        String signed = SecurityUtils.signSessionToken(merchantId, sessionSecret, clock.instant());
        ResponseCookie cookie = ResponseCookie.from(SESSION_COOKIE, signed)
            .path("/")
            .httpOnly(true)
            .secure(isSecureRequest(req))
            .sameSite("Lax")
            .maxAge(Duration.ofDays(7))
            .build();
        resp.addHeader("Set-Cookie", cookie.toString());
    }

    String resolveMerchant(HttpServletRequest req) {
        Cookie[] cookies = req.getCookies();
        if (cookies == null) return null;
        for (Cookie c : cookies) {
            if (SESSION_COOKIE.equals(c.getName())) {
                return SecurityUtils.verifySessionToken(c.getValue(), sessionSecret, clock.instant());
            }
        }
        return null;
    }

    private static boolean isSecureRequest(HttpServletRequest req) {
        return req.isSecure() || "https".equalsIgnoreCase(req.getHeader("X-Forwarded-Proto"));
    }
}
