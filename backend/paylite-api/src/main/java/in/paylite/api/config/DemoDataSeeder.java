package in.paylite.api.config;

import in.paylite.api.security.SecurityUtils;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.simple.JdbcClient;

@Configuration
@Profile("demo")
public class DemoDataSeeder {

    @Bean
    ApplicationRunner seedDemoMerchant(JdbcClient jdbc) {
        return _args -> {
            jdbc.sql("""
                    INSERT INTO merchants (id, name, email, user_name, password_hash, checkout_accent_color)
                    VALUES ('mrc_lotus_books', 'Lotus Books', 'anupriyaa@lotusbooks.in', 'Anupriyaa', :hash, '#3D52A0')
                    ON CONFLICT (id) DO NOTHING
                    """)
                .param("hash", SecurityUtils.hashPassword("paylite-demo-password"))
                .update();

            jdbc.sql("""
                    INSERT INTO payment_links (token, merchant_id, order_id, amount_paise, note, expires_at)
                    VALUES ('lnk_84c1a9f2', 'mrc_lotus_books', 'ORD-1043', 119900, 'Hardcover collector edition', NOW() + INTERVAL '24 hours')
                    ON CONFLICT (token) DO NOTHING
                    """)
                .update();
        };
    }
}
