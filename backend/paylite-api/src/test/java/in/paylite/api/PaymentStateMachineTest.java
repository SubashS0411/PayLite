package in.paylite.api;

import in.paylite.api.domain.BankOutcome;
import in.paylite.api.domain.Decision;
import in.paylite.api.domain.Event;
import in.paylite.api.domain.MoneyValidator;
import in.paylite.api.domain.PaymentStateMachine;
import in.paylite.api.domain.Status;
import org.junit.jupiter.api.Test;

import java.util.Map;
import java.util.Random;

import static org.junit.jupiter.api.Assertions.*;

class PaymentStateMachineTest {

    @Test
    void t14All16StatusEventPairsHaveExactly4ValidAnd12Rejected() {
        Map<String, Status> expected = Map.of(
            "CREATED:SENT_TO_BANK", Status.PENDING,
            "PENDING:BANK_APPROVED", Status.SUCCEEDED,
            "PENDING:BANK_DECLINED", Status.FAILED,
            "PENDING:BANK_TIMED_OUT", Status.PENDING
        );

        int valid = 0;
        int rejected = 0;
        for (Status s : Status.values()) {
            for (Event e : Event.values()) {
                var next = PaymentStateMachine.transition(s, e);
                String key = s.name() + ":" + e.name();
                if (expected.containsKey(key)) {
                    assertTrue(next.isPresent(), "Expected valid transition for " + key);
                    assertEquals(expected.get(key), next.get());
                    valid++;
                } else {
                    assertTrue(next.isEmpty(), "Expected rejected transition for " + key);
                    rejected++;
                }
            }
        }
        assertEquals(4, valid);
        assertEquals(12, rejected);
    }

    @Test
    void decideMatchesEveryRowOfPrdBankResultTable() {
        for (BankOutcome outcome : BankOutcome.values()) {
            assertEquals(Decision.APPLY, PaymentStateMachine.decide(Status.PENDING, outcome));
            assertEquals(Decision.FLAG_FOR_REVIEW, PaymentStateMachine.decide(Status.CREATED, outcome));
        }
        assertEquals(Decision.IGNORE, PaymentStateMachine.decide(Status.SUCCEEDED, BankOutcome.APPROVED));
        assertEquals(Decision.FLAG_FOR_REVIEW, PaymentStateMachine.decide(Status.SUCCEEDED, BankOutcome.DECLINED));
        assertEquals(Decision.IGNORE, PaymentStateMachine.decide(Status.FAILED, BankOutcome.DECLINED));
        assertEquals(Decision.FLAG_FOR_REVIEW, PaymentStateMachine.decide(Status.FAILED, BankOutcome.APPROVED));
    }

    @Test
    void tenThousandRandomSequencesProveTerminalStatesNeverChange() {
        Random rng = new Random(42L);
        Status[] statuses = Status.values();
        Event[] events = Event.values();
        for (int i = 0; i < 10_000; i++) {
            Status current = statuses[rng.nextInt(statuses.length)];
            for (int step = 0; step < 5; step++) {
                Event ev = events[rng.nextInt(events.length)];
                var next = PaymentStateMachine.transition(current, ev);
                if (current == Status.SUCCEEDED || current == Status.FAILED) {
                    assertTrue(next.isEmpty(), "Terminal state " + current + " changed on " + ev);
                }
                if (next.isPresent()) current = next.get();
            }
        }
    }

    @Test
    void t11WholePaiseValidation() {
        assertTrue(MoneyValidator.validateAmountPaise(100L).isEmpty());
        assertTrue(MoneyValidator.validateAmountPaise(10_000_000L).isEmpty());
        assertTrue(MoneyValidator.validateAmountPaise(99L).isPresent());
        assertTrue(MoneyValidator.validateAmountPaise(10_000_001L).isPresent());
    }

    @Test
    void demoAndUpiRetrySchedulesMatchPrdWithJitterAndReviewFlag() {
        long[] expectedDemoMs = {5_000L, 10_000L, 20_000L, 40_000L, 80_000L, 300_000L, 300_000L};
        for (int checks = 0; checks < expectedDemoMs.length; checks++) {
            var base = PaymentStateMachine.computeRetrySchedule("demo", checks, 0.0);
            var min = PaymentStateMachine.computeRetrySchedule("demo", checks, -0.5); // clamped to -0.2
            var max = PaymentStateMachine.computeRetrySchedule("demo", checks, 0.5);  // clamped to +0.2
            assertEquals(expectedDemoMs[checks], base.delay().toMillis());
            assertEquals(Math.round(expectedDemoMs[checks] * 0.8), min.delay().toMillis());
            assertEquals(Math.round(expectedDemoMs[checks] * 1.2), max.delay().toMillis());
            assertFalse(base.shouldFlagForReview());
        }
        assertFalse(PaymentStateMachine.computeRetrySchedule("demo", 9, 0.0).shouldFlagForReview());
        assertTrue(PaymentStateMachine.computeRetrySchedule("demo", 10, 0.0).shouldFlagForReview());
        assertEquals(300_000L, PaymentStateMachine.computeRetrySchedule("demo", 10, 0.0).delay().toMillis());

        long[] expectedUpiMs = {90_000L, 600_000L, 3_600_000L};
        for (int checks = 0; checks < expectedUpiMs.length; checks++) {
            var base = PaymentStateMachine.computeRetrySchedule("upi", checks, 0.0);
            var min = PaymentStateMachine.computeRetrySchedule("upi", checks, -0.2);
            var max = PaymentStateMachine.computeRetrySchedule("upi", checks, 0.2);
            assertEquals(expectedUpiMs[checks], base.delay().toMillis());
            assertEquals(Math.round(expectedUpiMs[checks] * 0.8), min.delay().toMillis());
            assertEquals(Math.round(expectedUpiMs[checks] * 1.2), max.delay().toMillis());
            assertFalse(base.shouldFlagForReview());
        }
        assertTrue(PaymentStateMachine.computeRetrySchedule("upi", 3, 0.0).shouldFlagForReview());
    }
}
