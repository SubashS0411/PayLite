CREATE TABLE bank_debits (
    reference     TEXT PRIMARY KEY,
    amount_paise  BIGINT      NOT NULL CHECK (amount_paise > 0),
    payer_vpa     TEXT        NOT NULL,
    outcome       TEXT        NOT NULL CHECK (outcome IN ('APPROVED', 'DECLINED')),
    debit_ref     TEXT        NOT NULL UNIQUE,
    merchant_id   TEXT        NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE bank_request_log (
    id           BIGSERIAL   PRIMARY KEY,
    reference    TEXT        NOT NULL,
    kind         TEXT        NOT NULL CHECK (kind IN ('DEBIT', 'STATUS_CHECK')),
    payer_vpa    TEXT        NOT NULL DEFAULT '',
    received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_bank_request_log_ref_kind ON bank_request_log (reference, kind);
