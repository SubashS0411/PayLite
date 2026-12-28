package in.paylite.api.web;

import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingRequestHeaderException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

import java.util.Map;

@RestControllerAdvice
public class ProblemExceptionHandler {

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, Object>> handleUnreadable(HttpMessageNotReadableException ex) {
        return ProblemResponses.problem(
            400,
            "invalid-json",
            "Invalid request body",
            "Request body must be valid JSON with whole-integer paise (no decimals)."
        );
    }

    @ExceptionHandler(MissingRequestHeaderException.class)
    public ResponseEntity<Map<String, Object>> handleMissingHeader(MissingRequestHeaderException ex) {
        return ProblemResponses.problem(
            400,
            "missing-header",
            "Missing required header",
            "Required header '" + ex.getHeaderName() + "' is missing."
        );
    }
}
