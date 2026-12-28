package in.paylite.bank;

import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@Profile("demo")
@RequestMapping("/bank")
public class BankDemoController {

    private final BankService bankService;

    public BankDemoController(BankService bankService) {
        this.bankService = bankService;
    }

    @GetMapping("/config")
    public BankConfig getConfig() {
        return bankService.getConfig();
    }

    @PutMapping("/config")
    public ResponseEntity<?> updateConfig(@RequestBody BankConfig config) {
        try {
            return ResponseEntity.ok(bankService.updateConfig(config));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Map.of("error", ex.getMessage()));
        }
    }

    @PostMapping("/config/reset")
    public BankConfig resetConfig() {
        return bankService.resetConfig();
    }

    @GetMapping("/metrics/{reference}")
    public BankService.BankMetrics metrics(@PathVariable String reference) {
        return bankService.metrics(reference);
    }
}
