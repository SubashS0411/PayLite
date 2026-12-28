package in.paylite.bank;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestClient;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;

class WebhookDispatcherTest {

    @Test
    void redeliversUntil2xxWithFreshSignatureAndSameEventId() throws Exception {
        String secret = "unit-test-webhook-secret";
        AtomicInteger attempts = new AtomicInteger();
        List<String> timestamps = new CopyOnWriteArrayList<>();
        List<String> signatures = new CopyOnWriteArrayList<>();
        List<String> bodies = new CopyOnWriteArrayList<>();
        CountDownLatch delivered = new CountDownLatch(1);

        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/webhooks/bank", exchange -> {
            int n = attempts.incrementAndGet();
            String ts = exchange.getRequestHeaders().getFirst("X-Bank-Timestamp");
            String sig = exchange.getRequestHeaders().getFirst("X-Bank-Signature");
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            timestamps.add(ts);
            signatures.add(sig);
            bodies.add(body);
            int code = n < 3 ? 500 : 200;
            exchange.sendResponseHeaders(code, -1);
            exchange.close();
            if (code == 200) {
                delivered.countDown();
            }
        });
        server.start();

        String url = "http://127.0.0.1:" + server.getAddress().getPort() + "/webhooks/bank";
        WebhookDispatcher dispatcher = new WebhookDispatcher(RestClient.builder(), url, secret, 40L);
        try {
            dispatcher.schedule("evt_retry_1", "pay_123", "APPROVED", 49900L, "bnk_1", "mrc_1", 10L, 1);
            assertTrue(delivered.await(5, TimeUnit.SECONDS), "Webhook should retry until HTTP 200");
            assertEquals(3, attempts.get());
            for (int i = 0; i < 3; i++) {
                assertTrue(bodies.get(i).contains("\"eventId\":\"evt_retry_1\""));
                String expectedSig = WebhookDispatcher.sign(timestamps.get(i), bodies.get(i), secret);
                assertEquals(expectedSig, signatures.get(i));
            }
            assertEquals(bodies.get(0), bodies.get(1));
            assertEquals(bodies.get(1), bodies.get(2));
        } finally {
            dispatcher.shutdown();
            server.stop(0);
        }
    }
}
