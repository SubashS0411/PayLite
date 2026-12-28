package in.paylite.bank;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;

@Service
public class BankService {

    public record DebitRequest(String reference, long amountPaise, String payerVpa, String merchantId, boolean suppressAutoWebhook) {}
    public record DebitResponse(String status, String debitRef, boolean duplicate, String reason) {}
    public record StatusResponse(String outcome, String debitRef, Long amountPaise) {}
    public record BankMetrics(String reference, long debitRequests, long debitsTaken) {}

    private final JdbcClient jdbc;
    private final WebhookDispatcher webhooks;
    private final long slowDelayMs;
    private final AtomicReference<BankConfig> config = new AtomicReference<>(BankConfig.defaults());
    private final Set<String> lostOnce = ConcurrentHashMap.newKeySet();
    private final SecureRandom random = new SecureRandom();

    public BankService(
        JdbcClient jdbc,
        WebhookDispatcher webhooks,
        @Value("${paylite.bank.slow-delay-ms:6000}") long slowDelayMs
    ) {
        this.jdbc = jdbc;
        this.webhooks = webhooks;
        this.slowDelayMs = slowDelayMs;
    }

    public BankConfig getConfig() {
        return config.get();
    }

    public BankConfig updateConfig(BankConfig next) {
        BankConfig validated = next.validated();
        config.set(validated);
        return validated;
    }

    public BankConfig resetConfig() {
        BankConfig defaults = BankConfig.defaults();
        config.set(defaults);
        return defaults;
    }

    public DebitResponse debit(DebitRequest req) {
        String vpa = req.payerVpa().trim().toLowerCase();

        // Deterministic lost@paylite: first request never reaches the bank!
        if ("lost@paylite".equals(vpa) && lostOnce.add(req.reference())) {
            sleepQuietly(100);
            return new DebitResponse("LOST", null, false, "Network dropped before reaching bank.");
        }

        // Count every request reaching the bank (duplicates included)
        jdbc.sql("INSERT INTO bank_request_log (reference, kind, payer_vpa) VALUES (:ref, 'DEBIT', :vpa)")
            .param("ref", req.reference())
            .param("vpa", vpa)
            .update();

        // Rule 6: DB primary key on bank_debits.reference ensures at most 1 debit per reference
        var existing = jdbc.sql("SELECT outcome, debit_ref FROM bank_debits WHERE reference = :ref")
            .param("ref", req.reference())
            .query((rs, _row) -> new DebitResponse(rs.getString("outcome"), rs.getString("debit_ref"), true, null))
            .optional();
        if (existing.isPresent()) {
            return existing.get();
        }

        BankConfig cfg = config.get();
        String debitRef = "bnk_" + randomHex(4);
        String outcome = switch (vpa) {
            case "decline@paylite" -> "DECLINED";
            case "success@paylite", "slow@paylite", "silent@paylite", "lost@paylite", "repeat@paylite", "flip@paylite" -> "APPROVED";
            default -> {
                int roll = random.nextInt(100);
                if (roll < cfg.approvePct()) yield "APPROVED";
                if (roll < cfg.approvePct() + cfg.declinePct()) yield "DECLINED";
                yield "TIMED_OUT";
            }
        };
        boolean randomTimeout = "TIMED_OUT".equals(outcome);
        String storedOutcome = randomTimeout ? "APPROVED" : outcome;

        int inserted = jdbc.sql("""
                INSERT INTO bank_debits (reference, amount_paise, payer_vpa, outcome, debit_ref, merchant_id)
                VALUES (:ref, :amt, :vpa, :outcome, :debitRef, :merchantId)
                ON CONFLICT (reference) DO NOTHING
                """)
            .param("ref", req.reference())
            .param("amt", req.amountPaise())
            .param("vpa", vpa)
            .param("outcome", storedOutcome)
            .param("debitRef", debitRef)
            .param("merchantId", req.merchantId())
            .update();

        if (inserted == 0) {
            return jdbc.sql("SELECT outcome, debit_ref FROM bank_debits WHERE reference = :ref")
                .param("ref", req.reference())
                .query((rs, _row) -> new DebitResponse(rs.getString("outcome"), rs.getString("debit_ref"), true, null))
                .single();
        }

        if ("slow@paylite".equals(vpa)) {
            if (!req.suppressAutoWebhook() && !cfg.neverSendWebhook()) {
                webhooks.schedule("evt_" + randomHex(4), req.reference(), "APPROVED", req.amountPaise(), debitRef, req.merchantId(), cfg.webhookDelayMs(), cfg.webhookRepeatCount());
            }
            sleepQuietly(slowDelayMs);
            return new DebitResponse("TIMED_OUT", debitRef, false, "Bank read timed out after debiting");
        }

        if ("silent@paylite".equals(vpa)) {
            return new DebitResponse("TIMED_OUT", debitRef, false, "Bank silent after debiting");
        }

        if ("repeat@paylite".equals(vpa)) {
            if (!req.suppressAutoWebhook() && !cfg.neverSendWebhook()) {
                webhooks.schedule("evt_" + randomHex(4), req.reference(), "APPROVED", req.amountPaise(), debitRef, req.merchantId(), Math.min(cfg.webhookDelayMs(), 500), 5);
            }
            return new DebitResponse("TIMED_OUT", debitRef, false, "Awaiting repeated webhook callback");
        }

        if ("flip@paylite".equals(vpa)) {
            if (!req.suppressAutoWebhook() && !cfg.neverSendWebhook()) {
                webhooks.schedule("evt_" + randomHex(4), req.reference(), "DECLINED", req.amountPaise(), debitRef, req.merchantId(), Math.min(cfg.webhookDelayMs(), 800), 1);
            }
            sleepQuietly(Math.min(cfg.responseDelayMs(), 400));
            return new DebitResponse("APPROVED", debitRef, false, null);
        }

        if (randomTimeout) {
            if (!req.suppressAutoWebhook() && !cfg.neverSendWebhook()) {
                webhooks.schedule("evt_" + randomHex(4), req.reference(), "APPROVED", req.amountPaise(), debitRef, req.merchantId(), cfg.webhookDelayMs(), cfg.webhookRepeatCount());
            }
            return new DebitResponse("TIMED_OUT", debitRef, false, "Bank response timed out");
        }

        sleepQuietly(Math.min(cfg.responseDelayMs(), 400));
        if ("APPROVED".equals(storedOutcome) && cfg.sendContradictoryResult() && !req.suppressAutoWebhook() && !cfg.neverSendWebhook()) {
            webhooks.schedule("evt_" + randomHex(4), req.reference(), "DECLINED", req.amountPaise(), debitRef, req.merchantId(), 600, 1);
        }
        return new DebitResponse(storedOutcome, debitRef, false, "DECLINED".equals(storedOutcome) ? "Bank declined transaction" : null);
    }

    public StatusResponse checkStatus(String reference) {
        jdbc.sql("INSERT INTO bank_request_log (reference, kind, payer_vpa) VALUES (:ref, 'STATUS_CHECK', '')")
            .param("ref", reference)
            .update();
        return jdbc.sql("SELECT outcome, debit_ref, amount_paise FROM bank_debits WHERE reference = :ref")
            .param("ref", reference)
            .query((rs, _row) -> new StatusResponse(rs.getString("outcome"), rs.getString("debit_ref"), rs.getLong("amount_paise")))
            .optional()
            .orElse(new StatusResponse("NOT_FOUND", null, null));
    }

    public BankMetrics metrics(String reference) {
        long debitRequests = jdbc.sql("SELECT COUNT(*) FROM bank_request_log WHERE reference = :ref AND kind = 'DEBIT'")
            .param("ref", reference)
            .query(Long.class)
            .single();
        long debitsTaken = jdbc.sql("SELECT COUNT(*) FROM bank_debits WHERE reference = :ref AND outcome = 'APPROVED'")
            .param("ref", reference)
            .query(Long.class)
            .single();
        return new BankMetrics(reference, debitRequests, debitsTaken);
    }

    private String randomHex(int bytes) {
        byte[] buf = new byte[bytes];
        random.nextBytes(buf);
        return HexFormat.of().formatHex(buf);
    }

    private static void sleepQuietly(long ms) {
        if (ms <= 0) return;
        try {
            Thread.sleep(ms);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }
}
