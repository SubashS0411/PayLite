package in.paylite.api;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("prod")
@Testcontainers
class ProdProfileIntegrationTest {

    @Container
    @ServiceConnection
    static PostgreSQLContainer postgres = new PostgreSQLContainer("postgres:18-alpine");

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        registry.add("paylite.bank-base-url", () -> "http://127.0.0.1:9");
        registry.add("paylite.webhook-secret", () -> "prod-test-webhook-secret");
        registry.add("paylite.session-secret", () -> "prod-test-session-secret");
    }

    @LocalServerPort
    int port;

    private final HttpClient http = HttpClient.newHttpClient();

    @Test
    void demoEndpointsAreAbsentOutsideDemoProfile() throws Exception {
        assertEquals(404, get("/demo/simulator").statusCode());
        assertEquals(404, post("/demo/proof/burst_100").statusCode());
        assertEquals(404, post("/demo/webhooks/bad-signature-test").statusCode());
        assertEquals(404, post("/console/demo-login").statusCode());

        var session = get("/console/session");
        assertEquals(200, session.statusCode());
        assertTrue(session.body().contains("\"isDemo\":false"), session.body());

        assertEquals(200, get("/actuator/health").statusCode());
        assertEquals(200, get("/health").statusCode());
    }

    private HttpResponse<String> get(String path) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).GET().build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> post(String path) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString("{}"))
            .build();
        return http.send(req, HttpResponse.BodyHandlers.ofString());
    }
}
