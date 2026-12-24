-- =============================================================================
-- HACKNOVA 2027 — Dedicated Supabase PostgreSQL Full Schema + RLS Lockdown
-- =============================================================================
-- Target: Dedicated HACKNOVA 2027 Supabase project (staging or production).
-- Do NOT execute against the shared Neon production database.
-- Fully idempotent: safe to re-run without dropping existing data.
-- Includes all base ic27_* tables, Razorpay hardening (008), indexes, and RLS.

-- 1. Settings
CREATE TABLE IF NOT EXISTS public.ic27_settings (
  id VARCHAR(64) PRIMARY KEY,
  registration_open BOOLEAN NOT NULL DEFAULT true,
  ppt_submissions_open BOOLEAN NOT NULL DEFAULT true,
  ppt_max_file_size_mb SMALLINT NOT NULL DEFAULT 15 CHECK (ppt_max_file_size_mb >= 1 AND ppt_max_file_size_mb <= 50),
  round2_date_label VARCHAR(160) NOT NULL DEFAULT 'To be announced',
  round2_duration_label VARCHAR(160) NOT NULL DEFAULT 'To be announced',
  round2_meet_url TEXT NOT NULL DEFAULT '',
  round2_details_label TEXT NOT NULL DEFAULT 'Selected teams present their proposed solution to the evaluation panel.',
  results_published BOOLEAN NOT NULL DEFAULT false,
  winners JSONB NOT NULL DEFAULT '[]'::jsonb,
  participation_certificates_enabled BOOLEAN NOT NULL DEFAULT true,
  rewards_summary TEXT NOT NULL DEFAULT 'REWARDS WORTH APPROXIMATELY ₹28,000',
  schedule_phases JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by VARCHAR(255) NOT NULL DEFAULT 'SYSTEM'
);

ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS ppt_submissions_open BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS ppt_max_file_size_mb SMALLINT NOT NULL DEFAULT 15;
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS round2_date_label VARCHAR(160) NOT NULL DEFAULT 'To be announced';
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS round2_duration_label VARCHAR(160) NOT NULL DEFAULT 'To be announced';
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS round2_meet_url TEXT NOT NULL DEFAULT '';
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS round2_details_label TEXT NOT NULL DEFAULT 'Selected teams present their proposed solution to the evaluation panel.';
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS results_published BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS winners JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS participation_certificates_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.ic27_settings ADD COLUMN IF NOT EXISTS rewards_summary TEXT NOT NULL DEFAULT 'REWARDS WORTH APPROXIMATELY ₹28,000';

-- 2. Coupons
CREATE TABLE IF NOT EXISTS public.ic27_coupons (
  code VARCHAR(64) PRIMARY KEY,
  discount_inr INTEGER NOT NULL CHECK (discount_inr >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  usage_limit INTEGER CHECK (usage_limit IS NULL OR usage_limit >= 0),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  description TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by VARCHAR(255) NOT NULL DEFAULT 'SYSTEM'
);

INSERT INTO public.ic27_coupons (code, discount_inr, active, usage_limit, used_count, description, updated_by)
VALUES ('BUILD50', 50, true, NULL, 0, 'Flat ₹50 discount per team (final payable ₹150).', 'SYSTEM')
ON CONFLICT (code) DO NOTHING;

-- 3. Sequential Registration Code Counter
CREATE TABLE IF NOT EXISTS public.ic27_counters (
  name VARCHAR(64) PRIMARY KEY,
  last_value INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO public.ic27_counters (name, last_value)
VALUES ('registration_code', 0)
ON CONFLICT (name) DO NOTHING;

-- 4. Registrations
CREATE TABLE IF NOT EXISTS public.ic27_registrations (
  id VARCHAR(255) PRIMARY KEY,
  registration_code VARCHAR(32) UNIQUE,
  session_token_hash VARCHAR(128) NOT NULL,
  team_name VARCHAR(160) NOT NULL,
  team_name_normalized VARCHAR(160) NOT NULL,
  team_size SMALLINT NOT NULL DEFAULT 3 CHECK (team_size IN (2, 3)),
  theme_id VARCHAR(64) NOT NULL,
  project_title VARCHAR(200) NOT NULL DEFAULT '',
  project_description TEXT NOT NULL DEFAULT '',
  status VARCHAR(32) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'VERIFYING', 'PAYMENT_PENDING', 'CONFIRMED', 'WAITLISTED', 'REJECTED', 'CANCELLED')),
  internal_fee_tier VARCHAR(48) NOT NULL DEFAULT 'UNCOMPUTED'
    CHECK (internal_fee_tier IN ('CUUP_VERIFIED_WAIVED', 'EXTERNAL_STANDARD_FEE', 'UNCOMPUTED')),
  original_amount_inr INTEGER NOT NULL DEFAULT 0,
  coupon_code VARCHAR(64),
  discount_amount_inr INTEGER NOT NULL DEFAULT 0,
  fee_amount_inr INTEGER NOT NULL DEFAULT 0,
  fee_amount_paise INTEGER NOT NULL DEFAULT 0,
  currency VARCHAR(8) NOT NULL DEFAULT 'INR',
  approved_domain_match_count SMALLINT NOT NULL DEFAULT 0,
  payment_status VARCHAR(32) NOT NULL DEFAULT 'PENDING'
    CHECK (payment_status IN ('PENDING', 'NOT_REQUIRED', 'ORDER_CREATED', 'CAPTURED', 'FAILED', 'CANCELLED', 'REFUNDED')),
  payment_gateway VARCHAR(32),
  latest_gateway_order_id VARCHAR(128),
  latest_gateway_payment_id VARCHAR(128),
  confirmation_email_status VARCHAR(24) NOT NULL DEFAULT 'NOT_SENT',
  confirmation_email_sent_at TIMESTAMPTZ,
  receipt_email_status VARCHAR(24) NOT NULL DEFAULT 'NOT_SENT',
  receipt_email_sent_at TIMESTAMPTZ,
  admin_notes TEXT NOT NULL DEFAULT '',
  duplicate_flag BOOLEAN NOT NULL DEFAULT false,
  duplicate_flag_reason TEXT NOT NULL DEFAULT '',
  ip_address VARCHAR(64) NOT NULL DEFAULT '',
  round1_status VARCHAR(32) NOT NULL DEFAULT 'NOT_SUBMITTED'
    CHECK (round1_status IN ('NOT_SUBMITTED', 'SUBMITTED', 'UNDER_REVIEW', 'SHORTLISTED', 'REJECTED')),
  round2_status VARCHAR(32) NOT NULL DEFAULT 'NOT_QUALIFIED'
    CHECK (round2_status IN ('NOT_QUALIFIED', 'QUALIFIED', 'FINALIST', 'PRESENTED', 'ELIMINATED')),
  rubric_scores JSONB,
  jury_score NUMERIC(6, 2),
  jury_feedback TEXT NOT NULL DEFAULT '',
  round2_rubric_scores JSONB,
  round2_score NUMERIC(6, 2),
  round2_feedback TEXT NOT NULL DEFAULT '',
  assigned_judge VARCHAR(255),
  winner_rank SMALLINT,
  winner_label VARCHAR(160),
  certificate_eligible BOOLEAN NOT NULL DEFAULT false,
  ppt_submitted_at TIMESTAMPTZ,
  ppt_file_name VARCHAR(255),
  github_url TEXT NOT NULL DEFAULT '',
  demo_url TEXT NOT NULL DEFAULT '',
  aws_integration_acknowledged BOOLEAN NOT NULL DEFAULT false,
  aws_services JSONB NOT NULL DEFAULT '[]'::jsonb,
  aws_integration_verified BOOLEAN NOT NULL DEFAULT false,
  aws_review_notes TEXT NOT NULL DEFAULT '',
  round2_qualified_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ic27_reg_code ON public.ic27_registrations(registration_code);
CREATE INDEX IF NOT EXISTS idx_ic27_reg_status ON public.ic27_registrations(status);
CREATE INDEX IF NOT EXISTS idx_ic27_reg_theme ON public.ic27_registrations(theme_id);
CREATE INDEX IF NOT EXISTS idx_ic27_reg_team_norm ON public.ic27_registrations(team_name_normalized);
CREATE INDEX IF NOT EXISTS idx_ic27_reg_created ON public.ic27_registrations(created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ic27_active_team_name
  ON public.ic27_registrations(team_name_normalized)
  WHERE status IN ('PAYMENT_PENDING', 'CONFIRMED', 'WAITLISTED');

-- 5. Participants (2–3 per team)
CREATE TABLE IF NOT EXISTS public.ic27_participants (
  id VARCHAR(255) PRIMARY KEY,
  registration_id VARCHAR(255) NOT NULL REFERENCES public.ic27_registrations(id) ON DELETE CASCADE,
  slot SMALLINT NOT NULL CHECK (slot IN (1, 2, 3)),
  role VARCHAR(16) NOT NULL CHECK (role IN ('LEADER', 'MEMBER')),
  full_name VARCHAR(160) NOT NULL,
  email VARCHAR(255) NOT NULL,
  email_domain VARCHAR(255) NOT NULL,
  college VARCHAR(255) NOT NULL,
  course VARCHAR(160) NOT NULL,
  academic_year VARCHAR(64) NOT NULL,
  mobile VARCHAR(32) NOT NULL DEFAULT '',
  email_verified BOOLEAN NOT NULL DEFAULT false,
  email_verified_at TIMESTAMPTZ,
  otp_last_sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (registration_id, slot),
  UNIQUE (registration_id, email)
);

CREATE INDEX IF NOT EXISTS idx_ic27_part_email ON public.ic27_participants(email);
CREATE INDEX IF NOT EXISTS idx_ic27_part_college ON public.ic27_participants(college);
CREATE INDEX IF NOT EXISTS idx_ic27_part_reg ON public.ic27_participants(registration_id);

-- 6. Email OTP Verification
CREATE TABLE IF NOT EXISTS public.ic27_email_otps (
  id VARCHAR(255) PRIMARY KEY,
  registration_id VARCHAR(255) NOT NULL REFERENCES public.ic27_registrations(id) ON DELETE CASCADE,
  participant_slot SMALLINT NOT NULL CHECK (participant_slot IN (1, 2, 3)),
  email VARCHAR(255) NOT NULL,
  otp_hash VARCHAR(128) NOT NULL,
  otp_salt VARCHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  resend_available_at TIMESTAMPTZ NOT NULL,
  attempts SMALLINT NOT NULL DEFAULT 0,
  max_attempts SMALLINT NOT NULL DEFAULT 5,
  consumed_at TIMESTAMPTZ,
  invalidated_at TIMESTAMPTZ,
  delivery_status VARCHAR(24) NOT NULL DEFAULT 'NOT_SENT',
  provider_message_id VARCHAR(255),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ic27_otp_lookup
  ON public.ic27_email_otps(registration_id, participant_slot, email, created_at DESC);

-- 7. Payment Transactions (includes checkout_verified_at from hardening 008)
CREATE TABLE IF NOT EXISTS public.ic27_payment_transactions (
  id VARCHAR(255) PRIMARY KEY,
  registration_id VARCHAR(255) NOT NULL REFERENCES public.ic27_registrations(id) ON DELETE CASCADE,
  idempotency_key VARCHAR(128) NOT NULL UNIQUE,
  gateway VARCHAR(32) NOT NULL DEFAULT 'RAZORPAY',
  gateway_order_id VARCHAR(128) NOT NULL UNIQUE,
  gateway_payment_id VARCHAR(128) UNIQUE,
  gateway_signature VARCHAR(255),
  amount_paise INTEGER NOT NULL,
  currency VARCHAR(8) NOT NULL DEFAULT 'INR',
  status VARCHAR(32) NOT NULL DEFAULT 'ORDER_CREATED'
    CHECK (status IN ('PENDING', 'NOT_REQUIRED', 'ORDER_CREATED', 'CAPTURED', 'FAILED', 'CANCELLED', 'REFUNDED')),
  failure_code VARCHAR(128),
  failure_description TEXT,
  webhook_event_id VARCHAR(128),
  checkout_verified_at TIMESTAMPTZ,
  webhook_verified_at TIMESTAMPTZ,
  raw_payload_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.ic27_payment_transactions
  ADD COLUMN IF NOT EXISTS checkout_verified_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ic27_pay_reg ON public.ic27_payment_transactions(registration_id);

-- 8. Round 1 Submissions (with Participant AWS Integration fields)
CREATE TABLE IF NOT EXISTS public.ic27_round1_submissions (
  id VARCHAR(255) PRIMARY KEY,
  registration_id VARCHAR(255) NOT NULL UNIQUE REFERENCES public.ic27_registrations(id) ON DELETE CASCADE,
  registration_code VARCHAR(32) NOT NULL,
  project_title VARCHAR(200) NOT NULL DEFAULT '',
  project_description TEXT NOT NULL DEFAULT '',
  github_url TEXT NOT NULL DEFAULT '',
  demo_url TEXT NOT NULL DEFAULT '',
  aws_services JSONB NOT NULL DEFAULT '[]'::jsonb,
  aws_service_purposes JSONB NOT NULL DEFAULT '[]'::jsonb,
  aws_integration_explanation TEXT NOT NULL DEFAULT '',
  aws_documentation TEXT NOT NULL DEFAULT '',
  aws_documentation_url TEXT NOT NULL DEFAULT '',
  aws_architecture_file JSONB,
  aws_architecture_data_base64 TEXT NOT NULL DEFAULT '',
  aws_evidence_file JSONB,
  aws_evidence_data_base64 TEXT NOT NULL DEFAULT '',
  aws_integration_verified BOOLEAN NOT NULL DEFAULT false,
  aws_review_notes TEXT NOT NULL DEFAULT '',
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(160) NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
  storage_provider VARCHAR(32) NOT NULL DEFAULT 'DB_INLINE',
  s3_bucket VARCHAR(255),
  s3_key TEXT,
  storage_data_base64 TEXT NOT NULL,
  uploaded_by_email VARCHAR(255) NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  status VARCHAR(32) NOT NULL DEFAULT 'SUBMITTED'
    CHECK (status IN ('NOT_SUBMITTED', 'SUBMITTED', 'UNDER_REVIEW', 'SHORTLISTED', 'REJECTED')),
  rubric_scores JSONB,
  jury_score NUMERIC(6, 2),
  jury_feedback TEXT NOT NULL DEFAULT '',
  round2_rubric_scores JSONB,
  round2_score NUMERIC(6, 2),
  round2_feedback TEXT NOT NULL DEFAULT '',
  assigned_judge VARCHAR(255),
  reviewed_by VARCHAR(255),
  reviewed_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ic27_r1_status ON public.ic27_round1_submissions(status);

-- 9. Audit Logs
CREATE TABLE IF NOT EXISTS public.ic27_audit_logs (
  id VARCHAR(255) PRIMARY KEY,
  registration_id VARCHAR(255),
  action VARCHAR(120) NOT NULL,
  actor VARCHAR(255) NOT NULL,
  actor_type VARCHAR(24) NOT NULL DEFAULT 'SYSTEM'
    CHECK (actor_type IN ('PARTICIPANT', 'SYSTEM', 'WEBHOOK', 'ADMIN')),
  details TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_address VARCHAR(64) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ic27_audit_reg ON public.ic27_audit_logs(registration_id);
CREATE INDEX IF NOT EXISTS idx_ic27_audit_created ON public.ic27_audit_logs(created_at DESC);

-- 10. Transactional Email Outbox (from hardening 008)
CREATE TABLE IF NOT EXISTS public.ic27_email_outbox (
  id VARCHAR(255) PRIMARY KEY,
  idempotency_key VARCHAR(255) NOT NULL UNIQUE,
  registration_id VARCHAR(255) NOT NULL REFERENCES public.ic27_registrations(id) ON DELETE CASCADE,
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
  ON public.ic27_email_outbox (status, next_attempt_at)
  WHERE status IN ('PENDING', 'PROCESSING');

CREATE INDEX IF NOT EXISTS idx_ic27_email_outbox_reg
  ON public.ic27_email_outbox (registration_id);

-- =============================================================================
-- Row-Level Security (RLS) Lockdown
-- =============================================================================
-- Enabling RLS with NO public policies denies all PostgREST access via
-- Supabase anon/authenticated roles while the server-side owner role
-- (postgres via IC27_DATABASE_URL) retains full read/write access.
ALTER TABLE public.ic27_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_round1_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_email_otps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ic27_email_outbox ENABLE ROW LEVEL SECURITY;
