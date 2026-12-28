package in.paylite.bank;

public record BankConfig(
    int approvePct,
    int declinePct,
    int timeoutPct,
    int responseDelayMs,
    int webhookDelayMs,
    int webhookRepeatCount,
    boolean sendContradictoryResult,
    boolean neverSendWebhook,
    String timingProfile
) {
    public static BankConfig defaults() {
        return new BankConfig(70, 15, 15, 250, 1200, 1, false, false, "demo");
    }

    public BankConfig validated() {
        if (approvePct < 0 || approvePct > 100 || declinePct < 0 || declinePct > 100 || timeoutPct < 0 || timeoutPct > 100) {
            throw new IllegalArgumentException("Percentages must be between 0 and 100.");
        }
        if (approvePct + declinePct + timeoutPct != 100) {
            throw new IllegalArgumentException("Approve, Decline, and Time out percentages must total 100%.");
        }
        int respDelay = Math.max(0, Math.min(5000, responseDelayMs));
        int whDelay = Math.max(100, Math.min(10000, webhookDelayMs));
        int repeats = Math.max(1, Math.min(10, webhookRepeatCount));
        String profile = "upi".equals(timingProfile) ? "upi" : "demo";
        return new BankConfig(
            approvePct, declinePct, timeoutPct,
            respDelay, whDelay, repeats,
            sendContradictoryResult, neverSendWebhook, profile
        );
    }
}
