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
}
