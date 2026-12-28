package in.paylite.api;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class PayLiteApiApplication {
    public static void main(String[] args) {
        SpringApplication.run(PayLiteApiApplication.class, args);
    }
}
