package in.paylite.api.domain;

import java.util.Optional;

public final class MoneyValidator {
    public static final long MIN_AMOUNT_PAISE = 100L;       // ₹1.00
    public static final long MAX_AMOUNT_PAISE = 10_000_000L; // ₹1,00,000.00

    private MoneyValidator() {}

    public static Optional<String> validateAmountPaise(long amountPaise) {
        if (amountPaise < MIN_AMOUNT_PAISE || amountPaise > MAX_AMOUNT_PAISE) {
            return Optional.of("amountPaise must be between 100 and 10000000 (₹1.00 to ₹1,00,000.00).");
        }
        return Optional.empty();
    }
}
