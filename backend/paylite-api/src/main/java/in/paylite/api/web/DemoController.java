package in.paylite.api.web;

import in.paylite.api.service.ConsoleService;
import in.paylite.api.service.ProofLabService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@Profile("demo")
@RequestMapping("/demo")
public class DemoController {

    private final ProofLabService proofLab;
    private final ConsoleService console;
    private final ConsoleController consoleController;
    private final String sessionSecret;
    private final int port;

    public DemoController(
        ProofLabService proofLab,
        ConsoleService console,
        ConsoleController consoleController,
        @Value("${paylite.session-secret}") String sessionSecret,
        @Value("${server.port:8080}") int port
    ) {
        this.proofLab = proofLab;
        this.console = console;
        this.consoleController = consoleController;
        this.sessionSecret = sessionSecret;
        this.port = port;
    }

    @GetMapping("/simulator")
    public Map<String, Object> getSimulator() {
        return proofLab.fetchBankConfig();
    }

    @PutMapping("/simulator")
    public Map<String, Object> updateSimulator(@RequestBody Map<String, Object> body) {
        return proofLab.updateBankConfig(body);
    }

    @PostMapping("/simulator/reset")
    public Map<String, Object> resetSimulator() {
        return proofLab.resetBankConfig();
    }

    @PostMapping("/webhooks/bad-signature-test")
    public Map<String, Object> badSignatureTest() {
        return proofLab.runBadSignatureTest();
    }

    @PostMapping("/proof/{scenarioId}")
    public ResponseEntity<?> runScenario(@PathVariable String scenarioId, HttpServletRequest req) throws Exception {
        String sessionMid = consoleController.resolveMerchant(req);
        String merchantId = (sessionMid != null && console.findMerchantById(sessionMid).isPresent())
            ? sessionMid
            : "mrc_lotus_books";
        if (console.findMerchantById(merchantId).isEmpty()) {
            return ResponseEntity.status(404).body(Map.of("error", "Demo merchant is not seeded."));
        }
        String rawKey = console.getOrCreateInternalProofApiKey(merchantId, sessionSecret);
        int localPort = req.getLocalPort() > 0 ? req.getLocalPort() : port;
        try {
            return ResponseEntity.ok(proofLab.runScenario(scenarioId, merchantId, "http://127.0.0.1:" + localPort, rawKey));
        } catch (IllegalArgumentException ex) {
            return ProblemResponses.problem(400, "unknown-scenario", "Unknown proof scenario", ex.getMessage());
        }
    }
}
