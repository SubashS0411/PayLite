CREATE TABLE merchants (
    id                    TEXT        PRIMARY KEY,
    name                  TEXT        NOT NULL,
    email                 TEXT        NOT NULL UNIQUE,
    user_name             TEXT        NOT NULL,
    password_hash         TEXT        NOT NULL,
    checkout_accent_color TEXT        NOT NULL DEFAULT '#3D52A0',
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE api_keys (
    id           TEXT        PRIMARY KEY,
    merchant_id  TEXT        NOT NULL REFERENCES merchants(id),
    prefix       TEXT        NOT NULL,
    key_hash     TEXT        NOT NULL UNIQUE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at   TIMESTAMPTZ
);

CREATE TABLE payments (
    id                     TEXT        PRIMARY KEY,
    merchant_id            TEXT        NOT NULL REFERENCES merchants(id),
    idempotency_key        TEXT        NOT NULL,
    request_hash           TEXT        NOT NULL,
    order_id               TEXT        NOT NULL,
    amount_paise           BIGINT      NOT NULL CHECK (amount_paise > 0),
    currency               TEXT        NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
    payer_vpa              TEXT        NOT NULL,
    note                   TEXT        NOT NULL DEFAULT '',
    status                 TEXT        NOT NULL CHECK (status IN ('CREATED', 'PENDING', 'SUCCEEDED', 'FAILED')),
    needs_review           BOOLEAN     NOT NULL DEFAULT FALSE,
    review_reason          TEXT,
    check_count            INTEGER     NOT NULL DEFAULT 0,
    next_check_at          TIMESTAMPTZ,
    webhook_count          INTEGER     NOT NULL DEFAULT 0,
    verified_webhook_count INTEGER     NOT NULL DEFAULT 0,
    debit_ref              TEXT,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_payments_merchant_idem UNIQUE (merchant_id, idempotency_key)
);

-- Rule 3: At most one live or successful payment per (merchant_id, order_id)
CREATE UNIQUE INDEX uq_payments_merchant_live_order
    ON payments (merchant_id, order_id)
    WHERE status <> 'FAILED';

CREATE INDEX idx_payments_retry_due
    ON payments (status, next_check_at)
    WHERE status IN ('CREATED', 'PENDING');

CREATE INDEX idx_payments_merchant_created
    ON payments (merchant_id, created_at DESC);

CREATE TABLE payment_status_history (
    id           TEXT        PRIMARY KEY,
    payment_id   TEXT        NOT NULL REFERENCES payments(id),
    from_status  TEXT,
    to_status    TEXT        NOT NULL,
    event        TEXT        NOT NULL,
    source       TEXT        NOT NULL,
    title        TEXT        NOT NULL,
    detail       TEXT        NOT NULL,
    badge_note   TEXT,
    at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_history_payment_at ON payment_status_history (payment_id, at ASC);

CREATE TABLE webhook_events (
    event_id          TEXT        PRIMARY KEY,
    merchant_id       TEXT        NOT NULL,
    payment_id        TEXT,
    outcome           TEXT,
    amount_paise      BIGINT,
    signature_status  TEXT        NOT NULL CHECK (signature_status IN ('VERIFIED', 'REJECTED')),
    disposition       TEXT        NOT NULL,
    timestamp_header  TEXT        NOT NULL,
    raw_payload       TEXT        NOT NULL,
    received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE payment_links (
    token              TEXT        PRIMARY KEY,
    merchant_id        TEXT        NOT NULL REFERENCES merchants(id),
    order_id           TEXT        NOT NULL,
    amount_paise       BIGINT      NOT NULL CHECK (amount_paise > 0),
    note               TEXT        NOT NULL DEFAULT '',
    expires_at         TIMESTAMPTZ NOT NULL,
    attempt_number     INTEGER     NOT NULL DEFAULT 1,
    latest_payment_id  TEXT        REFERENCES payments(id),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_links_merchant_order UNIQUE (merchant_id, order_id)
);

CREATE TABLE review_actions (
    id          TEXT        PRIMARY KEY,
    payment_id  TEXT        NOT NULL REFERENCES payments(id),
    note        TEXT        NOT NULL,
    actor       TEXT        NOT NULL,
    at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Guard append-only audit tables against accidental UPDATE/DELETE
CREATE OR REPLACE FUNCTION reject_mutation() RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_history_append_only
    BEFORE UPDATE OR DELETE ON payment_status_history
    FOR EACH ROW EXECUTE FUNCTION reject_mutation();

CREATE TRIGGER trg_review_actions_append_only
    BEFORE UPDATE OR DELETE ON review_actions
    FOR EACH ROW EXECUTE FUNCTION reject_mutation();
