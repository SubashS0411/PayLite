package in.paylite.api.web;

import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;

import java.util.Map;

public final class ProblemResponses {
    public static final MediaType PROBLEM_JSON = MediaType.APPLICATION_PROBLEM_JSON;

    private ProblemResponses() {}

    public static ResponseEntity<Map<String, Object>> problem(int status, String slug, String title, String detail) {
        return ResponseEntity.status(status)
            .contentType(PROBLEM_JSON)
            .body(Map.of(
                "type", "https://paylite.test/errors/" + slug,
                "title", title,
                "status", status,
                "detail", detail
            ));
    }

    public static ResponseEntity<Map<String, Object>> fromMap(int status, Map<String, Object> body) {
        return ResponseEntity.status(status).contentType(PROBLEM_JSON).body(body);
    }
}
