package in.paylite.api.web;

import in.paylite.api.service.WebhookService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
public class WebhookController {

    private final WebhookService webhooks;

    public WebhookController(WebhookService webhooks) {
        this.webhooks = webhooks;
    }

    @PostMapping("/webhooks/bank")
    public ResponseEntity<?> receive(
        @RequestHeader(value = "X-Bank-Timestamp", required = false) String timestampHeader,
        @RequestHeader(value = "X-Bank-Signature", required = false) String signatureHeader,
        @RequestBody byte[] rawBody
    ) {
        var result = webhooks.receive(rawBody, timestampHeader, signatureHeader);
        return ResponseEntity.status(result.httpStatus()).body(result.body());
    }
}
