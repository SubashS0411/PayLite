package in.paylite.api.web;

import in.paylite.api.service.ConsoleService;
import in.paylite.api.service.ProofLabService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@Profile("demo")
@RequestMapping("/demo")
public class DemoController {

    private final ProofLabService proofLab;
    private final ConsoleService console;
    private final int port;

    public DemoController(
        ProofLabService proofLab,
        ConsoleService console,
        @Value("${server.port:8080}") int port
    ) {
        this.proofLab = proofLab;
        this.console = console;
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

    @PostMapping("/proof/burst_100")
    public Map<String, Object> burst100(HttpServletRequest req) throws Exception {
        var created = console.createApiKey("mrc_lotus_books");
        String rawKey = String.valueOf(created.get("rawKey"));
        int localPort = req.getLocalPort() > 0 ? req.getLocalPort() : port;
        return proofLab.runBurst100("mrc_lotus_books", "http://127.0.0.1:" + localPort, rawKey);
    }
}
