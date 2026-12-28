package in.paylite.api.web;

import in.paylite.api.service.ConsoleService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

@RestController
@Profile("demo")
@RequestMapping("/console")
public class ConsoleDemoController {

    private final ConsoleService console;
    private final ConsoleController consoleController;

    public ConsoleDemoController(ConsoleService console, ConsoleController consoleController) {
        this.console = console;
        this.consoleController = consoleController;
    }

    @PostMapping("/demo-login")
    public ResponseEntity<?> demoLogin(HttpServletRequest req, HttpServletResponse resp) {
        var mOpt = console.findMerchantById("mrc_lotus_books");
        if (mOpt.isEmpty()) {
            return ResponseEntity.status(404).body(Map.of("error", "Demo merchant is not seeded."));
        }
        var m = mOpt.get();
        consoleController.attachCookie(req, resp, m.id());
        return ResponseEntity.ok(consoleController.authenticatedSession(m));
    }
}
