import crypto from 'crypto';
import postgres from 'postgres';
import { readJsonFile, writeJsonFile, withCollectionLock } from '@/lib/db';
import type {
  AwsAssetMeta,
  AwsServiceEntry,
  CouponRecord,
  EmailOtpRecord,
  EmailOutboxRecord,
  EmailOutboxStatus,
  EmailOutboxType,
  InnovationChallengeSettings,
  InnovationParticipant,
  InnovationRegistration,
  JudgingRubricScores,
  PaymentTransactionRecord,
  RegistrationAuditLog,
  RegistrationStatus,
  PaymentStatus,
  Round1SubmissionMeta,
  Round1SubmissionRecord,
  Round1SubmissionStatus,
  Round2Status,
  TeamSize,
} from '@/types/innovationChallenge';
import { IC27_DEFAULT_SCHEDULE_PHASES, IC27_EVENT_META } from '@/lib/innovationChallengeConfig';
import { DEFAULT_COUPON_CODE, DEFAULT_COUPON_DISCOUNT_INR } from '@/lib/innovationChallengePricing';

const FILES = {
  registrations: 'ic27_registrations.json',
  otps: 'ic27_email_otps.json',
  payments: 'ic27_payment_transactions.json',
  outbox: 'ic27_email_outbox.json',
  submissions: 'ic27_round1_submissions.json',
  coupons: 'ic27_coupons.json',
  audit: 'ic27_audit_logs.json',
  counters: 'ic27_counters.json',
  settings: 'ic27_settings.json',
};

const ACTIVE_TEAM_STATUSES = new Set<RegistrationStatus>([
  'PAYMENT_PENDING',
  'CONFIRMED',
  'WAITLISTED',
]);

// =============================================================================
// Isolated In-Memory Store (for staging/unit tests — never touches prod DB)
// =============================================================================
interface MemoryStore {
  registrations: InnovationRegistration[];
  otps: EmailOtpRecord[];
  payments: PaymentTransactionRecord[];
  emailOutbox: EmailOutboxRecord[];
  submissions: Round1SubmissionRecord[];
  coupons: CouponRecord[];
  auditLogs: RegistrationAuditLog[];
  counter: number;
  settings: InnovationChallengeSettings;
}

let memoryModeEnabled = process.env.IC27_STORAGE_MODE === 'memory';
let memoryStore: MemoryStore = createEmptyMemoryStore();

// Short-TTL in-memory cache for non-sensitive settings (invalidated immediately on updateSettings)
const SETTINGS_CACHE_TTL_MS = 15_000;
let settingsCache: { value: InnovationChallengeSettings; expiresAt: number } | null = null;

function invalidateSettingsCache(): void {
  settingsCache = null;
}

function defaultCoupons(): CouponRecord[] {
  return [
    {
      code: DEFAULT_COUPON_CODE,
      discountInr: DEFAULT_COUPON_DISCOUNT_INR,
      active: true,
      usageLimit: null,
      usedCount: 0,
      description: 'Flat ₹50 discount per team (final payable ₹150).',
      updatedAt: new Date().toISOString(),
      updatedBy: 'SYSTEM',
    },
  ];
}

function defaultSettings(): InnovationChallengeSettings {
  return {
    registrationOpen: true,
    pptSubmissionsOpen: true,
    pptMaxFileSizeMb: IC27_EVENT_META.defaultPptMaxFileSizeMb,
    round2DateLabel: 'To be announced',
    round2DurationLabel: 'To be announced',
    round2MeetUrl: '',
    round2DetailsLabel: 'Shortlisted teams present their solution to the evaluation panel via Google Meet.',
    resultsPublished: false,
    winners: [],
    participationCertificatesEnabled: true,
    rewardsSummary: IC27_EVENT_META.prizeHeadline,
    updatedAt: new Date().toISOString(),
    updatedBy: 'SYSTEM',
    schedulePhases: IC27_DEFAULT_SCHEDULE_PHASES,
  };
}

function createEmptyMemoryStore(): MemoryStore {
  return {
    registrations: [],
    otps: [],
    payments: [],
    emailOutbox: [],
    submissions: [],
    coupons: defaultCoupons(),
    auditLogs: [],
    counter: 0,
    settings: defaultSettings(),
  };
}

export function setInnovationChallengeMemoryMode(enabled: boolean): void {
  memoryModeEnabled = enabled;
  invalidateSettingsCache();
  if (enabled) {
    memoryStore = createEmptyMemoryStore();
  }
}

export function resetInnovationChallengeMemoryStore(): void {
  invalidateSettingsCache();
  memoryStore = createEmptyMemoryStore();
}

// =============================================================================
// Dedicated HACKNOVA 2027 PostgreSQL Connection (IC27_DATABASE_URL ONLY)
// Never falls back to shared Neon DATABASE_URL / POSTGRES_URL.
// =============================================================================
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ic27SqlClient: any = null;
let initializedIc27Url: string | null = null;
let initializedPoolerMode: 'transaction' | 'session' | 'direct' | 'local' | 'none' = 'none';
let schemaEnsured = false;

function getRawIc27DatabaseUrl(): string | null {
  const raw = process.env.IC27_DATABASE_URL?.trim() || '';
  if (!raw || raw === '[SENSITIVE]') return null;
  return raw;
}

function classifyIc27PoolerMode(rawUrl: string): 'transaction' | 'session' | 'direct' | 'local' {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || '5432';
  if (host === 'localhost' || host === '127.0.0.1' || rawUrl.includes('sslmode=disable')) {
    return 'local';
  }
  if (port === '6543') {
    return 'transaction';
  }
  if (host.endsWith('.pooler.supabase.com')) {
    return 'session';
  }
  return 'direct';
}

export function getIc27DatabaseStatus(): {
  mode: 'postgres' | 'memory' | 'json' | 'unconfigured';
  configured: boolean;
  poolerMode: 'transaction' | 'session' | 'direct' | 'local' | 'none';
  isNeonFallback: false;
} {
  if (memoryModeEnabled) {
    return { mode: 'memory', configured: true, poolerMode: 'none', isNeonFallback: false };
  }
  if (process.env.IC27_STORAGE_MODE === 'json') {
    return { mode: 'json', configured: true, poolerMode: 'none', isNeonFallback: false };
  }
  const raw = getRawIc27DatabaseUrl();
  if (!raw) {
    return { mode: 'unconfigured', configured: false, poolerMode: 'none', isNeonFallback: false };
  }
  try {
    return {
      mode: 'postgres',
      configured: true,
      poolerMode: classifyIc27PoolerMode(raw),
      isNeonFallback: false,
    };
  } catch {
    return { mode: 'unconfigured', configured: false, poolerMode: 'none', isNeonFallback: false };
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getIc27Sql(): any {
  const raw = getRawIc27DatabaseUrl();
  if (!raw) {
    throw new Error(
      'IC27_DATABASE_URL is not configured for HACKNOVA 2027. Refusing to fall back to shared Neon database.'
    );
  }
  if (ic27SqlClient && initializedIc27Url === raw) {
    return ic27SqlClient;
  }
  const poolerMode = classifyIc27PoolerMode(raw);
  const isLocal = poolerMode === 'local';
  const isTransactionPooler = poolerMode === 'transaction';

  ic27SqlClient = postgres(raw, {
    ssl: isLocal ? false : 'require',
    max: 5,
    idle_timeout: 20,
    connect_timeout: 15,
    prepare: isTransactionPooler ? false : true,
  });
  initializedIc27Url = raw;
  initializedPoolerMode = poolerMode;
  schemaEnsured = false;
  return ic27SqlClient;
}

export async function closeIc27Database(): Promise<void> {
  if (ic27SqlClient) {
    const client = ic27SqlClient;
    ic27SqlClient = null;
    initializedIc27Url = null;
    initializedPoolerMode = 'none';
    schemaEnsured = false;
    await client.end({ timeout: 5 });
  }
}

function shouldUsePostgres(): boolean {
  if (memoryModeEnabled) return false;
  if (process.env.IC27_STORAGE_MODE === 'json') return false;
  if (getRawIc27DatabaseUrl()) return true;
  if (process.env.VERCEL === '1' || process.env.NODE_ENV === 'production') {
    throw new Error(
      'IC27_DATABASE_URL is required for HACKNOVA 2027 in production. Refusing to fall back to Neon or read-only JSON.'
    );
  }
  return false;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getIc27Postgres(): Promise<any> {
  const sql = getIc27Sql();
  const skipRuntimeSchema =
    process.env.IC27_SKIP_RUNTIME_SCHEMA === 'true' ||
    (process.env.VERCEL === '1' && process.env.NODE_ENV === 'production');
  if (!skipRuntimeSchema && !schemaEnsured) {
    await ensureIc27Schema();
  }
  return sql;
}

export function getIc27PoolerMode(): string {
  return initializedPoolerMode;
}

export async function ensureIc27Schema(): Promise<void> {
  if (!shouldUsePostgres() || schemaEnsured) return;
  const sql = getIc27Sql();
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_settings (
      id VARCHAR(64) PRIMARY KEY,
      registration_open BOOLEAN NOT NULL DEFAULT true,
      ppt_submissions_open BOOLEAN NOT NULL DEFAULT true,
      ppt_max_file_size_mb SMALLINT NOT NULL DEFAULT 15,
      round2_date_label VARCHAR(160) NOT NULL DEFAULT 'To be announced',
      round2_duration_label VARCHAR(160) NOT NULL DEFAULT 'To be announced',
      round2_details_label TEXT NOT NULL DEFAULT 'Selected teams present their proposed solution to the evaluation panel.',
      schedule_phases JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by VARCHAR(255) NOT NULL DEFAULT 'SYSTEM'
    )
  `;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS ppt_submissions_open BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS ppt_max_file_size_mb SMALLINT NOT NULL DEFAULT 15`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS round2_date_label VARCHAR(160) NOT NULL DEFAULT 'To be announced'`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS round2_duration_label VARCHAR(160) NOT NULL DEFAULT 'To be announced'`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS round2_details_label TEXT NOT NULL DEFAULT 'Selected teams present their proposed solution to the evaluation panel.'`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS round2_meet_url TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS results_published BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS winners JSONB NOT NULL DEFAULT '[]'::jsonb`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS participation_certificates_enabled BOOLEAN NOT NULL DEFAULT true`;
  await sql`ALTER TABLE ic27_settings ADD COLUMN IF NOT EXISTS rewards_summary TEXT NOT NULL DEFAULT 'REWARDS WORTH APPROXIMATELY ₹28,000'`;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_coupons (
      code VARCHAR(64) PRIMARY KEY,
      discount_inr INTEGER NOT NULL CHECK (discount_inr >= 0),
      active BOOLEAN NOT NULL DEFAULT true,
      usage_limit INTEGER,
      used_count INTEGER NOT NULL DEFAULT 0,
      description TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by VARCHAR(255) NOT NULL DEFAULT 'SYSTEM'
    )
  `;
  await sql`
    INSERT INTO ic27_coupons (code, discount_inr, active, usage_limit, used_count, description, updated_by)
    VALUES ('BUILD50', 50, true, NULL, 0, 'Flat ₹50 discount per team (final payable ₹150).', 'SYSTEM')
    ON CONFLICT (code) DO NOTHING
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_counters (
      name VARCHAR(64) PRIMARY KEY,
      last_value INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`
    INSERT INTO ic27_counters (name, last_value)
    VALUES ('registration_code', 0)
    ON CONFLICT (name) DO NOTHING
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_registrations (
      id VARCHAR(255) PRIMARY KEY,
      registration_code VARCHAR(32) UNIQUE,
      session_token_hash VARCHAR(128) NOT NULL,
      team_name VARCHAR(160) NOT NULL,
      team_name_normalized VARCHAR(160) NOT NULL,
      theme_id VARCHAR(64) NOT NULL,
      project_title VARCHAR(200) NOT NULL DEFAULT '',
      project_description TEXT NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
      internal_fee_tier VARCHAR(48) NOT NULL DEFAULT 'UNCOMPUTED',
      fee_amount_inr INTEGER NOT NULL DEFAULT 0,
      fee_amount_paise INTEGER NOT NULL DEFAULT 0,
      currency VARCHAR(8) NOT NULL DEFAULT 'INR',
      approved_domain_match_count SMALLINT NOT NULL DEFAULT 0,
      payment_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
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
      submitted_at TIMESTAMPTZ,
      confirmed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_reg_code ON ic27_registrations(registration_code)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_reg_status ON ic27_registrations(status)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_reg_theme ON ic27_registrations(theme_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_reg_team_norm ON ic27_registrations(team_name_normalized)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_reg_created ON ic27_registrations(created_at DESC)`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS team_size SMALLINT NOT NULL DEFAULT 3`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS round1_status VARCHAR(32) NOT NULL DEFAULT 'NOT_SUBMITTED'`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS round2_status VARCHAR(32) NOT NULL DEFAULT 'NOT_QUALIFIED'`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS jury_score NUMERIC(6, 2)`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS jury_feedback TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS ppt_submitted_at TIMESTAMPTZ`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS ppt_file_name VARCHAR(255)`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS round2_qualified_at TIMESTAMPTZ`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS original_amount_inr INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS coupon_code VARCHAR(64)`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS discount_amount_inr INTEGER NOT NULL DEFAULT 0`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS rubric_scores JSONB`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS round2_rubric_scores JSONB`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS round2_score NUMERIC(6, 2)`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS round2_feedback TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS assigned_judge VARCHAR(255)`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS winner_rank SMALLINT`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS winner_label VARCHAR(160)`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS certificate_eligible BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS github_url TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS demo_url TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS aws_integration_acknowledged BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS aws_services JSONB NOT NULL DEFAULT '[]'::jsonb`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS aws_integration_verified BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE ic27_registrations ADD COLUMN IF NOT EXISTS aws_review_notes TEXT NOT NULL DEFAULT ''`;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_round1_submissions (
      id VARCHAR(255) PRIMARY KEY,
      registration_id VARCHAR(255) NOT NULL UNIQUE REFERENCES ic27_registrations(id) ON DELETE CASCADE,
      registration_code VARCHAR(32) NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(160) NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes > 0),
      storage_data_base64 TEXT NOT NULL,
      uploaded_by_email VARCHAR(255) NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status VARCHAR(32) NOT NULL DEFAULT 'SUBMITTED',
      jury_score NUMERIC(6, 2),
      jury_feedback TEXT NOT NULL DEFAULT '',
      reviewed_by VARCHAR(255),
      reviewed_at TIMESTAMPTZ,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS project_title VARCHAR(200) NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS project_description TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS github_url TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS demo_url TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS storage_provider VARCHAR(32) NOT NULL DEFAULT 'DB_INLINE'`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS s3_bucket VARCHAR(255)`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS s3_key TEXT`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS rubric_scores JSONB`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS round2_rubric_scores JSONB`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS round2_score NUMERIC(6, 2)`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS round2_feedback TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS assigned_judge VARCHAR(255)`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_services JSONB NOT NULL DEFAULT '[]'::jsonb`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_service_purposes JSONB NOT NULL DEFAULT '[]'::jsonb`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_integration_explanation TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_documentation TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_documentation_url TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_architecture_file JSONB`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_architecture_data_base64 TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_evidence_file JSONB`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_evidence_data_base64 TEXT NOT NULL DEFAULT ''`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_integration_verified BOOLEAN NOT NULL DEFAULT false`;
  await sql`ALTER TABLE ic27_round1_submissions ADD COLUMN IF NOT EXISTS aws_review_notes TEXT NOT NULL DEFAULT ''`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_r1_status ON ic27_round1_submissions(status)`;
  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_ic27_active_team_name
    ON ic27_registrations(team_name_normalized)
    WHERE status IN ('PAYMENT_PENDING', 'CONFIRMED', 'WAITLISTED')
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_participants (
      id VARCHAR(255) PRIMARY KEY,
      registration_id VARCHAR(255) NOT NULL REFERENCES ic27_registrations(id) ON DELETE CASCADE,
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
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_part_email ON ic27_participants(email)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_part_college ON ic27_participants(college)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_part_reg ON ic27_participants(registration_id)`;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_email_otps (
      id VARCHAR(255) PRIMARY KEY,
      registration_id VARCHAR(255) NOT NULL REFERENCES ic27_registrations(id) ON DELETE CASCADE,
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
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_otp_lookup ON ic27_email_otps(registration_id, participant_slot, email, created_at DESC)`;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_payment_transactions (
      id VARCHAR(255) PRIMARY KEY,
      registration_id VARCHAR(255) NOT NULL REFERENCES ic27_registrations(id) ON DELETE CASCADE,
      idempotency_key VARCHAR(128) NOT NULL UNIQUE,
      gateway VARCHAR(32) NOT NULL DEFAULT 'RAZORPAY',
      gateway_order_id VARCHAR(128) NOT NULL UNIQUE,
      gateway_payment_id VARCHAR(128) UNIQUE,
      gateway_signature VARCHAR(255),
      amount_paise INTEGER NOT NULL,
      currency VARCHAR(8) NOT NULL DEFAULT 'INR',
      status VARCHAR(32) NOT NULL DEFAULT 'ORDER_CREATED',
      failure_code VARCHAR(128),
      failure_description TEXT,
      webhook_event_id VARCHAR(128),
      webhook_verified_at TIMESTAMPTZ,
      raw_payload_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_pay_reg ON ic27_payment_transactions(registration_id)`;
  await sql`
    CREATE TABLE IF NOT EXISTS ic27_audit_logs (
      id VARCHAR(255) PRIMARY KEY,
      registration_id VARCHAR(255),
      action VARCHAR(120) NOT NULL,
      actor VARCHAR(255) NOT NULL,
      actor_type VARCHAR(24) NOT NULL DEFAULT 'SYSTEM',
      details TEXT NOT NULL DEFAULT '',
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      ip_address VARCHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_audit_reg ON ic27_audit_logs(registration_id)`;
  await sql`CREATE INDEX IF NOT EXISTS idx_ic27_audit_created ON ic27_audit_logs(created_at DESC)`;
  schemaEnsured = true;
}

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function toIsoNullable(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function clone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

function mapParticipantRow(row: Record<string, unknown>): InnovationParticipant {
  return {
    id: String(row.id),
    registrationId: String(row.registration_id),
    slot: Number(row.slot) as 1 | 2 | 3,
    role: row.role as 'LEADER' | 'MEMBER',
    fullName: String(row.full_name),
    email: String(row.email),
    emailDomain: String(row.email_domain),
    college: String(row.college),
    course: String(row.course),
    academicYear: String(row.academic_year),
    mobile: String(row.mobile || ''),
    emailVerified: Boolean(row.email_verified),
    emailVerifiedAt: toIsoNullable(row.email_verified_at),
    otpLastSentAt: toIsoNullable(row.otp_last_sent_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function parseRubricScores(val: unknown): JudgingRubricScores | null {
  if (!val || typeof val !== 'object') return null;
  const r = val as Record<string, unknown>;
  const nums = [r.innovation, r.technical, r.impact, r.presentation, r.documentation].map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return {
    innovation: nums[0],
    technical: nums[1],
    impact: nums[2],
    presentation: nums[3],
    documentation: nums[4],
  };
}

function mapCouponRow(row: Record<string, unknown>): CouponRecord {
  return {
    code: String(row.code).toUpperCase(),
    discountInr: Number(row.discount_inr || 0),
    active: Boolean(row.active),
    usageLimit: row.usage_limit === null || row.usage_limit === undefined ? null : Number(row.usage_limit),
    usedCount: Number(row.used_count || 0),
    description: String(row.description || ''),
    updatedAt: toIso(row.updated_at),
    updatedBy: String(row.updated_by || 'SYSTEM'),
  };
}

function normalizeLegacyRegistration(reg: InnovationRegistration): InnovationRegistration {
  const inferredSize = reg.participants.length === 2 ? 2 : 3;
  return {
    ...reg,
    teamSize: (reg.teamSize === 2 || reg.teamSize === 3 ? reg.teamSize : inferredSize) as TeamSize,
    originalAmountInr: typeof reg.originalAmountInr === 'number' ? reg.originalAmountInr : reg.feeAmountInr || 0,
    couponCode: reg.couponCode || null,
    discountAmountInr: typeof reg.discountAmountInr === 'number' ? reg.discountAmountInr : 0,
    round1Status: reg.round1Status || 'NOT_SUBMITTED',
    round2Status: reg.round2Status || 'NOT_QUALIFIED',
    rubricScores: reg.rubricScores || null,
    juryScore: typeof reg.juryScore === 'number' ? reg.juryScore : null,
    juryFeedback: reg.juryFeedback || '',
    round2RubricScores: reg.round2RubricScores || null,
    round2Score: typeof reg.round2Score === 'number' ? reg.round2Score : null,
    round2Feedback: reg.round2Feedback || '',
    assignedJudge: reg.assignedJudge || null,
    winnerRank: typeof reg.winnerRank === 'number' ? reg.winnerRank : null,
    winnerLabel: reg.winnerLabel || null,
    certificateEligible: Boolean(reg.certificateEligible),
    pptSubmittedAt: reg.pptSubmittedAt || null,
    pptFileName: reg.pptFileName || null,
    githubUrl: reg.githubUrl || '',
    demoUrl: reg.demoUrl || '',
    awsIntegrationAcknowledged: Boolean(reg.awsIntegrationAcknowledged),
    awsServices: Array.isArray(reg.awsServices) ? reg.awsServices : [],
    awsIntegrationVerified: Boolean(reg.awsIntegrationVerified),
    awsReviewNotes: reg.awsReviewNotes || '',
    round2QualifiedAt: reg.round2QualifiedAt || null,
  };
}

function mapRegistrationRow(
  row: Record<string, unknown>,
  participants: InnovationParticipant[]
): InnovationRegistration {
  const rawSize = Number(row.team_size);
  const teamSize: TeamSize = rawSize === 2 ? 2 : rawSize === 3 ? 3 : participants.length === 2 ? 2 : 3;
  const feeAmountInr = Number(row.fee_amount_inr || 0);
  return {
    id: String(row.id),
    registrationCode: row.registration_code ? String(row.registration_code) : null,
    sessionTokenHash: String(row.session_token_hash),
    teamName: String(row.team_name),
    teamNameNormalized: String(row.team_name_normalized),
    teamSize,
    themeId: row.theme_id as InnovationRegistration['themeId'],
    projectTitle: String(row.project_title || ''),
    projectDescription: String(row.project_description || ''),
    status: row.status as RegistrationStatus,
    internalFeeTier: row.internal_fee_tier as InnovationRegistration['internalFeeTier'],
    originalAmountInr:
      row.original_amount_inr !== null && row.original_amount_inr !== undefined
        ? Number(row.original_amount_inr)
        : feeAmountInr,
    couponCode: row.coupon_code ? String(row.coupon_code).toUpperCase() : null,
    discountAmountInr: Number(row.discount_amount_inr || 0),
    feeAmountInr,
    feeAmountPaise: Number(row.fee_amount_paise || 0),
    currency: 'INR',
    approvedDomainMatchCount: Number(row.approved_domain_match_count || 0),
    paymentStatus: row.payment_status as PaymentStatus,
    paymentGateway: row.payment_gateway ? String(row.payment_gateway) : null,
    latestGatewayOrderId: row.latest_gateway_order_id ? String(row.latest_gateway_order_id) : null,
    latestGatewayPaymentId: row.latest_gateway_payment_id ? String(row.latest_gateway_payment_id) : null,
    confirmationEmailStatus: (row.confirmation_email_status || 'NOT_SENT') as InnovationRegistration['confirmationEmailStatus'],
    confirmationEmailSentAt: toIsoNullable(row.confirmation_email_sent_at),
    receiptEmailStatus: (row.receipt_email_status || 'NOT_SENT') as InnovationRegistration['receiptEmailStatus'],
    receiptEmailSentAt: toIsoNullable(row.receipt_email_sent_at),
    adminNotes: String(row.admin_notes || ''),
    duplicateFlag: Boolean(row.duplicate_flag),
    duplicateFlagReason: String(row.duplicate_flag_reason || ''),
    ipAddress: String(row.ip_address || ''),
    round1Status: (row.round1_status || 'NOT_SUBMITTED') as Round1SubmissionStatus,
    round2Status: (row.round2_status || 'NOT_QUALIFIED') as Round2Status,
    rubricScores: parseRubricScores(row.rubric_scores),
    juryScore: row.jury_score !== null && row.jury_score !== undefined ? Number(row.jury_score) : null,
    juryFeedback: String(row.jury_feedback || ''),
    round2RubricScores: parseRubricScores(row.round2_rubric_scores),
    round2Score: row.round2_score !== null && row.round2_score !== undefined ? Number(row.round2_score) : null,
    round2Feedback: String(row.round2_feedback || ''),
    assignedJudge: row.assigned_judge ? String(row.assigned_judge) : null,
    winnerRank: row.winner_rank !== null && row.winner_rank !== undefined ? Number(row.winner_rank) : null,
    winnerLabel: row.winner_label ? String(row.winner_label) : null,
    certificateEligible: Boolean(row.certificate_eligible),
    pptSubmittedAt: toIsoNullable(row.ppt_submitted_at),
    pptFileName: row.ppt_file_name ? String(row.ppt_file_name) : null,
    githubUrl: String(row.github_url || ''),
    demoUrl: String(row.demo_url || ''),
    awsIntegrationAcknowledged: Boolean(row.aws_integration_acknowledged),
    awsServices: Array.isArray(row.aws_services) ? (row.aws_services as string[]) : [],
    awsIntegrationVerified: Boolean(row.aws_integration_verified),
    awsReviewNotes: String(row.aws_review_notes || ''),
    round2QualifiedAt: toIsoNullable(row.round2_qualified_at),
    submittedAt: toIsoNullable(row.submitted_at),
    confirmedAt: toIsoNullable(row.confirmed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    participants: participants.sort((a, b) => a.slot - b.slot),
  };
}

function parseAwsAssetMeta(val: unknown): AwsAssetMeta | null {
  if (!val || typeof val !== 'object') return null;
  const r = val as Record<string, unknown>;
  if (!r.fileName) return null;
  return {
    fileName: String(r.fileName),
    mimeType: String(r.mimeType || 'application/octet-stream'),
    sizeBytes: Number(r.sizeBytes || 0),
    storageProvider: r.storageProvider === 'S3' ? 'S3' : 'DB_INLINE',
    s3Bucket: r.s3Bucket ? String(r.s3Bucket) : null,
    s3Key: r.s3Key ? String(r.s3Key) : null,
  };
}

const STAGE_MARKER_PREFIX = '\n__IC27_STAGE__:';

export function stripStageMarker(val: string): string {
  if (!val) return '';
  const idx = val.indexOf(STAGE_MARKER_PREFIX);
  return idx >= 0 ? val.slice(0, idx) : val;
}

function getStagedSlice(val: string, uploadId: string): string | null {
  const marker = `${STAGE_MARKER_PREFIX}${uploadId}:`;
  const idx = val.indexOf(marker);
  if (idx < 0) return null;
  return val.slice(idx + marker.length);
}

function mapSubmissionRow(row: Record<string, unknown>, includeData: boolean): Round1SubmissionRecord {
  return {
    id: String(row.id),
    registrationId: String(row.registration_id),
    registrationCode: String(row.registration_code),
    projectTitle: String(row.project_title || ''),
    projectDescription: String(row.project_description || ''),
    githubUrl: String(row.github_url || ''),
    demoUrl: String(row.demo_url || ''),
    awsServices: Array.isArray(row.aws_services) ? (row.aws_services as string[]) : [],
    awsServicePurposes: Array.isArray(row.aws_service_purposes) ? (row.aws_service_purposes as AwsServiceEntry[]) : [],
    awsIntegrationExplanation: String(row.aws_integration_explanation || ''),
    awsDocumentation: String(row.aws_documentation || ''),
    awsDocumentationUrl: String(row.aws_documentation_url || ''),
    awsArchitectureFile: parseAwsAssetMeta(row.aws_architecture_file),
    awsArchitectureDataBase64: includeData ? stripStageMarker(String(row.aws_architecture_data_base64 || '')) : '',
    awsEvidenceFile: parseAwsAssetMeta(row.aws_evidence_file),
    awsEvidenceDataBase64: includeData ? stripStageMarker(String(row.aws_evidence_data_base64 || '')) : '',
    awsIntegrationVerified: Boolean(row.aws_integration_verified),
    awsReviewNotes: String(row.aws_review_notes || ''),
    fileName: String(row.file_name),
    mimeType: String(row.mime_type),
    sizeBytes: Number(row.size_bytes || 0),
    storageProvider: row.storage_provider === 'S3' ? 'S3' : 'DB_INLINE',
    s3Bucket: row.s3_bucket ? String(row.s3_bucket) : null,
    s3Key: row.s3_key ? String(row.s3_key) : null,
    storageDataBase64: includeData ? stripStageMarker(String(row.storage_data_base64 || '')) : '',
    uploadedByEmail: String(row.uploaded_by_email || ''),
    notes: String(row.notes || ''),
    status: (row.status || 'SUBMITTED') as Round1SubmissionStatus,
    rubricScores: parseRubricScores(row.rubric_scores),
    juryScore: row.jury_score !== null && row.jury_score !== undefined ? Number(row.jury_score) : null,
    juryFeedback: String(row.jury_feedback || ''),
    round2RubricScores: parseRubricScores(row.round2_rubric_scores),
    round2Score: row.round2_score !== null && row.round2_score !== undefined ? Number(row.round2_score) : null,
    round2Feedback: String(row.round2_feedback || ''),
    assignedJudge: row.assigned_judge ? String(row.assigned_judge) : null,
    reviewedBy: row.reviewed_by ? String(row.reviewed_by) : null,
    reviewedAt: toIsoNullable(row.reviewed_at),
    submittedAt: toIso(row.submitted_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapOtpRow(row: Record<string, unknown>): EmailOtpRecord {
  return {
    id: String(row.id),
    registrationId: String(row.registration_id),
    participantSlot: Number(row.participant_slot) as 1 | 2 | 3,
    email: String(row.email),
    otpHash: String(row.otp_hash),
    otpSalt: String(row.otp_salt),
    expiresAt: toIso(row.expires_at),
    resendAvailableAt: toIso(row.resend_available_at),
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 5),
    consumedAt: toIsoNullable(row.consumed_at),
    invalidatedAt: toIsoNullable(row.invalidated_at),
    deliveryStatus: (row.delivery_status || 'NOT_SENT') as EmailOtpRecord['deliveryStatus'],
    providerMessageId: row.provider_message_id ? String(row.provider_message_id) : null,
    createdAt: toIso(row.created_at),
  };
}

function mapPaymentRow(row: Record<string, unknown>): PaymentTransactionRecord {
  return {
    id: String(row.id),
    registrationId: String(row.registration_id),
    idempotencyKey: String(row.idempotency_key),
    gateway: 'RAZORPAY',
    gatewayOrderId: String(row.gateway_order_id),
    gatewayPaymentId: row.gateway_payment_id ? String(row.gateway_payment_id) : null,
    gatewaySignature: row.gateway_signature ? String(row.gateway_signature) : null,
    amountPaise: Number(row.amount_paise || 0),
    currency: 'INR',
    status: row.status as PaymentStatus,
    failureCode: row.failure_code ? String(row.failure_code) : null,
    failureDescription: row.failure_description ? String(row.failure_description) : null,
    webhookEventId: row.webhook_event_id ? String(row.webhook_event_id) : null,
    checkoutVerifiedAt: toIsoNullable(row.checkout_verified_at),
    webhookVerifiedAt: toIsoNullable(row.webhook_verified_at),
    rawPayloadMeta:
      row.raw_payload_meta && typeof row.raw_payload_meta === 'object'
        ? (row.raw_payload_meta as Record<string, unknown>)
        : {},
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapEmailOutboxRow(row: Record<string, unknown>): EmailOutboxRecord {
  return {
    id: String(row.id),
    idempotencyKey: String(row.idempotency_key),
    registrationId: String(row.registration_id),
    paymentOrderId: row.payment_order_id ? String(row.payment_order_id) : null,
    emailType: row.email_type as EmailOutboxType,
    status: row.status as EmailOutboxStatus,
    attempts: Number(row.attempts || 0),
    maxAttempts: Number(row.max_attempts || 5),
    nextAttemptAt: toIso(row.next_attempt_at),
    lockedAt: toIsoNullable(row.locked_at),
    sentAt: toIsoNullable(row.sent_at),
    lastError: row.last_error ? String(row.last_error) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function makeOutboxId(): string {
  return `ic27_outbox_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
}

function mapAuditRow(row: Record<string, unknown>): RegistrationAuditLog {
  return {
    id: String(row.id),
    registrationId: row.registration_id ? String(row.registration_id) : null,
    action: String(row.action),
    actor: String(row.actor),
    actorType: row.actor_type as RegistrationAuditLog['actorType'],
    details: String(row.details || ''),
    metadata:
      row.metadata && typeof row.metadata === 'object'
        ? (row.metadata as Record<string, unknown>)
        : {},
    ipAddress: String(row.ip_address || ''),
    createdAt: toIso(row.created_at),
  };
}

export function formatRegistrationCode(sequence: number): string {
  return `BFT27-${String(sequence).padStart(5, '0')}`;
}

export const innovationChallengeDb = {
  async listCoupons(): Promise<CouponRecord[]> {
    if (memoryModeEnabled) {
      return clone(memoryStore.coupons);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`SELECT * FROM ic27_coupons ORDER BY code ASC`;
      return rows.map(mapCouponRow);
    }
    const list = await readJsonFile<CouponRecord[]>(FILES.coupons, []);
    if (list.length === 0) {
      return defaultCoupons();
    }
    return list;
  },

  async getCouponByCode(code: string): Promise<CouponRecord | null> {
    const clean = code.trim().toUpperCase();
    if (!clean) return null;
    const all = await this.listCoupons();
    return all.find((c) => c.code.toUpperCase() === clean) || null;
  },

  async upsertCoupon(coupon: CouponRecord): Promise<CouponRecord> {
    const clean: CouponRecord = {
      ...coupon,
      code: coupon.code.trim().toUpperCase(),
      discountInr: Math.max(0, Math.round(coupon.discountInr)),
      usageLimit:
        coupon.usageLimit !== null && coupon.usageLimit !== undefined && coupon.usageLimit > 0
          ? Math.round(coupon.usageLimit)
          : null,
      usedCount: Math.max(0, Math.round(coupon.usedCount || 0)),
      updatedAt: new Date().toISOString(),
    };
    if (memoryModeEnabled) {
      const idx = memoryStore.coupons.findIndex((c) => c.code.toUpperCase() === clean.code);
      if (idx >= 0) memoryStore.coupons[idx] = clone(clean);
      else memoryStore.coupons.push(clone(clean));
      return clone(clean);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        INSERT INTO ic27_coupons (
          code, discount_inr, active, usage_limit, used_count, description, updated_at, updated_by
        ) VALUES (
          ${clean.code}, ${clean.discountInr}, ${clean.active}, ${clean.usageLimit},
          ${clean.usedCount}, ${clean.description}, ${clean.updatedAt}, ${clean.updatedBy}
        )
        ON CONFLICT (code) DO UPDATE SET
          discount_inr = EXCLUDED.discount_inr,
          active = EXCLUDED.active,
          usage_limit = EXCLUDED.usage_limit,
          used_count = EXCLUDED.used_count,
          description = EXCLUDED.description,
          updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by
      `;
      return clean;
    }
    return withCollectionLock(FILES.coupons, async () => {
      const list = await readJsonFile<CouponRecord[]>(FILES.coupons, defaultCoupons());
      const idx = list.findIndex((c) => c.code.toUpperCase() === clean.code);
      if (idx >= 0) list[idx] = clean;
      else list.push(clean);
      await writeJsonFile(FILES.coupons, list);
      return clean;
    });
  },

  async incrementCouponUsage(code: string): Promise<void> {
    const clean = code.trim().toUpperCase();
    if (!clean) return;
    if (memoryModeEnabled) {
      const found = memoryStore.coupons.find((c) => c.code.toUpperCase() === clean);
      if (found) {
        found.usedCount += 1;
        found.updatedAt = new Date().toISOString();
      }
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        UPDATE ic27_coupons
        SET used_count = used_count + 1, updated_at = CURRENT_TIMESTAMP
        WHERE code = ${clean}
      `;
      return;
    }
    await withCollectionLock(FILES.coupons, async () => {
      const list = await readJsonFile<CouponRecord[]>(FILES.coupons, defaultCoupons());
      const found = list.find((c) => c.code.toUpperCase() === clean);
      if (found) {
        found.usedCount += 1;
        found.updatedAt = new Date().toISOString();
        await writeJsonFile(FILES.coupons, list);
      }
    });
  },

  async getSettings(options?: { bypassCache?: boolean }): Promise<InnovationChallengeSettings> {
    if (memoryModeEnabled) {
      return clone(memoryStore.settings);
    }
    if (!options?.bypassCache && settingsCache && Date.now() < settingsCache.expiresAt) {
      return clone(settingsCache.value);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`SELECT * FROM ic27_settings WHERE id = 'default' LIMIT 1`;
      let resolved: InnovationChallengeSettings;
      if (rows.length > 0) {
        const d = defaultSettings();
        resolved = {
          registrationOpen: Boolean(rows[0].registration_open),
          pptSubmissionsOpen:
            rows[0].ppt_submissions_open === undefined ? d.pptSubmissionsOpen : Boolean(rows[0].ppt_submissions_open),
          pptMaxFileSizeMb:
            Number(rows[0].ppt_max_file_size_mb) >= 1 ? Number(rows[0].ppt_max_file_size_mb) : d.pptMaxFileSizeMb,
          round2DateLabel: String(rows[0].round2_date_label || d.round2DateLabel),
          round2DurationLabel: String(rows[0].round2_duration_label || d.round2DurationLabel),
          round2MeetUrl: String(rows[0].round2_meet_url || ''),
          round2DetailsLabel: String(rows[0].round2_details_label || d.round2DetailsLabel),
          resultsPublished: Boolean(rows[0].results_published),
          winners: Array.isArray(rows[0].winners) ? rows[0].winners : [],
          participationCertificatesEnabled:
            rows[0].participation_certificates_enabled === undefined
              ? true
              : Boolean(rows[0].participation_certificates_enabled),
          rewardsSummary: String(rows[0].rewards_summary || d.rewardsSummary),
          schedulePhases: Array.isArray(rows[0].schedule_phases) && rows[0].schedule_phases.length > 0
            ? rows[0].schedule_phases
            : IC27_DEFAULT_SCHEDULE_PHASES,
          updatedAt: toIso(rows[0].updated_at),
          updatedBy: String(rows[0].updated_by || 'SYSTEM'),
        };
      } else {
        resolved = defaultSettings();
      }
      settingsCache = { value: clone(resolved), expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS };
      return resolved;
    }
    const stored = await readJsonFile<Partial<InnovationChallengeSettings>>(FILES.settings, {});
    const d = defaultSettings();
    return {
      ...d,
      ...stored,
      winners: Array.isArray(stored.winners) ? stored.winners : [],
      schedulePhases:
        Array.isArray(stored.schedulePhases) && stored.schedulePhases.length > 0
          ? stored.schedulePhases
          : d.schedulePhases,
    };
  },

  async updateSettings(
    partial: Partial<
      Pick<
        InnovationChallengeSettings,
        | 'registrationOpen'
        | 'pptSubmissionsOpen'
        | 'pptMaxFileSizeMb'
        | 'round2DateLabel'
        | 'round2DurationLabel'
        | 'round2MeetUrl'
        | 'round2DetailsLabel'
        | 'resultsPublished'
        | 'winners'
        | 'participationCertificatesEnabled'
        | 'rewardsSummary'
        | 'schedulePhases'
      >
    >,
    updatedBy: string
  ): Promise<InnovationChallengeSettings> {
    const current = await this.getSettings();
    const maxMb =
      typeof partial.pptMaxFileSizeMb === 'number' && Number.isFinite(partial.pptMaxFileSizeMb)
        ? Math.min(50, Math.max(1, Math.round(partial.pptMaxFileSizeMb)))
        : current.pptMaxFileSizeMb;
    const next: InnovationChallengeSettings = {
      registrationOpen:
        typeof partial.registrationOpen === 'boolean'
          ? partial.registrationOpen
          : current.registrationOpen,
      pptSubmissionsOpen:
        typeof partial.pptSubmissionsOpen === 'boolean'
          ? partial.pptSubmissionsOpen
          : current.pptSubmissionsOpen,
      pptMaxFileSizeMb: maxMb,
      round2DateLabel:
        typeof partial.round2DateLabel === 'string' && partial.round2DateLabel.trim()
          ? partial.round2DateLabel.trim().slice(0, 160)
          : current.round2DateLabel,
      round2DurationLabel:
        typeof partial.round2DurationLabel === 'string' && partial.round2DurationLabel.trim()
          ? partial.round2DurationLabel.trim().slice(0, 160)
          : current.round2DurationLabel,
      round2MeetUrl:
        typeof partial.round2MeetUrl === 'string'
          ? partial.round2MeetUrl.trim().slice(0, 400)
          : current.round2MeetUrl,
      round2DetailsLabel:
        typeof partial.round2DetailsLabel === 'string' && partial.round2DetailsLabel.trim()
          ? partial.round2DetailsLabel.trim().slice(0, 600)
          : current.round2DetailsLabel,
      resultsPublished:
        typeof partial.resultsPublished === 'boolean'
          ? partial.resultsPublished
          : current.resultsPublished,
      winners: Array.isArray(partial.winners) ? partial.winners : current.winners,
      participationCertificatesEnabled:
        typeof partial.participationCertificatesEnabled === 'boolean'
          ? partial.participationCertificatesEnabled
          : current.participationCertificatesEnabled,
      rewardsSummary:
        typeof partial.rewardsSummary === 'string' && partial.rewardsSummary.trim()
          ? partial.rewardsSummary.trim().slice(0, 300)
          : current.rewardsSummary,
      schedulePhases: Array.isArray(partial.schedulePhases) && partial.schedulePhases.length > 0
        ? partial.schedulePhases
        : current.schedulePhases,
      updatedAt: new Date().toISOString(),
      updatedBy,
    };
    if (memoryModeEnabled) {
      memoryStore.settings = clone(next);
      return clone(next);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        INSERT INTO ic27_settings (
          id, registration_open, ppt_submissions_open, ppt_max_file_size_mb,
          round2_date_label, round2_duration_label, round2_meet_url, round2_details_label,
          results_published, winners, participation_certificates_enabled, rewards_summary,
          schedule_phases, updated_at, updated_by
        )
        VALUES (
          'default', ${next.registrationOpen}, ${next.pptSubmissionsOpen}, ${next.pptMaxFileSizeMb},
          ${next.round2DateLabel}, ${next.round2DurationLabel}, ${next.round2MeetUrl}, ${next.round2DetailsLabel},
          ${next.resultsPublished}, ${sql.json(next.winners)}, ${next.participationCertificatesEnabled}, ${next.rewardsSummary},
          ${sql.json(next.schedulePhases)}, ${next.updatedAt}, ${next.updatedBy}
        )
        ON CONFLICT (id) DO UPDATE SET
          registration_open = EXCLUDED.registration_open,
          ppt_submissions_open = EXCLUDED.ppt_submissions_open,
          ppt_max_file_size_mb = EXCLUDED.ppt_max_file_size_mb,
          round2_date_label = EXCLUDED.round2_date_label,
          round2_duration_label = EXCLUDED.round2_duration_label,
          round2_meet_url = EXCLUDED.round2_meet_url,
          round2_details_label = EXCLUDED.round2_details_label,
          results_published = EXCLUDED.results_published,
          winners = EXCLUDED.winners,
          participation_certificates_enabled = EXCLUDED.participation_certificates_enabled,
          rewards_summary = EXCLUDED.rewards_summary,
          schedule_phases = EXCLUDED.schedule_phases,
          updated_at = EXCLUDED.updated_at,
          updated_by = EXCLUDED.updated_by
      `;
      settingsCache = { value: clone(next), expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS };
      return next;
    }
    await withCollectionLock(FILES.settings, async () => {
      await writeJsonFile(FILES.settings, next);
    });
    invalidateSettingsCache();
    return next;
  },

  async allocateRegistrationCode(): Promise<string> {
    if (memoryModeEnabled) {
      memoryStore.counter += 1;
      return formatRegistrationCode(memoryStore.counter);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        INSERT INTO ic27_counters (name, last_value, updated_at)
        VALUES ('registration_code', 1, CURRENT_TIMESTAMP)
        ON CONFLICT (name) DO UPDATE
        SET last_value = ic27_counters.last_value + 1,
            updated_at = CURRENT_TIMESTAMP
        RETURNING last_value
      `;
      return formatRegistrationCode(Number(rows[0].last_value));
    }
    return withCollectionLock(FILES.counters, async () => {
      const data = await readJsonFile<{ registrationCode: number }>(FILES.counters, { registrationCode: 0 });
      const next = (data.registrationCode || 0) + 1;
      await writeJsonFile(FILES.counters, { registrationCode: next });
      return formatRegistrationCode(next);
    });
  },

  async createOrUpdateDraft(reg: InnovationRegistration): Promise<InnovationRegistration> {
    if (memoryModeEnabled) {
      const idx = memoryStore.registrations.findIndex((r) => r.id === reg.id);
      if (idx >= 0) {
        memoryStore.registrations[idx] = clone(reg);
      } else {
        memoryStore.registrations.push(clone(reg));
      }
      return clone(reg);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql.begin(async (tx: typeof sql) => {
        await tx`
          INSERT INTO ic27_registrations (
            id, registration_code, session_token_hash, team_name, team_name_normalized, team_size,
            theme_id, project_title, project_description, status,
            internal_fee_tier, original_amount_inr, coupon_code, discount_amount_inr,
            fee_amount_inr, fee_amount_paise, currency, approved_domain_match_count,
            payment_status, payment_gateway, latest_gateway_order_id, latest_gateway_payment_id,
            confirmation_email_status, confirmation_email_sent_at,
            receipt_email_status, receipt_email_sent_at,
            admin_notes, duplicate_flag, duplicate_flag_reason, ip_address,
            round1_status, round2_status, rubric_scores, jury_score, jury_feedback,
            round2_rubric_scores, round2_score, round2_feedback, assigned_judge,
            winner_rank, winner_label, certificate_eligible,
            ppt_submitted_at, ppt_file_name, github_url, demo_url,
            aws_integration_acknowledged, aws_services, aws_integration_verified, aws_review_notes,
            round2_qualified_at,
            submitted_at, confirmed_at, created_at, updated_at
          ) VALUES (
            ${reg.id}, ${reg.registrationCode}, ${reg.sessionTokenHash}, ${reg.teamName}, ${reg.teamNameNormalized}, ${reg.teamSize},
            ${reg.themeId}, ${reg.projectTitle}, ${reg.projectDescription}, ${reg.status},
            ${reg.internalFeeTier}, ${reg.originalAmountInr}, ${reg.couponCode}, ${reg.discountAmountInr},
            ${reg.feeAmountInr}, ${reg.feeAmountPaise}, ${reg.currency}, ${reg.approvedDomainMatchCount},
            ${reg.paymentStatus}, ${reg.paymentGateway}, ${reg.latestGatewayOrderId}, ${reg.latestGatewayPaymentId},
            ${reg.confirmationEmailStatus}, ${reg.confirmationEmailSentAt},
            ${reg.receiptEmailStatus}, ${reg.receiptEmailSentAt},
            ${reg.adminNotes}, ${reg.duplicateFlag}, ${reg.duplicateFlagReason}, ${reg.ipAddress},
            ${reg.round1Status}, ${reg.round2Status}, ${reg.rubricScores ? sql.json(reg.rubricScores) : null}, ${reg.juryScore}, ${reg.juryFeedback},
            ${reg.round2RubricScores ? sql.json(reg.round2RubricScores) : null}, ${reg.round2Score}, ${reg.round2Feedback}, ${reg.assignedJudge},
            ${reg.winnerRank}, ${reg.winnerLabel}, ${reg.certificateEligible},
            ${reg.pptSubmittedAt}, ${reg.pptFileName}, ${reg.githubUrl}, ${reg.demoUrl},
            ${reg.awsIntegrationAcknowledged}, ${sql.json(reg.awsServices || [])}, ${reg.awsIntegrationVerified}, ${reg.awsReviewNotes || ''},
            ${reg.round2QualifiedAt},
            ${reg.submittedAt}, ${reg.confirmedAt}, ${reg.createdAt}, ${reg.updatedAt}
          )
          ON CONFLICT (id) DO UPDATE SET
            registration_code = EXCLUDED.registration_code,
            team_name = EXCLUDED.team_name,
            team_name_normalized = EXCLUDED.team_name_normalized,
            team_size = EXCLUDED.team_size,
            theme_id = EXCLUDED.theme_id,
            project_title = EXCLUDED.project_title,
            project_description = EXCLUDED.project_description,
            status = EXCLUDED.status,
            internal_fee_tier = EXCLUDED.internal_fee_tier,
            original_amount_inr = EXCLUDED.original_amount_inr,
            coupon_code = EXCLUDED.coupon_code,
            discount_amount_inr = EXCLUDED.discount_amount_inr,
            fee_amount_inr = EXCLUDED.fee_amount_inr,
            fee_amount_paise = EXCLUDED.fee_amount_paise,
            approved_domain_match_count = EXCLUDED.approved_domain_match_count,
            payment_status = EXCLUDED.payment_status,
            payment_gateway = EXCLUDED.payment_gateway,
            latest_gateway_order_id = EXCLUDED.latest_gateway_order_id,
            latest_gateway_payment_id = EXCLUDED.latest_gateway_payment_id,
            confirmation_email_status = EXCLUDED.confirmation_email_status,
            confirmation_email_sent_at = EXCLUDED.confirmation_email_sent_at,
            receipt_email_status = EXCLUDED.receipt_email_status,
            receipt_email_sent_at = EXCLUDED.receipt_email_sent_at,
            admin_notes = EXCLUDED.admin_notes,
            duplicate_flag = EXCLUDED.duplicate_flag,
            duplicate_flag_reason = EXCLUDED.duplicate_flag_reason,
            round1_status = EXCLUDED.round1_status,
            round2_status = EXCLUDED.round2_status,
            rubric_scores = EXCLUDED.rubric_scores,
            jury_score = EXCLUDED.jury_score,
            jury_feedback = EXCLUDED.jury_feedback,
            round2_rubric_scores = EXCLUDED.round2_rubric_scores,
            round2_score = EXCLUDED.round2_score,
            round2_feedback = EXCLUDED.round2_feedback,
            assigned_judge = EXCLUDED.assigned_judge,
            winner_rank = EXCLUDED.winner_rank,
            winner_label = EXCLUDED.winner_label,
            certificate_eligible = EXCLUDED.certificate_eligible,
            ppt_submitted_at = EXCLUDED.ppt_submitted_at,
            ppt_file_name = EXCLUDED.ppt_file_name,
            github_url = EXCLUDED.github_url,
            demo_url = EXCLUDED.demo_url,
            aws_integration_acknowledged = EXCLUDED.aws_integration_acknowledged,
            aws_services = EXCLUDED.aws_services,
            aws_integration_verified = EXCLUDED.aws_integration_verified,
            aws_review_notes = EXCLUDED.aws_review_notes,
            round2_qualified_at = EXCLUDED.round2_qualified_at,
            submitted_at = EXCLUDED.submitted_at,
            confirmed_at = EXCLUDED.confirmed_at,
            updated_at = EXCLUDED.updated_at
        `;

        // Remove dangling slot 3 if a draft switches from 3 members to 2 members
        const keepSlots = reg.participants.map((p) => p.slot);
        await tx`
          DELETE FROM ic27_participants
          WHERE registration_id = ${reg.id}
            AND NOT (slot = ANY(${keepSlots}::smallint[]))
        `;

        for (const p of reg.participants) {
          await tx`
            INSERT INTO ic27_participants (
              id, registration_id, slot, role, full_name, email, email_domain,
              college, course, academic_year, mobile, email_verified, email_verified_at,
              otp_last_sent_at, created_at, updated_at
            ) VALUES (
              ${p.id}, ${reg.id}, ${p.slot}, ${p.role}, ${p.fullName}, ${p.email}, ${p.emailDomain},
              ${p.college}, ${p.course}, ${p.academicYear}, ${p.mobile}, ${p.emailVerified}, ${p.emailVerifiedAt},
              ${p.otpLastSentAt}, ${p.createdAt}, ${p.updatedAt}
            )
            ON CONFLICT (registration_id, slot) DO UPDATE SET
              role = EXCLUDED.role,
              full_name = EXCLUDED.full_name,
              email = EXCLUDED.email,
              email_domain = EXCLUDED.email_domain,
              college = EXCLUDED.college,
              course = EXCLUDED.course,
              academic_year = EXCLUDED.academic_year,
              mobile = EXCLUDED.mobile,
              email_verified = EXCLUDED.email_verified,
              email_verified_at = EXCLUDED.email_verified_at,
              otp_last_sent_at = EXCLUDED.otp_last_sent_at,
              updated_at = EXCLUDED.updated_at
          `;
        }
      });
      return reg;
    }
    return withCollectionLock(FILES.registrations, async () => {
      const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
      const idx = list.findIndex((r) => r.id === reg.id);
      if (idx >= 0) {
        list[idx] = reg;
      } else {
        list.push(reg);
      }
      await writeJsonFile(FILES.registrations, list);
      return reg;
    });
  },

  async getRegistrationById(id: string): Promise<InnovationRegistration | null> {
    if (memoryModeEnabled) {
      const found = memoryStore.registrations.find((r) => r.id === id);
      return found ? clone(found) : null;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const [rows, pRows] = await Promise.all([
        sql`SELECT * FROM ic27_registrations WHERE id = ${id} LIMIT 1`,
        sql`SELECT * FROM ic27_participants WHERE registration_id = ${id} ORDER BY slot ASC`,
      ]);
      if (rows.length === 0) return null;
      return mapRegistrationRow(rows[0], pRows.map(mapParticipantRow));
    }
    const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
    const found = list.find((r) => r.id === id);
    return found ? normalizeLegacyRegistration(found) : null;
  },

  async getRegistrationByCode(registrationCode: string): Promise<InnovationRegistration | null> {
    const clean = registrationCode.trim().toUpperCase();
    if (!clean) return null;
    if (memoryModeEnabled) {
      const found = memoryStore.registrations.find(
        (r) => (r.registrationCode || '').toUpperCase() === clean
      );
      return found ? clone(found) : null;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_registrations WHERE UPPER(registration_code) = ${clean} LIMIT 1
      `;
      if (rows.length === 0) return null;
      const id = String(rows[0].id);
      const pRows = await sql`SELECT * FROM ic27_participants WHERE registration_id = ${id} ORDER BY slot ASC`;
      return mapRegistrationRow(rows[0], pRows.map(mapParticipantRow));
    }
    const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
    const found = list.find((r) => (r.registrationCode || '').toUpperCase() === clean);
    return found ? normalizeLegacyRegistration(found) : null;
  },

  /**
   * Fast single-row status/admin-notes update without rewriting participant rows or opening a multi-RTT transaction.
   */
  async updateRegistrationStatusFields(params: {
    id: string;
    status: RegistrationStatus;
    adminNotes: string;
    confirmedAt: string | null;
    updatedAt: string;
  }): Promise<void> {
    if (memoryModeEnabled) {
      const found = memoryStore.registrations.find((r) => r.id === params.id);
      if (found) {
        found.status = params.status;
        found.adminNotes = params.adminNotes;
        found.confirmedAt = params.confirmedAt;
        found.updatedAt = params.updatedAt;
      }
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        UPDATE ic27_registrations
        SET status = ${params.status},
            admin_notes = ${params.adminNotes},
            confirmed_at = ${params.confirmedAt},
            updated_at = ${params.updatedAt}
        WHERE id = ${params.id}
      `;
      return;
    }
    await withCollectionLock(FILES.registrations, async () => {
      const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
      const idx = list.findIndex((r) => r.id === params.id);
      if (idx >= 0) {
        list[idx] = {
          ...list[idx],
          status: params.status,
          adminNotes: params.adminNotes,
          confirmedAt: params.confirmedAt,
          updatedAt: params.updatedAt,
        };
        await writeJsonFile(FILES.registrations, list);
      }
    });
  },

  async touchRegistrationActivity(id: string, updatedAt: string): Promise<boolean> {
    if (memoryModeEnabled) {
      const found = memoryStore.registrations.find(
        (r) => r.id === id && (r.status === 'DRAFT' || r.status === 'VERIFYING')
      );
      if (!found) return false;
      found.updatedAt = updatedAt;
      return true;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        UPDATE ic27_registrations
        SET updated_at = ${updatedAt}
        WHERE id = ${id}
          AND status IN ('DRAFT', 'VERIFYING')
        RETURNING id
      `;
      return rows.length > 0;
    }
    return withCollectionLock(FILES.registrations, async () => {
      const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
      const idx = list.findIndex(
        (r) => r.id === id && (r.status === 'DRAFT' || r.status === 'VERIFYING')
      );
      if (idx < 0) return false;
      list[idx] = { ...list[idx], updatedAt };
      await writeJsonFile(FILES.registrations, list);
      return true;
    });
  },

  async invalidateRegistrationSession(
    id: string,
    revokedTokenHash: string,
    updatedAt: string
  ): Promise<boolean> {
    if (memoryModeEnabled) {
      const found = memoryStore.registrations.find(
        (r) => r.id === id && (r.status === 'DRAFT' || r.status === 'VERIFYING')
      );
      if (!found) return false;
      found.sessionTokenHash = revokedTokenHash;
      found.updatedAt = updatedAt;
      return true;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        UPDATE ic27_registrations
        SET session_token_hash = ${revokedTokenHash},
            updated_at = ${updatedAt}
        WHERE id = ${id}
          AND status IN ('DRAFT', 'VERIFYING')
        RETURNING id
      `;
      return rows.length > 0;
    }
    return withCollectionLock(FILES.registrations, async () => {
      const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
      const idx = list.findIndex(
        (r) => r.id === id && (r.status === 'DRAFT' || r.status === 'VERIFYING')
      );
      if (idx < 0) return false;
      list[idx] = { ...list[idx], sessionTokenHash: revokedTokenHash, updatedAt };
      await writeJsonFile(FILES.registrations, list);
      return true;
    });
  },

  /**
   * Fast single-row Round 1 / Round 2 review update on ic27_registrations without touching participants.
   */
  async updateRoundReviewFields(reg: InnovationRegistration): Promise<void> {
    if (memoryModeEnabled) {
      const idx = memoryStore.registrations.findIndex((r) => r.id === reg.id);
      if (idx >= 0) memoryStore.registrations[idx] = clone(reg);
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        UPDATE ic27_registrations
        SET round1_status = ${reg.round1Status},
            round2_status = ${reg.round2Status},
            rubric_scores = ${reg.rubricScores ? sql.json(reg.rubricScores) : null},
            jury_score = ${reg.juryScore},
            jury_feedback = ${reg.juryFeedback},
            round2_rubric_scores = ${reg.round2RubricScores ? sql.json(reg.round2RubricScores) : null},
            round2_score = ${reg.round2Score},
            round2_feedback = ${reg.round2Feedback},
            assigned_judge = ${reg.assignedJudge},
            certificate_eligible = ${reg.certificateEligible},
            aws_integration_verified = ${reg.awsIntegrationVerified},
            aws_review_notes = ${reg.awsReviewNotes || ''},
            round2_qualified_at = ${reg.round2QualifiedAt},
            updated_at = ${reg.updatedAt}
        WHERE id = ${reg.id}
      `;
      return;
    }
    await withCollectionLock(FILES.registrations, async () => {
      const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
      const idx = list.findIndex((r) => r.id === reg.id);
      if (idx >= 0) {
        list[idx] = reg;
        await writeJsonFile(FILES.registrations, list);
      }
    });
  },

  /**
   * Fast single-row review update on ic27_round1_submissions without fetching or re-uploading base64 blobs.
   */
  async updateRound1SubmissionReview(params: {
    registrationId: string;
    status: Round1SubmissionStatus;
    rubricScores: JudgingRubricScores | null;
    juryScore: number | null;
    juryFeedback: string;
    round2RubricScores: JudgingRubricScores | null;
    round2Score: number | null;
    round2Feedback: string;
    assignedJudge: string | null;
    awsIntegrationVerified: boolean;
    awsReviewNotes: string;
    reviewedBy: string;
    reviewedAt: string;
    updatedAt: string;
  }): Promise<void> {
    if (memoryModeEnabled) {
      const s = memoryStore.submissions.find((item) => item.registrationId === params.registrationId);
      if (s) {
        s.status = params.status;
        s.rubricScores = params.rubricScores ? clone(params.rubricScores) : null;
        s.juryScore = params.juryScore;
        s.juryFeedback = params.juryFeedback;
        s.round2RubricScores = params.round2RubricScores ? clone(params.round2RubricScores) : null;
        s.round2Score = params.round2Score;
        s.round2Feedback = params.round2Feedback;
        s.assignedJudge = params.assignedJudge;
        s.awsIntegrationVerified = params.awsIntegrationVerified;
        s.awsReviewNotes = params.awsReviewNotes;
        s.reviewedBy = params.reviewedBy;
        s.reviewedAt = params.reviewedAt;
        s.updatedAt = params.updatedAt;
      }
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        UPDATE ic27_round1_submissions
        SET status = ${params.status},
            rubric_scores = ${params.rubricScores ? sql.json(params.rubricScores) : null},
            jury_score = ${params.juryScore},
            jury_feedback = ${params.juryFeedback},
            round2_rubric_scores = ${params.round2RubricScores ? sql.json(params.round2RubricScores) : null},
            round2_score = ${params.round2Score},
            round2_feedback = ${params.round2Feedback},
            assigned_judge = ${params.assignedJudge},
            aws_integration_verified = ${params.awsIntegrationVerified},
            aws_review_notes = ${params.awsReviewNotes},
            reviewed_by = ${params.reviewedBy},
            reviewed_at = ${params.reviewedAt},
            updated_at = ${params.updatedAt}
        WHERE registration_id = ${params.registrationId}
      `;
      return;
    }
    await withCollectionLock(FILES.submissions, async () => {
      const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
      const idx = list.findIndex((item) => item.registrationId === params.registrationId);
      if (idx >= 0) {
        list[idx] = {
          ...list[idx],
          status: params.status,
          rubricScores: params.rubricScores,
          juryScore: params.juryScore,
          juryFeedback: params.juryFeedback,
          round2RubricScores: params.round2RubricScores,
          round2Score: params.round2Score,
          round2Feedback: params.round2Feedback,
          assignedJudge: params.assignedJudge,
          awsIntegrationVerified: params.awsIntegrationVerified,
          awsReviewNotes: params.awsReviewNotes,
          reviewedBy: params.reviewedBy,
          reviewedAt: params.reviewedAt,
          updatedAt: params.updatedAt,
        };
        await writeJsonFile(FILES.submissions, list);
      }
    });
  },

  async saveRound1Submission(sub: Round1SubmissionRecord): Promise<Round1SubmissionRecord> {
    if (memoryModeEnabled) {
      const idx = memoryStore.submissions.findIndex((s) => s.registrationId === sub.registrationId);
      if (idx >= 0) memoryStore.submissions[idx] = clone(sub);
      else memoryStore.submissions.push(clone(sub));
      return clone(sub);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        INSERT INTO ic27_round1_submissions (
          id, registration_id, registration_code, project_title, project_description, github_url, demo_url,
          aws_services, aws_service_purposes, aws_integration_explanation, aws_documentation, aws_documentation_url,
          aws_architecture_file, aws_architecture_data_base64, aws_evidence_file, aws_evidence_data_base64,
          aws_integration_verified, aws_review_notes,
          file_name, mime_type, size_bytes, storage_provider, s3_bucket, s3_key,
          storage_data_base64, uploaded_by_email, notes, status,
          rubric_scores, jury_score, jury_feedback,
          round2_rubric_scores, round2_score, round2_feedback, assigned_judge,
          reviewed_by, reviewed_at, submitted_at, updated_at
        ) VALUES (
          ${sub.id}, ${sub.registrationId}, ${sub.registrationCode}, ${sub.projectTitle}, ${sub.projectDescription}, ${sub.githubUrl}, ${sub.demoUrl},
          ${sql.json(sub.awsServices || [])}, ${sql.json(sub.awsServicePurposes || [])}, ${sub.awsIntegrationExplanation || ''}, ${sub.awsDocumentation || ''}, ${sub.awsDocumentationUrl || ''},
          ${sub.awsArchitectureFile ? sql.json(sub.awsArchitectureFile) : null}, ${sub.awsArchitectureDataBase64 || ''}, ${sub.awsEvidenceFile ? sql.json(sub.awsEvidenceFile) : null}, ${sub.awsEvidenceDataBase64 || ''},
          ${Boolean(sub.awsIntegrationVerified)}, ${sub.awsReviewNotes || ''},
          ${sub.fileName}, ${sub.mimeType}, ${sub.sizeBytes}, ${sub.storageProvider}, ${sub.s3Bucket}, ${sub.s3Key},
          ${sub.storageDataBase64}, ${sub.uploadedByEmail}, ${sub.notes}, ${sub.status},
          ${sub.rubricScores ? sql.json(sub.rubricScores) : null}, ${sub.juryScore}, ${sub.juryFeedback},
          ${sub.round2RubricScores ? sql.json(sub.round2RubricScores) : null}, ${sub.round2Score}, ${sub.round2Feedback}, ${sub.assignedJudge},
          ${sub.reviewedBy}, ${sub.reviewedAt}, ${sub.submittedAt}, ${sub.updatedAt}
        )
        ON CONFLICT (registration_id) DO UPDATE SET
          project_title = EXCLUDED.project_title,
          project_description = EXCLUDED.project_description,
          github_url = EXCLUDED.github_url,
          demo_url = EXCLUDED.demo_url,
          aws_services = EXCLUDED.aws_services,
          aws_service_purposes = EXCLUDED.aws_service_purposes,
          aws_integration_explanation = EXCLUDED.aws_integration_explanation,
          aws_documentation = EXCLUDED.aws_documentation,
          aws_documentation_url = EXCLUDED.aws_documentation_url,
          aws_architecture_file = EXCLUDED.aws_architecture_file,
          aws_architecture_data_base64 = EXCLUDED.aws_architecture_data_base64,
          aws_evidence_file = EXCLUDED.aws_evidence_file,
          aws_evidence_data_base64 = EXCLUDED.aws_evidence_data_base64,
          aws_integration_verified = EXCLUDED.aws_integration_verified,
          aws_review_notes = EXCLUDED.aws_review_notes,
          file_name = EXCLUDED.file_name,
          mime_type = EXCLUDED.mime_type,
          size_bytes = EXCLUDED.size_bytes,
          storage_provider = EXCLUDED.storage_provider,
          s3_bucket = EXCLUDED.s3_bucket,
          s3_key = EXCLUDED.s3_key,
          storage_data_base64 = EXCLUDED.storage_data_base64,
          uploaded_by_email = EXCLUDED.uploaded_by_email,
          notes = EXCLUDED.notes,
          status = EXCLUDED.status,
          rubric_scores = EXCLUDED.rubric_scores,
          jury_score = EXCLUDED.jury_score,
          jury_feedback = EXCLUDED.jury_feedback,
          round2_rubric_scores = EXCLUDED.round2_rubric_scores,
          round2_score = EXCLUDED.round2_score,
          round2_feedback = EXCLUDED.round2_feedback,
          assigned_judge = EXCLUDED.assigned_judge,
          reviewed_by = EXCLUDED.reviewed_by,
          reviewed_at = EXCLUDED.reviewed_at,
          submitted_at = EXCLUDED.submitted_at,
          updated_at = EXCLUDED.updated_at
      `;
      return sub;
    }
    return withCollectionLock(FILES.submissions, async () => {
      const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
      const idx = list.findIndex((s) => s.registrationId === sub.registrationId);
      if (idx >= 0) list[idx] = sub;
      else list.push(sub);
      await writeJsonFile(FILES.submissions, list);
      return sub;
    });
  },

  async getRound1Submission(
    registrationId: string,
    includeData = false
  ): Promise<Round1SubmissionRecord | null> {
    if (memoryModeEnabled) {
      const found = memoryStore.submissions.find((s) => s.registrationId === registrationId);
      if (!found) return null;
      return includeData
        ? {
            ...clone(found),
            storageDataBase64: stripStageMarker(found.storageDataBase64),
            awsArchitectureDataBase64: stripStageMarker(found.awsArchitectureDataBase64),
            awsEvidenceDataBase64: stripStageMarker(found.awsEvidenceDataBase64),
          }
        : { ...clone(found), storageDataBase64: '', awsArchitectureDataBase64: '', awsEvidenceDataBase64: '' };
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = includeData
        ? await sql`SELECT * FROM ic27_round1_submissions WHERE registration_id = ${registrationId} LIMIT 1`
        : await sql`
            SELECT id, registration_id, registration_code, project_title, project_description, github_url, demo_url,
                   aws_services, aws_service_purposes, aws_integration_explanation, aws_documentation, aws_documentation_url,
                   aws_architecture_file, aws_evidence_file, aws_integration_verified, aws_review_notes,
                   file_name, mime_type, size_bytes, storage_provider, s3_bucket, s3_key,
                   uploaded_by_email, notes, status, rubric_scores, jury_score, jury_feedback,
                   round2_rubric_scores, round2_score, round2_feedback, assigned_judge,
                   reviewed_by, reviewed_at, submitted_at, updated_at
            FROM ic27_round1_submissions
            WHERE registration_id = ${registrationId}
            LIMIT 1
          `;
      return rows.length > 0 ? mapSubmissionRow(rows[0], includeData) : null;
    }
    const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
    const found = list.find((s) => s.registrationId === registrationId);
    if (!found) return null;
    return includeData
      ? found
      : { ...found, storageDataBase64: '', awsArchitectureDataBase64: '', awsEvidenceDataBase64: '' };
  },

  async listRound1SubmissionsMeta(): Promise<Round1SubmissionMeta[]> {
    const stripData = (s: Round1SubmissionRecord): Round1SubmissionMeta => ({
      id: s.id,
      registrationId: s.registrationId,
      registrationCode: s.registrationCode,
      projectTitle: s.projectTitle || '',
      projectDescription: s.projectDescription || '',
      githubUrl: s.githubUrl || '',
      demoUrl: s.demoUrl || '',
      awsServices: Array.isArray(s.awsServices) ? s.awsServices : [],
      awsServicePurposes: Array.isArray(s.awsServicePurposes) ? s.awsServicePurposes : [],
      awsIntegrationExplanation: s.awsIntegrationExplanation || '',
      awsDocumentation: s.awsDocumentation || '',
      awsDocumentationUrl: s.awsDocumentationUrl || '',
      awsArchitectureFile: s.awsArchitectureFile || null,
      awsEvidenceFile: s.awsEvidenceFile || null,
      awsIntegrationVerified: Boolean(s.awsIntegrationVerified),
      awsReviewNotes: s.awsReviewNotes || '',
      fileName: s.fileName,
      mimeType: s.mimeType,
      sizeBytes: s.sizeBytes,
      storageProvider: s.storageProvider || 'DB_INLINE',
      s3Bucket: s.s3Bucket || null,
      s3Key: s.s3Key || null,
      uploadedByEmail: s.uploadedByEmail,
      notes: s.notes,
      status: s.status,
      rubricScores: s.rubricScores || null,
      juryScore: s.juryScore,
      juryFeedback: s.juryFeedback,
      round2RubricScores: s.round2RubricScores || null,
      round2Score: s.round2Score ?? null,
      round2Feedback: s.round2Feedback || '',
      assignedJudge: s.assignedJudge || null,
      reviewedBy: s.reviewedBy,
      reviewedAt: s.reviewedAt,
      submittedAt: s.submittedAt,
      updatedAt: s.updatedAt,
    });
    if (memoryModeEnabled) {
      return memoryStore.submissions
        .filter((s) => s.status !== 'NOT_SUBMITTED')
        .map((s) => stripData(clone(s)));
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT id, registration_id, registration_code, project_title, project_description, github_url, demo_url,
               aws_services, aws_service_purposes, aws_integration_explanation, aws_documentation, aws_documentation_url,
               aws_architecture_file, aws_evidence_file, aws_integration_verified, aws_review_notes,
               file_name, mime_type, size_bytes, storage_provider, s3_bucket, s3_key,
               uploaded_by_email, notes, status, rubric_scores, jury_score, jury_feedback,
               round2_rubric_scores, round2_score, round2_feedback, assigned_judge,
               reviewed_by, reviewed_at, submitted_at, updated_at
        FROM ic27_round1_submissions
        WHERE status <> 'NOT_SUBMITTED'
        ORDER BY submitted_at DESC
      `;
      return rows.map((r: Record<string, unknown>) => stripData(mapSubmissionRow(r, false)));
    }
    const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
    return list.filter((s) => s.status !== 'NOT_SUBMITTED').map(stripData);
  },

  /**
   * Initializes a zero-schema-change staged chunked upload in ic27_round1_submissions.
   * Permanently refuses to modify or stage over any already-submitted row (status <> 'NOT_SUBMITTED').
   */
  async initRound1ChunkedUpload(params: {
    id: string;
    registrationId: string;
    registrationCode: string;
    uploadId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedByEmail: string;
    hasArchitecture: boolean;
    hasEvidence: boolean;
    now: string;
  }): Promise<'OK' | 'LOCKED'> {
    const marker = `${STAGE_MARKER_PREFIX}${params.uploadId}:`;
    if (memoryModeEnabled) {
      const existing = memoryStore.submissions.find((s) => s.registrationId === params.registrationId);
      if (existing) {
        if (existing.status !== 'NOT_SUBMITTED') return 'LOCKED';
        existing.storageDataBase64 = stripStageMarker(existing.storageDataBase64) + marker;
        if (params.hasArchitecture) {
          existing.awsArchitectureDataBase64 = stripStageMarker(existing.awsArchitectureDataBase64) + marker;
        }
        if (params.hasEvidence) {
          existing.awsEvidenceDataBase64 = stripStageMarker(existing.awsEvidenceDataBase64) + marker;
        }
      } else {
        memoryStore.submissions.push({
          id: params.id,
          registrationId: params.registrationId,
          registrationCode: params.registrationCode,
          projectTitle: '',
          projectDescription: '',
          githubUrl: '',
          demoUrl: '',
          awsServices: [],
          awsServicePurposes: [],
          awsIntegrationExplanation: '',
          awsDocumentation: '',
          awsDocumentationUrl: '',
          awsArchitectureFile: null,
          awsArchitectureDataBase64: params.hasArchitecture ? marker : '',
          awsEvidenceFile: null,
          awsEvidenceDataBase64: params.hasEvidence ? marker : '',
          awsIntegrationVerified: false,
          awsReviewNotes: '',
          fileName: params.fileName,
          mimeType: params.mimeType,
          sizeBytes: Math.max(1, params.sizeBytes),
          storageProvider: 'DB_INLINE',
          s3Bucket: null,
          s3Key: null,
          storageDataBase64: marker,
          uploadedByEmail: params.uploadedByEmail,
          notes: '',
          status: 'NOT_SUBMITTED',
          rubricScores: null,
          juryScore: null,
          juryFeedback: '',
          round2RubricScores: null,
          round2Score: null,
          round2Feedback: '',
          assignedJudge: null,
          reviewedBy: null,
          reviewedAt: null,
          submittedAt: params.now,
          updatedAt: params.now,
        });
      }
      return 'OK';
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const existingRows = await sql`
        SELECT id, status FROM ic27_round1_submissions
        WHERE registration_id = ${params.registrationId}
        LIMIT 1
      `;
      if (existingRows.length > 0) {
        if (String(existingRows[0].status) !== 'NOT_SUBMITTED') return 'LOCKED';
        const updated = await sql`
          UPDATE ic27_round1_submissions
          SET storage_data_base64 = split_part(storage_data_base64, ${STAGE_MARKER_PREFIX}, 1) || ${marker},
              aws_architecture_data_base64 = CASE
                WHEN ${params.hasArchitecture} THEN split_part(aws_architecture_data_base64, ${STAGE_MARKER_PREFIX}, 1) || ${marker}
                ELSE split_part(aws_architecture_data_base64, ${STAGE_MARKER_PREFIX}, 1)
              END,
              aws_evidence_data_base64 = CASE
                WHEN ${params.hasEvidence} THEN split_part(aws_evidence_data_base64, ${STAGE_MARKER_PREFIX}, 1) || ${marker}
                ELSE split_part(aws_evidence_data_base64, ${STAGE_MARKER_PREFIX}, 1)
              END
          WHERE registration_id = ${params.registrationId}
            AND status = 'NOT_SUBMITTED'
          RETURNING id
        `;
        return updated.length > 0 ? 'OK' : 'LOCKED';
      }
      await sql`
        INSERT INTO ic27_round1_submissions (
          id, registration_id, registration_code, file_name, mime_type, size_bytes,
          storage_provider, storage_data_base64,
          aws_architecture_data_base64, aws_evidence_data_base64,
          uploaded_by_email, status, submitted_at, updated_at
        ) VALUES (
          ${params.id}, ${params.registrationId}, ${params.registrationCode},
          ${params.fileName}, ${params.mimeType}, ${Math.max(1, params.sizeBytes)},
          'DB_INLINE', ${marker},
          ${params.hasArchitecture ? marker : ''}, ${params.hasEvidence ? marker : ''},
          ${params.uploadedByEmail}, 'NOT_SUBMITTED', ${params.now}, ${params.now}
        )
      `;
      return 'OK';
    }
    return withCollectionLock(FILES.submissions, async () => {
      const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
      const existing = list.find((s) => s.registrationId === params.registrationId);
      if (existing) {
        if (existing.status !== 'NOT_SUBMITTED') return 'LOCKED';
        existing.storageDataBase64 = stripStageMarker(existing.storageDataBase64) + marker;
        if (params.hasArchitecture) {
          existing.awsArchitectureDataBase64 = stripStageMarker(existing.awsArchitectureDataBase64) + marker;
        }
        if (params.hasEvidence) {
          existing.awsEvidenceDataBase64 = stripStageMarker(existing.awsEvidenceDataBase64) + marker;
        }
      } else {
        list.push({
          id: params.id,
          registrationId: params.registrationId,
          registrationCode: params.registrationCode,
          projectTitle: '',
          projectDescription: '',
          githubUrl: '',
          demoUrl: '',
          awsServices: [],
          awsServicePurposes: [],
          awsIntegrationExplanation: '',
          awsDocumentation: '',
          awsDocumentationUrl: '',
          awsArchitectureFile: null,
          awsArchitectureDataBase64: params.hasArchitecture ? marker : '',
          awsEvidenceFile: null,
          awsEvidenceDataBase64: params.hasEvidence ? marker : '',
          awsIntegrationVerified: false,
          awsReviewNotes: '',
          fileName: params.fileName,
          mimeType: params.mimeType,
          sizeBytes: Math.max(1, params.sizeBytes),
          storageProvider: 'DB_INLINE',
          s3Bucket: null,
          s3Key: null,
          storageDataBase64: marker,
          uploadedByEmail: params.uploadedByEmail,
          notes: '',
          status: 'NOT_SUBMITTED',
          rubricScores: null,
          juryScore: null,
          juryFeedback: '',
          round2RubricScores: null,
          round2Score: null,
          round2Feedback: '',
          assignedJudge: null,
          reviewedBy: null,
          reviewedAt: null,
          submittedAt: params.now,
          updatedAt: params.now,
        });
      }
      await writeJsonFile(FILES.submissions, list);
      return 'OK';
    });
  },

  /**
   * Idempotently appends one base64 chunk to the staged asset column matching uploadId.
   */
  async appendRound1UploadChunk(params: {
    registrationId: string;
    uploadId: string;
    asset: 'ppt' | 'architecture' | 'evidence';
    expectedOffset: number;
    chunkBase64: string;
    maxBase64Length: number;
  }): Promise<'APPENDED' | 'ALREADY_RECEIVED' | 'CONFLICT' | 'EXPIRED' | 'TOO_LARGE'> {
    const marker = `${STAGE_MARKER_PREFIX}${params.uploadId}:`;
    const colKey =
      params.asset === 'architecture'
        ? 'awsArchitectureDataBase64'
        : params.asset === 'evidence'
          ? 'awsEvidenceDataBase64'
          : 'storageDataBase64';

    if (memoryModeEnabled) {
      const sub = memoryStore.submissions.find((s) => s.registrationId === params.registrationId);
      if (!sub) return 'EXPIRED';
      const staged = getStagedSlice(sub[colKey], params.uploadId);
      if (staged === null) return 'EXPIRED';
      if (staged.length === params.expectedOffset) {
        if (staged.length + params.chunkBase64.length > params.maxBase64Length) return 'TOO_LARGE';
        sub[colKey] = `${sub[colKey]}${params.chunkBase64}`;
        return 'APPENDED';
      }
      if (staged.length >= params.expectedOffset + params.chunkBase64.length) {
        return 'ALREADY_RECEIVED';
      }
      return 'CONFLICT';
    }

    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const applyFor = async (colSql: 'storage_data_base64' | 'aws_architecture_data_base64' | 'aws_evidence_data_base64') => {
        const meta =
          colSql === 'aws_architecture_data_base64'
            ? await sql`
                SELECT strpos(aws_architecture_data_base64, ${marker}) AS pos,
                       length(split_part(aws_architecture_data_base64, ${marker}, 2)) AS staged_len
                FROM ic27_round1_submissions
                WHERE registration_id = ${params.registrationId}
                LIMIT 1
              `
            : colSql === 'aws_evidence_data_base64'
              ? await sql`
                  SELECT strpos(aws_evidence_data_base64, ${marker}) AS pos,
                         length(split_part(aws_evidence_data_base64, ${marker}, 2)) AS staged_len
                  FROM ic27_round1_submissions
                  WHERE registration_id = ${params.registrationId}
                  LIMIT 1
                `
              : await sql`
                  SELECT strpos(storage_data_base64, ${marker}) AS pos,
                         length(split_part(storage_data_base64, ${marker}, 2)) AS staged_len
                  FROM ic27_round1_submissions
                  WHERE registration_id = ${params.registrationId}
                  LIMIT 1
                `;
        if (meta.length === 0 || Number(meta[0].pos || 0) <= 0) return 'EXPIRED';
        const stagedLen = Number(meta[0].staged_len || 0);
        if (stagedLen >= params.expectedOffset + params.chunkBase64.length) return 'ALREADY_RECEIVED';
        if (stagedLen !== params.expectedOffset) return 'CONFLICT';
        if (stagedLen + params.chunkBase64.length > params.maxBase64Length) return 'TOO_LARGE';

        const updated =
          colSql === 'aws_architecture_data_base64'
            ? await sql`
                UPDATE ic27_round1_submissions
                SET aws_architecture_data_base64 = aws_architecture_data_base64 || ${params.chunkBase64}
                WHERE registration_id = ${params.registrationId}
                  AND strpos(aws_architecture_data_base64, ${marker}) > 0
                  AND length(split_part(aws_architecture_data_base64, ${marker}, 2)) = ${params.expectedOffset}
                RETURNING id
              `
            : colSql === 'aws_evidence_data_base64'
              ? await sql`
                  UPDATE ic27_round1_submissions
                  SET aws_evidence_data_base64 = aws_evidence_data_base64 || ${params.chunkBase64}
                  WHERE registration_id = ${params.registrationId}
                    AND strpos(aws_evidence_data_base64, ${marker}) > 0
                    AND length(split_part(aws_evidence_data_base64, ${marker}, 2)) = ${params.expectedOffset}
                  RETURNING id
                `
              : await sql`
                  UPDATE ic27_round1_submissions
                  SET storage_data_base64 = storage_data_base64 || ${params.chunkBase64}
                  WHERE registration_id = ${params.registrationId}
                    AND strpos(storage_data_base64, ${marker}) > 0
                    AND length(split_part(storage_data_base64, ${marker}, 2)) = ${params.expectedOffset}
                  RETURNING id
                `;
        return updated.length > 0 ? 'APPENDED' : 'CONFLICT';
      };

      const colSql =
        params.asset === 'architecture'
          ? 'aws_architecture_data_base64'
          : params.asset === 'evidence'
            ? 'aws_evidence_data_base64'
            : 'storage_data_base64';
      return applyFor(colSql);
    }

    return withCollectionLock(FILES.submissions, async () => {
      const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
      const sub = list.find((s) => s.registrationId === params.registrationId);
      if (!sub) return 'EXPIRED';
      const staged = getStagedSlice(sub[colKey], params.uploadId);
      if (staged === null) return 'EXPIRED';
      if (staged.length === params.expectedOffset) {
        if (staged.length + params.chunkBase64.length > params.maxBase64Length) return 'TOO_LARGE';
        sub[colKey] = `${sub[colKey]}${params.chunkBase64}`;
        await writeJsonFile(FILES.submissions, list);
        return 'APPENDED';
      }
      if (staged.length >= params.expectedOffset + params.chunkBase64.length) {
        return 'ALREADY_RECEIVED';
      }
      return 'CONFLICT';
    });
  },

  /**
   * Reads only the staged head (64 base64 chars), total base64 length, and tail padding
   * so magic bytes and exact decoded byte counts can be validated without pulling 18 MB into RAM.
   */
  async getRound1StagedAssetHeads(params: {
    registrationId: string;
    uploadId: string;
  }): Promise<{
    ppt: { present: boolean; headBase64: string; b64Len: number; tail: string };
    architecture: { present: boolean; headBase64: string; b64Len: number; tail: string };
    evidence: { present: boolean; headBase64: string; b64Len: number; tail: string };
  } | null> {
    const marker = `${STAGE_MARKER_PREFIX}${params.uploadId}:`;
    const inspect = (val: string) => {
      const staged = getStagedSlice(val, params.uploadId);
      if (staged === null) return { present: false, headBase64: '', b64Len: 0, tail: '' };
      return {
        present: true,
        headBase64: staged.slice(0, 64),
        b64Len: staged.length,
        tail: staged.slice(-2),
      };
    };

    if (memoryModeEnabled) {
      const sub = memoryStore.submissions.find((s) => s.registrationId === params.registrationId);
      if (!sub) return null;
      return {
        ppt: inspect(sub.storageDataBase64),
        architecture: inspect(sub.awsArchitectureDataBase64),
        evidence: inspect(sub.awsEvidenceDataBase64),
      };
    }

    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT strpos(storage_data_base64, ${marker}) AS ppt_pos,
               substring(split_part(storage_data_base64, ${marker}, 2), 1, 64) AS ppt_head,
               length(split_part(storage_data_base64, ${marker}, 2)) AS ppt_len,
               right(split_part(storage_data_base64, ${marker}, 2), 2) AS ppt_tail,
               strpos(aws_architecture_data_base64, ${marker}) AS arch_pos,
               substring(split_part(aws_architecture_data_base64, ${marker}, 2), 1, 64) AS arch_head,
               length(split_part(aws_architecture_data_base64, ${marker}, 2)) AS arch_len,
               right(split_part(aws_architecture_data_base64, ${marker}, 2), 2) AS arch_tail,
               strpos(aws_evidence_data_base64, ${marker}) AS ev_pos,
               substring(split_part(aws_evidence_data_base64, ${marker}, 2), 1, 64) AS ev_head,
               length(split_part(aws_evidence_data_base64, ${marker}, 2)) AS ev_len,
               right(split_part(aws_evidence_data_base64, ${marker}, 2), 2) AS ev_tail
        FROM ic27_round1_submissions
        WHERE registration_id = ${params.registrationId}
        LIMIT 1
      `;
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        ppt: {
          present: Number(r.ppt_pos || 0) > 0,
          headBase64: String(r.ppt_head || ''),
          b64Len: Number(r.ppt_len || 0),
          tail: String(r.ppt_tail || ''),
        },
        architecture: {
          present: Number(r.arch_pos || 0) > 0,
          headBase64: String(r.arch_head || ''),
          b64Len: Number(r.arch_len || 0),
          tail: String(r.arch_tail || ''),
        },
        evidence: {
          present: Number(r.ev_pos || 0) > 0,
          headBase64: String(r.ev_head || ''),
          b64Len: Number(r.ev_len || 0),
          tail: String(r.ev_tail || ''),
        },
      };
    }

    const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
    const sub = list.find((s) => s.registrationId === params.registrationId);
    if (!sub) return null;
    return {
      ppt: inspect(sub.storageDataBase64),
      architecture: inspect(sub.awsArchitectureDataBase64),
      evidence: inspect(sub.awsEvidenceDataBase64),
    };
  },

  /**
   * Atomically commits staged base64 blobs AND updates ic27_registrations in ONE transaction.
   * Never copies 18 MB blobs back through Node.js RAM on DB_INLINE storage.
   */
  async finalizeRound1ChunkedUpload(params: {
    registrationId: string;
    uploadId: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    uploadedByEmail: string;
    notes: string;
    projectTitle: string;
    projectDescription: string;
    githubUrl: string;
    demoUrl: string;
    awsServices: string[];
    awsServicePurposes: AwsServiceEntry[];
    awsIntegrationExplanation: string;
    awsDocumentation: string;
    awsDocumentationUrl: string;
    awsArchitectureFile: AwsAssetMeta | null;
    awsEvidenceFile: AwsAssetMeta | null;
    now: string;
  }): Promise<{ committed: boolean; locked?: boolean; hadPreviousSubmission: boolean }> {
    const marker = `${STAGE_MARKER_PREFIX}${params.uploadId}:`;

    if (memoryModeEnabled) {
      const sub = memoryStore.submissions.find((s) => s.registrationId === params.registrationId);
      const reg = memoryStore.registrations.find((r) => r.id === params.registrationId);
      if (!sub || !reg) return { committed: false, hadPreviousSubmission: false };
      if (sub.status !== 'NOT_SUBMITTED') return { committed: false, locked: true, hadPreviousSubmission: true };
      const pptStaged = getStagedSlice(sub.storageDataBase64, params.uploadId);
      if (pptStaged === null) return { committed: false, hadPreviousSubmission: false };
      const hadPrev = false;
      const archStaged = getStagedSlice(sub.awsArchitectureDataBase64, params.uploadId);
      const evStaged = getStagedSlice(sub.awsEvidenceDataBase64, params.uploadId);

      sub.projectTitle = params.projectTitle;
      sub.projectDescription = params.projectDescription;
      sub.githubUrl = params.githubUrl;
      sub.demoUrl = params.demoUrl;
      sub.awsServices = params.awsServices;
      sub.awsServicePurposes = params.awsServicePurposes;
      sub.awsIntegrationExplanation = params.awsIntegrationExplanation;
      sub.awsDocumentation = params.awsDocumentation;
      sub.awsDocumentationUrl = params.awsDocumentationUrl;
      if (params.awsArchitectureFile) sub.awsArchitectureFile = params.awsArchitectureFile;
      if (params.awsEvidenceFile) sub.awsEvidenceFile = params.awsEvidenceFile;
      sub.storageDataBase64 = pptStaged;
      if (archStaged !== null) sub.awsArchitectureDataBase64 = archStaged;
      if (evStaged !== null) sub.awsEvidenceDataBase64 = evStaged;
      sub.fileName = params.fileName;
      sub.mimeType = params.mimeType;
      sub.sizeBytes = params.sizeBytes;
      sub.storageProvider = 'DB_INLINE';
      sub.s3Bucket = null;
      sub.s3Key = null;
      sub.uploadedByEmail = params.uploadedByEmail;
      sub.notes = params.notes;
      sub.status = 'SUBMITTED';
      sub.submittedAt = params.now;
      sub.updatedAt = params.now;

      reg.round1Status = 'SUBMITTED';
      reg.pptSubmittedAt = params.now;
      reg.pptFileName = params.fileName;
      reg.awsServices = params.awsServices;
      if (params.projectTitle) reg.projectTitle = params.projectTitle;
      if (params.projectDescription) reg.projectDescription = params.projectDescription;
      if (params.githubUrl) reg.githubUrl = params.githubUrl;
      if (params.demoUrl) reg.demoUrl = params.demoUrl;
      reg.updatedAt = params.now;
      return { committed: true, hadPreviousSubmission: hadPrev };
    }

    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      return sql.begin(async (tx: typeof sql) => {
        const existingRows = await tx`
          SELECT status FROM ic27_round1_submissions
          WHERE registration_id = ${params.registrationId}
          FOR UPDATE
        `;
        if (existingRows.length === 0) {
          return { committed: false, hadPreviousSubmission: false };
        }
        if (String(existingRows[0].status) !== 'NOT_SUBMITTED') {
          return { committed: false, locked: true, hadPreviousSubmission: true };
        }
        const hadPreviousSubmission = false;

        const finalizedRows = await tx`
          UPDATE ic27_round1_submissions
          SET project_title = ${params.projectTitle},
              project_description = ${params.projectDescription},
              github_url = ${params.githubUrl},
              demo_url = ${params.demoUrl},
              aws_services = ${sql.json(params.awsServices)},
              aws_service_purposes = ${sql.json(params.awsServicePurposes)},
              aws_integration_explanation = ${params.awsIntegrationExplanation},
              aws_documentation = ${params.awsDocumentation},
              aws_documentation_url = ${params.awsDocumentationUrl},
              aws_architecture_file = CASE WHEN ${Boolean(params.awsArchitectureFile)} THEN ${params.awsArchitectureFile ? sql.json(params.awsArchitectureFile) : null} ELSE aws_architecture_file END,
              aws_architecture_data_base64 = CASE WHEN strpos(aws_architecture_data_base64, ${marker}) > 0 THEN split_part(aws_architecture_data_base64, ${marker}, 2) ELSE aws_architecture_data_base64 END,
              aws_evidence_file = CASE WHEN ${Boolean(params.awsEvidenceFile)} THEN ${params.awsEvidenceFile ? sql.json(params.awsEvidenceFile) : null} ELSE aws_evidence_file END,
              aws_evidence_data_base64 = CASE WHEN strpos(aws_evidence_data_base64, ${marker}) > 0 THEN split_part(aws_evidence_data_base64, ${marker}, 2) ELSE aws_evidence_data_base64 END,
              file_name = ${params.fileName},
              mime_type = ${params.mimeType},
              size_bytes = ${params.sizeBytes},
              storage_provider = 'DB_INLINE',
              s3_bucket = NULL,
              s3_key = NULL,
              storage_data_base64 = split_part(storage_data_base64, ${marker}, 2),
              uploaded_by_email = ${params.uploadedByEmail},
              notes = ${params.notes},
              status = 'SUBMITTED',
              submitted_at = ${params.now},
              updated_at = ${params.now}
          WHERE registration_id = ${params.registrationId}
            AND status = 'NOT_SUBMITTED'
            AND strpos(storage_data_base64, ${marker}) > 0
          RETURNING id
        `;
        if (finalizedRows.length === 0) {
          return { committed: false, hadPreviousSubmission: false };
        }

        await tx`
          UPDATE ic27_registrations
          SET round1_status = 'SUBMITTED',
              ppt_submitted_at = ${params.now},
              ppt_file_name = ${params.fileName},
              aws_services = ${sql.json(params.awsServices)},
              project_title = CASE WHEN ${params.projectTitle.length > 0} THEN ${params.projectTitle} ELSE project_title END,
              project_description = CASE WHEN ${params.projectDescription.length > 0} THEN ${params.projectDescription} ELSE project_description END,
              github_url = CASE WHEN ${params.githubUrl.length > 0} THEN ${params.githubUrl} ELSE github_url END,
              demo_url = CASE WHEN ${params.demoUrl.length > 0} THEN ${params.demoUrl} ELSE demo_url END,
              updated_at = ${params.now}
          WHERE id = ${params.registrationId}
        `;

        return { committed: true, hadPreviousSubmission };
      });
    }

    return withCollectionLock(FILES.submissions, async () => {
      const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
      const sub = list.find((s) => s.registrationId === params.registrationId);
      if (!sub) return { committed: false, hadPreviousSubmission: false };
      if (sub.status !== 'NOT_SUBMITTED') return { committed: false, locked: true, hadPreviousSubmission: true };
      const pptStaged = getStagedSlice(sub.storageDataBase64, params.uploadId);
      if (pptStaged === null) return { committed: false, hadPreviousSubmission: false };
      const hadPrev = false;
      const archStaged = getStagedSlice(sub.awsArchitectureDataBase64, params.uploadId);
      const evStaged = getStagedSlice(sub.awsEvidenceDataBase64, params.uploadId);
      sub.projectTitle = params.projectTitle;
      sub.projectDescription = params.projectDescription;
      sub.githubUrl = params.githubUrl;
      sub.demoUrl = params.demoUrl;
      sub.awsServices = params.awsServices;
      sub.awsServicePurposes = params.awsServicePurposes;
      sub.awsIntegrationExplanation = params.awsIntegrationExplanation;
      sub.awsDocumentation = params.awsDocumentation;
      sub.awsDocumentationUrl = params.awsDocumentationUrl;
      if (params.awsArchitectureFile) sub.awsArchitectureFile = params.awsArchitectureFile;
      if (params.awsEvidenceFile) sub.awsEvidenceFile = params.awsEvidenceFile;
      sub.storageDataBase64 = pptStaged;
      if (archStaged !== null) sub.awsArchitectureDataBase64 = archStaged;
      if (evStaged !== null) sub.awsEvidenceDataBase64 = evStaged;
      sub.fileName = params.fileName;
      sub.mimeType = params.mimeType;
      sub.sizeBytes = params.sizeBytes;
      sub.storageProvider = 'DB_INLINE';
      sub.s3Bucket = null;
      sub.s3Key = null;
      sub.uploadedByEmail = params.uploadedByEmail;
      sub.notes = params.notes;
      sub.status = 'SUBMITTED';
      sub.submittedAt = params.now;
      sub.updatedAt = params.now;
      await writeJsonFile(FILES.submissions, list);
      return { committed: true, hadPreviousSubmission: hadPrev };
    });
  },

  /**
   * Cleans up an aborted/failed staged upload without touching committed submission bytes.
   */
  async abortRound1ChunkedUpload(params: {
    registrationId: string;
    uploadId: string;
  }): Promise<void> {
    const marker = `${STAGE_MARKER_PREFIX}${params.uploadId}:`;
    if (memoryModeEnabled) {
      const idx = memoryStore.submissions.findIndex((s) => s.registrationId === params.registrationId);
      if (idx < 0) return;
      const sub = memoryStore.submissions[idx];
      if (!sub.storageDataBase64.includes(marker)) return;
      if (sub.status === 'NOT_SUBMITTED') {
        memoryStore.submissions.splice(idx, 1);
      } else {
        sub.storageDataBase64 = stripStageMarker(sub.storageDataBase64);
        sub.awsArchitectureDataBase64 = stripStageMarker(sub.awsArchitectureDataBase64);
        sub.awsEvidenceDataBase64 = stripStageMarker(sub.awsEvidenceDataBase64);
      }
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        DELETE FROM ic27_round1_submissions
        WHERE registration_id = ${params.registrationId}
          AND status = 'NOT_SUBMITTED'
          AND strpos(storage_data_base64, ${marker}) > 0
      `;
      await sql`
        UPDATE ic27_round1_submissions
        SET storage_data_base64 = split_part(storage_data_base64, ${marker}, 1),
            aws_architecture_data_base64 = CASE WHEN strpos(aws_architecture_data_base64, ${marker}) > 0 THEN split_part(aws_architecture_data_base64, ${marker}, 1) ELSE aws_architecture_data_base64 END,
            aws_evidence_data_base64 = CASE WHEN strpos(aws_evidence_data_base64, ${marker}) > 0 THEN split_part(aws_evidence_data_base64, ${marker}, 1) ELSE aws_evidence_data_base64 END
        WHERE registration_id = ${params.registrationId}
          AND strpos(storage_data_base64, ${marker}) > 0
      `;
      return;
    }
    await withCollectionLock(FILES.submissions, async () => {
      const list = await readJsonFile<Round1SubmissionRecord[]>(FILES.submissions, []);
      const idx = list.findIndex((s) => s.registrationId === params.registrationId);
      if (idx < 0) return;
      const sub = list[idx];
      if (!sub.storageDataBase64.includes(marker)) return;
      if (sub.status === 'NOT_SUBMITTED') {
        list.splice(idx, 1);
      } else {
        sub.storageDataBase64 = stripStageMarker(sub.storageDataBase64);
        sub.awsArchitectureDataBase64 = stripStageMarker(sub.awsArchitectureDataBase64);
        sub.awsEvidenceDataBase64 = stripStageMarker(sub.awsEvidenceDataBase64);
      }
      await writeJsonFile(FILES.submissions, list);
    });
  },

  async listRegistrations(): Promise<InnovationRegistration[]> {
    if (memoryModeEnabled) {
      return clone(memoryStore.registrations).sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      // Fetch registrations and participants concurrently (1 RTT instead of 2 sequential RTTs)
      const [rows, pRows] = await Promise.all([
        sql`SELECT * FROM ic27_registrations ORDER BY created_at DESC`,
        sql`SELECT * FROM ic27_participants ORDER BY slot ASC`,
      ]);
      if (rows.length === 0) return [];
      const byReg = new Map<string, InnovationParticipant[]>();
      for (const pr of pRows) {
        const mapped = mapParticipantRow(pr);
        const existing = byReg.get(mapped.registrationId) || [];
        existing.push(mapped);
        byReg.set(mapped.registrationId, existing);
      }
      return rows.map((r: Record<string, unknown>) => mapRegistrationRow(r, byReg.get(String(r.id)) || []));
    }
    const list = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
    return list
      .map(normalizeLegacyRegistration)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  },

  async findActiveDuplicateTeamName(teamNameNormalized: string, excludeId: string): Promise<{ id: string; registrationCode: string | null; teamName: string } | null> {
    if (memoryModeEnabled) {
      const hit = memoryStore.registrations.find(
        (r) =>
          r.id !== excludeId &&
          r.teamNameNormalized === teamNameNormalized &&
          ACTIVE_TEAM_STATUSES.has(r.status)
      );
      return hit ? { id: hit.id, registrationCode: hit.registrationCode, teamName: hit.teamName } : null;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT id, registration_code, team_name
        FROM ic27_registrations
        WHERE team_name_normalized = ${teamNameNormalized}
          AND id <> ${excludeId}
          AND status IN ('PAYMENT_PENDING', 'CONFIRMED', 'WAITLISTED')
        LIMIT 1
      `;
      if (rows.length === 0) return null;
      return {
        id: String(rows[0].id),
        registrationCode: rows[0].registration_code ? String(rows[0].registration_code) : null,
        teamName: String(rows[0].team_name),
      };
    }
    const all = await this.listRegistrations();
    const hit = all.find(
      (r) =>
        r.id !== excludeId &&
        r.teamNameNormalized === teamNameNormalized &&
        ACTIVE_TEAM_STATUSES.has(r.status)
    );
    return hit ? { id: hit.id, registrationCode: hit.registrationCode, teamName: hit.teamName } : null;
  },

  async findActiveDuplicateEmails(
    emails: string[],
    excludeId: string
  ): Promise<Array<{ email: string; registrationCode: string | null; teamName: string }>> {
    const normalizedList = Array.from(new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean)));
    if (normalizedList.length === 0) return [];
    if (memoryModeEnabled) {
      const normalizedSet = new Set(normalizedList);
      const hits: Array<{ email: string; registrationCode: string | null; teamName: string }> = [];
      for (const r of memoryStore.registrations) {
        if (r.id === excludeId || !ACTIVE_TEAM_STATUSES.has(r.status)) continue;
        for (const p of r.participants) {
          if (normalizedSet.has(p.email.toLowerCase())) {
            hits.push({ email: p.email, registrationCode: r.registrationCode, teamName: r.teamName });
          }
        }
      }
      return hits;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT p.email, r.registration_code, r.team_name
        FROM ic27_participants p
        INNER JOIN ic27_registrations r ON r.id = p.registration_id
        WHERE LOWER(p.email) = ANY(${normalizedList}::text[])
          AND r.id <> ${excludeId}
          AND r.status IN ('PAYMENT_PENDING', 'CONFIRMED', 'WAITLISTED')
      `;
      return rows.map((row: Record<string, unknown>) => ({
        email: String(row.email),
        registrationCode: row.registration_code ? String(row.registration_code) : null,
        teamName: String(row.team_name),
      }));
    }
    const normalizedSet = new Set(normalizedList);
    const all = await this.listRegistrations();
    const hits: Array<{ email: string; registrationCode: string | null; teamName: string }> = [];
    for (const r of all) {
      if (r.id === excludeId) continue;
      if (!ACTIVE_TEAM_STATUSES.has(r.status)) continue;
      for (const p of r.participants) {
        if (normalizedSet.has(p.email.toLowerCase())) {
          hits.push({ email: p.email, registrationCode: r.registrationCode, teamName: r.teamName });
        }
      }
    }
    return hits;
  },

  async saveOtp(otp: EmailOtpRecord): Promise<EmailOtpRecord> {
    if (memoryModeEnabled) {
      const idx = memoryStore.otps.findIndex((o) => o.id === otp.id);
      if (idx >= 0) memoryStore.otps[idx] = clone(otp);
      else memoryStore.otps.push(clone(otp));
      return clone(otp);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        INSERT INTO ic27_email_otps (
          id, registration_id, participant_slot, email, otp_hash, otp_salt,
          expires_at, resend_available_at, attempts, max_attempts,
          consumed_at, invalidated_at, delivery_status, provider_message_id, created_at
        ) VALUES (
          ${otp.id}, ${otp.registrationId}, ${otp.participantSlot}, ${otp.email}, ${otp.otpHash}, ${otp.otpSalt},
          ${otp.expiresAt}, ${otp.resendAvailableAt}, ${otp.attempts}, ${otp.maxAttempts},
          ${otp.consumedAt}, ${otp.invalidatedAt}, ${otp.deliveryStatus}, ${otp.providerMessageId}, ${otp.createdAt}
        )
        ON CONFLICT (id) DO UPDATE SET
          attempts = EXCLUDED.attempts,
          consumed_at = EXCLUDED.consumed_at,
          invalidated_at = EXCLUDED.invalidated_at,
          delivery_status = EXCLUDED.delivery_status,
          provider_message_id = EXCLUDED.provider_message_id
      `;
      return otp;
    }
    return withCollectionLock(FILES.otps, async () => {
      const list = await readJsonFile<EmailOtpRecord[]>(FILES.otps, []);
      const idx = list.findIndex((o) => o.id === otp.id);
      if (idx >= 0) list[idx] = otp;
      else list.push(otp);
      await writeJsonFile(FILES.otps, list);
      return otp;
    });
  },

  async invalidateOpenOtpsForSlot(registrationId: string, participantSlot: 1 | 2 | 3): Promise<void> {
    const now = new Date().toISOString();
    if (memoryModeEnabled) {
      for (const o of memoryStore.otps) {
        if (
          o.registrationId === registrationId &&
          o.participantSlot === participantSlot &&
          !o.consumedAt &&
          !o.invalidatedAt
        ) {
          o.invalidatedAt = now;
        }
      }
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        UPDATE ic27_email_otps
        SET invalidated_at = ${now}
        WHERE registration_id = ${registrationId}
          AND participant_slot = ${participantSlot}
          AND consumed_at IS NULL
          AND invalidated_at IS NULL
      `;
      return;
    }
    await withCollectionLock(FILES.otps, async () => {
      const list = await readJsonFile<EmailOtpRecord[]>(FILES.otps, []);
      for (const o of list) {
        if (
          o.registrationId === registrationId &&
          o.participantSlot === participantSlot &&
          !o.consumedAt &&
          !o.invalidatedAt
        ) {
          o.invalidatedAt = now;
        }
      }
      await writeJsonFile(FILES.otps, list);
    });
  },

  async getLatestOtpForSlot(
    registrationId: string,
    participantSlot: 1 | 2 | 3
  ): Promise<EmailOtpRecord | null> {
    if (memoryModeEnabled) {
      const matches = memoryStore.otps
        .filter((o) => o.registrationId === registrationId && o.participantSlot === participantSlot)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return matches[0] ? clone(matches[0]) : null;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_email_otps
        WHERE registration_id = ${registrationId} AND participant_slot = ${participantSlot}
        ORDER BY created_at DESC
        LIMIT 1
      `;
      return rows.length > 0 ? mapOtpRow(rows[0]) : null;
    }
    const list = await readJsonFile<EmailOtpRecord[]>(FILES.otps, []);
    const matches = list
      .filter((o) => o.registrationId === registrationId && o.participantSlot === participantSlot)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return matches[0] || null;
  },

  async listOtpsForRegistration(registrationId: string): Promise<EmailOtpRecord[]> {
    if (memoryModeEnabled) {
      return clone(
        memoryStore.otps
          .filter((o) => o.registrationId === registrationId)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      );
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_email_otps
        WHERE registration_id = ${registrationId}
        ORDER BY created_at DESC
      `;
      return rows.map(mapOtpRow);
    }
    const list = await readJsonFile<EmailOtpRecord[]>(FILES.otps, []);
    return list
      .filter((o) => o.registrationId === registrationId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  },

  async countOtpsSentForEmailSince(
    email: string,
    sinceIso: string
  ): Promise<{ count: number; oldestCreatedAt: string | null }> {
    const normalized = (email || '').trim().toLowerCase();
    const sinceMs = new Date(sinceIso).getTime();
    if (!normalized) return { count: 0, oldestCreatedAt: null };

    if (memoryModeEnabled) {
      const matches = memoryStore.otps
        .filter((o) => o.email.toLowerCase() === normalized && new Date(o.createdAt).getTime() >= sinceMs)
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      return { count: matches.length, oldestCreatedAt: matches[0]?.createdAt || null };
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT COUNT(*)::int AS cnt, MIN(created_at) AS oldest
        FROM ic27_email_otps
        WHERE LOWER(email) = ${normalized}
          AND created_at >= ${sinceIso}
      `;
      const row = rows[0] || {};
      const oldestVal = row.oldest ? new Date(row.oldest as string | Date).toISOString() : null;
      return { count: Number(row.cnt || 0), oldestCreatedAt: oldestVal };
    }
    const list = await readJsonFile<EmailOtpRecord[]>(FILES.otps, []);
    const matches = list
      .filter((o) => o.email.toLowerCase() === normalized && new Date(o.createdAt).getTime() >= sinceMs)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
    return { count: matches.length, oldestCreatedAt: matches[0]?.createdAt || null };
  },

  async getLatestOtpForEmail(email: string): Promise<EmailOtpRecord | null> {
    const normalized = (email || '').trim().toLowerCase();
    if (!normalized) return null;

    if (memoryModeEnabled) {
      const matches = memoryStore.otps
        .filter((o) => o.email.toLowerCase() === normalized)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      return matches[0] ? clone(matches[0]) : null;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_email_otps
        WHERE LOWER(email) = ${normalized}
        ORDER BY created_at DESC
        LIMIT 1
      `;
      return rows.length > 0 ? mapOtpRow(rows[0]) : null;
    }
    const list = await readJsonFile<EmailOtpRecord[]>(FILES.otps, []);
    const matches = list
      .filter((o) => o.email.toLowerCase() === normalized)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return matches[0] || null;
  },

  async savePaymentTransaction(txRecord: PaymentTransactionRecord): Promise<PaymentTransactionRecord> {
    if (memoryModeEnabled) {
      const idx = memoryStore.payments.findIndex((p) => p.id === txRecord.id);
      if (idx >= 0) memoryStore.payments[idx] = clone(txRecord);
      else memoryStore.payments.push(clone(txRecord));
      return clone(txRecord);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        INSERT INTO ic27_payment_transactions (
          id, registration_id, idempotency_key, gateway, gateway_order_id, gateway_payment_id,
          gateway_signature, amount_paise, currency, status, failure_code, failure_description,
          webhook_event_id, checkout_verified_at, webhook_verified_at, raw_payload_meta, created_at, updated_at
        ) VALUES (
          ${txRecord.id}, ${txRecord.registrationId}, ${txRecord.idempotencyKey}, ${txRecord.gateway},
          ${txRecord.gatewayOrderId}, ${txRecord.gatewayPaymentId}, ${txRecord.gatewaySignature},
          ${txRecord.amountPaise}, ${txRecord.currency}, ${txRecord.status}, ${txRecord.failureCode},
          ${txRecord.failureDescription}, ${txRecord.webhookEventId}, ${txRecord.checkoutVerifiedAt ?? null},
          ${txRecord.webhookVerifiedAt}, ${sql.json(txRecord.rawPayloadMeta)}, ${txRecord.createdAt}, ${txRecord.updatedAt}
        )
        ON CONFLICT (id) DO UPDATE SET
          gateway_payment_id = COALESCE(EXCLUDED.gateway_payment_id, ic27_payment_transactions.gateway_payment_id),
          gateway_signature = COALESCE(EXCLUDED.gateway_signature, ic27_payment_transactions.gateway_signature),
          status = EXCLUDED.status,
          failure_code = EXCLUDED.failure_code,
          failure_description = EXCLUDED.failure_description,
          webhook_event_id = COALESCE(EXCLUDED.webhook_event_id, ic27_payment_transactions.webhook_event_id),
          checkout_verified_at = COALESCE(EXCLUDED.checkout_verified_at, ic27_payment_transactions.checkout_verified_at),
          webhook_verified_at = COALESCE(EXCLUDED.webhook_verified_at, ic27_payment_transactions.webhook_verified_at),
          raw_payload_meta = EXCLUDED.raw_payload_meta,
          updated_at = EXCLUDED.updated_at
      `;
      return txRecord;
    }
    return withCollectionLock(FILES.payments, async () => {
      const list = await readJsonFile<PaymentTransactionRecord[]>(FILES.payments, []);
      const idx = list.findIndex((p) => p.id === txRecord.id);
      if (idx >= 0) list[idx] = txRecord;
      else list.push(txRecord);
      await writeJsonFile(FILES.payments, list);
      return txRecord;
    });
  },

  async findPaymentByOrderId(orderId: string): Promise<PaymentTransactionRecord | null> {
    if (memoryModeEnabled) {
      const found = memoryStore.payments.find((p) => p.gatewayOrderId === orderId);
      return found ? clone(found) : null;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_payment_transactions WHERE gateway_order_id = ${orderId} LIMIT 1
      `;
      return rows.length > 0 ? mapPaymentRow(rows[0]) : null;
    }
    const list = await readJsonFile<PaymentTransactionRecord[]>(FILES.payments, []);
    return list.find((p) => p.gatewayOrderId === orderId) || null;
  },

  async findPaymentByIdempotencyKey(key: string): Promise<PaymentTransactionRecord | null> {
    if (memoryModeEnabled) {
      const found = memoryStore.payments.find((p) => p.idempotencyKey === key);
      return found ? clone(found) : null;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_payment_transactions WHERE idempotency_key = ${key} LIMIT 1
      `;
      return rows.length > 0 ? mapPaymentRow(rows[0]) : null;
    }
    const list = await readJsonFile<PaymentTransactionRecord[]>(FILES.payments, []);
    return list.find((p) => p.idempotencyKey === key) || null;
  },

  async listPaymentsForRegistration(registrationId: string): Promise<PaymentTransactionRecord[]> {
    if (memoryModeEnabled) {
      return clone(
        memoryStore.payments
          .filter((p) => p.registrationId === registrationId)
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      );
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_payment_transactions
        WHERE registration_id = ${registrationId}
        ORDER BY created_at DESC
      `;
      return rows.map(mapPaymentRow);
    }
    const list = await readJsonFile<PaymentTransactionRecord[]>(FILES.payments, []);
    return list
      .filter((p) => p.registrationId === registrationId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  },

  async listAllPayments(): Promise<PaymentTransactionRecord[]> {
    if (memoryModeEnabled) {
      return clone(memoryStore.payments);
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`SELECT * FROM ic27_payment_transactions ORDER BY created_at DESC`;
      return rows.map(mapPaymentRow);
    }
    return readJsonFile<PaymentTransactionRecord[]>(FILES.payments, []);
  },

  /**
   * Atomically claims payment capture, confirms the registration, increments coupon
   * usage ONCE (when applicable), and inserts transactional email outbox entries
   * inside a single database transaction. Safe under concurrent checkout + webhook races.
   *
   * Never sets webhookVerifiedAt from checkout verification or vice-versa.
   */
  async confirmPaymentAtomically(params: {
    orderId: string;
    registrationId: string;
    paymentId: string | null;
    signature: string | null;
    verifiedVia: 'CHECKOUT' | 'WEBHOOK';
    verifiedAt: string;
    webhookEventId?: string | null;
    rawPayloadMeta?: Record<string, unknown>;
  }): Promise<{
    claimed: boolean;
    payment: PaymentTransactionRecord | null;
    registration: InnovationRegistration | null;
    couponIncremented: boolean;
    outboxIds: string[];
  }> {
    const isCheckout = params.verifiedVia === 'CHECKOUT';
    const checkoutTs = isCheckout ? params.verifiedAt : null;
    const webhookTs = isCheckout ? null : params.verifiedAt;
    const eventId = !isCheckout ? params.webhookEventId || null : null;

    const buildOutboxEntries = (regId: string): EmailOutboxRecord[] => {
      const types: EmailOutboxType[] = ['REGISTRATION_CONFIRMATION', 'PAYMENT_RECEIPT'];
      return types.map((emailType) => ({
        id: makeOutboxId(),
        idempotencyKey: `${regId}|${emailType}`,
        registrationId: regId,
        paymentOrderId: params.orderId,
        emailType,
        status: 'PENDING',
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: params.verifiedAt,
        lockedAt: null,
        sentAt: null,
        lastError: null,
        createdAt: params.verifiedAt,
        updatedAt: params.verifiedAt,
      }));
    };

    if (memoryModeEnabled) {
      // Synchronous check-and-mutate: atomic under JS single-thread event loop
      const payment = memoryStore.payments.find(
        (p) => p.gatewayOrderId === params.orderId && p.registrationId === params.registrationId
      );
      if (!payment) {
        return { claimed: false, payment: null, registration: null, couponIncremented: false, outboxIds: [] };
      }
      const reg = memoryStore.registrations.find((r) => r.id === params.registrationId);
      if (!reg) {
        return {
          claimed: false,
          payment: clone(payment),
          registration: null,
          couponIncremented: false,
          outboxIds: [],
        };
      }

      if (payment.status === 'CAPTURED') {
        if (isCheckout && !payment.checkoutVerifiedAt) {
          payment.checkoutVerifiedAt = params.verifiedAt;
        }
        if (!isCheckout && !payment.webhookVerifiedAt) {
          payment.webhookVerifiedAt = params.verifiedAt;
        }
        if (eventId && !payment.webhookEventId) {
          payment.webhookEventId = eventId;
        }
        if (params.paymentId && !payment.gatewayPaymentId) {
          payment.gatewayPaymentId = params.paymentId;
        }
        payment.updatedAt = params.verifiedAt;
        return {
          claimed: false,
          payment: clone(payment),
          registration: clone(reg),
          couponIncremented: false,
          outboxIds: [],
        };
      }

      payment.status = 'CAPTURED';
      payment.gatewayPaymentId = params.paymentId || payment.gatewayPaymentId;
      payment.gatewaySignature = params.signature || payment.gatewaySignature;
      if (isCheckout) {
        payment.checkoutVerifiedAt = payment.checkoutVerifiedAt || params.verifiedAt;
      } else {
        payment.webhookVerifiedAt = payment.webhookVerifiedAt || params.verifiedAt;
        if (eventId) payment.webhookEventId = eventId;
      }
      if (params.rawPayloadMeta) {
        payment.rawPayloadMeta = { ...payment.rawPayloadMeta, ...params.rawPayloadMeta };
      }
      payment.updatedAt = params.verifiedAt;

      reg.status = 'CONFIRMED';
      reg.paymentStatus = 'CAPTURED';
      reg.latestGatewayPaymentId = payment.gatewayPaymentId;
      reg.confirmedAt = reg.confirmedAt || params.verifiedAt;
      reg.updatedAt = params.verifiedAt;

      let couponIncremented = false;
      if (reg.couponCode && reg.discountAmountInr > 0) {
        const couponCodeUpper = reg.couponCode.trim().toUpperCase();
        const coupon = memoryStore.coupons.find((c) => c.code.toUpperCase() === couponCodeUpper);
        if (coupon) {
          coupon.usedCount += 1;
          coupon.updatedAt = params.verifiedAt;
          couponIncremented = true;
        }
      }

      const outboxIds: string[] = [];
      for (const entry of buildOutboxEntries(reg.id)) {
        const existing = memoryStore.emailOutbox.find((e) => e.idempotencyKey === entry.idempotencyKey);
        if (!existing) {
          memoryStore.emailOutbox.push(entry);
          outboxIds.push(entry.id);
        }
      }

      return {
        claimed: true,
        payment: clone(payment),
        registration: clone(reg),
        couponIncremented,
        outboxIds,
      };
    }

    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      return sql.begin(async (tx: typeof sql) => {
        const metaJson = params.rawPayloadMeta ? sql.json(params.rawPayloadMeta) : null;
        const claimedRows = await tx`
          UPDATE ic27_payment_transactions
          SET status = 'CAPTURED',
              gateway_payment_id = COALESCE(${params.paymentId}, gateway_payment_id),
              gateway_signature = COALESCE(${params.signature}, gateway_signature),
              checkout_verified_at = COALESCE(checkout_verified_at, ${checkoutTs}),
              webhook_verified_at = COALESCE(webhook_verified_at, ${webhookTs}),
              webhook_event_id = COALESCE(${eventId}, webhook_event_id),
              raw_payload_meta = CASE
                WHEN ${metaJson}::jsonb IS NULL THEN raw_payload_meta
                ELSE COALESCE(raw_payload_meta, '{}'::jsonb) || ${metaJson}::jsonb
              END,
              updated_at = ${params.verifiedAt}
          WHERE gateway_order_id = ${params.orderId}
            AND registration_id = ${params.registrationId}
            AND status <> 'CAPTURED'
          RETURNING *
        `;

        if (claimedRows.length === 0) {
          // Already captured or order missing — backfill only the missing verification channel timestamp
          const updatedExisting = await tx`
            UPDATE ic27_payment_transactions
            SET checkout_verified_at = COALESCE(checkout_verified_at, ${checkoutTs}),
                webhook_verified_at = COALESCE(webhook_verified_at, ${webhookTs}),
                webhook_event_id = COALESCE(webhook_event_id, ${eventId}),
                gateway_payment_id = COALESCE(gateway_payment_id, ${params.paymentId}),
                updated_at = ${params.verifiedAt}
            WHERE gateway_order_id = ${params.orderId}
              AND registration_id = ${params.registrationId}
            RETURNING *
          `;
          if (updatedExisting.length === 0) {
            return {
              claimed: false,
              payment: null,
              registration: null,
              couponIncremented: false,
              outboxIds: [],
            };
          }
          const regRows = await tx`
            SELECT * FROM ic27_registrations WHERE id = ${params.registrationId} LIMIT 1
          `;
          if (regRows.length === 0) {
            return {
              claimed: false,
              payment: mapPaymentRow(updatedExisting[0]),
              registration: null,
              couponIncremented: false,
              outboxIds: [],
            };
          }
          const pRows = await tx`
            SELECT * FROM ic27_participants WHERE registration_id = ${params.registrationId} ORDER BY slot ASC
          `;
          return {
            claimed: false,
            payment: mapPaymentRow(updatedExisting[0]),
            registration: mapRegistrationRow(regRows[0], pRows.map(mapParticipantRow)),
            couponIncremented: false,
            outboxIds: [],
          };
        }

        const claimedPayment = mapPaymentRow(claimedRows[0]);
        const regRows = await tx`
          UPDATE ic27_registrations
          SET status = 'CONFIRMED',
              payment_status = 'CAPTURED',
              latest_gateway_payment_id = COALESCE(${claimedPayment.gatewayPaymentId}, latest_gateway_payment_id),
              confirmed_at = COALESCE(confirmed_at, ${params.verifiedAt}),
              updated_at = ${params.verifiedAt}
          WHERE id = ${params.registrationId}
          RETURNING *
        `;
        if (regRows.length === 0) {
          throw new Error(`Registration ${params.registrationId} not found during atomic payment confirmation.`);
        }

        const couponCode = regRows[0].coupon_code ? String(regRows[0].coupon_code).trim().toUpperCase() : null;
        const discountInr = Number(regRows[0].discount_amount_inr || 0);
        let couponIncremented = false;
        if (couponCode && discountInr > 0) {
          const updatedCoupons = await tx`
            UPDATE ic27_coupons
            SET used_count = used_count + 1,
                updated_at = ${params.verifiedAt}
            WHERE UPPER(code) = ${couponCode}
            RETURNING code
          `;
          couponIncremented = updatedCoupons.length > 0;
        }

        const outboxIds: string[] = [];
        for (const entry of buildOutboxEntries(params.registrationId)) {
          const inserted = await tx`
            INSERT INTO ic27_email_outbox (
              id, idempotency_key, registration_id, payment_order_id, email_type,
              status, attempts, max_attempts, next_attempt_at, created_at, updated_at
            ) VALUES (
              ${entry.id}, ${entry.idempotencyKey}, ${entry.registrationId}, ${entry.paymentOrderId}, ${entry.emailType},
              'PENDING', 0, ${entry.maxAttempts}, ${entry.nextAttemptAt}, ${entry.createdAt}, ${entry.updatedAt}
            )
            ON CONFLICT (idempotency_key) DO NOTHING
            RETURNING id
          `;
          if (inserted.length > 0) outboxIds.push(String(inserted[0].id));
        }

        const pRows = await tx`
          SELECT * FROM ic27_participants WHERE registration_id = ${params.registrationId} ORDER BY slot ASC
        `;
        return {
          claimed: true,
          payment: claimedPayment,
          registration: mapRegistrationRow(regRows[0], pRows.map(mapParticipantRow)),
          couponIncremented,
          outboxIds,
        };
      });
    }

    // JSON fallback: nested locks in deterministic order (payments -> registrations -> coupons -> outbox)
    return withCollectionLock(FILES.payments, () =>
      withCollectionLock(FILES.registrations, () =>
        withCollectionLock(FILES.coupons, () =>
          withCollectionLock(FILES.outbox, async () => {
            const payments = await readJsonFile<PaymentTransactionRecord[]>(FILES.payments, []);
            const payment = payments.find(
              (p) => p.gatewayOrderId === params.orderId && p.registrationId === params.registrationId
            );
            if (!payment) {
              return { claimed: false, payment: null, registration: null, couponIncremented: false, outboxIds: [] };
            }
            const regs = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
            const reg = regs.find((r) => r.id === params.registrationId);
            if (!reg) {
              return { claimed: false, payment, registration: null, couponIncremented: false, outboxIds: [] };
            }

            if (payment.status === 'CAPTURED') {
              let dirty = false;
              if (isCheckout && !payment.checkoutVerifiedAt) {
                payment.checkoutVerifiedAt = params.verifiedAt;
                dirty = true;
              }
              if (!isCheckout && !payment.webhookVerifiedAt) {
                payment.webhookVerifiedAt = params.verifiedAt;
                dirty = true;
              }
              if (eventId && !payment.webhookEventId) {
                payment.webhookEventId = eventId;
                dirty = true;
              }
              if (params.paymentId && !payment.gatewayPaymentId) {
                payment.gatewayPaymentId = params.paymentId;
                dirty = true;
              }
              if (dirty) {
                payment.updatedAt = params.verifiedAt;
                await writeJsonFile(FILES.payments, payments);
              }
              return {
                claimed: false,
                payment,
                registration: normalizeLegacyRegistration(reg),
                couponIncremented: false,
                outboxIds: [],
              };
            }

            payment.status = 'CAPTURED';
            payment.gatewayPaymentId = params.paymentId || payment.gatewayPaymentId;
            payment.gatewaySignature = params.signature || payment.gatewaySignature;
            if (isCheckout) {
              payment.checkoutVerifiedAt = payment.checkoutVerifiedAt || params.verifiedAt;
            } else {
              payment.webhookVerifiedAt = payment.webhookVerifiedAt || params.verifiedAt;
              if (eventId) payment.webhookEventId = eventId;
            }
            if (params.rawPayloadMeta) {
              payment.rawPayloadMeta = { ...payment.rawPayloadMeta, ...params.rawPayloadMeta };
            }
            payment.updatedAt = params.verifiedAt;

            reg.status = 'CONFIRMED';
            reg.paymentStatus = 'CAPTURED';
            reg.latestGatewayPaymentId = payment.gatewayPaymentId;
            reg.confirmedAt = reg.confirmedAt || params.verifiedAt;
            reg.updatedAt = params.verifiedAt;

            let couponIncremented = false;
            if (reg.couponCode && reg.discountAmountInr > 0) {
              const coupons = await readJsonFile<CouponRecord[]>(FILES.coupons, defaultCoupons());
              const couponCodeUpper = reg.couponCode.trim().toUpperCase();
              const coupon = coupons.find((c) => c.code.toUpperCase() === couponCodeUpper);
              if (coupon) {
                coupon.usedCount += 1;
                coupon.updatedAt = params.verifiedAt;
                await writeJsonFile(FILES.coupons, coupons);
                couponIncremented = true;
              }
            }

            const outbox = await readJsonFile<EmailOutboxRecord[]>(FILES.outbox, []);
            const outboxIds: string[] = [];
            for (const entry of buildOutboxEntries(reg.id)) {
              if (!outbox.some((e) => e.idempotencyKey === entry.idempotencyKey)) {
                outbox.push(entry);
                outboxIds.push(entry.id);
              }
            }

            await writeJsonFile(FILES.payments, payments);
            await writeJsonFile(FILES.registrations, regs);
            await writeJsonFile(FILES.outbox, outbox);

            return {
              claimed: true,
              payment,
              registration: normalizeLegacyRegistration(reg),
              couponIncremented,
              outboxIds,
            };
          })
        )
      )
    );
  },

  /**
   * Atomically marks a payment transaction and its registration as FAILED at the
   * SQL level without EVER overwriting an already-CAPTURED payment or CONFIRMED
   * registration. Uses row-level FOR UPDATE locking + WHERE status <> 'CAPTURED'
   * defense-in-depth, and treats duplicate failed webhook deliveries idempotently.
   */
  async markPaymentFailedAtomically(params: {
    orderId: string;
    registrationId: string;
    paymentId: string | null;
    failureCode: string;
    failureDescription: string;
    webhookEventId?: string | null;
    updatedAt: string;
  }): Promise<{
    updated: boolean;
    alreadyCaptured: boolean;
    duplicate: boolean;
    payment: PaymentTransactionRecord | null;
  }> {
    const eventId = params.webhookEventId || null;

    if (memoryModeEnabled) {
      const payment = memoryStore.payments.find(
        (p) => p.gatewayOrderId === params.orderId && p.registrationId === params.registrationId
      );
      if (!payment) {
        return { updated: false, alreadyCaptured: false, duplicate: false, payment: null };
      }
      if (payment.status === 'CAPTURED') {
        return { updated: false, alreadyCaptured: true, duplicate: true, payment: clone(payment) };
      }
      const isDuplicateFail =
        payment.status === 'FAILED' &&
        ((eventId && payment.webhookEventId === eventId) ||
          (!eventId && payment.failureCode === params.failureCode));
      if (isDuplicateFail) {
        return { updated: false, alreadyCaptured: false, duplicate: true, payment: clone(payment) };
      }
      payment.status = 'FAILED';
      payment.gatewayPaymentId = params.paymentId || payment.gatewayPaymentId;
      payment.failureCode = params.failureCode;
      payment.failureDescription = params.failureDescription;
      payment.webhookEventId = eventId || payment.webhookEventId;
      payment.updatedAt = params.updatedAt;

      const reg = memoryStore.registrations.find((r) => r.id === params.registrationId);
      if (reg && reg.paymentStatus !== 'CAPTURED' && reg.status !== 'CONFIRMED') {
        reg.paymentStatus = 'FAILED';
        reg.updatedAt = params.updatedAt;
      }
      return { updated: true, alreadyCaptured: false, duplicate: false, payment: clone(payment) };
    }

    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      return sql.begin(async (tx: typeof sql) => {
        const lockedRows = await tx`
          SELECT * FROM ic27_payment_transactions
          WHERE gateway_order_id = ${params.orderId}
            AND registration_id = ${params.registrationId}
          FOR UPDATE
        `;
        if (lockedRows.length === 0) {
          return { updated: false, alreadyCaptured: false, duplicate: false, payment: null };
        }
        const existing = mapPaymentRow(lockedRows[0]);
        if (existing.status === 'CAPTURED') {
          return { updated: false, alreadyCaptured: true, duplicate: true, payment: existing };
        }
        const isDuplicateFail =
          existing.status === 'FAILED' &&
          ((eventId && existing.webhookEventId === eventId) ||
            (!eventId && existing.failureCode === params.failureCode));
        if (isDuplicateFail) {
          return { updated: false, alreadyCaptured: false, duplicate: true, payment: existing };
        }

        const updatedRows = await tx`
          UPDATE ic27_payment_transactions
          SET status = 'FAILED',
              gateway_payment_id = COALESCE(${params.paymentId}, gateway_payment_id),
              failure_code = ${params.failureCode},
              failure_description = ${params.failureDescription},
              webhook_event_id = COALESCE(${eventId}, webhook_event_id),
              updated_at = ${params.updatedAt}
          WHERE id = ${existing.id}
            AND status <> 'CAPTURED'
          RETURNING *
        `;
        if (updatedRows.length === 0) {
          return { updated: false, alreadyCaptured: true, duplicate: true, payment: existing };
        }

        await tx`
          UPDATE ic27_registrations
          SET payment_status = 'FAILED',
              updated_at = ${params.updatedAt}
          WHERE id = ${params.registrationId}
            AND payment_status <> 'CAPTURED'
            AND status <> 'CONFIRMED'
        `;

        return {
          updated: true,
          alreadyCaptured: false,
          duplicate: false,
          payment: mapPaymentRow(updatedRows[0]),
        };
      });
    }

    return withCollectionLock(FILES.payments, () =>
      withCollectionLock(FILES.registrations, async () => {
        const payments = await readJsonFile<PaymentTransactionRecord[]>(FILES.payments, []);
        const payment = payments.find(
          (p) => p.gatewayOrderId === params.orderId && p.registrationId === params.registrationId
        );
        if (!payment) {
          return { updated: false, alreadyCaptured: false, duplicate: false, payment: null };
        }
        if (payment.status === 'CAPTURED') {
          return { updated: false, alreadyCaptured: true, duplicate: true, payment };
        }
        const isDuplicateFail =
          payment.status === 'FAILED' &&
          ((eventId && payment.webhookEventId === eventId) ||
            (!eventId && payment.failureCode === params.failureCode));
        if (isDuplicateFail) {
          return { updated: false, alreadyCaptured: false, duplicate: true, payment };
        }
        payment.status = 'FAILED';
        payment.gatewayPaymentId = params.paymentId || payment.gatewayPaymentId;
        payment.failureCode = params.failureCode;
        payment.failureDescription = params.failureDescription;
        payment.webhookEventId = eventId || payment.webhookEventId;
        payment.updatedAt = params.updatedAt;

        const regs = await readJsonFile<InnovationRegistration[]>(FILES.registrations, []);
        const reg = regs.find((r) => r.id === params.registrationId);
        if (reg && reg.paymentStatus !== 'CAPTURED' && reg.status !== 'CONFIRMED') {
          reg.paymentStatus = 'FAILED';
          reg.updatedAt = params.updatedAt;
          await writeJsonFile(FILES.registrations, regs);
        }
        await writeJsonFile(FILES.payments, payments);

        return { updated: true, alreadyCaptured: false, duplicate: false, payment };
      })
    );
  },

  async enqueueEmailOutbox(
    entries: Array<{
      idempotencyKey: string;
      registrationId: string;
      paymentOrderId?: string | null;
      emailType: EmailOutboxType;
      maxAttempts?: number;
    }>
  ): Promise<EmailOutboxRecord[]> {
    const now = new Date().toISOString();
    const created: EmailOutboxRecord[] = [];
    if (entries.length === 0) return created;

    if (memoryModeEnabled) {
      for (const e of entries) {
        if (memoryStore.emailOutbox.some((x) => x.idempotencyKey === e.idempotencyKey)) continue;
        const rec: EmailOutboxRecord = {
          id: makeOutboxId(),
          idempotencyKey: e.idempotencyKey,
          registrationId: e.registrationId,
          paymentOrderId: e.paymentOrderId ?? null,
          emailType: e.emailType,
          status: 'PENDING',
          attempts: 0,
          maxAttempts: e.maxAttempts ?? 5,
          nextAttemptAt: now,
          lockedAt: null,
          sentAt: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        memoryStore.emailOutbox.push(rec);
        created.push(clone(rec));
      }
      return created;
    }

    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      for (const e of entries) {
        const id = makeOutboxId();
        const maxAttempts = e.maxAttempts ?? 5;
        const rows = await sql`
          INSERT INTO ic27_email_outbox (
            id, idempotency_key, registration_id, payment_order_id, email_type,
            status, attempts, max_attempts, next_attempt_at, created_at, updated_at
          ) VALUES (
            ${id}, ${e.idempotencyKey}, ${e.registrationId}, ${e.paymentOrderId ?? null}, ${e.emailType},
            'PENDING', 0, ${maxAttempts}, ${now}, ${now}, ${now}
          )
          ON CONFLICT (idempotency_key) DO NOTHING
          RETURNING *
        `;
        if (rows.length > 0) created.push(mapEmailOutboxRow(rows[0]));
      }
      return created;
    }

    return withCollectionLock(FILES.outbox, async () => {
      const list = await readJsonFile<EmailOutboxRecord[]>(FILES.outbox, []);
      for (const e of entries) {
        if (list.some((x) => x.idempotencyKey === e.idempotencyKey)) continue;
        const rec: EmailOutboxRecord = {
          id: makeOutboxId(),
          idempotencyKey: e.idempotencyKey,
          registrationId: e.registrationId,
          paymentOrderId: e.paymentOrderId ?? null,
          emailType: e.emailType,
          status: 'PENDING',
          attempts: 0,
          maxAttempts: e.maxAttempts ?? 5,
          nextAttemptAt: now,
          lockedAt: null,
          sentAt: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        list.push(rec);
        created.push(rec);
      }
      if (created.length > 0) await writeJsonFile(FILES.outbox, list);
      return created;
    });
  },

  async claimDueEmailOutbox(options?: {
    registrationId?: string;
    limit?: number;
    staleLockMs?: number;
  }): Promise<EmailOutboxRecord[]> {
    const limit = Math.min(Math.max(options?.limit || 10, 1), 100);
    const staleLockMs = Math.max(options?.staleLockMs ?? 5 * 60 * 1000, 1_000);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const staleIso = new Date(nowMs - staleLockMs).toISOString();

    if (memoryModeEnabled) {
      const due = memoryStore.emailOutbox
        .filter((e) => {
          if (options?.registrationId && e.registrationId !== options.registrationId) return false;
          if (e.attempts >= e.maxAttempts) return false;
          if (e.status === 'PENDING' && new Date(e.nextAttemptAt).getTime() <= nowMs) return true;
          if (e.status === 'PROCESSING' && e.lockedAt && new Date(e.lockedAt).getTime() < nowMs - staleLockMs) {
            return true;
          }
          return false;
        })
        .sort((a, b) => new Date(a.nextAttemptAt).getTime() - new Date(b.nextAttemptAt).getTime())
        .slice(0, limit);

      for (const e of due) {
        e.status = 'PROCESSING';
        e.lockedAt = nowIso;
        e.attempts += 1;
        e.updatedAt = nowIso;
      }
      return clone(due);
    }

    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = options?.registrationId
        ? await sql`
            WITH due AS (
              SELECT id FROM ic27_email_outbox
              WHERE registration_id = ${options.registrationId}
                AND attempts < max_attempts
                AND (
                  (status = 'PENDING' AND next_attempt_at <= ${nowIso})
                  OR (status = 'PROCESSING' AND locked_at < ${staleIso})
                )
              ORDER BY next_attempt_at ASC
              LIMIT ${limit}
              FOR UPDATE SKIP LOCKED
            )
            UPDATE ic27_email_outbox o
            SET status = 'PROCESSING',
                locked_at = ${nowIso},
                attempts = o.attempts + 1,
                updated_at = ${nowIso}
            FROM due
            WHERE o.id = due.id
            RETURNING o.*
          `
        : await sql`
            WITH due AS (
              SELECT id FROM ic27_email_outbox
              WHERE attempts < max_attempts
                AND (
                  (status = 'PENDING' AND next_attempt_at <= ${nowIso})
                  OR (status = 'PROCESSING' AND locked_at < ${staleIso})
                )
              ORDER BY next_attempt_at ASC
              LIMIT ${limit}
              FOR UPDATE SKIP LOCKED
            )
            UPDATE ic27_email_outbox o
            SET status = 'PROCESSING',
                locked_at = ${nowIso},
                attempts = o.attempts + 1,
                updated_at = ${nowIso}
            FROM due
            WHERE o.id = due.id
            RETURNING o.*
          `;
      return rows.map(mapEmailOutboxRow);
    }

    return withCollectionLock(FILES.outbox, async () => {
      const list = await readJsonFile<EmailOutboxRecord[]>(FILES.outbox, []);
      const due = list
        .filter((e) => {
          if (options?.registrationId && e.registrationId !== options.registrationId) return false;
          if (e.attempts >= e.maxAttempts) return false;
          if (e.status === 'PENDING' && new Date(e.nextAttemptAt).getTime() <= nowMs) return true;
          if (e.status === 'PROCESSING' && e.lockedAt && new Date(e.lockedAt).getTime() < nowMs - staleLockMs) {
            return true;
          }
          return false;
        })
        .sort((a, b) => new Date(a.nextAttemptAt).getTime() - new Date(b.nextAttemptAt).getTime())
        .slice(0, limit);

      for (const e of due) {
        e.status = 'PROCESSING';
        e.lockedAt = nowIso;
        e.attempts += 1;
        e.updatedAt = nowIso;
      }
      if (due.length > 0) await writeJsonFile(FILES.outbox, list);
      return due;
    });
  },

  async markEmailOutboxSent(id: string, status: 'SENT' | 'SIMULATED', sentAt: string): Promise<void> {
    if (memoryModeEnabled) {
      const found = memoryStore.emailOutbox.find((e) => e.id === id);
      if (found) {
        found.status = status;
        found.sentAt = sentAt;
        found.lockedAt = null;
        found.lastError = null;
        found.updatedAt = sentAt;
      }
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        UPDATE ic27_email_outbox
        SET status = ${status},
            sent_at = ${sentAt},
            locked_at = NULL,
            last_error = NULL,
            updated_at = ${sentAt}
        WHERE id = ${id}
      `;
      return;
    }
    await withCollectionLock(FILES.outbox, async () => {
      const list = await readJsonFile<EmailOutboxRecord[]>(FILES.outbox, []);
      const found = list.find((e) => e.id === id);
      if (found) {
        found.status = status;
        found.sentAt = sentAt;
        found.lockedAt = null;
        found.lastError = null;
        found.updatedAt = sentAt;
        await writeJsonFile(FILES.outbox, list);
      }
    });
  },

  async markEmailOutboxFailed(
    id: string,
    error: string,
    nextAttemptAt: string,
    permanent: boolean
  ): Promise<void> {
    const now = new Date().toISOString();
    const safeError = String(error || 'Unknown email delivery error').slice(0, 1000);
    const nextStatus: EmailOutboxStatus = permanent ? 'FAILED' : 'PENDING';

    if (memoryModeEnabled) {
      const found = memoryStore.emailOutbox.find((e) => e.id === id);
      if (found) {
        found.status = nextStatus;
        found.lastError = safeError;
        found.nextAttemptAt = nextAttemptAt;
        found.lockedAt = null;
        found.updatedAt = now;
      }
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        UPDATE ic27_email_outbox
        SET status = ${nextStatus},
            last_error = ${safeError},
            next_attempt_at = ${nextAttemptAt},
            locked_at = NULL,
            updated_at = ${now}
        WHERE id = ${id}
      `;
      return;
    }
    await withCollectionLock(FILES.outbox, async () => {
      const list = await readJsonFile<EmailOutboxRecord[]>(FILES.outbox, []);
      const found = list.find((e) => e.id === id);
      if (found) {
        found.status = nextStatus;
        found.lastError = safeError;
        found.nextAttemptAt = nextAttemptAt;
        found.lockedAt = null;
        found.updatedAt = now;
        await writeJsonFile(FILES.outbox, list);
      }
    });
  },

  async listEmailOutboxForRegistration(registrationId: string): Promise<EmailOutboxRecord[]> {
    if (memoryModeEnabled) {
      return clone(memoryStore.emailOutbox.filter((e) => e.registrationId === registrationId));
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = await sql`
        SELECT * FROM ic27_email_outbox
        WHERE registration_id = ${registrationId}
        ORDER BY created_at ASC
      `;
      return rows.map(mapEmailOutboxRow);
    }
    const list = await readJsonFile<EmailOutboxRecord[]>(FILES.outbox, []);
    return list.filter((e) => e.registrationId === registrationId);
  },

  async updateEmailOutboxNextAttemptForTest(id: string, nextAttemptAt: string): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Test helper cannot run in production.');
    }
    if (memoryModeEnabled) {
      const found = memoryStore.emailOutbox.find((e) => e.id === id);
      if (found) found.nextAttemptAt = nextAttemptAt;
      return;
    }
    await withCollectionLock(FILES.outbox, async () => {
      const list = await readJsonFile<EmailOutboxRecord[]>(FILES.outbox, []);
      const found = list.find((e) => e.id === id);
      if (found) {
        found.nextAttemptAt = nextAttemptAt;
        await writeJsonFile(FILES.outbox, list);
      }
    });
  },

  async appendAuditLog(entry: RegistrationAuditLog): Promise<void> {
    if (memoryModeEnabled) {
      memoryStore.auditLogs.unshift(clone(entry));
      return;
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      await sql`
        INSERT INTO ic27_audit_logs (
          id, registration_id, action, actor, actor_type, details, metadata, ip_address, created_at
        ) VALUES (
          ${entry.id}, ${entry.registrationId}, ${entry.action}, ${entry.actor},
          ${entry.actorType}, ${entry.details}, ${sql.json(entry.metadata)}, ${entry.ipAddress}, ${entry.createdAt}
        )
      `;
      return;
    }
    await withCollectionLock(FILES.audit, async () => {
      const list = await readJsonFile<RegistrationAuditLog[]>(FILES.audit, []);
      list.unshift(entry);
      await writeJsonFile(FILES.audit, list.slice(0, 2000));
    });
  },

  async listAuditLogs(options?: { registrationId?: string; limit?: number }): Promise<RegistrationAuditLog[]> {
    const limit = Math.min(Math.max(options?.limit || 200, 1), 1000);
    if (memoryModeEnabled) {
      const filtered = options?.registrationId
        ? memoryStore.auditLogs.filter((l) => l.registrationId === options.registrationId)
        : memoryStore.auditLogs;
      return clone(filtered.slice(0, limit));
    }
    if (shouldUsePostgres()) {
      const sql = await getIc27Postgres();
      const rows = options?.registrationId
        ? await sql`
            SELECT * FROM ic27_audit_logs
            WHERE registration_id = ${options.registrationId}
            ORDER BY created_at DESC
            LIMIT ${limit}
          `
        : await sql`
            SELECT * FROM ic27_audit_logs
            ORDER BY created_at DESC
            LIMIT ${limit}
          `;
      return rows.map(mapAuditRow);
    }
    const list = await readJsonFile<RegistrationAuditLog[]>(FILES.audit, []);
    const filtered = options?.registrationId
      ? list.filter((l) => l.registrationId === options.registrationId)
      : list;
    return filtered.slice(0, limit);
  },
};
