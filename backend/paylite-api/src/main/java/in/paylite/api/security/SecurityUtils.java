package in.paylite.api.security;

import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.HexFormat;
import java.util.regex.Pattern;

public final class SecurityUtils {

    private static final BCryptPasswordEncoder BCRYPT = new BCryptPasswordEncoder();
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Pattern DIGITS = Pattern.compile("^\\d+$");
    private static final Pattern HEX_64 = Pattern.compile("^[0-9a-fA-F]{64}$");
    private static final long MAX_WEBHOOK_AGE_SECONDS = 300L;
    private static final long SESSION_MAX_AGE_SECONDS = 7L * 24L * 3600L;

    private SecurityUtils() {}

    public static String hashPassword(String rawPassword) {
        return BCRYPT.encode(rawPassword);
    }

    public static boolean verifyPassword(String rawPassword, String hash) {
        return BCRYPT.matches(rawPassword, hash);
    }

    public static String sha256Hex(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(input.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    public static String computeRequestHash(long amountPaise, String currency, String orderId, String payerVpa) {
        return sha256Hex(amountPaise + "|" + currency.toUpperCase() + "|" + orderId.trim() + "|" + payerVpa.trim().toLowerCase());
    }

    public static String hmacSha256Hex(String data, String secret) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(data.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException("HMAC-SHA256 unavailable", ex);
        }
    }

    public static String verifyWebhookSignature(byte[] rawBody, String timestampHeader, String signatureHeader, String secret, Instant now) {
        if (timestampHeader == null || !DIGITS.matcher(timestampHeader.trim()).matches()) {
            return "STALE_TIMESTAMP";
        }
        long ts = Long.parseLong(timestampHeader.trim());
        if (Math.abs(now.getEpochSecond() - ts) > MAX_WEBHOOK_AGE_SECONDS) {
            return "STALE_TIMESTAMP";
        }
        if (signatureHeader == null || !HEX_64.matcher(signatureHeader.trim()).matches()) {
            return "BAD_SIGNATURE";
        }
        String payload = timestampHeader.trim() + "." + new String(rawBody, StandardCharsets.UTF_8);
        byte[] expected = HexFormat.of().parseHex(hmacSha256Hex(payload, secret));
        byte[] provided = HexFormat.of().parseHex(signatureHeader.trim());
        return MessageDigest.isEqual(expected, provided) ? null : "BAD_SIGNATURE";
    }

    public static String signSessionToken(String merchantId, String secret, Instant now) {
        String payload = merchantId + "." + now.getEpochSecond();
        String sig = hmacSha256Hex(payload, secret);
        return payload + "." + sig;
    }

    public static String verifySessionToken(String token, String secret, Instant now) {
        if (token == null || token.isBlank()) return null;
        String[] parts = token.split("\\.");
        if (parts.length != 3) return null;
        String merchantId = parts[0];
        String tsStr = parts[1];
        String sig = parts[2];
        if (!DIGITS.matcher(tsStr).matches() || !HEX_64.matcher(sig).matches()) return null;
        long issuedAt = Long.parseLong(tsStr);
        long nowSec = now.getEpochSecond();
        if (nowSec - issuedAt > SESSION_MAX_AGE_SECONDS || issuedAt - nowSec > 60) return null;
        byte[] expected = HexFormat.of().parseHex(hmacSha256Hex(merchantId + "." + tsStr, secret));
        byte[] provided = HexFormat.of().parseHex(sig);
        return MessageDigest.isEqual(expected, provided) ? merchantId : null;
    }

    public static String csrfToken(String merchantId, String secret) {
        return hmacSha256Hex("csrf:" + merchantId, secret).substring(0, 24);
    }

    public static boolean verifyCsrf(String merchantId, String provided, String secret) {
        if (provided == null || provided.isBlank()) return false;
        byte[] expected = csrfToken(merchantId, secret).getBytes(StandardCharsets.UTF_8);
        byte[] actual = provided.trim().getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(expected, actual);
    }

    public static String randomHex(int bytes) {
        byte[] buf = new byte[bytes];
        RANDOM.nextBytes(buf);
        return HexFormat.of().formatHex(buf);
    }

    public static String maskPayerVpa(String vpa) {
        if (vpa == null) return "***";
        int idx = vpa.indexOf('@');
        if (idx <= 0) return "***";
        String local = vpa.substring(0, idx);
        String visible = local.length() <= 2 ? local.substring(0, 1) : local.substring(0, 2);
        return visible + "***" + vpa.substring(idx);
    }
}
