package in.paylite.api.service;

import in.paylite.api.domain.BankOutcome;
import in.paylite.api.domain.Event;
import in.paylite.api.domain.Status;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;

@Component
public class RetryWorker {

    private static final Logger log = LoggerFactory.getLogger(RetryWorker.class);
    private final JdbcClient jdbc;
    private final TransactionTemplate tx;
    private final PaymentService payments;
    private final Clock clock;

    public RetryWorker(JdbcClient jdbc, TransactionTemplate tx, PaymentService payments, Clock clock) {
        this.jdbc = jdbc;
        this.tx = tx;
        this.payments = payments;
        this.clock = clock;
    }

    /**
     * Claims due payments using FOR UPDATE SKIP LOCKED, pushes next_check_at forward (and moves
     * stale CREATED rows to PENDING), commits, then calls the bank OUTSIDE any database transaction.
     */
    @Scheduled(fixedDelay = 1000)
    public int runOnce() {
        Instant now = clock.instant();
        Instant claimUntil = now.plus(Duration.ofSeconds(15));
        Instant createdCutoff = now.minus(Duration.ofSeconds(30));

        List<PaymentService.PaymentRow> claimed = tx.execute(_s -> {
            List<PaymentService.PaymentRow> due = jdbc.sql("""
                    SELECT * FROM payments
                    WHERE (status = 'PENDING' AND next_check_at <= :now)
                       OR (status = 'CREATED' AND created_at <= :createdCutoff)
                    ORDER BY created_at ASC
                    LIMIT 25
                    FOR UPDATE SKIP LOCKED
                    """)
                .param("now", Timestamp.from(now))
                .param("createdCutoff", Timestamp.from(createdCutoff))
                .query(PaymentService.PAYMENT_ROW_MAPPER)
                .list();

            var claimedToCheck = new java.util.ArrayList<PaymentService.PaymentRow>();
            for (PaymentService.PaymentRow p : due) {
                if (p.status() == Status.CREATED) {
                    boolean moved = payments.conditionalTransition(p.id(), Status.CREATED, Event.SENT_TO_BANK, "retry_worker",
                        "Worker claimed unsent payment",
                        "Recovered stale CREATED payment and moved to Pending before calling bank.",
                        null, null, claimUntil, false);
                    if (moved) {
                        claimedToCheck.add(p);
                    }
                } else {
                    int updated = jdbc.sql("""
                            UPDATE payments
                            SET next_check_at = :until, updated_at = :now
                            WHERE id = :id AND status = 'PENDING'
                            """)
                        .param("until", Timestamp.from(claimUntil))
                        .param("now", Timestamp.from(now))
                        .param("id", p.id())
                        .update();
                    if (updated == 1) {
                        claimedToCheck.add(p);
                    }
                }
            }
            return claimedToCheck;
        });

        if (claimed == null || claimed.isEmpty()) return 0;

        for (PaymentService.PaymentRow p : claimed) {
            try {
                checkSingle(p);
            } catch (Exception ex) {
                log.warn("paymentId={} worker_check_failed error={}", p.id(), ex.getClass().getSimpleName());
            }
        }
        return claimed.size();
    }

    public void checkSingle(PaymentService.PaymentRow p) {
        MDC.put("paymentId", p.id());
        try {
            PaymentService.BankStatusResponse statusResp = payments.callBankStatus(p.merchantId(), p.id());
            if (statusResp == null) {
                payments.applyBankResult(p.id(), BankOutcome.PROCESSING, "retry_worker", null, null);
                log.info("action=worker_check_timeout merchantId={}", p.merchantId());
                return;
            }
            if ("NOT_FOUND".equals(statusResp.outcome())) {
                // Safe resend with exact same reference (bank enforces unique debit per reference)
                PaymentService.BankDebitResponse resend = payments.callBankDebit(
                    new PaymentService.BankDebitRequest(p.id(), p.amountPaise(), p.payerVpa(), p.merchantId(), false)
                );
                if (resend != null && "APPROVED".equals(resend.status())) {
                    payments.applyBankResult(p.id(), BankOutcome.APPROVED, "retry_worker", resend.debitRef(), null);
                } else if (resend != null && "DECLINED".equals(resend.status())) {
                    payments.applyBankResult(p.id(), BankOutcome.DECLINED, "retry_worker", resend.debitRef(), null);
                } else {
                    payments.applyBankResult(p.id(), BankOutcome.NOT_FOUND, "retry_worker", null, null);
                }
                log.info("action=worker_resend_completed merchantId={} outcome={}",
                    p.merchantId(), resend != null ? resend.status() : "TIMEOUT");
                return;
            }
            BankOutcome outcome = "APPROVED".equals(statusResp.outcome()) ? BankOutcome.APPROVED
                : "DECLINED".equals(statusResp.outcome()) ? BankOutcome.DECLINED
                : BankOutcome.PROCESSING;
            payments.applyBankResult(p.id(), outcome, "retry_worker", statusResp.debitRef(), null);
            log.info("action=worker_check_completed merchantId={} outcome={}", p.merchantId(), outcome);
        } finally {
            MDC.remove("paymentId");
        }
    }
}
