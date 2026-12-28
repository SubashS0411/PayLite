package in.paylite.api.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.jackson.autoconfigure.JsonMapperBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;
import tools.jackson.databind.DeserializationFeature;

import java.net.http.HttpClient;
import java.time.Clock;
import java.time.Duration;

@Configuration
public class AppConfig {

    @Bean
    public Clock clock() {
        return Clock.systemUTC();
    }

    /**
     * Strictly reject JSON floating-point numbers coerced into integer paise fields (PRD Invariant 6).
     */
    @Bean
    public JsonMapperBuilderCustomizer rejectFloatAsIntCustomizer() {
        return builder -> builder.disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT);
    }

    @Bean
    public RestClient bankRestClient(
        RestClient.Builder builder,
        @Value("${paylite.bank-base-url}") String bankBaseUrl,
        @Value("${paylite.bank-read-timeout-ms:3000}") long readTimeoutMs
    ) {
        HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(2))
            .build();
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(httpClient);
        factory.setReadTimeout(Duration.ofMillis(readTimeoutMs));
        return builder
            .baseUrl(bankBaseUrl)
            .requestFactory(factory)
            .build();
    }
}
