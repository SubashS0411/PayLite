package in.paylite.api.domain;

import java.time.Duration;
import java.util.Optional;

/**
 * Pure Java payment state machine with zero Spring dependencies.
 * Exhaustive switch expressions with no default branch so the compiler rejects unhandled states/events.
 */
public final class PaymentStateMachine {

    private PaymentStateMachine() {}

    public record RetrySchedule(Duration delay, boolean shouldFlagForReview) {}

    public static Optional<Status> transition(Status status, Event event) {
        return switch (status) {
            case CREATED -> switch (event) {
                case SENT_TO_BANK -> Optional.of(Status.PENDING);
                case BANK_APPROVED, BANK_DECLINED, BANK_TIMED_OUT -> Optional.empty();
            };
            case PENDING -> switch (event) {
                case SENT_TO_BANK -> Optional.empty();
                case BANK_APPROVED -> Optional.of(Status.SUCCEEDED);
                case BANK_DECLINED -> Optional.of(Status.FAILED);
                case BANK_TIMED_OUT -> Optional.of(Status.PENDING);
            };
            case SUCCEEDED -> switch (event) {
                case SENT_TO_BANK, BANK_APPROVED, BANK_DECLINED, BANK_TIMED_OUT -> Optional.empty();
            };
            case FAILED -> switch (event) {
                case SENT_TO_BANK, BANK_APPROVED, BANK_DECLINED, BANK_TIMED_OUT -> Optional.empty();
            };
        };
    }

    public static Decision decide(Status status, BankOutcome outcome) {
        return switch (status) {
            case PENDING -> switch (outcome) {
                case APPROVED, DECLINED, PROCESSING, NOT_FOUND -> Decision.APPLY;
            };
            case SUCCEEDED -> switch (outcome) {
                case APPROVED, PROCESSING, NOT_FOUND -> Decision.IGNORE;
                case DECLINED -> Decision.FLAG_FOR_REVIEW;
            };
            case FAILED -> switch (outcome) {
                case DECLINED, PROCESSING, NOT_FOUND -> Decision.IGNORE;
                case APPROVED -> Decision.FLAG_FOR_REVIEW;
            };
            case CREATED -> switch (outcome) {
                case APPROVED, DECLINED, PROCESSING, NOT_FOUND -> Decision.FLAG_FOR_REVIEW;
            };
        };
    }

    public static RetrySchedule computeRetrySchedule(String profile, int completedChecks, double jitterFactor) {
        double boundedJitter = Math.max(-0.2, Math.min(0.2, jitterFactor));
        if ("upi".equalsIgnoreCase(profile)) {
            long[] delaysMs = {90_000L, 600_000L, 3_600_000L};
            int idx = Math.min(Math.max(0, completedChecks), delaysMs.length - 1);
            long ms = Math.round(delaysMs[idx] * (1.0 + boundedJitter));
            return new RetrySchedule(Duration.ofMillis(ms), completedChecks >= 3);
        }
        long[] demoDelaysMs = {5_000L, 10_000L, 20_000L, 40_000L, 80_000L, 300_000L};
        int idx = Math.min(Math.max(0, completedChecks), demoDelaysMs.length - 1);
        long ms = Math.round(demoDelaysMs[idx] * (1.0 + boundedJitter));
        return new RetrySchedule(Duration.ofMillis(ms), completedChecks >= 10);
    }

    public static String deriveCheckoutIdempotencyKey(String linkToken, int attemptNumber) {
        return "lnk_" + linkToken + "_attempt_" + attemptNumber;
    }
}
