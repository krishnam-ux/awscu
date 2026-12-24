-- MANUAL REVIEW ONLY — DO NOT AUTO-EXECUTE AGAINST PRODUCTION.
-- Additive migration for Razorpay security hardening:
--   1. Separate checkout_verified_at from webhook_verified_at on ic27_payment_transactions.
--   2. Durable transactional email outbox table for duplicate-free, crash-safe confirmation/receipt emails.

ALTER TABLE ic27_payment_transactions
  ADD COLUMN IF NOT EXISTS checkout_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS ic27_email_outbox (
  id VARCHAR(255) PRIMARY KEY,
  idempotency_key VARCHAR(255) NOT NULL UNIQUE,
  registration_id VARCHAR(255) NOT NULL REFERENCES ic27_registrations(id) ON DELETE CASCADE,
  payment_order_id VARCHAR(128),
  email_type VARCHAR(48) NOT NULL CHECK (email_type IN ('REGISTRATION_CONFIRMATION', 'PAYMENT_RECEIPT')),
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'SIMULATED', 'FAILED')),
  attempts SMALLINT NOT NULL DEFAULT 0,
  max_attempts SMALLINT NOT NULL DEFAULT 5,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  locked_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ic27_email_outbox_due
  ON ic27_email_outbox (status, next_attempt_at)
  WHERE status IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_ic27_email_outbox_reg
  ON ic27_email_outbox (registration_id);
