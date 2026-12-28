CREATE TABLE bank_calls (
    id          TEXT        PRIMARY KEY,
    payment_id  TEXT        NOT NULL REFERENCES payments(id),
    merchant_id TEXT        NOT NULL REFERENCES merchants(id),
    kind        TEXT        NOT NULL CHECK (kind IN ('DEBIT', 'STATUS_CHECK')),
    http_status INTEGER,
    outcome     TEXT        NOT NULL,
    debit_ref   TEXT,
    duration_ms INTEGER     NOT NULL,
    at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_bank_calls_payment_at ON bank_calls (payment_id, at ASC);
CREATE INDEX idx_bank_calls_merchant_payment ON bank_calls (merchant_id, payment_id);

CREATE TRIGGER trg_bank_calls_append_only
    BEFORE UPDATE OR DELETE ON bank_calls
    FOR EACH ROW EXECUTE FUNCTION reject_mutation();
