import crypto from 'crypto';
import { innovationChallengeDb } from '@/lib/innovationChallengeDb';
import {
  calculateTeamFeeServerSide,
  calculateWeightedJudgingScore,
  DEFAULT_EXTERNAL_TEAM_FEE_INR,
  extractNormalizedEmailDomain,
  getOtpSecretKey,
  getRazorpayServerConfig,
} from '@/lib/innovationChallengePricing';
import { getAwsS3Config, uploadPrivateObjectToS3 } from '@/lib/awsS3Storage';
import { emitStructuredLog } from '@/lib/cloudwatchLogger';
import {
  getThemeById,
  IC27_ACADEMIC_YEARS,
  IC27_CHALLENGE_THEMES,
  IC27_EVENT_META,
  isValidThemeId,
  resolveCanonicalThemeId,
} from '@/lib/innovationChallengeConfig';
import {
  createRazorpayOrder,
  verifyRazorpayPaymentSignature,
} from '@/lib/razorpay';
import {
  sendFinalRoundInvitationEmail,
  sendParticipantOtpEmail,
  sendPaymentReceiptEmail,
  sendProjectSubmissionConfirmationEmail,
  sendRegistrationConfirmationEmail,
  sendShortlistingAnnouncementEmail,
  sendWinnerAnnouncementEmail,
} from '@/lib/innovationChallengeEmails';
import { sanitizeFileName, sanitizePlainText, verifyUploadedFileMagicBytes } from '@/lib/collaborationSecurity';
import { isValidEmail, normalizeEmail } from '@/lib/email/validation';
import type {
  AdminRegistrationSummary,
  AwsAssetMeta,
  AwsServiceEntry,
  ChallengeThemeId,
  CouponRecord,
  EmailOtpRecord,
  InnovationChallengeSettings,
  InnovationParticipant,
  InnovationRegistration,
  JudgingRubricScores,
  PaymentTransactionRecord,
  PublicConfirmationView,
  PublicPaymentOrderView,
  PublicRegistrationSessionView,
  RegistrationAuditLog,
  RegistrationStatus,
  Round1SubmissionMeta,
  Round1SubmissionRecord,
  Round1SubmissionStatus,
  Round2Status,
  TeamSize,
  WinnerAnnouncement,
} from '@/types/innovationChallenge';

export const IC27_SESSION_COOKIE = 'ic27_reg_session';
export const SESSION_INACTIVITY_TIMEOUT_MS = 2 * 60 * 1000; // 2 minutes of inactivity
export const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_MAX_SENDS_PER_WINDOW = 3; // max 3 sends per email per 15 minutes
export const OTP_SEND_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

const otpSendInFlight = new Map<string, Promise<unknown>>();

export class ServiceError extends Error {
  statusCode: number;
  code: string;
  payload?: Record<string, unknown>;
  constructor(message: string, statusCode = 400, code = 'VALIDATION_ERROR', payload?: Record<string, unknown>) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.payload = payload;
  }
}

export const IC27_PPT_UPDATE_EMAIL = 'awssbgchandigarhuniversity@gmail.com';

function createSubmissionLockedError(
  reg: InnovationRegistration,
  existing?: { fileName?: string | null; projectTitle?: string | null; submittedAt?: string | null; status?: string | null } | null
): ServiceError {
  const fileName = existing?.fileName || reg.pptFileName || null;
  const projectTitle = existing?.projectTitle || reg.projectTitle || '';
  const submittedAt = existing?.submittedAt || reg.pptSubmittedAt || null;
  const status = existing?.status || reg.round1Status || 'SUBMITTED';
  return new ServiceError(
    `Your team has already submitted a Round 1 presentation and further uploads are permanently locked. To request an updated PPT, email ${IC27_PPT_UPDATE_EMAIL} with your Registration ID and updated deck.`,
    409,
    'SUBMISSION_LOCKED',
    {
      existingSubmission: {
        fileName,
        projectTitle,
        submittedAt,
        status,
        registrationCode: reg.registrationCode || reg.id,
      },
    }
  );
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function verifySessionTokenMatch(reg: InnovationRegistration, rawToken: string | null | undefined): boolean {
  if (!rawToken || typeof rawToken !== 'string') return false;
  const candidateHash = hashSessionToken(rawToken.trim());
  const a = Buffer.from(reg.sessionTokenHash, 'hex');
  const b = Buffer.from(candidateHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function generateNumericOtp(): string {
  return String(crypto.randomInt(100000, 1000000));
}

export function hashOtpCode(
  otp: string,
  salt: string,
  registrationId: string,
  slot: number,
  email: string
): string {
  const secret = getOtpSecretKey();
  const payload = `${registrationId}|${slot}|${normalizeEmail(email)}|${salt}|${otp}`;
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function timingSafeHexEqual(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'hex');
  const b = Buffer.from(bHex, 'hex');
  if (a.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
}

export function normalizeTeamName(name: string): string {
  return sanitizePlainText(name, 160).toLowerCase().replace(/\s+/g, ' ').trim();
}

function sanitizeMobile(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input.replace(/[^\d+\-\s()]/g, '').trim().slice(0, 20);
}

function isValidMobile(mobile: string, required: boolean): boolean {
  const digits = mobile.replace(/\D/g, '');
  if (!required && digits.length === 0) return true;
  return digits.length >= 10 && digits.length <= 15;
}

function sanitizeOptionalHttpUrl(input: unknown, fieldName: string): string {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim().slice(0, 500);
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServiceError(`${fieldName} must be a valid URL starting with https:// or http://.`, 400, 'INVALID_URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ServiceError(`${fieldName} must use https:// or http://.`, 400, 'INVALID_URL');
  }
  return parsed.toString();
}

export interface PublicCouponBreakdown {
  originalAmountInr: number;
  couponCode: string | null;
  discountAmountInr: number;
  finalAmountInr: number;
  message: string;
}

/**
 * Validates and binds a coupon code to the authenticated registration session.
 * STRICT: Never exposes internal CUUP ₹0 waiver logic or email-domain checks.
 */
export async function validateAndApplyCoupon(params: {
  registrationId: string;
  sessionToken: string | null | undefined;
  couponCode: string;
  ipAddress: string;
}): Promise<PublicCouponBreakdown> {
  const reg = await getAuthorizedSession(params.registrationId, params.sessionToken);
  if (['CONFIRMED', 'WAITLISTED', 'REJECTED'].includes(reg.status)) {
    throw new ServiceError('Coupons cannot be applied after registration is finalized.', 409, 'ALREADY_FINALIZED');
  }
  if (reg.status === 'PAYMENT_PENDING' && reg.latestGatewayOrderId) {
    throw new ServiceError(
      'A payment order has already been created for this team; coupon cannot be modified now.',
      409,
      'LOCKED_PAYMENT_PENDING'
    );
  }

  // If all members are already verified and eligible for ₹0 server-side, no coupon is needed.
  if (reg.participants.length === (reg.teamSize === 2 ? 2 : 3) && reg.participants.every((p) => p.emailVerified)) {
    const baseFee = calculateTeamFeeServerSide(reg.participants, null);
    if (!baseFee.requiresPayment) {
      reg.couponCode = null;
      reg.discountAmountInr = 0;
      reg.originalAmountInr = 0;
      reg.updatedAt = new Date().toISOString();
      await innovationChallengeDb.createOrUpdateDraft(reg);
      return {
        originalAmountInr: 0,
        couponCode: null,
        discountAmountInr: 0,
        finalAmountInr: 0,
        message: 'No payment is due for your verified team.',
      };
    }
  }

  const cleanCode = sanitizePlainText(params.couponCode, 40).toUpperCase().replace(/\s+/g, '');
  const standardFee = Math.max(
    1,
    Math.round(Number(process.env.IC27_EXTERNAL_TEAM_FEE_INR || DEFAULT_EXTERNAL_TEAM_FEE_INR))
  );

  // Removing coupon
  if (!cleanCode) {
    reg.couponCode = null;
    reg.discountAmountInr = 0;
    reg.originalAmountInr = standardFee;
    reg.updatedAt = new Date().toISOString();
    await innovationChallengeDb.createOrUpdateDraft(reg);
    return {
      originalAmountInr: standardFee,
      couponCode: null,
      discountAmountInr: 0,
      finalAmountInr: standardFee,
      message: 'Coupon removed. Standard per-team fee applies.',
    };
  }

  // Prevent duplicate coupon application to the same team
  if (reg.couponCode && reg.couponCode.toUpperCase() === cleanCode) {
    const discount = Math.min(reg.discountAmountInr || 0, standardFee);
    return {
      originalAmountInr: standardFee,
      couponCode: cleanCode,
      discountAmountInr: discount,
      finalAmountInr: Math.max(0, standardFee - discount),
      message: `Coupon ${cleanCode} is already applied to your team (one-time per team).`,
    };
  }

  const coupon = await innovationChallengeDb.getCouponByCode(cleanCode);
  if (!coupon || !coupon.active) {
    throw new ServiceError('Invalid or inactive coupon code.', 400, 'INVALID_COUPON');
  }
  if (coupon.expiresAt) {
    const expiryMs = new Date(coupon.expiresAt).getTime();
    if (Number.isFinite(expiryMs) && Date.now() > expiryMs) {
      throw new ServiceError('This coupon has expired.', 400, 'COUPON_EXPIRED');
    }
  }
  if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) {
    throw new ServiceError('This coupon has reached its maximum usage limit.', 409, 'COUPON_LIMIT_REACHED');
  }
  if (!Number.isFinite(coupon.discountInr) || coupon.discountInr < 0 || coupon.discountInr >= standardFee) {
    throw new ServiceError(
      'This coupon configuration is invalid and cannot be applied.',
      400,
      'INVALID_COUPON_DISCOUNT'
    );
  }

  const discountAmountInr = Math.round(coupon.discountInr);
  const finalAmountInr = standardFee - discountAmountInr;
  if (finalAmountInr < 1) {
    throw new ServiceError(
      'Coupon discount cannot reduce payable team fee below INR 1.',
      400,
      'INVALID_PAYMENT_AMOUNT'
    );
  }

  reg.couponCode = coupon.code;
  reg.originalAmountInr = standardFee;
  reg.discountAmountInr = discountAmountInr;
  reg.updatedAt = new Date().toISOString();
  await innovationChallengeDb.createOrUpdateDraft(reg);

  await logAudit({
    registrationId: reg.id,
    action: 'COUPON_APPLIED',
    actor: reg.participants[0]?.email || 'LEADER',
    actorType: 'PARTICIPANT',
    details: `Coupon ${coupon.code} applied (flat -₹${discountAmountInr} per team).`,
    metadata: { couponCode: coupon.code, discountAmountInr, standardFee, finalAmountInr },
    ipAddress: params.ipAddress,
  });
  emitStructuredLog('INFO', 'COUPON_APPLIED', { registrationId: reg.id, couponCode: coupon.code, discountAmountInr });

  return {
    originalAmountInr: standardFee,
    couponCode: coupon.code,
    discountAmountInr,
    finalAmountInr,
    message: `Coupon ${coupon.code} applied: ₹${discountAmountInr} off per team.`,
  };
}

export interface ParticipantDraftInput {
  slot: 1 | 2 | 3;
  fullName: string;
  email: string;
  college: string;
  course: string;
  academicYear: string;
  mobile?: string;
}

export interface SaveRegistrationDraftInput {
  registrationId?: string | null;
  sessionToken?: string | null;
  teamName: string;
  teamSize?: number | null;
  themeId: string;
  projectTitle?: string;
  projectDescription?: string;
  awsIntegrationAcknowledged?: boolean;
  participants: ParticipantDraftInput[];
  ipAddress: string;
}

const AWS_SECRET_PATTERNS = [
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /aws_secret_access_key\s*[:=]\s*[^\s]{8,}/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

function assertNoAwsCredentialsInText(value: string, fieldLabel: string): void {
  for (const rx of AWS_SECRET_PATTERNS) {
    if (rx.test(value)) {
      throw new ServiceError(
        `Security warning: ${fieldLabel} appears to contain an AWS access key, secret key, or private key. Remove all credentials before submitting.`,
        400,
        'AWS_SECRET_DETECTED'
      );
    }
  }
}

const ALLOWED_AWS_ASSET_EXTENSIONS: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

export function validateAwsAssetUpload(params: {
  fileName: string;
  buffer: Buffer;
  label: string;
  maxFileSizeMb?: number;
}): { safeFileName: string; mimeType: string; sizeBytes: number } {
  const safeFileName = sanitizeFileName(params.fileName);
  const dotIdx = safeFileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? safeFileName.slice(dotIdx).toLowerCase() : '';
  const canonicalMime = ALLOWED_AWS_ASSET_EXTENSIONS[ext];
  if (!canonicalMime) {
    throw new ServiceError(
      `${params.label} must be a PNG, JPG, JPEG, WebP, or PDF file.`,
      400,
      'INVALID_AWS_ASSET_TYPE'
    );
  }
  const maxMb = Math.max(1, params.maxFileSizeMb ?? 10);
  const sizeBytes = params.buffer.length;
  if (sizeBytes === 0) {
    throw new ServiceError(`${params.label} file is empty.`, 400, 'EMPTY_AWS_ASSET');
  }
  if (sizeBytes > maxMb * 1024 * 1024) {
    throw new ServiceError(`${params.label} exceeds the maximum size of ${maxMb} MB.`, 400, 'AWS_ASSET_TOO_LARGE');
  }
  if (!verifyUploadedFileMagicBytes(params.buffer, canonicalMime)) {
    throw new ServiceError(
      `${params.label} content does not match a valid PNG, JPG, WebP, or PDF file.`,
      400,
      'INVALID_AWS_ASSET_SIGNATURE'
    );
  }
  return { safeFileName, mimeType: canonicalMime, sizeBytes };
}

export async function logAudit(params: {
  registrationId: string | null;
  action: string;
  actor: string;
  actorType: RegistrationAuditLog['actorType'];
  details: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
}): Promise<void> {
  await innovationChallengeDb.appendAuditLog({
    id: makeId('ic27_log'),
    registrationId: params.registrationId,
    action: params.action,
    actor: params.actor,
    actorType: params.actorType,
    details: params.details,
    metadata: params.metadata || {},
    ipAddress: params.ipAddress || '',
    createdAt: new Date().toISOString(),
  });
}

/**
 * STRICT PUBLIC SERIALIZER — never exposes fee tier, amount, matched domain count,
 * admin notes, IP address, or OTP hashes.
 */
export async function toPublicSessionView(
  reg: InnovationRegistration
): Promise<PublicRegistrationSessionView> {
  const otps = await innovationChallengeDb.listOtpsForRegistration(reg.id);
  const latestBySlot = new Map<number, EmailOtpRecord>();
  for (const o of otps) {
    if (!latestBySlot.has(o.participantSlot)) {
      latestBySlot.set(o.participantSlot, o);
    }
  }

  const sinceIso = new Date(Date.now() - OTP_SEND_WINDOW_MS).toISOString();
  const sortedRaw = reg.participants.slice().sort((a, b) => a.slot - b.slot);

  const emailStatsList = await Promise.all(
    sortedRaw.map(async (p) => {
      if (p.emailVerified) {
        return { count: 0, oldestCreatedAt: null, latestForEmail: null as EmailOtpRecord | null };
      }
      const [stats, latestForEmail] = await Promise.all([
        innovationChallengeDb.countOtpsSentForEmailSince(p.email, sinceIso),
        innovationChallengeDb.getLatestOtpForEmail(p.email),
      ]);
      return { ...stats, latestForEmail };
    })
  );

  const participants = sortedRaw.map((p, idx) => {
    const latest = latestBySlot.get(p.slot);
    const stats = emailStatsList[idx];
    const latestSameEmail =
      latest && latest.email.toLowerCase() === p.email.toLowerCase() ? latest : null;
    const otpActive = Boolean(
      latestSameEmail && !latestSameEmail.invalidatedAt && !latestSameEmail.consumedAt
    );
    const effectiveCooldownSource =
      stats.latestForEmail &&
      (!latestSameEmail ||
        new Date(stats.latestForEmail.resendAvailableAt).getTime() >
          new Date(latestSameEmail.resendAvailableAt).getTime())
        ? stats.latestForEmail
        : latestSameEmail;
    const sendsUsed = Math.min(stats.count, OTP_MAX_SENDS_PER_WINDOW);
    const sendsRemaining = Math.max(0, OTP_MAX_SENDS_PER_WINDOW - stats.count);
    const rateLimitResetAt =
      stats.count >= OTP_MAX_SENDS_PER_WINDOW && stats.oldestCreatedAt
        ? new Date(new Date(stats.oldestCreatedAt).getTime() + OTP_SEND_WINDOW_MS).toISOString()
        : null;
    const attemptsRemaining = otpActive && latestSameEmail
      ? Math.max(0, latestSameEmail.maxAttempts - latestSameEmail.attempts)
      : null;
    const maxAttemptsReached = Boolean(
      latestSameEmail && latestSameEmail.attempts >= latestSameEmail.maxAttempts
    );

    return {
      slot: p.slot,
      role: p.role,
      fullName: p.fullName,
      email: p.email,
      college: p.college,
      course: p.course,
      academicYear: p.academicYear,
      mobile: p.mobile,
      emailVerified: p.emailVerified,
      emailVerifiedAt: p.emailVerifiedAt,
      otpSent: Boolean(p.otpLastSentAt) || Boolean(latestSameEmail),
      otpExpiresAt: otpActive && latestSameEmail ? latestSameEmail.expiresAt : null,
      resendAvailableAt: effectiveCooldownSource ? effectiveCooldownSource.resendAvailableAt : null,
      otpSendsUsed: sendsUsed,
      otpSendsRemaining: sendsRemaining,
      otpMaxSends: OTP_MAX_SENDS_PER_WINDOW,
      otpRateLimitResetAt: rateLimitResetAt,
      otpAttemptsRemaining: attemptsRemaining,
      otpMaxAttemptsReached: maxAttemptsReached,
    };
  });

  const theme = getThemeById(reg.themeId);
  const teamSize: TeamSize = reg.teamSize === 2 ? 2 : reg.teamSize === 3 ? 3 : participants.length === 2 ? 2 : 3;
  const allEmailsVerified =
    participants.length === teamSize && participants.every((p) => p.emailVerified);

  // Authoritative server-side fee preview computed ONLY after all team members
  // complete email OTP verification. Never exposes internal fee tiers or domains.
  let feePreview: PublicRegistrationSessionView['feePreview'] = null;
  if (allEmailsVerified) {
    try {
      let appliedCoupon: { code: string; discountInr: number } | null = null;
      if (reg.couponCode && reg.discountAmountInr > 0) {
        const standardFee = Math.max(
          1,
          Math.round(Number(process.env.IC27_EXTERNAL_TEAM_FEE_INR || DEFAULT_EXTERNAL_TEAM_FEE_INR))
        );
        if (Number.isFinite(reg.discountAmountInr) && reg.discountAmountInr < standardFee) {
          appliedCoupon = { code: reg.couponCode, discountInr: reg.discountAmountInr };
        }
      }
      const computed = calculateTeamFeeServerSide(reg.participants, appliedCoupon);
      feePreview = {
        originalAmountInr: computed.originalAmountInr,
        couponCode: computed.couponCode,
        discountAmountInr: computed.discountAmountInr,
        finalAmountInr: computed.feeAmountInr,
        requiresPayment: computed.requiresPayment,
      };
    } catch {
      feePreview = null;
    }
  }

  return {
    registrationId: reg.id,
    registrationCode: reg.registrationCode,
    teamName: reg.teamName,
    teamSize,
    themeId: reg.themeId,
    themeName: theme?.name || reg.themeId,
    projectTitle: reg.projectTitle,
    projectDescription: reg.projectDescription,
    status: reg.status,
    allEmailsVerified,
    awsIntegrationAcknowledged: Boolean(reg.awsIntegrationAcknowledged),
    feePreview,
    participants,
    round1Status: reg.round1Status || 'NOT_SUBMITTED',
    round2Status: reg.round2Status || 'NOT_QUALIFIED',
    pptSubmittedAt: reg.pptSubmittedAt || null,
    pptFileName: reg.pptFileName || null,
    confirmedAt: reg.confirmedAt,
  };
}

/**
 * STRICT PUBLIC CONFIRMATION SERIALIZER — never exposes fee tier or college pricing labels.
 */
export function toPublicConfirmationView(reg: InnovationRegistration): PublicConfirmationView {
  const theme = getThemeById(reg.themeId);
  const teamSize: TeamSize = reg.teamSize === 2 ? 2 : reg.teamSize === 3 ? 3 : reg.participants.length === 2 ? 2 : 3;
  return {
    registrationCode: reg.registrationCode || reg.id,
    teamName: reg.teamName,
    teamSize,
    themeId: reg.themeId,
    themeName: theme?.name || reg.themeId,
    projectTitle: reg.projectTitle,
    status: reg.status,
    round1Status: reg.round1Status || 'NOT_SUBMITTED',
    round2Status: reg.round2Status || 'NOT_QUALIFIED',
    pptSubmittedAt: reg.pptSubmittedAt || null,
    pptFileName: reg.pptFileName || null,
    participants: reg.participants
      .slice()
      .sort((a, b) => a.slot - b.slot)
      .map((p) => ({
        slot: p.slot,
        role: p.role,
        fullName: p.fullName,
        college: p.college,
      })),
    confirmedAt: reg.confirmedAt || new Date().toISOString(),
    eventName: IC27_EVENT_META.fullTitle,
  };
}

export async function saveRegistrationDraft(
  input: SaveRegistrationDraftInput
): Promise<{
  registration: InnovationRegistration;
  sessionToken: string;
  publicView: PublicRegistrationSessionView;
}> {
  const settings = await innovationChallengeDb.getSettings();
  if (!settings.registrationOpen) {
    throw new ServiceError(
      'Registration is currently closed by the organizers.',
      403,
      'REGISTRATION_CLOSED'
    );
  }

  if (input.awsIntegrationAcknowledged === false) {
    throw new ServiceError(
      'You must acknowledge the mandatory AWS Technology Integration requirement before registering.',
      400,
      'AWS_ACKNOWLEDGEMENT_REQUIRED'
    );
  }

  const teamName = sanitizePlainText(input.teamName, 120);
  if (teamName.length < 2) {
    throw new ServiceError('Team name must be at least 2 characters.', 400, 'INVALID_TEAM_NAME');
  }
  const teamNameNormalized = normalizeTeamName(teamName);

  const rawThemeId = sanitizePlainText(input.themeId, 64);
  const resolvedThemeId = isValidThemeId(rawThemeId) ? rawThemeId : resolveCanonicalThemeId(rawThemeId);
  if (!resolvedThemeId) {
    throw new ServiceError('Please select a valid challenge theme.', 400, 'INVALID_THEME');
  }
  const themeId = resolvedThemeId;

  const projectTitle = sanitizePlainText(input.projectTitle || '', 160);
  const projectDescription = sanitizePlainText(input.projectDescription || '', 1000);

  if (!Array.isArray(input.participants)) {
    throw new ServiceError('Participants list is required.', 400, 'INVALID_TEAM_SIZE');
  }

  const requestedSize =
    input.teamSize !== undefined && input.teamSize !== null
      ? Number(input.teamSize)
      : input.participants.length;

  if (requestedSize !== 2 && requestedSize !== 3) {
    throw new ServiceError('Team size must be either 2 or 3 participants.', 400, 'INVALID_TEAM_SIZE');
  }

  if (input.participants.length !== requestedSize) {
    throw new ServiceError(
      `Expected ${requestedSize} participants for the selected team size.`,
      400,
      'INVALID_TEAM_SIZE'
    );
  }

  const teamSize: TeamSize = requestedSize;
  const allowedSlots = teamSize === 2 ? new Set([1, 2]) : new Set([1, 2, 3]);
  const seenSlots = new Set<number>();
  const seenEmails = new Set<string>();
  const validYears = new Set<string>(IC27_ACADEMIC_YEARS);

  const normalizedParticipants: Array<{
    slot: 1 | 2 | 3;
    role: 'LEADER' | 'MEMBER';
    fullName: string;
    email: string;
    emailDomain: string;
    college: string;
    course: string;
    academicYear: string;
    mobile: string;
  }> = [];

  const sortedInputs = [...input.participants].sort((a, b) => Number(a.slot) - Number(b.slot));
  for (const p of sortedInputs) {
    const slot = Number(p.slot);
    if (!allowedSlots.has(slot) || seenSlots.has(slot)) {
      throw new ServiceError(
        teamSize === 2
          ? 'Two-member teams must occupy unique slots 1 and 2.'
          : 'Three-member teams must occupy unique slots 1, 2, and 3.',
        400,
        'INVALID_SLOT'
      );
    }
    seenSlots.add(slot);

    const role = slot === 1 ? 'LEADER' : 'MEMBER';
    const fullName = sanitizePlainText(p.fullName, 120);
    if (fullName.length < 2) {
      throw new ServiceError(`Participant ${slot} full name is required.`, 400, 'INVALID_PARTICIPANT');
    }

    const email = normalizeEmail(p.email);
    if (!isValidEmail(email)) {
      throw new ServiceError(`Participant ${slot} must have a valid email address.`, 400, 'INVALID_EMAIL');
    }
    if (seenEmails.has(email)) {
      throw new ServiceError(
        'Each participant must provide their own unique email address.',
        400,
        'DUPLICATE_EMAIL_IN_TEAM'
      );
    }
    seenEmails.add(email);

    const college = sanitizePlainText(p.college, 180);
    if (college.length < 2) {
      throw new ServiceError(`Participant ${slot} college/university is required.`, 400, 'INVALID_COLLEGE');
    }

    const course = sanitizePlainText(p.course, 120);
    if (course.length < 2) {
      throw new ServiceError(`Participant ${slot} course is required.`, 400, 'INVALID_COURSE');
    }

    const academicYear = sanitizePlainText(p.academicYear, 40);
    if (!validYears.has(academicYear)) {
      throw new ServiceError(`Participant ${slot} academic year is invalid.`, 400, 'INVALID_YEAR');
    }

    const mobile = sanitizeMobile(p.mobile);
    if (!isValidMobile(mobile, slot === 1)) {
      throw new ServiceError(
        slot === 1
          ? 'Team Leader must provide a valid 10–15 digit mobile number.'
          : `Participant ${slot} mobile number format is invalid.`,
        400,
        'INVALID_MOBILE'
      );
    }

    normalizedParticipants.push({
      slot: slot as 1 | 2 | 3,
      role,
      fullName,
      email,
      emailDomain: extractNormalizedEmailDomain(email),
      college,
      course,
      academicYear,
      mobile,
    });
  }

  let existing: InnovationRegistration | null = null;
  let sessionToken = input.sessionToken?.trim() || '';

  if (input.registrationId) {
    const candidate = await innovationChallengeDb.getRegistrationById(input.registrationId);
    if (candidate) {
      if (!verifySessionTokenMatch(candidate, sessionToken)) {
        throw new ServiceError(
          'Unauthorized session access. Please restart your registration.',
          403,
          'INVALID_SESSION'
        );
      }
      if (['CONFIRMED', 'WAITLISTED', 'REJECTED'].includes(candidate.status)) {
        throw new ServiceError(
          'This registration has already been finalized and cannot be modified.',
          409,
          'ALREADY_FINALIZED'
        );
      }
      if (candidate.status === 'PAYMENT_PENDING') {
        throw new ServiceError(
          'Email addresses and team details cannot be altered once registration is awaiting payment.',
          409,
          'LOCKED_PAYMENT_PENDING'
        );
      }
      if (isRegistrationInactiveExpired(candidate)) {
        await expireRegistrationSession(candidate, 'inactivity_timeout', input.ipAddress);
        throw new ServiceError('Session Expired – Please Start Again', 401, 'SESSION_EXPIRED');
      }
      existing = candidate;
    }
  }

  // Run indexed duplicate checks in parallel (no full-table scans)
  const [dupTeam, dupEmails] = await Promise.all([
    innovationChallengeDb.findActiveDuplicateTeamName(teamNameNormalized, existing?.id || ''),
    innovationChallengeDb.findActiveDuplicateEmails(
      normalizedParticipants.map((p) => p.email),
      existing?.id || ''
    ),
  ]);
  if (dupTeam) {
    throw new ServiceError(
      'This team name is already registered. Please choose a different team name.',
      409,
      'DUPLICATE_TEAM_NAME'
    );
  }
  if (dupEmails.length > 0) {
    throw new ServiceError(
      `One or more email addresses are already registered with another team (${dupEmails[0].email}).`,
      409,
      'DUPLICATE_EMAIL_REGISTERED'
    );
  }

  const now = new Date().toISOString();
  const isNew = !existing;
  if (isNew || !sessionToken) {
    sessionToken = generateSessionToken();
  }
  const registrationId = existing?.id || makeId('ic27_reg');
  const sessionTokenHash = existing?.sessionTokenHash || hashSessionToken(sessionToken);

  const invalidatedSlots: Array<1 | 2 | 3> = [];
  const participants: InnovationParticipant[] = normalizedParticipants.map((np) => {
    const prev = existing?.participants.find((p) => p.slot === np.slot);
    const emailChanged = Boolean(prev && prev.email.toLowerCase() !== np.email.toLowerCase());
    if (emailChanged) {
      invalidatedSlots.push(np.slot);
    }
    return {
      id: prev?.id || makeId(`ic27_p${np.slot}`),
      registrationId,
      slot: np.slot,
      role: np.role,
      fullName: np.fullName,
      email: np.email,
      emailDomain: np.emailDomain,
      college: np.college,
      course: np.course,
      academicYear: np.academicYear,
      mobile: np.mobile,
      emailVerified: prev && !emailChanged ? prev.emailVerified : false,
      emailVerifiedAt: prev && !emailChanged ? prev.emailVerifiedAt : null,
      otpLastSentAt: prev && !emailChanged ? prev.otpLastSentAt : null,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
    };
  });

  // Also invalidate any open OTP on removed slot 3 when downsizing from 3 to 2
  if (teamSize === 2 && existing?.participants.some((p) => p.slot === 3)) {
    await innovationChallengeDb.invalidateOpenOtpsForSlot(registrationId, 3);
  }

  for (const slot of invalidatedSlots) {
    await innovationChallengeDb.invalidateOpenOtpsForSlot(registrationId, slot);
  }

  const registration: InnovationRegistration = {
    id: registrationId,
    registrationCode: existing?.registrationCode || null,
    sessionTokenHash,
    teamName,
    teamNameNormalized,
    teamSize,
    themeId: themeId as ChallengeThemeId,
    projectTitle,
    projectDescription,
    status: existing?.status === 'VERIFYING' ? 'VERIFYING' : 'VERIFYING',
    internalFeeTier: 'UNCOMPUTED',
    originalAmountInr: existing?.originalAmountInr || 0,
    couponCode: existing?.couponCode || null,
    discountAmountInr: existing?.discountAmountInr || 0,
    feeAmountInr: 0,
    feeAmountPaise: 0,
    currency: 'INR',
    approvedDomainMatchCount: 0,
    paymentStatus: existing?.paymentStatus || 'PENDING',
    paymentGateway: existing?.paymentGateway || null,
    latestGatewayOrderId: existing?.latestGatewayOrderId || null,
    latestGatewayPaymentId: existing?.latestGatewayPaymentId || null,
    confirmationEmailStatus: existing?.confirmationEmailStatus || 'NOT_SENT',
    confirmationEmailSentAt: existing?.confirmationEmailSentAt || null,
    receiptEmailStatus: existing?.receiptEmailStatus || 'NOT_SENT',
    receiptEmailSentAt: existing?.receiptEmailSentAt || null,
    adminNotes: existing?.adminNotes || '',
    duplicateFlag: false,
    duplicateFlagReason: '',
    ipAddress: input.ipAddress,
    round1Status: existing?.round1Status || 'NOT_SUBMITTED',
    round2Status: existing?.round2Status || 'NOT_QUALIFIED',
    rubricScores: existing?.rubricScores || null,
    juryScore: existing?.juryScore ?? null,
    juryFeedback: existing?.juryFeedback || '',
    round2RubricScores: existing?.round2RubricScores || null,
    round2Score: existing?.round2Score ?? null,
    round2Feedback: existing?.round2Feedback || '',
    assignedJudge: existing?.assignedJudge || null,
    winnerRank: existing?.winnerRank ?? null,
    winnerLabel: existing?.winnerLabel || null,
    certificateEligible: existing?.certificateEligible ?? false,
    pptSubmittedAt: existing?.pptSubmittedAt || null,
    pptFileName: existing?.pptFileName || null,
    githubUrl: existing?.githubUrl || '',
    demoUrl: existing?.demoUrl || '',
    awsIntegrationAcknowledged:
      input.awsIntegrationAcknowledged !== undefined
        ? Boolean(input.awsIntegrationAcknowledged)
        : Boolean(existing?.awsIntegrationAcknowledged),
    awsServices: existing?.awsServices || [],
    awsIntegrationVerified: Boolean(existing?.awsIntegrationVerified),
    awsReviewNotes: existing?.awsReviewNotes || '',
    round2QualifiedAt: existing?.round2QualifiedAt || null,
    submittedAt: existing?.submittedAt || null,
    confirmedAt: existing?.confirmedAt || null,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
    participants,
  };

  await innovationChallengeDb.createOrUpdateDraft(registration);

  await logAudit({
    registrationId,
    action: isNew ? 'REGISTRATION_DRAFT_CREATED' : 'REGISTRATION_DRAFT_UPDATED',
    actor: normalizedParticipants[0].email,
    actorType: 'PARTICIPANT',
    details: isNew
      ? `Draft created for ${teamSize}-member team "${teamName}" (${themeId})`
      : `Draft updated for ${teamSize}-member team "${teamName}"${invalidatedSlots.length ? `; reset verification on slots ${invalidatedSlots.join(', ')}` : ''}`,
    metadata: { teamName, teamSize, themeId, invalidatedSlots },
    ipAddress: input.ipAddress,
  });

  const publicView = await toPublicSessionView(registration);
  return { registration, sessionToken, publicView };
}

function isInactivityExpirableStatus(status: RegistrationStatus): boolean {
  return status === 'DRAFT' || status === 'VERIFYING';
}

function isRegistrationInactiveExpired(reg: Pick<InnovationRegistration, 'status' | 'updatedAt' | 'createdAt'>): boolean {
  if (!isInactivityExpirableStatus(reg.status)) return false;
  const lastMs = new Date(reg.updatedAt || reg.createdAt).getTime();
  if (!Number.isFinite(lastMs)) return false;
  return Date.now() - lastMs >= SESSION_INACTIVITY_TIMEOUT_MS;
}

async function expireRegistrationSession(
  reg: InnovationRegistration,
  reason: 'inactivity_timeout' | 'client_timeout',
  ipAddress = ''
): Promise<void> {
  if (!isInactivityExpirableStatus(reg.status)) return;
  const nowIso = new Date().toISOString();
  const revokedHash = crypto
    .createHash('sha256')
    .update(`REVOKED:${crypto.randomBytes(32).toString('hex')}`)
    .digest('hex');

  const invalidated = await innovationChallengeDb.invalidateRegistrationSession(
    reg.id,
    revokedHash,
    nowIso
  );
  if (!invalidated) return;

  await Promise.all([
    innovationChallengeDb.invalidateOpenOtpsForSlot(reg.id, 1),
    innovationChallengeDb.invalidateOpenOtpsForSlot(reg.id, 2),
    innovationChallengeDb.invalidateOpenOtpsForSlot(reg.id, 3),
  ]);

  await logAudit({
    registrationId: reg.id,
    action: 'SESSION_EXPIRED_INACTIVITY',
    actor: reg.participants[0]?.email || 'SYSTEM',
    actorType: 'SYSTEM',
    details: `Registration session invalidated after inactivity timeout (${reason}).`,
    metadata: { reason, timeoutMs: SESSION_INACTIVITY_TIMEOUT_MS },
    ipAddress,
  });
}

export async function getAuthorizedSession(
  registrationId: string,
  sessionToken: string | null | undefined,
  options?: { ipAddress?: string }
): Promise<InnovationRegistration> {
  if (!registrationId) {
    throw new ServiceError('Registration session ID is required.', 400, 'MISSING_SESSION');
  }
  const reg = await innovationChallengeDb.getRegistrationById(registrationId);
  if (!reg) {
    throw new ServiceError('Registration session not found.', 404, 'SESSION_NOT_FOUND');
  }
  if (!verifySessionTokenMatch(reg, sessionToken)) {
    throw new ServiceError('Invalid registration session.', 403, 'INVALID_SESSION');
  }
  if (isRegistrationInactiveExpired(reg)) {
    await expireRegistrationSession(reg, 'inactivity_timeout', options?.ipAddress || '');
    throw new ServiceError('Session Expired – Please Start Again', 401, 'SESSION_EXPIRED');
  }
  return reg;
}

export async function touchAuthorizedSessionActivity(params: {
  registrationId: string;
  sessionToken: string | null | undefined;
  ipAddress: string;
}): Promise<{ active: true; lastActivityAt: string; expiresAt: string; timeoutMs: number }> {
  const reg = await getAuthorizedSession(params.registrationId, params.sessionToken, {
    ipAddress: params.ipAddress,
  });
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  if (isInactivityExpirableStatus(reg.status)) {
    await innovationChallengeDb.touchRegistrationActivity(reg.id, nowIso);
  }
  return {
    active: true,
    lastActivityAt: nowIso,
    expiresAt: new Date(nowMs + SESSION_INACTIVITY_TIMEOUT_MS).toISOString(),
    timeoutMs: SESSION_INACTIVITY_TIMEOUT_MS,
  };
}

export async function expireAuthorizedSession(params: {
  registrationId: string;
  sessionToken: string | null | undefined;
  ipAddress: string;
}): Promise<{ expired: true }> {
  if (params.registrationId && params.sessionToken) {
    const reg = await innovationChallengeDb.getRegistrationById(params.registrationId);
    if (reg && verifySessionTokenMatch(reg, params.sessionToken) && isInactivityExpirableStatus(reg.status)) {
      await expireRegistrationSession(reg, 'client_timeout', params.ipAddress);
    }
  }
  return { expired: true };
}

export async function issueOtpForParticipant(params: {
  registrationId: string;
  sessionToken: string | null | undefined;
  slot: 1 | 2 | 3;
  ipAddress: string;
  /** Test-only hook invoked server-side when running automated unit tests. Never exposed via API. */
  __onGeneratedOtpForTest?: (otp: string) => void;
}): Promise<{
  publicView: PublicRegistrationSessionView;
  expiresAt: string;
  resendAvailableAt: string;
  deliveryStatus: string;
  sendsUsed: number;
  sendsRemaining: number;
  maxSends: number;
  rateLimitResetAt: string | null;
}> {
  const reg = await getAuthorizedSession(params.registrationId, params.sessionToken);

  if (['CONFIRMED', 'WAITLISTED', 'REJECTED', 'PAYMENT_PENDING'].includes(reg.status)) {
    throw new ServiceError(
      'Verification cannot be modified for this registration status.',
      409,
      'REGISTRATION_LOCKED'
    );
  }

  const participant = reg.participants.find((p) => p.slot === params.slot);
  if (!participant) {
    throw new ServiceError('Participant slot not found.', 404, 'SLOT_NOT_FOUND');
  }

  if (participant.emailVerified) {
    throw new ServiceError('This email address is already verified.', 409, 'ALREADY_VERIFIED');
  }

  // Prevent duplicate OTP dispatch from concurrent requests for the same email
  const emailKey = participant.email.trim().toLowerCase();
  if (otpSendInFlight.has(emailKey)) {
    throw new ServiceError(
      'A verification code is already being sent to this email. Please wait a moment.',
      429,
      'OTP_SEND_IN_PROGRESS'
    );
  }

  const task = (async () => {
    const dupEmail = await innovationChallengeDb.findActiveDuplicateEmails([participant.email], reg.id);
    if (dupEmail.length > 0) {
      throw new ServiceError(
        'This email address is already registered with another active team.',
        409,
        'DUPLICATE_EMAIL_REGISTERED'
      );
    }

    const nowMs = Date.now();
    const windowStartIso = new Date(nowMs - OTP_SEND_WINDOW_MS).toISOString();

    // Persistent cross-instance per-email 15-minute window check (max 3 sends per 15 min)
    const [sendStats, latestForEmail, latestForSlot] = await Promise.all([
      innovationChallengeDb.countOtpsSentForEmailSince(emailKey, windowStartIso),
      innovationChallengeDb.getLatestOtpForEmail(emailKey),
      innovationChallengeDb.getLatestOtpForSlot(reg.id, params.slot),
    ]);

    if (sendStats.count >= OTP_MAX_SENDS_PER_WINDOW) {
      const resetMs = sendStats.oldestCreatedAt
        ? new Date(sendStats.oldestCreatedAt).getTime() + OTP_SEND_WINDOW_MS
        : nowMs + OTP_SEND_WINDOW_MS;
      const waitMin = Math.max(1, Math.ceil((resetMs - nowMs) / 60_000));
      const resetIso = new Date(resetMs).toISOString();
      throw new ServiceError(
        `Maximum ${OTP_MAX_SENDS_PER_WINDOW} OTP requests reached for this email in 15 minutes. Please try again in about ${waitMin} minute${waitMin === 1 ? '' : 's'}.`,
        429,
        'OTP_RATE_LIMIT',
        { rateLimitResetAt: resetIso, sendsUsed: sendStats.count, sendsRemaining: 0, maxSends: OTP_MAX_SENDS_PER_WINDOW }
      );
    }

    // Enforce persistent 60-second resend cooldown per email (works across refreshes & browsers)
    const cooldownCandidate = [latestForEmail, latestForSlot]
      .filter((x): x is EmailOtpRecord => Boolean(x && x.email.toLowerCase() === emailKey))
      .sort((a, b) => new Date(b.resendAvailableAt).getTime() - new Date(a.resendAvailableAt).getTime())[0];

    if (cooldownCandidate && nowMs < new Date(cooldownCandidate.resendAvailableAt).getTime()) {
      const waitSec = Math.ceil((new Date(cooldownCandidate.resendAvailableAt).getTime() - nowMs) / 1000);
      throw new ServiceError(
        `Please wait ${waitSec} second${waitSec === 1 ? '' : 's'} before requesting a new verification code.`,
        429,
        'RESEND_COOLDOWN',
        {
          resendAvailableAt: cooldownCandidate.resendAvailableAt,
          retryAfterSeconds: waitSec,
          sendsUsed: sendStats.count,
          sendsRemaining: Math.max(0, OTP_MAX_SENDS_PER_WINDOW - sendStats.count),
          maxSends: OTP_MAX_SENDS_PER_WINDOW,
        }
      );
    }

    // Invalidate all prior open OTPs for this slot immediately
    await innovationChallengeDb.invalidateOpenOtpsForSlot(reg.id, params.slot);

    const otpCode = generateNumericOtp();
    if (params.__onGeneratedOtpForTest && process.env.NODE_ENV !== 'production') {
      params.__onGeneratedOtpForTest(otpCode);
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtpCode(otpCode, salt, reg.id, params.slot, participant.email);
    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + OTP_TTL_MS).toISOString();
    const resendAvailableAt = new Date(nowMs + OTP_RESEND_COOLDOWN_MS).toISOString();

    // Persist OTP record BEFORE email dispatch so concurrent serverless instances
    // immediately observe the send count & 60s cooldown window.
    const otpRecord: EmailOtpRecord = {
      id: makeId('ic27_otp'),
      registrationId: reg.id,
      participantSlot: params.slot,
      email: participant.email,
      otpHash,
      otpSalt: salt,
      expiresAt,
      resendAvailableAt,
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      consumedAt: null,
      invalidatedAt: null,
      deliveryStatus: 'NOT_SENT',
      providerMessageId: null,
      createdAt,
    };
    await innovationChallengeDb.saveOtp(otpRecord);

    const dispatch = await sendParticipantOtpEmail({
      recipientEmail: participant.email,
      recipientName: participant.fullName,
      teamName: reg.teamName,
      otpCode,
      expiresMinutes: 5,
    });

    otpRecord.deliveryStatus = dispatch.deliveryStatus;
    otpRecord.providerMessageId = dispatch.messageId;
    if (dispatch.deliveryStatus === 'FAILED') {
      otpRecord.invalidatedAt = new Date().toISOString();
    }
    await innovationChallengeDb.saveOtp(otpRecord);

    participant.otpLastSentAt = createdAt;
    participant.updatedAt = createdAt;
    reg.updatedAt = createdAt;
    await innovationChallengeDb.createOrUpdateDraft(reg);

    await logAudit({
      registrationId: reg.id,
      action: 'OTP_SENT',
      actor: participant.email,
      actorType: 'SYSTEM',
      details: `Verification OTP issued for participant slot ${params.slot} (${dispatch.deliveryStatus}, send ${sendStats.count + 1}/${OTP_MAX_SENDS_PER_WINDOW})`,
      metadata: { slot: params.slot, deliveryStatus: dispatch.deliveryStatus, expiresAt, sendCountInWindow: sendStats.count + 1 },
      ipAddress: params.ipAddress,
    });

    if (dispatch.deliveryStatus === 'FAILED') {
      throw new ServiceError(
        'Unable to deliver the verification email right now. Please verify the email address and retry.',
        502,
        'EMAIL_DELIVERY_FAILED'
      );
    }

    const sendsUsed = Math.min(OTP_MAX_SENDS_PER_WINDOW, sendStats.count + 1);
    const sendsRemaining = Math.max(0, OTP_MAX_SENDS_PER_WINDOW - sendsUsed);
    const rateLimitResetAt =
      sendsUsed >= OTP_MAX_SENDS_PER_WINDOW
        ? new Date(
            (sendStats.oldestCreatedAt ? new Date(sendStats.oldestCreatedAt).getTime() : nowMs) +
              OTP_SEND_WINDOW_MS
          ).toISOString()
        : null;

    return {
      publicView: await toPublicSessionView(reg),
      expiresAt,
      resendAvailableAt,
      deliveryStatus: dispatch.deliveryStatus,
      sendsUsed,
      sendsRemaining,
      maxSends: OTP_MAX_SENDS_PER_WINDOW,
      rateLimitResetAt,
    };
  })();

  otpSendInFlight.set(emailKey, task);
  try {
    return await task;
  } finally {
    otpSendInFlight.delete(emailKey);
  }
}

export async function verifyParticipantOtp(params: {
  registrationId: string;
  sessionToken: string | null | undefined;
  slot: 1 | 2 | 3;
  otp: string;
  ipAddress: string;
}): Promise<{ publicView: PublicRegistrationSessionView; verified: true }> {
  const reg = await getAuthorizedSession(params.registrationId, params.sessionToken);

  if (['CONFIRMED', 'WAITLISTED', 'REJECTED', 'PAYMENT_PENDING'].includes(reg.status)) {
    throw new ServiceError('This registration can no longer be verified.', 409, 'REGISTRATION_LOCKED');
  }

  const participant = reg.participants.find((p) => p.slot === params.slot);
  if (!participant) {
    throw new ServiceError('Participant slot not found.', 404, 'SLOT_NOT_FOUND');
  }

  if (participant.emailVerified) {
    return { publicView: await toPublicSessionView(reg), verified: true };
  }

  const cleanOtp = String(params.otp || '').trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    throw new ServiceError('Please enter a valid 6-digit verification code.', 400, 'INVALID_OTP_FORMAT');
  }

  const otpRecord = await innovationChallengeDb.getLatestOtpForSlot(reg.id, params.slot);
  if (!otpRecord) {
    throw new ServiceError(
      'No active verification code found. Please request a new code.',
      400,
      'OTP_NOT_FOUND'
    );
  }

  if (otpRecord.email.toLowerCase() !== participant.email.toLowerCase()) {
    throw new ServiceError(
      'Email address changed. Please request a fresh verification code.',
      400,
      'OTP_EMAIL_MISMATCH'
    );
  }

  if (otpRecord.consumedAt) {
    throw new ServiceError(
      'This verification code has already been used.',
      400,
      'OTP_ALREADY_USED'
    );
  }

  if (otpRecord.invalidatedAt) {
    throw new ServiceError(
      'This verification code is no longer valid. Please use the latest code sent.',
      400,
      'OTP_INVALIDATED'
    );
  }

  const nowMs = Date.now();
  if (nowMs > new Date(otpRecord.expiresAt).getTime()) {
    otpRecord.invalidatedAt = new Date(nowMs).toISOString();
    await innovationChallengeDb.saveOtp(otpRecord);
    await logAudit({
      registrationId: reg.id,
      action: 'OTP_EXPIRED',
      actor: participant.email,
      actorType: 'PARTICIPANT',
      details: `Expired OTP attempted for slot ${params.slot}`,
      ipAddress: params.ipAddress,
    });
    throw new ServiceError(
      'This verification code has expired. Please request a new code.',
      400,
      'OTP_EXPIRED'
    );
  }

  if (otpRecord.attempts >= otpRecord.maxAttempts) {
    otpRecord.invalidatedAt = new Date(nowMs).toISOString();
    await innovationChallengeDb.saveOtp(otpRecord);
    throw new ServiceError(
      'Maximum verification attempts exceeded. Please request a new code.',
      429,
      'OTP_MAX_ATTEMPTS'
    );
  }

  const expectedHash = hashOtpCode(cleanOtp, otpRecord.otpSalt, reg.id, params.slot, participant.email);
  if (!timingSafeHexEqual(expectedHash, otpRecord.otpHash)) {
    otpRecord.attempts += 1;
    if (otpRecord.attempts >= otpRecord.maxAttempts) {
      otpRecord.invalidatedAt = new Date(nowMs).toISOString();
    }
    await innovationChallengeDb.saveOtp(otpRecord);
    await logAudit({
      registrationId: reg.id,
      action: 'OTP_INVALID_ATTEMPT',
      actor: participant.email,
      actorType: 'PARTICIPANT',
      details: `Invalid OTP attempt ${otpRecord.attempts}/${otpRecord.maxAttempts} for slot ${params.slot}`,
      ipAddress: params.ipAddress,
    });
    const remaining = Math.max(0, otpRecord.maxAttempts - otpRecord.attempts);
    throw new ServiceError(
      remaining > 0
        ? `Invalid verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
        : 'Maximum attempts exceeded. Please request a new verification code.',
      400,
      'OTP_INVALID'
    );
  }

  const verifiedAt = new Date(nowMs).toISOString();
  otpRecord.consumedAt = verifiedAt;
  await innovationChallengeDb.saveOtp(otpRecord);

  participant.emailVerified = true;
  participant.emailVerifiedAt = verifiedAt;
  participant.updatedAt = verifiedAt;
  reg.updatedAt = verifiedAt;
  await innovationChallengeDb.createOrUpdateDraft(reg);

  await logAudit({
    registrationId: reg.id,
    action: 'EMAIL_VERIFIED',
    actor: participant.email,
    actorType: 'PARTICIPANT',
    details: `Participant slot ${params.slot} email verified via OTP`,
    metadata: { slot: params.slot },
    ipAddress: params.ipAddress,
  });

  return { publicView: await toPublicSessionView(reg), verified: true };
}

async function createRazorpayOrderApi(params: {
  amountPaise: number;
  currency: 'INR';
  receipt: string;
  notes: Record<string, string>;
}): Promise<{ id: string; amount: number; currency: string }> {
  const cfg = getRazorpayServerConfig();
  if (!cfg.canTransact || !cfg.keyId || !cfg.keySecret) {
    throw new ServiceError('Payment gateway is not currently active.', 503, 'GATEWAY_UNCONFIGURED');
  }
  const order = await createRazorpayOrder({
    amount: params.amountPaise,
    currency: params.currency,
    receipt: params.receipt,
    notes: params.notes,
  });
  return {
    id: order.order_id,
    amount: order.amount,
    currency: order.currency,
  };
}

type FinalizeResult =
  | { state: 'CONFIRMED'; confirmation: PublicConfirmationView }
  | { state: 'PAYMENT_REQUIRED'; payment: PublicPaymentOrderView; registrationCode: string };

const finalizeInFlight = new Map<string, Promise<FinalizeResult>>();

export async function finalizeRegistration(params: {
  registrationId: string;
  sessionToken: string | null | undefined;
  couponCode?: string | null;
  ipAddress: string;
  /** Test-only injectable order creator so sandbox flows can be tested without network calls. */
  __createOrderOverride?: (orderInput: {
    amountPaise: number;
    currency: 'INR';
    receipt: string;
    notes: Record<string, string>;
  }) => Promise<{ id: string; amount: number; currency: string }>;
  __forceGatewayModeForTest?: 'SANDBOX' | 'LIVE' | 'UNCONFIGURED';
}): Promise<FinalizeResult> {
  const lockKey = params.registrationId || '__missing__';
  const existingFlight = finalizeInFlight.get(lockKey);
  if (existingFlight) {
    return existingFlight;
  }
  const run = finalizeRegistrationInternal(params).finally(() => {
    finalizeInFlight.delete(lockKey);
  });
  finalizeInFlight.set(lockKey, run);
  return run;
}

async function finalizeRegistrationInternal(params: {
  registrationId: string;
  sessionToken: string | null | undefined;
  couponCode?: string | null;
  ipAddress: string;
  __createOrderOverride?: (orderInput: {
    amountPaise: number;
    currency: 'INR';
    receipt: string;
    notes: Record<string, string>;
  }) => Promise<{ id: string; amount: number; currency: string }>;
  __forceGatewayModeForTest?: 'SANDBOX' | 'LIVE' | 'UNCONFIGURED';
}): Promise<FinalizeResult> {
  const reg = await getAuthorizedSession(params.registrationId, params.sessionToken);

  if (reg.status === 'CONFIRMED') {
    return { state: 'CONFIRMED', confirmation: toPublicConfirmationView(reg) };
  }

  if (['WAITLISTED', 'REJECTED'].includes(reg.status)) {
    throw new ServiceError('This registration cannot be resubmitted.', 409, 'ALREADY_FINALIZED');
  }

  const settings = await innovationChallengeDb.getSettings();
  if (!settings.registrationOpen && reg.status !== 'PAYMENT_PENDING') {
    throw new ServiceError('Registration is currently closed.', 403, 'REGISTRATION_CLOSED');
  }

  const expectedTeamSize = reg.teamSize === 2 ? 2 : reg.teamSize === 3 ? 3 : reg.participants.length;
  if (
    (expectedTeamSize !== 2 && expectedTeamSize !== 3) ||
    reg.participants.length !== expectedTeamSize ||
    !reg.participants.every((p) => p.emailVerified)
  ) {
    throw new ServiceError(
      `All ${expectedTeamSize} team participants must complete email OTP verification before finalizing registration.`,
      400,
      'VERIFICATION_INCOMPLETE'
    );
  }

  // Re-verify uniqueness across active teams in parallel (indexed queries)
  const [dupTeam, dupEmails] = await Promise.all([
    innovationChallengeDb.findActiveDuplicateTeamName(reg.teamNameNormalized, reg.id),
    innovationChallengeDb.findActiveDuplicateEmails(
      reg.participants.map((p) => p.email),
      reg.id
    ),
  ]);
  if (dupTeam) {
    reg.duplicateFlag = true;
    reg.duplicateFlagReason = `Duplicate team name matches ${dupTeam.registrationCode || dupTeam.id}`;
    await innovationChallengeDb.createOrUpdateDraft(reg);
    throw new ServiceError(
      'A team with this name has already registered.',
      409,
      'DUPLICATE_TEAM_NAME'
    );
  }
  if (dupEmails.length > 0) {
    reg.duplicateFlag = true;
    reg.duplicateFlagReason = `Duplicate email ${dupEmails[0].email} matches ${dupEmails[0].registrationCode || dupEmails[0].teamName}`;
    await innovationChallengeDb.createOrUpdateDraft(reg);
    throw new ServiceError(
      'One or more verified email addresses are already registered in another active team.',
      409,
      'DUPLICATE_EMAIL_REGISTERED'
    );
  }

  // Authoritative server-side coupon lookup (never trusts browser discount/amount)
  let validatedCoupon: CouponRecord | null = null;
  const candidateCouponCode = (params.couponCode ?? reg.couponCode ?? '').trim().toUpperCase();
  if (candidateCouponCode && reg.status !== 'PAYMENT_PENDING') {
    const foundCoupon = await innovationChallengeDb.getCouponByCode(candidateCouponCode);
    if (!foundCoupon || !foundCoupon.active) {
      throw new ServiceError('Applied coupon is no longer active.', 400, 'INVALID_COUPON');
    }
    if (foundCoupon.expiresAt) {
      const expiryMs = new Date(foundCoupon.expiresAt).getTime();
      if (Number.isFinite(expiryMs) && Date.now() > expiryMs) {
        throw new ServiceError('Applied coupon has expired.', 400, 'COUPON_EXPIRED');
      }
    }
    if (foundCoupon.usageLimit !== null && foundCoupon.usedCount >= foundCoupon.usageLimit) {
      throw new ServiceError('Applied coupon has reached its usage limit.', 409, 'COUPON_LIMIT_REACHED');
    }
    validatedCoupon = foundCoupon;
  } else if (candidateCouponCode && reg.status === 'PAYMENT_PENDING' && reg.couponCode === candidateCouponCode) {
    const lockedDiscount = Number(reg.discountAmountInr);
    const lockedOriginal = Math.max(
      1,
      Math.round(Number(process.env.IC27_EXTERNAL_TEAM_FEE_INR || DEFAULT_EXTERNAL_TEAM_FEE_INR))
    );
    if (!Number.isFinite(lockedDiscount) || lockedDiscount < 0 || lockedDiscount >= lockedOriginal) {
      throw new ServiceError('Invalid locked coupon discount.', 400, 'INVALID_PAYMENT_AMOUNT');
    }
    validatedCoupon = {
      code: candidateCouponCode,
      discountInr: Math.round(lockedDiscount),
      active: true,
      usageLimit: null,
      usedCount: 0,
      description: '',
      updatedAt: reg.updatedAt,
      updatedBy: 'LOCKED_ORDER',
    };
  }

  // Authoritative server-side fee calculation ONLY from OTP-verified emails + server coupon
  let feeResult;
  try {
    feeResult = calculateTeamFeeServerSide(
      reg.participants,
      validatedCoupon ? { code: validatedCoupon.code, discountInr: validatedCoupon.discountInr } : null
    );
  } catch (err) {
    throw new ServiceError(
      err instanceof Error ? err.message : 'Invalid payment amount calculation.',
      400,
      'INVALID_PAYMENT_AMOUNT'
    );
  }
  const now = new Date().toISOString();

  if (!reg.registrationCode) {
    reg.registrationCode = await innovationChallengeDb.allocateRegistrationCode();
  }

  reg.internalFeeTier = feeResult.internalFeeTier;
  reg.originalAmountInr = feeResult.originalAmountInr;
  reg.couponCode = feeResult.couponCode;
  reg.discountAmountInr = feeResult.discountAmountInr;
  reg.feeAmountInr = feeResult.feeAmountInr;
  reg.feeAmountPaise = feeResult.feeAmountPaise;
  reg.currency = feeResult.currency;
  reg.approvedDomainMatchCount = feeResult.approvedDomainMatchCount;
  reg.submittedAt = reg.submittedAt || now;
  reg.updatedAt = now;

  await logAudit({
    registrationId: reg.id,
    action: 'INTERNAL_FEE_CALCULATED',
    actor: 'SYSTEM',
    actorType: 'SYSTEM',
    details: `Server-side fee computed: tier=${feeResult.internalFeeTier}, originalInr=${feeResult.originalAmountInr}, coupon=${feeResult.couponCode || 'NONE'}, discountInr=${feeResult.discountAmountInr}, finalInr=${feeResult.feeAmountInr}, matchedDomains=${feeResult.approvedDomainMatchCount}`,
    metadata: {
      internalFeeTier: feeResult.internalFeeTier,
      originalAmountInr: feeResult.originalAmountInr,
      couponCode: feeResult.couponCode,
      discountAmountInr: feeResult.discountAmountInr,
      feeAmountPaise: feeResult.feeAmountPaise,
      matchedCount: feeResult.approvedDomainMatchCount,
    },
    ipAddress: params.ipAddress,
  });

  // Zero-fee eligible path (all verified emails match server allowlist; coupon NOT consumed)
  if (!feeResult.requiresPayment) {
    reg.status = 'CONFIRMED';
    reg.paymentStatus = 'NOT_REQUIRED';
    reg.confirmedAt = now;
    reg.couponCode = null;
    reg.discountAmountInr = 0;
    await innovationChallengeDb.createOrUpdateDraft(reg);

    const mailRes = await sendRegistrationConfirmationEmail(reg);
    reg.confirmationEmailStatus = mailRes.deliveryStatus;
    if (mailRes.deliveryStatus === 'SENT' || mailRes.deliveryStatus === 'SIMULATED') {
      reg.confirmationEmailSentAt = new Date().toISOString();
    }
    await innovationChallengeDb.createOrUpdateDraft(reg);

    await logAudit({
      registrationId: reg.id,
      action: 'REGISTRATION_CONFIRMED',
      actor: 'SYSTEM',
      actorType: 'SYSTEM',
      details: `Team confirmed (${reg.registrationCode}); confirmation email status=${mailRes.deliveryStatus}`,
      metadata: { registrationCode: reg.registrationCode, emailStatus: mailRes.deliveryStatus },
      ipAddress: params.ipAddress,
    });
    emitStructuredLog('INFO', 'REGISTRATION_CONFIRMED', { registrationCode: reg.registrationCode, teamSize: reg.teamSize });

    return {
      state: 'CONFIRMED',
      confirmation: toPublicConfirmationView(reg),
    };
  }

  // Paid team path (one or more participants outside server allowlist)
  reg.status = 'PAYMENT_PENDING';
  reg.paymentGateway = 'RAZORPAY';
  if (reg.paymentStatus === 'PENDING') {
    reg.paymentStatus = 'ORDER_CREATED';
  }

  const rzpConfig = getRazorpayServerConfig();
  const effectiveMode =
    params.__forceGatewayModeForTest && process.env.NODE_ENV !== 'production'
      ? params.__forceGatewayModeForTest
      : rzpConfig.canTransact
        ? rzpConfig.mode
        : 'UNCONFIGURED';

  const existingPayments = await innovationChallengeDb.listPaymentsForRegistration(reg.id);
  const openTx = existingPayments.find(
    (p) => p.status === 'ORDER_CREATED' && p.amountPaise === reg.feeAmountPaise && p.currency === 'INR'
  );
  const idempotencyKey =
    existingPayments.length === 0
      ? `ic27_order_${reg.id}_${reg.feeAmountPaise}`
      : `ic27_order_${reg.id}_${reg.feeAmountPaise}_attempt_${existingPayments.length + 1}`;
  const leader = reg.participants.find((p) => p.role === 'LEADER');

  if (openTx) {
    await innovationChallengeDb.createOrUpdateDraft(reg);
    return {
      state: 'PAYMENT_REQUIRED',
      registrationCode: reg.registrationCode,
      payment: {
        required: true,
        gateway: 'RAZORPAY',
        mode: effectiveMode === 'UNCONFIGURED' ? 'UNCONFIGURED' : effectiveMode,
        registrationCode: reg.registrationCode,
        originalAmountInr: reg.originalAmountInr || reg.feeAmountInr,
        couponCode: reg.couponCode,
        discountAmountInr: reg.discountAmountInr,
        finalAmountInr: openTx.amountPaise / 100,
        orderId: openTx.gatewayOrderId,
        keyId: rzpConfig.keyId || undefined,
        amountPaise: openTx.amountPaise,
        currency: 'INR',
        teamName: reg.teamName,
        prefill: {
          name: leader?.fullName || '',
          email: leader?.email || '',
          contact: leader?.mobile || '',
        },
        message: 'Complete the team registration payment to confirm your spot.',
      },
    };
  }

  if (effectiveMode === 'UNCONFIGURED') {
    reg.paymentStatus = 'PENDING';
    await innovationChallengeDb.createOrUpdateDraft(reg);
    await logAudit({
      registrationId: reg.id,
      action: 'PAYMENT_GATEWAY_PENDING_CONFIG',
      actor: 'SYSTEM',
      actorType: 'SYSTEM',
      details: `Payment required (${reg.feeAmountInr} INR) but Razorpay credentials/approval not active.`,
      ipAddress: params.ipAddress,
    });
    return {
      state: 'PAYMENT_REQUIRED',
      registrationCode: reg.registrationCode,
      payment: {
        required: true,
        gateway: 'RAZORPAY',
        mode: 'UNCONFIGURED',
        registrationCode: reg.registrationCode,
        originalAmountInr: reg.originalAmountInr || reg.feeAmountInr,
        couponCode: reg.couponCode,
        discountAmountInr: reg.discountAmountInr,
        finalAmountInr: reg.feeAmountInr,
        amountPaise: reg.feeAmountPaise,
        currency: 'INR',
        teamName: reg.teamName,
        message:
          'Your team email verification is complete and your registration reference has been reserved. Online payment activation is pending organizer configuration; you will be notified once payment opens.',
      },
    };
  }

  const orderCreator =
    params.__createOrderOverride && process.env.NODE_ENV !== 'production'
      ? params.__createOrderOverride
      : createRazorpayOrderApi;

  const order = await orderCreator({
    amountPaise: reg.feeAmountPaise,
    currency: 'INR',
    receipt: reg.registrationCode,
    notes: {
      event: IC27_EVENT_META.shortCode,
      registrationId: reg.id,
      registrationCode: reg.registrationCode,
    },
  });

  if (order.amount < 100 || order.amount !== reg.feeAmountPaise || order.currency !== 'INR') {
    throw new ServiceError('Payment gateway returned mismatched order amount.', 502, 'AMOUNT_MISMATCH');
  }

  const txRecord: PaymentTransactionRecord = {
    id: makeId('ic27_pay'),
    registrationId: reg.id,
    idempotencyKey,
    gateway: 'RAZORPAY',
    gatewayOrderId: order.id,
    gatewayPaymentId: null,
    gatewaySignature: null,
    amountPaise: order.amount,
    currency: 'INR',
    status: 'ORDER_CREATED',
    failureCode: null,
    failureDescription: null,
    webhookEventId: null,
    webhookVerifiedAt: null,
    rawPayloadMeta: { receipt: reg.registrationCode, mode: effectiveMode },
    createdAt: now,
    updatedAt: now,
  };

  await innovationChallengeDb.savePaymentTransaction(txRecord);
  reg.latestGatewayOrderId = order.id;
  reg.paymentStatus = 'ORDER_CREATED';
  await innovationChallengeDb.createOrUpdateDraft(reg);

  await logAudit({
    registrationId: reg.id,
    action: 'PAYMENT_ORDER_CREATED',
    actor: 'SYSTEM',
    actorType: 'SYSTEM',
    details: `Razorpay order ${order.id} created for ${reg.registrationCode} (${reg.feeAmountInr} INR, coupon=${reg.couponCode || 'NONE'}, mode=${effectiveMode})`,
    metadata: { orderId: order.id, amountPaise: order.amount, couponCode: reg.couponCode, mode: effectiveMode },
    ipAddress: params.ipAddress,
  });
  emitStructuredLog('INFO', 'PAYMENT_ORDER_CREATED', { registrationCode: reg.registrationCode, orderId: order.id, amountPaise: order.amount, mode: effectiveMode });

  return {
    state: 'PAYMENT_REQUIRED',
    registrationCode: reg.registrationCode,
    payment: {
      required: true,
      gateway: 'RAZORPAY',
      mode: effectiveMode,
      registrationCode: reg.registrationCode,
      originalAmountInr: reg.originalAmountInr || reg.feeAmountInr,
      couponCode: reg.couponCode,
      discountAmountInr: reg.discountAmountInr,
      finalAmountInr: order.amount / 100,
      orderId: order.id,
      keyId: rzpConfig.keyId || undefined,
      amountPaise: order.amount,
      currency: 'INR',
      teamName: reg.teamName,
      prefill: {
        name: leader?.fullName || '',
        email: leader?.email || '',
        contact: leader?.mobile || '',
      },
      message: 'Complete the team registration payment to confirm your spot.',
    },
  };
}

export interface OutboxDispatchOverrides {
  __sendConfirmationOverride?: (
    reg: InnovationRegistration
  ) => Promise<{ deliveryStatus: 'SENT' | 'SIMULATED' | 'FAILED'; error?: string }>;
  __sendReceiptOverride?: (
    reg: InnovationRegistration,
    payment: PaymentTransactionRecord
  ) => Promise<{ deliveryStatus: 'SENT' | 'SIMULATED' | 'FAILED'; error?: string }>;
}

/**
 * Processes due transactional email outbox entries safely and idempotently.
 * Retries transient failures with exponential backoff and recovers stale locks
 * left behind by crashed processes. Never throws so committed payments are unaffected.
 */
export async function processPendingEmailOutbox(
  options?: {
    registrationId?: string;
    limit?: number;
    staleLockMs?: number;
  } & OutboxDispatchOverrides
): Promise<{ processed: number; sent: number; failed: number }> {
  let processed = 0;
  let sent = 0;
  let failed = 0;

  try {
    const due = await innovationChallengeDb.claimDueEmailOutbox({
      registrationId: options?.registrationId,
      limit: options?.limit,
      staleLockMs: options?.staleLockMs,
    });

    const allowOverrides = process.env.NODE_ENV !== 'production';
    const confirmSender =
      allowOverrides && options?.__sendConfirmationOverride
        ? options.__sendConfirmationOverride
        : sendRegistrationConfirmationEmail;
    const receiptSender =
      allowOverrides && options?.__sendReceiptOverride
        ? options.__sendReceiptOverride
        : sendPaymentReceiptEmail;

    for (const item of due) {
      processed += 1;
      const attemptNow = new Date().toISOString();
      const backoffMs = Math.min(30_000 * 2 ** Math.max(0, item.attempts - 1), 60 * 60 * 1000);
      const nextAttemptAt = new Date(Date.now() + backoffMs).toISOString();
      const isPermanent = item.attempts >= item.maxAttempts;

      try {
        const reg = await innovationChallengeDb.getRegistrationById(item.registrationId);
        if (!reg) {
          await innovationChallengeDb.markEmailOutboxFailed(
            item.id,
            `Registration ${item.registrationId} not found.`,
            nextAttemptAt,
            true
          );
          failed += 1;
          continue;
        }

        if (item.emailType === 'REGISTRATION_CONFIRMATION') {
          const res = await confirmSender(reg);
          if (res.deliveryStatus === 'SENT' || res.deliveryStatus === 'SIMULATED') {
            await innovationChallengeDb.markEmailOutboxSent(item.id, res.deliveryStatus, attemptNow);
            reg.confirmationEmailStatus = res.deliveryStatus;
            reg.confirmationEmailSentAt = attemptNow;
            reg.updatedAt = attemptNow;
            await innovationChallengeDb.createOrUpdateDraft(reg);
            sent += 1;
          } else {
            await innovationChallengeDb.markEmailOutboxFailed(
              item.id,
              res.error || 'Confirmation email returned FAILED status.',
              nextAttemptAt,
              isPermanent
            );
            reg.confirmationEmailStatus = 'FAILED';
            reg.updatedAt = attemptNow;
            await innovationChallengeDb.createOrUpdateDraft(reg);
            failed += 1;
          }
          continue;
        }

        if (item.emailType === 'PAYMENT_RECEIPT') {
          const payment = item.paymentOrderId
            ? await innovationChallengeDb.findPaymentByOrderId(item.paymentOrderId)
            : null;
          if (!payment || payment.status !== 'CAPTURED') {
            await innovationChallengeDb.markEmailOutboxFailed(
              item.id,
              `Captured payment for order ${item.paymentOrderId || 'unknown'} not found.`,
              nextAttemptAt,
              isPermanent
            );
            failed += 1;
            continue;
          }
          const res = await receiptSender(reg, payment);
          if (res.deliveryStatus === 'SENT' || res.deliveryStatus === 'SIMULATED') {
            await innovationChallengeDb.markEmailOutboxSent(item.id, res.deliveryStatus, attemptNow);
            reg.receiptEmailStatus = res.deliveryStatus;
            reg.receiptEmailSentAt = attemptNow;
            reg.updatedAt = attemptNow;
            await innovationChallengeDb.createOrUpdateDraft(reg);
            sent += 1;
          } else {
            await innovationChallengeDb.markEmailOutboxFailed(
              item.id,
              res.error || 'Payment receipt email returned FAILED status.',
              nextAttemptAt,
              isPermanent
            );
            reg.receiptEmailStatus = 'FAILED';
            reg.updatedAt = attemptNow;
            await innovationChallengeDb.createOrUpdateDraft(reg);
            failed += 1;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await innovationChallengeDb.markEmailOutboxFailed(item.id, msg, nextAttemptAt, isPermanent);
        failed += 1;
      }
    }
  } catch (err) {
    emitStructuredLog('ERROR', 'EMAIL_OUTBOX_PROCESS_ERROR', {
      registrationId: options?.registrationId || null,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return { processed, sent, failed };
}

/**
 * Verifies Razorpay Standard Checkout signature (HMAC-SHA256) against the
 * stored order for the authenticated registration session and confirms it
 * atomically via confirmPaymentAtomically + transactional email outbox.
 */
export async function verifyAndConfirmIc27Payment(
  params: {
    registrationId: string;
    sessionToken: string | null | undefined;
    orderId: string;
    paymentId: string;
    signature: string;
    ipAddress: string;
    __secretOverride?: string;
  } & OutboxDispatchOverrides
): Promise<{ state: 'CONFIRMED'; confirmation: PublicConfirmationView; duplicate?: boolean }> {
  const reg = await getAuthorizedSession(params.registrationId, params.sessionToken);

  if (
    !params.orderId ||
    !params.paymentId ||
    !params.signature ||
    params.orderId.length > 128 ||
    params.paymentId.length > 128 ||
    params.signature.length > 256 ||
    !/^[a-fA-F0-9]+$/.test(params.signature)
  ) {
    throw new ServiceError('Invalid payment verification field format.', 400, 'INVALID_PAYMENT_FIELDS');
  }

  const txRecord = await innovationChallengeDb.findPaymentByOrderId(params.orderId);
  if (!txRecord || txRecord.registrationId !== reg.id) {
    await logAudit({
      registrationId: reg.id,
      action: 'CHECKOUT_ORDER_MISMATCH',
      actor: 'PARTICIPANT',
      actorType: 'PARTICIPANT',
      details: `Order ${params.orderId} does not match registration ${reg.registrationCode || reg.id}`,
      ipAddress: params.ipAddress,
    });
    throw new ServiceError('Payment order does not match this registration.', 400, 'ORDER_MISMATCH');
  }

  if (
    txRecord.amountPaise < 100 ||
    reg.feeAmountPaise < 100 ||
    txRecord.amountPaise !== reg.feeAmountPaise ||
    txRecord.currency !== 'INR'
  ) {
    throw new ServiceError('Payment amount mismatch detected.', 400, 'AMOUNT_MISMATCH');
  }

  const sigValid = verifyRazorpayPaymentSignature(
    params.orderId,
    params.paymentId,
    params.signature,
    params.__secretOverride
  );
  if (!sigValid) {
    await logAudit({
      registrationId: reg.id,
      action: 'CHECKOUT_SIGNATURE_INVALID',
      actor: 'PARTICIPANT',
      actorType: 'PARTICIPANT',
      details: `Rejected invalid checkout signature for order ${params.orderId}`,
      metadata: { orderId: params.orderId, paymentId: params.paymentId },
      ipAddress: params.ipAddress,
    });
    throw new ServiceError(
      'Invalid payment signature. Registration was not confirmed.',
      400,
      'INVALID_PAYMENT_SIGNATURE'
    );
  }

  const now = new Date().toISOString();
  const atomic = await innovationChallengeDb.confirmPaymentAtomically({
    orderId: params.orderId,
    registrationId: reg.id,
    paymentId: params.paymentId,
    signature: params.signature,
    verifiedVia: 'CHECKOUT',
    verifiedAt: now,
    rawPayloadMeta: { verifiedVia: 'STANDARD_CHECKOUT_HMAC' },
  });

  const confirmedReg = atomic.registration || reg;

  // Always flush due outbox entries for this team (recovers any crash/retry safely without duplicating SENT items)
  await processPendingEmailOutbox({
    registrationId: confirmedReg.id,
    __sendConfirmationOverride: params.__sendConfirmationOverride,
    __sendReceiptOverride: params.__sendReceiptOverride,
  });

  const latestReg = (await innovationChallengeDb.getRegistrationById(confirmedReg.id)) || confirmedReg;

  if (!atomic.claimed) {
    return {
      state: 'CONFIRMED',
      confirmation: toPublicConfirmationView(latestReg),
      duplicate: true,
    };
  }

  await logAudit({
    registrationId: latestReg.id,
    action: 'PAYMENT_VERIFIED_CONFIRMED',
    actor: 'RAZORPAY_CHECKOUT',
    actorType: 'SYSTEM',
    details: `Standard Checkout signature verified (${params.paymentId}); team ${latestReg.registrationCode} confirmed.${atomic.couponIncremented ? ` Coupon ${latestReg.couponCode} usage incremented.` : ''}`,
    metadata: {
      orderId: params.orderId,
      paymentId: params.paymentId,
      amountPaise: txRecord.amountPaise,
      verifiedVia: 'CHECKOUT',
      couponIncremented: atomic.couponIncremented,
      outboxCount: atomic.outboxIds.length,
    },
    ipAddress: params.ipAddress,
  });

  return {
    state: 'CONFIRMED',
    confirmation: toPublicConfirmationView(latestReg),
  };
}

/**
 * Verifies Razorpay webhook HMAC-SHA256 signature using raw request body.
 */
export function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  webhookSecretOverride?: string
): boolean {
  const secret = webhookSecretOverride || getRazorpayServerConfig().webhookSecret;
  if (!secret || !signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return timingSafeHexEqual(expected, signatureHeader.trim());
}

/**
 * Processes verified Razorpay webhook events idempotently via atomic DB capture
 * and transactional email outbox delivery.
 */
export async function processRazorpayWebhook(
  params: {
    rawBody: string;
    signatureHeader: string | null | undefined;
    eventIdHeader?: string | null;
    ipAddress: string;
    __webhookSecretOverride?: string;
  } & OutboxDispatchOverrides
): Promise<{ ok: boolean; handled: boolean; duplicate?: boolean; status: string }> {
  const secretOverride =
    process.env.NODE_ENV !== 'production' ? params.__webhookSecretOverride : undefined;

  if (!verifyRazorpayWebhookSignature(params.rawBody, params.signatureHeader, secretOverride)) {
    try {
      await logAudit({
        registrationId: null,
        action: 'WEBHOOK_SIGNATURE_INVALID',
        actor: 'RAZORPAY',
        actorType: 'WEBHOOK',
        details: 'Rejected Razorpay webhook with missing or invalid signature.',
        ipAddress: params.ipAddress,
      });
    } catch (auditErr) {
      const e = auditErr as { code?: string; message?: string };
      const safeMsg = String(e?.message || auditErr)
        .replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]')
        .slice(0, 200);
      console.error('[IC27] Best-effort WEBHOOK_SIGNATURE_INVALID audit failed:', {
        code: e?.code || 'UNKNOWN',
        message: safeMsg,
      });
    }
    throw new ServiceError('Invalid webhook signature.', 401, 'INVALID_WEBHOOK_SIGNATURE');
  }

  let payload: {
    event?: unknown;
    id?: unknown;
    payload?: {
      payment?: { entity?: Record<string, unknown> };
      order?: { entity?: Record<string, unknown> };
    };
  };
  try {
    payload = JSON.parse(params.rawBody) as typeof payload;
  } catch {
    throw new ServiceError('Malformed webhook JSON body.', 400, 'INVALID_WEBHOOK_JSON');
  }

  const eventType = String(payload?.event || '');
  const eventId = String(params.eventIdHeader || payload?.id || '');
  const paymentEntity = payload?.payload?.payment?.entity;
  const orderEntity = payload?.payload?.order?.entity;
  const orderId = String(paymentEntity?.order_id || orderEntity?.id || '');
  const paymentId = paymentEntity?.id ? String(paymentEntity.id) : null;
  const amountPaise = Number(paymentEntity?.amount ?? orderEntity?.amount ?? 0);
  const currency = String(paymentEntity?.currency || orderEntity?.currency || '');

  if (!orderId) {
    return { ok: true, handled: false, status: 'IGNORED_NO_ORDER_ID' };
  }

  const txRecord = await innovationChallengeDb.findPaymentByOrderId(orderId);
  if (!txRecord) {
    await logAudit({
      registrationId: null,
      action: 'WEBHOOK_ORDER_NOT_FOUND',
      actor: 'RAZORPAY',
      actorType: 'WEBHOOK',
      details: `Received ${eventType} for unknown order ${orderId}`,
      ipAddress: params.ipAddress,
    });
    return { ok: true, handled: false, status: 'ORDER_NOT_FOUND' };
  }

  const reg = await innovationChallengeDb.getRegistrationById(txRecord.registrationId);
  if (!reg) {
    return { ok: true, handled: false, status: 'REGISTRATION_NOT_FOUND' };
  }

  const now = new Date().toISOString();

  // Handle success events
  if (eventType === 'payment.captured' || eventType === 'order.paid') {
    // Strict server-side amount & currency verification before atomic capture
    if (
      !Number.isFinite(amountPaise) ||
      amountPaise < 100 ||
      amountPaise !== txRecord.amountPaise ||
      amountPaise !== reg.feeAmountPaise ||
      currency !== 'INR'
    ) {
      await logAudit({
        registrationId: reg.id,
        action: 'WEBHOOK_AMOUNT_MISMATCH',
        actor: 'RAZORPAY',
        actorType: 'WEBHOOK',
        details: `Rejected capture: expected ${reg.feeAmountPaise} INR, received ${amountPaise} ${currency}`,
        metadata: { orderId, paymentId, expected: reg.feeAmountPaise, txExpected: txRecord.amountPaise, received: amountPaise },
        ipAddress: params.ipAddress,
      });
      throw new ServiceError('Webhook payment amount mismatch.', 400, 'AMOUNT_MISMATCH');
    }

    const atomic = await innovationChallengeDb.confirmPaymentAtomically({
      orderId,
      registrationId: reg.id,
      paymentId: paymentId || txRecord.gatewayPaymentId,
      signature: params.signatureHeader || null,
      verifiedVia: 'WEBHOOK',
      verifiedAt: now,
      webhookEventId: eventId || null,
      rawPayloadMeta: { lastEvent: eventType, eventId },
    });

    // Always flush pending/stale outbox rows best-effort without duplicating already-SENT emails
    await processPendingEmailOutbox({
      registrationId: reg.id,
      __sendConfirmationOverride: params.__sendConfirmationOverride,
      __sendReceiptOverride: params.__sendReceiptOverride,
    });

    if (!atomic.claimed) {
      await logAudit({
        registrationId: reg.id,
        action: 'WEBHOOK_DUPLICATE_IGNORED',
        actor: 'RAZORPAY',
        actorType: 'WEBHOOK',
        details: `Duplicate ${eventType} ignored for already-confirmed order ${orderId}`,
        metadata: { eventId, orderId, paymentId },
        ipAddress: params.ipAddress,
      });
      return { ok: true, handled: true, duplicate: true, status: 'ALREADY_CONFIRMED' };
    }

    await logAudit({
      registrationId: reg.id,
      action: 'PAYMENT_VERIFIED_CONFIRMED',
      actor: 'RAZORPAY',
      actorType: 'WEBHOOK',
      details: `Payment captured (${atomic.payment?.gatewayPaymentId || paymentId}) verified via webhook; team ${reg.registrationCode} confirmed.${atomic.couponIncremented ? ` Coupon ${reg.couponCode} usage incremented.` : ''}`,
      metadata: {
        orderId,
        paymentId: atomic.payment?.gatewayPaymentId || paymentId,
        eventId,
        amountPaise,
        verifiedVia: 'WEBHOOK',
        couponIncremented: atomic.couponIncremented,
        outboxCount: atomic.outboxIds.length,
      },
      ipAddress: params.ipAddress,
    });

    return { ok: true, handled: true, status: 'CONFIRMED' };
  }

  // Handle failed events atomically (never overwrites CAPTURED / CONFIRMED)
  if (eventType === 'payment.failed') {
    const failureCode = paymentEntity?.error_code ? String(paymentEntity.error_code) : 'FAILED';
    const failureDescription = paymentEntity?.error_description
      ? String(paymentEntity.error_description)
      : 'Payment failed at gateway.';

    const failOutcome = await innovationChallengeDb.markPaymentFailedAtomically({
      orderId,
      registrationId: reg.id,
      paymentId: paymentId || txRecord.gatewayPaymentId,
      failureCode,
      failureDescription,
      webhookEventId: eventId || null,
      updatedAt: now,
    });

    if (failOutcome.alreadyCaptured) {
      return { ok: true, handled: true, duplicate: true, status: 'IGNORED_ALREADY_CAPTURED' };
    }
    if (!failOutcome.updated && failOutcome.duplicate) {
      return { ok: true, handled: true, duplicate: true, status: 'ALREADY_FAILED' };
    }
    if (!failOutcome.updated) {
      return { ok: true, handled: false, status: 'ORDER_NOT_FOUND' };
    }

    await logAudit({
      registrationId: reg.id,
      action: 'PAYMENT_FAILED',
      actor: 'RAZORPAY',
      actorType: 'WEBHOOK',
      details: `Payment failed for ${reg.registrationCode}: ${failureDescription}`,
      metadata: { orderId, paymentId, code: failureCode, eventId },
      ipAddress: params.ipAddress,
    });

    return { ok: true, handled: true, status: 'FAILED' };
  }

  return { ok: true, handled: false, status: 'UNHANDLED_EVENT' };
}

export const ADMIN_ARCHIVE_MARKER = '[ARCHIVED_BY_ADMIN';

export function isAdminArchivedRegistration(
  reg: Pick<InnovationRegistration, 'status' | 'adminNotes'>
): boolean {
  return reg.status === 'CANCELLED' && String(reg.adminNotes || '').includes(ADMIN_ARCHIVE_MARKER);
}

export function computeAdminAnalyticsFromData(
  regs: InnovationRegistration[],
  payments: PaymentTransactionRecord[]
): AdminRegistrationSummary {
  const activeRegs = regs.filter((r) => !isAdminArchivedRegistration(r));

  const themeCounts = new Map<ChallengeThemeId, number>();
  for (const t of IC27_CHALLENGE_THEMES) {
    themeCounts.set(t.id, 0);
  }

  const collegeParticipants = new Map<string, { participantCount: number; teamIds: Set<string> }>();
  let emailsSent = 0;
  let emailsFailed = 0;

  for (const r of activeRegs) {
    const canonicalTheme = resolveCanonicalThemeId(r.themeId) || r.themeId;
    themeCounts.set(canonicalTheme, (themeCounts.get(canonicalTheme) || 0) + 1);
    if (r.confirmationEmailStatus === 'SENT') emailsSent++;
    if (r.confirmationEmailStatus === 'FAILED') emailsFailed++;
    if (r.receiptEmailStatus === 'SENT') emailsSent++;
    if (r.receiptEmailStatus === 'FAILED') emailsFailed++;

    for (const p of r.participants) {
      const col = p.college.trim() || 'Unspecified';
      const entry = collegeParticipants.get(col) || { participantCount: 0, teamIds: new Set<string>() };
      entry.participantCount += 1;
      entry.teamIds.add(r.id);
      collegeParticipants.set(col, entry);
    }
  }

  // Keep ALL CAPTURED payments in revenue total for accurate financial reconciliation
  const collectedRevenueInr =
    payments
      .filter((p) => p.status === 'CAPTURED')
      .reduce((sum, p) => sum + p.amountPaise, 0) / 100;

  return {
    total: activeRegs.length,
    twoMemberCount: activeRegs.filter((r) => (r.teamSize === 2 || r.participants.length === 2)).length,
    threeMemberCount: activeRegs.filter((r) => (r.teamSize === 3 || r.participants.length === 3)).length,
    confirmed: activeRegs.filter((r) => r.status === 'CONFIRMED').length,
    paymentPending: activeRegs.filter((r) => r.status === 'PAYMENT_PENDING').length,
    verifying: activeRegs.filter((r) => r.status === 'VERIFYING').length,
    waitlisted: activeRegs.filter((r) => r.status === 'WAITLISTED').length,
    rejected: activeRegs.filter((r) => r.status === 'REJECTED').length,
    duplicateFlagged: activeRegs.filter((r) => r.duplicateFlag).length,
    zeroFeeCount: activeRegs.filter((r) => r.internalFeeTier === 'CUUP_VERIFIED_WAIVED').length,
    paidFeeCount: activeRegs.filter((r) => r.internalFeeTier === 'EXTERNAL_STANDARD_FEE').length,
    couponUsedCount: activeRegs.filter((r) => Boolean(r.couponCode) && r.discountAmountInr > 0).length,
    totalDiscountInr: activeRegs.reduce((sum, r) => sum + (r.discountAmountInr || 0), 0),
    collectedRevenueInr,
    pptSubmittedCount: activeRegs.filter((r) => r.round1Status && r.round1Status !== 'NOT_SUBMITTED').length,
    shortlistedCount: activeRegs.filter((r) => r.round1Status === 'SHORTLISTED').length,
    round2QualifiedCount: activeRegs.filter((r) =>
      ['QUALIFIED', 'FINALIST', 'PRESENTED'].includes(r.round2Status || '')
    ).length,
    byTheme: IC27_CHALLENGE_THEMES.map((t) => ({
      themeId: t.id,
      themeName: t.name,
      count: themeCounts.get(t.id) || 0,
    })),
    byCollege: Array.from(collegeParticipants.entries())
      .map(([college, val]) => ({
        college,
        participantCount: val.participantCount,
        teamCount: val.teamIds.size,
      }))
      .sort((a, b) => b.participantCount - a.participantCount),
    emailsSent,
    emailsFailed,
  };
}

export async function computeAdminAnalytics(): Promise<AdminRegistrationSummary> {
  const [regs, payments] = await Promise.all([
    innovationChallengeDb.listRegistrations(),
    innovationChallengeDb.listAllPayments(),
  ]);
  return computeAdminAnalyticsFromData(regs, payments);
}

const ALLOWED_PPT_EXTENSIONS: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function validatePresentationUpload(params: {
  fileName: string;
  buffer: Buffer;
  maxFileSizeMb: number;
}): { safeFileName: string; mimeType: string; sizeBytes: number } {
  const safeFileName = sanitizeFileName(params.fileName);
  const dotIdx = safeFileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? safeFileName.slice(dotIdx).toLowerCase() : '';
  const canonicalMime = ALLOWED_PPT_EXTENSIONS[ext];
  if (!canonicalMime) {
    throw new ServiceError(
      'Unsupported file format. Only PPT, PPTX, and PDF files are allowed.',
      400,
      'INVALID_FILE_TYPE'
    );
  }

  const sizeBytes = params.buffer.length;
  const maxBytes = Math.max(1, params.maxFileSizeMb) * 1024 * 1024;
  if (sizeBytes === 0) {
    throw new ServiceError('Uploaded file is empty.', 400, 'EMPTY_FILE');
  }
  if (sizeBytes > maxBytes) {
    throw new ServiceError(
      `File exceeds the maximum allowed size of ${params.maxFileSizeMb} MB.`,
      400,
      'FILE_TOO_LARGE'
    );
  }

  if (!verifyUploadedFileMagicBytes(params.buffer, canonicalMime)) {
    throw new ServiceError(
      'File content does not match a valid PPT, PPTX, or PDF document.',
      400,
      'INVALID_FILE_SIGNATURE'
    );
  }

  return { safeFileName, mimeType: canonicalMime, sizeBytes };
}

export async function submitRound1Presentation(params: {
  registrationId: string;
  registrationCode?: string;
  leaderEmail?: string;
  sessionToken?: string | null;
  fileName: string;
  buffer: Buffer;
  notes?: string;
  projectTitle?: string;
  projectDescription?: string;
  githubUrl?: string;
  demoUrl?: string;
  awsServices?: string[];
  awsServicePurposes?: AwsServiceEntry[];
  awsIntegrationExplanation?: string;
  awsDocumentation?: string;
  awsDocumentationUrl?: string;
  awsArchitectureFile?: { fileName: string; buffer: Buffer } | null;
  awsEvidenceFile?: { fileName: string; buffer: Buffer } | null;
  ipAddress: string;
}): Promise<{ submission: Round1SubmissionMeta; registration: PublicConfirmationView }> {
  const settings = await innovationChallengeDb.getSettings();
  if (!settings.pptSubmissionsOpen) {
    throw new ServiceError(
      'Round 1 PPT submissions are currently closed by the organizers.',
      403,
      'SUBMISSIONS_CLOSED'
    );
  }

  let reg: InnovationRegistration | null = null;
  if (params.registrationId && params.sessionToken) {
    reg = await getAuthorizedSession(params.registrationId, params.sessionToken);
  } else if (params.registrationCode && params.leaderEmail) {
    const candidate = await innovationChallengeDb.getRegistrationByCode(params.registrationCode);
    const leader = candidate?.participants.find((p) => p.role === 'LEADER');
    if (!candidate || !leader || leader.email.toLowerCase() !== normalizeEmail(params.leaderEmail)) {
      throw new ServiceError(
        'No confirmed team matched that Registration ID and Team Leader email.',
        403,
        'TEAM_AUTH_FAILED'
      );
    }
    reg = candidate;
  } else {
    throw new ServiceError(
      'Provide your active registration session or Registration ID with Team Leader email.',
      401,
      'UNAUTHORIZED_SUBMISSION'
    );
  }

  if (reg.status !== 'CONFIRMED') {
    throw new ServiceError(
      'Only confirmed teams can submit a Round 1 presentation.',
      403,
      'TEAM_NOT_CONFIRMED'
    );
  }

  if (reg.round1Status && reg.round1Status !== 'NOT_SUBMITTED') {
    const existingMeta = await innovationChallengeDb.getRound1Submission(reg.id, false);
    throw createSubmissionLockedError(reg, existingMeta);
  }

  const githubUrl = sanitizeOptionalHttpUrl(params.githubUrl, 'GitHub repository URL');
  const demoUrl = sanitizeOptionalHttpUrl(params.demoUrl, 'Prototype / live demo URL');
  const awsDocumentationUrl = sanitizeOptionalHttpUrl(params.awsDocumentationUrl, 'AWS documentation URL');
  const projectTitle = sanitizePlainText(params.projectTitle || reg.projectTitle || '', 180);
  const projectDescription = sanitizePlainText(params.projectDescription || reg.projectDescription || '', 1200);
  const notes = sanitizePlainText(params.notes || '', 600);

  // Enforce mandatory Participant AWS Technology Integration requirements
  const existingFull = await innovationChallengeDb.getRound1Submission(reg.id, true);
  if (existingFull && existingFull.status !== 'NOT_SUBMITTED') {
    throw createSubmissionLockedError(reg, existingFull);
  }

  const awsServices = Array.from(
    new Set(
      (Array.isArray(params.awsServices) ? params.awsServices : [])
        .map((s) => sanitizePlainText(s, 80))
        .filter(Boolean)
    )
  ).slice(0, 25);

  if (awsServices.length === 0) {
    throw new ServiceError(
      'Mandatory AWS Integration: select or specify at least one AWS service used in your project.',
      400,
      'AWS_SERVICES_REQUIRED'
    );
  }

  const rawPurposes = Array.isArray(params.awsServicePurposes) ? params.awsServicePurposes : [];
  const purposeMap = new Map<string, string>();
  for (const item of rawPurposes) {
    const svc = sanitizePlainText(item?.service || '', 80);
    const purp = sanitizePlainText(item?.purpose || '', 400);
    if (svc && purp) purposeMap.set(svc.toLowerCase(), purp);
  }
  const awsServicePurposes: AwsServiceEntry[] = [];
  for (const svc of awsServices) {
    const purpose = purposeMap.get(svc.toLowerCase()) || '';
    if (purpose.length < 5) {
      throw new ServiceError(
        `Mandatory AWS Integration: describe the purpose of "${svc}" in your project.`,
        400,
        'AWS_SERVICE_PURPOSE_REQUIRED'
      );
    }
    assertNoAwsCredentialsInText(purpose, `Purpose for ${svc}`);
    awsServicePurposes.push({ service: svc, purpose });
  }

  const awsIntegrationExplanation = sanitizePlainText(params.awsIntegrationExplanation || '', 2500);
  if (awsIntegrationExplanation.length < 15) {
    throw new ServiceError(
      'Mandatory AWS Integration: explain how AWS services are integrated into your project (minimum 15 characters).',
      400,
      'AWS_EXPLANATION_REQUIRED'
    );
  }

  const awsDocumentation = sanitizePlainText(params.awsDocumentation || '', 1500);
  if (!awsDocumentation && !awsDocumentationUrl) {
    throw new ServiceError(
      'Mandatory AWS Integration: provide project documentation details or a documentation link (PPT/README notes).',
      400,
      'AWS_DOCUMENTATION_REQUIRED'
    );
  }

  assertNoAwsCredentialsInText(awsIntegrationExplanation, 'AWS integration explanation');
  assertNoAwsCredentialsInText(awsDocumentation, 'AWS documentation');
  assertNoAwsCredentialsInText(projectDescription, 'Project description');
  assertNoAwsCredentialsInText(notes, 'Reviewer notes');

  const validated = validatePresentationUpload({
    fileName: params.fileName,
    buffer: params.buffer,
    maxFileSizeMb: settings.pptMaxFileSizeMb,
  });

  // Require architecture diagram & integration evidence (new upload or retained from previous revision)
  if (!params.awsArchitectureFile && !existingFull?.awsArchitectureFile) {
    throw new ServiceError(
      'Mandatory AWS Integration: upload your AWS architecture diagram or workflow (PNG, JPG, WebP, or PDF).',
      400,
      'AWS_ARCHITECTURE_REQUIRED'
    );
  }
  if (!params.awsEvidenceFile && !existingFull?.awsEvidenceFile) {
    throw new ServiceError(
      'Mandatory AWS Integration: upload sanitized integration evidence (screenshot or PDF).',
      400,
      'AWS_EVIDENCE_REQUIRED'
    );
  }

  const now = new Date().toISOString();
  const existing = existingFull;
  const leaderEmail = reg.participants.find((p) => p.role === 'LEADER')?.email || '';
  const regCode = reg.registrationCode || reg.id;

  const s3Cfg = getAwsS3Config();
  const storeAsset = async (
    file: { fileName: string; buffer: Buffer },
    label: string,
    folder: string
  ): Promise<{ meta: AwsAssetMeta; base64: string }> => {
    const check = validateAwsAssetUpload({
      fileName: file.fileName,
      buffer: file.buffer,
      label,
      maxFileSizeMb: Math.min(10, settings.pptMaxFileSizeMb),
    });
    if (s3Cfg.configured) {
      const objectKey = `build-for-tomorrow/${folder}/${regCode}/${Date.now()}-${check.safeFileName}`;
      const up = await uploadPrivateObjectToS3({
        key: objectKey,
        body: file.buffer,
        contentType: check.mimeType,
      });
      return {
        meta: {
          fileName: check.safeFileName,
          mimeType: check.mimeType,
          sizeBytes: check.sizeBytes,
          storageProvider: 'S3',
          s3Bucket: up.bucket,
          s3Key: up.key,
        },
        base64: '',
      };
    }
    return {
      meta: {
        fileName: check.safeFileName,
        mimeType: check.mimeType,
        sizeBytes: check.sizeBytes,
        storageProvider: 'DB_INLINE',
        s3Bucket: null,
        s3Key: null,
      },
      base64: file.buffer.toString('base64'),
    };
  };

  let awsArchitectureFile: AwsAssetMeta | null = existing?.awsArchitectureFile || null;
  let awsArchitectureDataBase64 = existing?.awsArchitectureDataBase64 || '';
  if (params.awsArchitectureFile) {
    const savedArch = await storeAsset(params.awsArchitectureFile, 'AWS architecture diagram', 'architecture');
    awsArchitectureFile = savedArch.meta;
    awsArchitectureDataBase64 = savedArch.base64;
  }

  let awsEvidenceFile: AwsAssetMeta | null = existing?.awsEvidenceFile || null;
  let awsEvidenceDataBase64 = existing?.awsEvidenceDataBase64 || '';
  if (params.awsEvidenceFile) {
    const savedEv = await storeAsset(params.awsEvidenceFile, 'AWS integration evidence', 'evidence');
    awsEvidenceFile = savedEv.meta;
    awsEvidenceDataBase64 = savedEv.base64;
  }

  // Upload main deck to private Amazon S3 when configured; otherwise fallback cleanly to inline DB base64
  let storageProvider: 'DB_INLINE' | 'S3' = 'DB_INLINE';
  let s3Bucket: string | null = null;
  let s3Key: string | null = null;
  let storageDataBase64 = params.buffer.toString('base64');

  if (s3Cfg.configured) {
    const objectKey = `build-for-tomorrow/submissions/${regCode}/${Date.now()}-${validated.safeFileName}`;
    const uploaded = await uploadPrivateObjectToS3({
      key: objectKey,
      body: params.buffer,
      contentType: validated.mimeType,
    });
    storageProvider = 'S3';
    s3Bucket = uploaded.bucket;
    s3Key = uploaded.key;
    storageDataBase64 = '';
  }

  const submission: Round1SubmissionRecord = {
    id: existing?.id || makeId('ic27_r1'),
    registrationId: reg.id,
    registrationCode: regCode,
    projectTitle,
    projectDescription,
    githubUrl,
    demoUrl,
    awsServices,
    awsServicePurposes,
    awsIntegrationExplanation,
    awsDocumentation,
    awsDocumentationUrl,
    awsArchitectureFile,
    awsArchitectureDataBase64,
    awsEvidenceFile,
    awsEvidenceDataBase64,
    awsIntegrationVerified: existing?.awsIntegrationVerified ?? false,
    awsReviewNotes: existing?.awsReviewNotes || '',
    fileName: validated.safeFileName,
    mimeType: validated.mimeType,
    sizeBytes: validated.sizeBytes,
    storageProvider,
    s3Bucket,
    s3Key,
    storageDataBase64,
    uploadedByEmail: leaderEmail,
    notes,
    status: 'SUBMITTED',
    rubricScores: existing?.rubricScores || null,
    juryScore: existing?.juryScore ?? null,
    juryFeedback: existing?.juryFeedback || '',
    round2RubricScores: existing?.round2RubricScores || null,
    round2Score: existing?.round2Score ?? null,
    round2Feedback: existing?.round2Feedback || '',
    assignedJudge: existing?.assignedJudge || null,
    reviewedBy: existing?.reviewedBy || null,
    reviewedAt: existing?.reviewedAt || null,
    submittedAt: now,
    updatedAt: now,
  };

  await innovationChallengeDb.saveRound1Submission(submission);

  reg.round1Status = 'SUBMITTED';
  reg.pptSubmittedAt = now;
  reg.pptFileName = validated.safeFileName;
  reg.awsServices = awsServices;
  if (projectTitle) reg.projectTitle = projectTitle;
  if (projectDescription) reg.projectDescription = projectDescription;
  if (githubUrl) reg.githubUrl = githubUrl;
  if (demoUrl) reg.demoUrl = demoUrl;
  reg.updatedAt = now;
  await innovationChallengeDb.createOrUpdateDraft(reg);

  await sendProjectSubmissionConfirmationEmail(reg, submission).catch(() => null);

  await logAudit({
    registrationId: reg.id,
    action: existing ? 'ROUND1_PPT_REPLACED' : 'ROUND1_PPT_SUBMITTED',
    actor: leaderEmail || 'LEADER',
    actorType: 'PARTICIPANT',
    details: `Project submission "${validated.safeFileName}" (${Math.round(validated.sizeBytes / 1024)} KB, storage=${storageProvider}, AWS=${awsServices.join(', ')}) uploaded for ${regCode}`,
    metadata: { fileName: validated.safeFileName, mimeType: validated.mimeType, sizeBytes: validated.sizeBytes, storageProvider, githubUrl, demoUrl, awsServices },
    ipAddress: params.ipAddress,
  });
  emitStructuredLog('INFO', 'PROJECT_SUBMITTED', { registrationCode: regCode, storageProvider, sizeBytes: validated.sizeBytes, awsServiceCount: awsServices.length });

  const meta: Round1SubmissionMeta = {
    id: submission.id,
    registrationId: submission.registrationId,
    registrationCode: submission.registrationCode,
    projectTitle: submission.projectTitle,
    projectDescription: submission.projectDescription,
    githubUrl: submission.githubUrl,
    demoUrl: submission.demoUrl,
    awsServices: submission.awsServices,
    awsServicePurposes: submission.awsServicePurposes,
    awsIntegrationExplanation: submission.awsIntegrationExplanation,
    awsDocumentation: submission.awsDocumentation,
    awsDocumentationUrl: submission.awsDocumentationUrl,
    awsArchitectureFile: submission.awsArchitectureFile,
    awsEvidenceFile: submission.awsEvidenceFile,
    awsIntegrationVerified: submission.awsIntegrationVerified,
    awsReviewNotes: submission.awsReviewNotes,
    fileName: submission.fileName,
    mimeType: submission.mimeType,
    sizeBytes: submission.sizeBytes,
    storageProvider: submission.storageProvider,
    s3Bucket: submission.s3Bucket,
    s3Key: submission.s3Key,
    uploadedByEmail: submission.uploadedByEmail,
    notes: submission.notes,
    status: submission.status,
    rubricScores: submission.rubricScores,
    juryScore: submission.juryScore,
    juryFeedback: submission.juryFeedback,
    round2RubricScores: submission.round2RubricScores,
    round2Score: submission.round2Score,
    round2Feedback: submission.round2Feedback,
    assignedJudge: submission.assignedJudge,
    reviewedBy: submission.reviewedBy,
    reviewedAt: submission.reviewedAt,
    submittedAt: submission.submittedAt,
    updatedAt: submission.updatedAt,
  };

  return { submission: meta, registration: toPublicConfirmationView(reg) };
}

export const IC27_UPLOAD_CHUNK_RAW_BYTES = 2_097_150; // 699,050 * 3 -> padding-free base64 chunks (~2.0 MB raw, ~2.8 MB b64)
const UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;
const PURE_BASE64_RE = /^[A-Za-z0-9+/=]+$/;

function decodedBytesFromBase64(b64Len: number, tail: string): number {
  if (b64Len <= 0) return 0;
  let pad = 0;
  if (tail.endsWith('==')) pad = 2;
  else if (tail.endsWith('=')) pad = 1;
  return Math.max(0, Math.floor((b64Len * 3) / 4) - pad);
}

async function authorizeRound1Team(params: {
  registrationId?: string;
  sessionToken?: string | null;
  registrationCode?: string;
  leaderEmail?: string;
  requireOpenAndUnlocked?: boolean;
}): Promise<{ reg: InnovationRegistration; settings: InnovationChallengeSettings }> {
  const settings = await innovationChallengeDb.getSettings();
  if (params.requireOpenAndUnlocked !== false && !settings.pptSubmissionsOpen) {
    throw new ServiceError(
      'Round 1 PPT submissions are currently closed by the organizers.',
      403,
      'SUBMISSIONS_CLOSED'
    );
  }

  let reg: InnovationRegistration | null = null;
  if (params.registrationId && params.sessionToken) {
    reg = await getAuthorizedSession(params.registrationId, params.sessionToken);
  } else if (params.registrationCode && params.leaderEmail) {
    const candidate = await innovationChallengeDb.getRegistrationByCode(params.registrationCode);
    const leader = candidate?.participants.find((p) => p.role === 'LEADER');
    if (!candidate || !leader || leader.email.toLowerCase() !== normalizeEmail(params.leaderEmail)) {
      throw new ServiceError(
        'No confirmed team matched that Registration ID and Team Leader email.',
        403,
        'TEAM_AUTH_FAILED'
      );
    }
    reg = candidate;
  } else {
    throw new ServiceError(
      'Provide your active registration session or Registration ID with Team Leader email.',
      401,
      'UNAUTHORIZED_SUBMISSION'
    );
  }

  if (reg.status !== 'CONFIRMED') {
    throw new ServiceError(
      'Only confirmed teams can submit a Round 1 presentation.',
      403,
      'TEAM_NOT_CONFIRMED'
    );
  }

  if (
    params.requireOpenAndUnlocked !== false &&
    reg.round1Status &&
    reg.round1Status !== 'NOT_SUBMITTED'
  ) {
    const existingMeta = await innovationChallengeDb.getRound1Submission(reg.id, false);
    throw createSubmissionLockedError(reg, existingMeta);
  }

  return { reg, settings };
}

function validateAndNormalizeSubmissionMetadata(params: {
  reg: InnovationRegistration;
  existingMeta: Round1SubmissionMeta | null;
  notes?: string;
  projectTitle?: string;
  projectDescription?: string;
  githubUrl?: string;
  demoUrl?: string;
  awsServices?: string[];
  awsServicePurposes?: AwsServiceEntry[];
  awsIntegrationExplanation?: string;
  awsDocumentation?: string;
  awsDocumentationUrl?: string;
  hasArchitecture: boolean;
  hasEvidence: boolean;
}) {
  const githubUrl = sanitizeOptionalHttpUrl(params.githubUrl, 'GitHub repository URL');
  const demoUrl = sanitizeOptionalHttpUrl(params.demoUrl, 'Prototype / live demo URL');
  const awsDocumentationUrl = sanitizeOptionalHttpUrl(params.awsDocumentationUrl, 'AWS documentation URL');
  const projectTitle = sanitizePlainText(params.projectTitle || params.reg.projectTitle || '', 180);
  const projectDescription = sanitizePlainText(params.projectDescription || params.reg.projectDescription || '', 1200);
  const notes = sanitizePlainText(params.notes || '', 600);

  const awsServices = Array.from(
    new Set(
      (Array.isArray(params.awsServices) ? params.awsServices : [])
        .map((s) => sanitizePlainText(s, 80))
        .filter(Boolean)
    )
  ).slice(0, 25);

  if (awsServices.length === 0) {
    throw new ServiceError(
      'Mandatory AWS Integration: select or specify at least one AWS service used in your project.',
      400,
      'AWS_SERVICES_REQUIRED'
    );
  }

  const rawPurposes = Array.isArray(params.awsServicePurposes) ? params.awsServicePurposes : [];
  const purposeMap = new Map<string, string>();
  for (const item of rawPurposes) {
    const svc = sanitizePlainText(item?.service || '', 80);
    const purp = sanitizePlainText(item?.purpose || '', 400);
    if (svc && purp) purposeMap.set(svc.toLowerCase(), purp);
  }
  const awsServicePurposes: AwsServiceEntry[] = [];
  for (const svc of awsServices) {
    const purpose = purposeMap.get(svc.toLowerCase()) || '';
    if (purpose.length < 5) {
      throw new ServiceError(
        `Mandatory AWS Integration: describe the purpose of "${svc}" in your project.`,
        400,
        'AWS_SERVICE_PURPOSE_REQUIRED'
      );
    }
    assertNoAwsCredentialsInText(purpose, `Purpose for ${svc}`);
    awsServicePurposes.push({ service: svc, purpose });
  }

  const awsIntegrationExplanation = sanitizePlainText(params.awsIntegrationExplanation || '', 2500);
  if (awsIntegrationExplanation.length < 15) {
    throw new ServiceError(
      'Mandatory AWS Integration: explain how AWS services are integrated into your project (minimum 15 characters).',
      400,
      'AWS_EXPLANATION_REQUIRED'
    );
  }

  const awsDocumentation = sanitizePlainText(params.awsDocumentation || '', 1500);
  if (!awsDocumentation && !awsDocumentationUrl) {
    throw new ServiceError(
      'Mandatory AWS Integration: provide project documentation details or a documentation link (PPT/README notes).',
      400,
      'AWS_DOCUMENTATION_REQUIRED'
    );
  }

  assertNoAwsCredentialsInText(awsIntegrationExplanation, 'AWS integration explanation');
  assertNoAwsCredentialsInText(awsDocumentation, 'AWS documentation');
  assertNoAwsCredentialsInText(projectDescription, 'Project description');
  assertNoAwsCredentialsInText(notes, 'Reviewer notes');

  if (!params.hasArchitecture && !params.existingMeta?.awsArchitectureFile) {
    throw new ServiceError(
      'Mandatory AWS Integration: upload your AWS architecture diagram or workflow (PNG, JPG, WebP, or PDF).',
      400,
      'AWS_ARCHITECTURE_REQUIRED'
    );
  }
  if (!params.hasEvidence && !params.existingMeta?.awsEvidenceFile) {
    throw new ServiceError(
      'Mandatory AWS Integration: upload sanitized integration evidence (screenshot or PDF).',
      400,
      'AWS_EVIDENCE_REQUIRED'
    );
  }

  return {
    githubUrl,
    demoUrl,
    awsDocumentationUrl,
    projectTitle,
    projectDescription,
    notes,
    awsServices,
    awsServicePurposes,
    awsIntegrationExplanation,
    awsDocumentation,
  };
}

function validateFileExtensionAndSize(params: {
  fileName: string;
  sizeBytes: number;
  allowed: Record<string, string>;
  maxFileSizeMb: number;
  label: string;
  invalidTypeCode: string;
  tooLargeCode: string;
}): { safeFileName: string; mimeType: string; sizeBytes: number } {
  const safeFileName = sanitizeFileName(params.fileName);
  const dotIdx = safeFileName.lastIndexOf('.');
  const ext = dotIdx >= 0 ? safeFileName.slice(dotIdx).toLowerCase() : '';
  const canonicalMime = params.allowed[ext];
  if (!canonicalMime) {
    throw new ServiceError(
      `Unsupported format for ${params.label}.`,
      400,
      params.invalidTypeCode
    );
  }
  const sizeBytes = Math.round(Number(params.sizeBytes) || 0);
  const maxBytes = Math.max(1, params.maxFileSizeMb) * 1024 * 1024;
  if (sizeBytes <= 0) {
    throw new ServiceError(`${params.label} is empty.`, 400, 'EMPTY_FILE');
  }
  if (sizeBytes > maxBytes) {
    throw new ServiceError(
      `${params.label} exceeds the maximum allowed size of ${params.maxFileSizeMb} MB.`,
      400,
      params.tooLargeCode
    );
  }
  return { safeFileName, mimeType: canonicalMime, sizeBytes };
}

export async function initRound1ChunkedUploadService(params: {
  registrationId?: string;
  registrationCode?: string;
  leaderEmail?: string;
  sessionToken?: string | null;
  fileName: string;
  fileSizeBytes: number;
  architectureMeta?: { fileName: string; sizeBytes: number } | null;
  evidenceMeta?: { fileName: string; sizeBytes: number } | null;
  notes?: string;
  projectTitle?: string;
  projectDescription?: string;
  githubUrl?: string;
  demoUrl?: string;
  awsServices?: string[];
  awsServicePurposes?: AwsServiceEntry[];
  awsIntegrationExplanation?: string;
  awsDocumentation?: string;
  awsDocumentationUrl?: string;
}): Promise<{ uploadId: string; chunkSizeBytes: number; maxFileSizeMb: number }> {
  const { reg, settings } = await authorizeRound1Team(params);
  const existingMeta = await innovationChallengeDb.getRound1Submission(reg.id, false);
  if (existingMeta && existingMeta.status !== 'NOT_SUBMITTED') {
    throw createSubmissionLockedError(reg, existingMeta);
  }

  const pptCheck = validateFileExtensionAndSize({
    fileName: params.fileName,
    sizeBytes: params.fileSizeBytes,
    allowed: ALLOWED_PPT_EXTENSIONS,
    maxFileSizeMb: settings.pptMaxFileSizeMb,
    label: 'Presentation file (PPT, PPTX, or PDF)',
    invalidTypeCode: 'INVALID_FILE_TYPE',
    tooLargeCode: 'FILE_TOO_LARGE',
  });

  if (params.architectureMeta) {
    validateFileExtensionAndSize({
      fileName: params.architectureMeta.fileName,
      sizeBytes: params.architectureMeta.sizeBytes,
      allowed: ALLOWED_AWS_ASSET_EXTENSIONS,
      maxFileSizeMb: Math.min(10, settings.pptMaxFileSizeMb),
      label: 'AWS architecture diagram (PNG, JPG, WebP, or PDF)',
      invalidTypeCode: 'INVALID_AWS_ASSET_TYPE',
      tooLargeCode: 'AWS_ASSET_TOO_LARGE',
    });
  }
  if (params.evidenceMeta) {
    validateFileExtensionAndSize({
      fileName: params.evidenceMeta.fileName,
      sizeBytes: params.evidenceMeta.sizeBytes,
      allowed: ALLOWED_AWS_ASSET_EXTENSIONS,
      maxFileSizeMb: Math.min(10, settings.pptMaxFileSizeMb),
      label: 'AWS integration evidence (PNG, JPG, WebP, or PDF)',
      invalidTypeCode: 'INVALID_AWS_ASSET_TYPE',
      tooLargeCode: 'AWS_ASSET_TOO_LARGE',
    });
  }

  validateAndNormalizeSubmissionMetadata({
    reg,
    existingMeta,
    notes: params.notes,
    projectTitle: params.projectTitle,
    projectDescription: params.projectDescription,
    githubUrl: params.githubUrl,
    demoUrl: params.demoUrl,
    awsServices: params.awsServices,
    awsServicePurposes: params.awsServicePurposes,
    awsIntegrationExplanation: params.awsIntegrationExplanation,
    awsDocumentation: params.awsDocumentation,
    awsDocumentationUrl: params.awsDocumentationUrl,
    hasArchitecture: Boolean(params.architectureMeta),
    hasEvidence: Boolean(params.evidenceMeta),
  });

  const uploadId = makeId('up').replace(/[^a-zA-Z0-9_-]/g, '');
  const leaderEmail = reg.participants.find((p) => p.role === 'LEADER')?.email || '';
  const now = new Date().toISOString();

  const initStatus = await innovationChallengeDb.initRound1ChunkedUpload({
    id: existingMeta?.id || makeId('ic27_r1'),
    registrationId: reg.id,
    registrationCode: reg.registrationCode || reg.id,
    uploadId,
    fileName: pptCheck.safeFileName,
    mimeType: pptCheck.mimeType,
    sizeBytes: pptCheck.sizeBytes,
    uploadedByEmail: leaderEmail,
    hasArchitecture: Boolean(params.architectureMeta),
    hasEvidence: Boolean(params.evidenceMeta),
    now,
  });

  if (initStatus === 'LOCKED') {
    const latestMeta = await innovationChallengeDb.getRound1Submission(reg.id, false);
    throw createSubmissionLockedError(reg, latestMeta);
  }

  return {
    uploadId,
    chunkSizeBytes: IC27_UPLOAD_CHUNK_RAW_BYTES,
    maxFileSizeMb: settings.pptMaxFileSizeMb,
  };
}

export async function appendRound1UploadChunkService(params: {
  registrationId?: string;
  registrationCode?: string;
  leaderEmail?: string;
  sessionToken?: string | null;
  uploadId: string;
  asset: 'ppt' | 'architecture' | 'evidence';
  expectedOffset: number;
  chunkBase64: string;
}): Promise<{ ok: true; alreadyReceived: boolean }> {
  if (!UPLOAD_ID_RE.test(params.uploadId)) {
    throw new ServiceError('Invalid upload session ID.', 400, 'INVALID_UPLOAD_ID');
  }
  if (!params.chunkBase64 || params.chunkBase64.length > 3_500_000 || !PURE_BASE64_RE.test(params.chunkBase64)) {
    throw new ServiceError('Invalid upload chunk payload.', 400, 'INVALID_CHUNK');
  }
  const expectedOffset = Math.max(0, Math.round(Number(params.expectedOffset) || 0));

  const { reg, settings } = await authorizeRound1Team(params);
  const maxBytes =
    params.asset === 'ppt'
      ? Math.max(1, settings.pptMaxFileSizeMb) * 1024 * 1024
      : Math.min(10, settings.pptMaxFileSizeMb) * 1024 * 1024;
  // Base64 length upper bound = ceil(maxBytes / 3) * 4
  const maxBase64Length = Math.ceil(maxBytes / 3) * 4;

  const status = await innovationChallengeDb.appendRound1UploadChunk({
    registrationId: reg.id,
    uploadId: params.uploadId,
    asset: params.asset,
    expectedOffset,
    chunkBase64: params.chunkBase64,
    maxBase64Length,
  });

  if (status === 'EXPIRED') {
    throw new ServiceError('Upload session expired or was replaced. Please retry your upload.', 409, 'UPLOAD_SESSION_EXPIRED');
  }
  if (status === 'TOO_LARGE') {
    await innovationChallengeDb.abortRound1ChunkedUpload({ registrationId: reg.id, uploadId: params.uploadId });
    throw new ServiceError(
      `Uploaded ${params.asset} exceeds the maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB.`,
      400,
      'FILE_TOO_LARGE'
    );
  }
  if (status === 'CONFLICT') {
    throw new ServiceError('Chunk offset conflict detected. Please retry your upload.', 409, 'CHUNK_OUT_OF_ORDER');
  }

  return { ok: true, alreadyReceived: status === 'ALREADY_RECEIVED' };
}

export async function finalizeRound1ChunkedUploadService(params: {
  registrationId?: string;
  registrationCode?: string;
  leaderEmail?: string;
  sessionToken?: string | null;
  uploadId: string;
  fileName: string;
  fileSizeBytes: number;
  architectureMeta?: { fileName: string; sizeBytes: number } | null;
  evidenceMeta?: { fileName: string; sizeBytes: number } | null;
  notes?: string;
  projectTitle?: string;
  projectDescription?: string;
  githubUrl?: string;
  demoUrl?: string;
  awsServices?: string[];
  awsServicePurposes?: AwsServiceEntry[];
  awsIntegrationExplanation?: string;
  awsDocumentation?: string;
  awsDocumentationUrl?: string;
  ipAddress: string;
}): Promise<{ submission: Round1SubmissionMeta; registration: PublicConfirmationView }> {
  if (!UPLOAD_ID_RE.test(params.uploadId)) {
    throw new ServiceError('Invalid upload session ID.', 400, 'INVALID_UPLOAD_ID');
  }

  const { reg, settings } = await authorizeRound1Team(params);
  const existingMeta = await innovationChallengeDb.getRound1Submission(reg.id, false);
  if (existingMeta && existingMeta.status !== 'NOT_SUBMITTED') {
    throw createSubmissionLockedError(reg, existingMeta);
  }

  const pptCheck = validateFileExtensionAndSize({
    fileName: params.fileName,
    sizeBytes: params.fileSizeBytes,
    allowed: ALLOWED_PPT_EXTENSIONS,
    maxFileSizeMb: settings.pptMaxFileSizeMb,
    label: 'Presentation file (PPT, PPTX, or PDF)',
    invalidTypeCode: 'INVALID_FILE_TYPE',
    tooLargeCode: 'FILE_TOO_LARGE',
  });
  const archCheck = params.architectureMeta
    ? validateFileExtensionAndSize({
        fileName: params.architectureMeta.fileName,
        sizeBytes: params.architectureMeta.sizeBytes,
        allowed: ALLOWED_AWS_ASSET_EXTENSIONS,
        maxFileSizeMb: Math.min(10, settings.pptMaxFileSizeMb),
        label: 'AWS architecture diagram',
        invalidTypeCode: 'INVALID_AWS_ASSET_TYPE',
        tooLargeCode: 'AWS_ASSET_TOO_LARGE',
      })
    : null;
  const evCheck = params.evidenceMeta
    ? validateFileExtensionAndSize({
        fileName: params.evidenceMeta.fileName,
        sizeBytes: params.evidenceMeta.sizeBytes,
        allowed: ALLOWED_AWS_ASSET_EXTENSIONS,
        maxFileSizeMb: Math.min(10, settings.pptMaxFileSizeMb),
        label: 'AWS integration evidence',
        invalidTypeCode: 'INVALID_AWS_ASSET_TYPE',
        tooLargeCode: 'AWS_ASSET_TOO_LARGE',
      })
    : null;

  const metaFields = validateAndNormalizeSubmissionMetadata({
    reg,
    existingMeta,
    notes: params.notes,
    projectTitle: params.projectTitle,
    projectDescription: params.projectDescription,
    githubUrl: params.githubUrl,
    demoUrl: params.demoUrl,
    awsServices: params.awsServices,
    awsServicePurposes: params.awsServicePurposes,
    awsIntegrationExplanation: params.awsIntegrationExplanation,
    awsDocumentation: params.awsDocumentation,
    awsDocumentationUrl: params.awsDocumentationUrl,
    hasArchitecture: Boolean(archCheck),
    hasEvidence: Boolean(evCheck),
  });

  const heads = await innovationChallengeDb.getRound1StagedAssetHeads({
    registrationId: reg.id,
    uploadId: params.uploadId,
  });
  if (!heads || !heads.ppt.present) {
    throw new ServiceError('Upload session expired or missing presentation data. Please re-upload.', 409, 'UPLOAD_SESSION_EXPIRED');
  }

  const verifyHeadAndSize = (
    staged: { present: boolean; headBase64: string; b64Len: number; tail: string },
    expected: { safeFileName: string; mimeType: string; sizeBytes: number },
    label: string,
    invalidSigCode: string
  ) => {
    const actualBytes = decodedBytesFromBase64(staged.b64Len, staged.tail);
    if (actualBytes !== expected.sizeBytes) {
      throw new ServiceError(
        `${label} upload was incomplete (received ${actualBytes} of ${expected.sizeBytes} bytes). Please retry.`,
        400,
        'UPLOAD_SIZE_MISMATCH'
      );
    }
    const headBuf = Buffer.from(staged.headBase64, 'base64');
    if (!verifyUploadedFileMagicBytes(headBuf, expected.mimeType)) {
      throw new ServiceError(
        `${label} content does not match its declared file type.`,
        400,
        invalidSigCode
      );
    }
  };

  try {
    verifyHeadAndSize(heads.ppt, pptCheck, 'Presentation file', 'INVALID_FILE_SIGNATURE');
    if (archCheck) {
      if (!heads.architecture.present) {
        throw new ServiceError('AWS architecture diagram upload is missing. Please retry.', 400, 'AWS_ARCHITECTURE_REQUIRED');
      }
      verifyHeadAndSize(heads.architecture, archCheck, 'AWS architecture diagram', 'INVALID_AWS_ASSET_SIGNATURE');
    }
    if (evCheck) {
      if (!heads.evidence.present) {
        throw new ServiceError('AWS integration evidence upload is missing. Please retry.', 400, 'AWS_EVIDENCE_REQUIRED');
      }
      verifyHeadAndSize(heads.evidence, evCheck, 'AWS integration evidence', 'INVALID_AWS_ASSET_SIGNATURE');
    }
  } catch (err) {
    await innovationChallengeDb.abortRound1ChunkedUpload({ registrationId: reg.id, uploadId: params.uploadId }).catch(() => null);
    throw err;
  }

  const now = new Date().toISOString();
  const leaderEmail = reg.participants.find((p) => p.role === 'LEADER')?.email || '';
  const regCode = reg.registrationCode || reg.id;

  const archMeta: AwsAssetMeta | null = archCheck
    ? {
        fileName: archCheck.safeFileName,
        mimeType: archCheck.mimeType,
        sizeBytes: archCheck.sizeBytes,
        storageProvider: 'DB_INLINE',
        s3Bucket: null,
        s3Key: null,
      }
    : null;
  const evMeta: AwsAssetMeta | null = evCheck
    ? {
        fileName: evCheck.safeFileName,
        mimeType: evCheck.mimeType,
        sizeBytes: evCheck.sizeBytes,
        storageProvider: 'DB_INLINE',
        s3Bucket: null,
        s3Key: null,
      }
    : null;

  const finalized = await innovationChallengeDb.finalizeRound1ChunkedUpload({
    registrationId: reg.id,
    uploadId: params.uploadId,
    fileName: pptCheck.safeFileName,
    mimeType: pptCheck.mimeType,
    sizeBytes: pptCheck.sizeBytes,
    uploadedByEmail: leaderEmail,
    notes: metaFields.notes,
    projectTitle: metaFields.projectTitle,
    projectDescription: metaFields.projectDescription,
    githubUrl: metaFields.githubUrl,
    demoUrl: metaFields.demoUrl,
    awsServices: metaFields.awsServices,
    awsServicePurposes: metaFields.awsServicePurposes,
    awsIntegrationExplanation: metaFields.awsIntegrationExplanation,
    awsDocumentation: metaFields.awsDocumentation,
    awsDocumentationUrl: metaFields.awsDocumentationUrl,
    awsArchitectureFile: archMeta,
    awsEvidenceFile: evMeta,
    now,
  });

  if (finalized.locked) {
    const latestMeta = await innovationChallengeDb.getRound1Submission(reg.id, false);
    throw createSubmissionLockedError(reg, latestMeta);
  }
  if (!finalized.committed) {
    throw new ServiceError('Upload session expired or already finalized. Please refresh to verify status.', 409, 'UPLOAD_SESSION_EXPIRED');
  }

  const committedMeta = await innovationChallengeDb.getRound1Submission(reg.id, false);
  reg.round1Status = 'SUBMITTED';
  reg.pptSubmittedAt = now;
  reg.pptFileName = pptCheck.safeFileName;
  reg.awsServices = metaFields.awsServices;
  if (metaFields.projectTitle) reg.projectTitle = metaFields.projectTitle;
  if (metaFields.projectDescription) reg.projectDescription = metaFields.projectDescription;
  if (metaFields.githubUrl) reg.githubUrl = metaFields.githubUrl;
  if (metaFields.demoUrl) reg.demoUrl = metaFields.demoUrl;
  reg.updatedAt = now;

  if (committedMeta) {
    await sendProjectSubmissionConfirmationEmail(reg, {
      ...committedMeta,
      storageDataBase64: '',
      awsArchitectureDataBase64: '',
      awsEvidenceDataBase64: '',
    }).catch(() => null);
  }

  await logAudit({
    registrationId: reg.id,
    action: finalized.hadPreviousSubmission ? 'ROUND1_PPT_REPLACED' : 'ROUND1_PPT_SUBMITTED',
    actor: leaderEmail || 'LEADER',
    actorType: 'PARTICIPANT',
    details: `Project submission "${pptCheck.safeFileName}" (${Math.round(pptCheck.sizeBytes / 1024)} KB, chunked=true, storage=DB_INLINE, AWS=${metaFields.awsServices.join(', ')}) uploaded for ${regCode}`,
    metadata: {
      fileName: pptCheck.safeFileName,
      mimeType: pptCheck.mimeType,
      sizeBytes: pptCheck.sizeBytes,
      storageProvider: 'DB_INLINE',
      chunked: true,
      githubUrl: metaFields.githubUrl,
      demoUrl: metaFields.demoUrl,
      awsServices: metaFields.awsServices,
    },
    ipAddress: params.ipAddress,
  }).catch(() => null);

  return {
    submission: committedMeta as Round1SubmissionMeta,
    registration: toPublicConfirmationView(reg),
  };
}

export async function abortRound1ChunkedUploadService(params: {
  registrationId?: string;
  registrationCode?: string;
  leaderEmail?: string;
  sessionToken?: string | null;
  uploadId: string;
}): Promise<void> {
  if (!UPLOAD_ID_RE.test(params.uploadId)) return;
  const { reg } = await authorizeRound1Team({ ...params, requireOpenAndUnlocked: false });
  await innovationChallengeDb.abortRound1ChunkedUpload({ registrationId: reg.id, uploadId: params.uploadId });
}

export async function reviewRound1AndRound2(params: {
  registrationId: string;
  round1Status?: Round1SubmissionStatus;
  round2Status?: Round2Status;
  rubricScores?: JudgingRubricScores | null;
  juryScore?: number | null;
  juryFeedback?: string;
  round2RubricScores?: JudgingRubricScores | null;
  round2Score?: number | null;
  round2Feedback?: string;
  assignedJudge?: string | null;
  certificateEligible?: boolean;
  awsIntegrationVerified?: boolean;
  awsReviewNotes?: string;
  actor: string;
  ipAddress: string;
}): Promise<InnovationRegistration> {
  const reg = await innovationChallengeDb.getRegistrationById(params.registrationId);
  if (!reg) {
    throw new ServiceError('Registration not found.', 404, 'NOT_FOUND');
  }

  const allowedR1: Round1SubmissionStatus[] = [
    'NOT_SUBMITTED',
    'SUBMITTED',
    'UNDER_REVIEW',
    'SHORTLISTED',
    'REJECTED',
  ];
  const allowedR2: Round2Status[] = [
    'NOT_QUALIFIED',
    'QUALIFIED',
    'FINALIST',
    'PRESENTED',
    'ELIMINATED',
  ];

  const now = new Date().toISOString();
  if (params.round1Status) {
    if (!allowedR1.includes(params.round1Status)) {
      throw new ServiceError('Invalid Round 1 status.', 400, 'INVALID_ROUND1_STATUS');
    }
    reg.round1Status = params.round1Status;
  }

  if (params.round2Status) {
    if (!allowedR2.includes(params.round2Status)) {
      throw new ServiceError('Invalid Round 2 status.', 400, 'INVALID_ROUND2_STATUS');
    }
    if (
      ['QUALIFIED', 'FINALIST', 'PRESENTED'].includes(params.round2Status) &&
      reg.round1Status !== 'SHORTLISTED'
    ) {
      reg.round1Status = 'SHORTLISTED';
    }
    reg.round2Status = params.round2Status;
    if (['QUALIFIED', 'FINALIST', 'PRESENTED'].includes(params.round2Status) && !reg.round2QualifiedAt) {
      reg.round2QualifiedAt = now;
    }
  }

  if (params.rubricScores !== undefined) {
    if (params.rubricScores === null) {
      reg.rubricScores = null;
    } else {
      reg.rubricScores = params.rubricScores;
      reg.juryScore = calculateWeightedJudgingScore(params.rubricScores);
    }
  } else if (params.juryScore !== undefined) {
    if (params.juryScore === null) {
      reg.juryScore = null;
    } else {
      const score = Number(params.juryScore);
      if (!Number.isFinite(score) || score < 0 || score > 100) {
        throw new ServiceError('Jury score must be between 0 and 100.', 400, 'INVALID_SCORE');
      }
      reg.juryScore = Math.round(score * 100) / 100;
    }
  }

  if (params.round2RubricScores !== undefined) {
    if (params.round2RubricScores === null) {
      reg.round2RubricScores = null;
    } else {
      reg.round2RubricScores = params.round2RubricScores;
      reg.round2Score = calculateWeightedJudgingScore(params.round2RubricScores);
    }
  } else if (params.round2Score !== undefined) {
    if (params.round2Score === null) {
      reg.round2Score = null;
    } else {
      const score = Number(params.round2Score);
      if (!Number.isFinite(score) || score < 0 || score > 100) {
        throw new ServiceError('Round 2 score must be between 0 and 100.', 400, 'INVALID_SCORE');
      }
      reg.round2Score = Math.round(score * 100) / 100;
    }
  }

  if (typeof params.juryFeedback === 'string') {
    reg.juryFeedback = sanitizePlainText(params.juryFeedback, 2000);
  }
  if (typeof params.round2Feedback === 'string') {
    reg.round2Feedback = sanitizePlainText(params.round2Feedback, 2000);
  }
  if (params.assignedJudge !== undefined) {
    reg.assignedJudge = params.assignedJudge ? sanitizePlainText(params.assignedJudge, 120) : null;
  }
  if (typeof params.certificateEligible === 'boolean') {
    reg.certificateEligible = params.certificateEligible;
  }
  if (typeof params.awsIntegrationVerified === 'boolean') {
    reg.awsIntegrationVerified = params.awsIntegrationVerified;
  }
  if (typeof params.awsReviewNotes === 'string') {
    reg.awsReviewNotes = sanitizePlainText(params.awsReviewNotes, 1500);
  }

  reg.updatedAt = now;
  await Promise.all([
    innovationChallengeDb.updateRoundReviewFields(reg),
    innovationChallengeDb.updateRound1SubmissionReview({
      registrationId: reg.id,
      status: reg.round1Status,
      rubricScores: reg.rubricScores,
      juryScore: reg.juryScore,
      juryFeedback: reg.juryFeedback,
      round2RubricScores: reg.round2RubricScores,
      round2Score: reg.round2Score,
      round2Feedback: reg.round2Feedback,
      assignedJudge: reg.assignedJudge,
      awsIntegrationVerified: reg.awsIntegrationVerified,
      awsReviewNotes: reg.awsReviewNotes,
      reviewedBy: params.actor,
      reviewedAt: now,
      updatedAt: now,
    }),
  ]);

  await logAudit({
    registrationId: reg.id,
    action: 'ADMIN_ROUND_REVIEW_UPDATED',
    actor: params.actor,
    actorType: 'ADMIN',
    details: `Round 1=${reg.round1Status} (score=${reg.juryScore ?? 'N/A'}), Round 2=${reg.round2Status} (score=${reg.round2Score ?? 'N/A'}), Judge=${reg.assignedJudge || 'Unassigned'}`,
    metadata: {
      round1Status: reg.round1Status,
      round2Status: reg.round2Status,
      juryScore: reg.juryScore,
      round2Score: reg.round2Score,
      assignedJudge: reg.assignedJudge,
    },
    ipAddress: params.ipAddress,
  });

  return reg;
}

export async function publishWinnersAndResults(params: {
  winners: Array<{ registrationId: string; rank: number; label: string }>;
  resultsPublished: boolean;
  actor: string;
  ipAddress: string;
}): Promise<{ winners: WinnerAnnouncement[]; resultsPublished: boolean }> {
  const allRegs = await innovationChallengeDb.listRegistrations();
  const byId = new Map(allRegs.map((r) => [r.id, r]));

  // Clear previous winner flags on all registrations
  for (const r of allRegs) {
    if (r.winnerRank !== null || r.winnerLabel !== null) {
      r.winnerRank = null;
      r.winnerLabel = null;
      await innovationChallengeDb.createOrUpdateDraft(r);
    }
  }

  const publishedWinners: WinnerAnnouncement[] = [];
  for (const w of params.winners) {
    const reg = byId.get(w.registrationId);
    if (!reg) continue;
    const rank = Math.max(1, Math.round(Number(w.rank) || 1));
    const label = sanitizePlainText(w.label || `Rank #${rank}`, 120);
    reg.winnerRank = rank;
    reg.winnerLabel = label;
    reg.certificateEligible = true;
    reg.updatedAt = new Date().toISOString();
    await innovationChallengeDb.createOrUpdateDraft(reg);

    const theme = getThemeById(reg.themeId);
    publishedWinners.push({
      rank,
      label,
      registrationId: reg.id,
      registrationCode: reg.registrationCode || reg.id,
      teamName: reg.teamName,
      themeName: theme?.name || reg.themeId,
      finalScore: reg.round2Score ?? reg.juryScore ?? null,
    });
  }

  publishedWinners.sort((a, b) => a.rank - b.rank);
  await innovationChallengeDb.updateSettings(
    { winners: publishedWinners, resultsPublished: params.resultsPublished },
    params.actor
  );

  await logAudit({
    registrationId: null,
    action: 'ADMIN_WINNERS_UPDATED',
    actor: params.actor,
    actorType: 'ADMIN',
    details: `Winners updated (${publishedWinners.length} teams), published=${params.resultsPublished}`,
    metadata: { count: publishedWinners.length, resultsPublished: params.resultsPublished },
    ipAddress: params.ipAddress,
  });

  return { winners: publishedWinners, resultsPublished: params.resultsPublished };
}

export async function dispatchTeamNotificationEmail(params: {
  registrationId: string;
  template: 'SHORTLISTED' | 'FINAL_ROUND' | 'WINNER';
  actor: string;
  ipAddress: string;
}): Promise<{ deliveryStatus: string; provider?: string }> {
  const reg = await innovationChallengeDb.getRegistrationById(params.registrationId);
  if (!reg) throw new ServiceError('Registration not found.', 404, 'NOT_FOUND');

  let result;
  if (params.template === 'SHORTLISTED') {
    result = await sendShortlistingAnnouncementEmail(reg);
  } else if (params.template === 'FINAL_ROUND') {
    const settings = await innovationChallengeDb.getSettings();
    result = await sendFinalRoundInvitationEmail(reg, {
      dateLabel: settings.round2DateLabel,
      durationLabel: settings.round2DurationLabel,
      meetUrl: settings.round2MeetUrl,
      notes: settings.round2DetailsLabel,
    });
  } else {
    result = await sendWinnerAnnouncementEmail(reg, reg.winnerLabel || 'Winner');
  }

  await logAudit({
    registrationId: reg.id,
    action: `ADMIN_EMAIL_${params.template}`,
    actor: params.actor,
    actorType: 'ADMIN',
    details: `Dispatched ${params.template} notification (${result.deliveryStatus})`,
    metadata: { template: params.template, deliveryStatus: result.deliveryStatus, provider: result.provider },
    ipAddress: params.ipAddress,
  });

  return { deliveryStatus: result.deliveryStatus, provider: result.provider };
}

export async function updateAdminRegistrationStatus(params: {
  registrationId: string;
  status: RegistrationStatus;
  adminNotes?: string;
  actor: string;
  ipAddress: string;
}): Promise<InnovationRegistration> {
  const allowed: RegistrationStatus[] = ['CONFIRMED', 'WAITLISTED', 'REJECTED', 'CANCELLED'];
  if (!allowed.includes(params.status)) {
    throw new ServiceError('Unsupported status transition.', 400, 'INVALID_STATUS');
  }
  const reg = await innovationChallengeDb.getRegistrationById(params.registrationId);
  if (!reg) {
    throw new ServiceError('Registration not found.', 404, 'NOT_FOUND');
  }

  const prevStatus = reg.status;
  reg.status = params.status;
  if (typeof params.adminNotes === 'string') {
    reg.adminNotes = sanitizePlainText(params.adminNotes, 1000);
  }
  if (params.status === 'CONFIRMED' && !reg.confirmedAt) {
    reg.confirmedAt = new Date().toISOString();
  }
  reg.updatedAt = new Date().toISOString();

  await innovationChallengeDb.updateRegistrationStatusFields({
    id: reg.id,
    status: reg.status,
    adminNotes: reg.adminNotes,
    confirmedAt: reg.confirmedAt,
    updatedAt: reg.updatedAt,
  });

  await logAudit({
    registrationId: reg.id,
    action: 'ADMIN_STATUS_UPDATED',
    actor: params.actor,
    actorType: 'ADMIN',
    details: `Status changed ${prevStatus} -> ${params.status}${reg.adminNotes ? ` | note: ${reg.adminNotes}` : ''}`,
    metadata: { prevStatus, newStatus: params.status },
    ipAddress: params.ipAddress,
  });

  return reg;
}

/**
 * Safely deletes (soft-deletes / archives) a team registration from active views.
 *
 * CRITICAL DATA SAFETY:
 * Child tables (`ic27_participants`, `ic27_email_otps`, `ic27_payment_transactions`,
 * `ic27_round1_submissions`, `ic27_email_outbox`) all define `ON DELETE CASCADE`.
 * Running SQL `DELETE FROM ic27_registrations` would erase financial, webhook,
 * submission, and historical audit evidence.
 *
 * Marking `status = 'CANCELLED'` with an explicit `[ARCHIVED_BY_ADMIN ...]` marker
 * preserves every child record while freeing the active team-name unique index
 * (`uq_ic27_active_team_name` excludes `CANCELLED`) and hiding the team from default
 * admin lists and KPI totals.
 */
export async function deleteTeamRegistrationByAdmin(params: {
  registrationId: string;
  reason?: string;
  actor: string;
  ipAddress: string;
}): Promise<{ registration: InnovationRegistration; alreadyDeleted: boolean }> {
  const cleanId = sanitizePlainText(params.registrationId, 160);
  if (!cleanId) {
    throw new ServiceError('Registration ID is required.', 400, 'MISSING_REGISTRATION_ID');
  }

  const reg = await innovationChallengeDb.getRegistrationById(cleanId);
  if (!reg) {
    throw new ServiceError('Registration not found.', 404, 'NOT_FOUND');
  }

  if (isAdminArchivedRegistration(reg)) {
    return { registration: reg, alreadyDeleted: true };
  }

  const nowIso = new Date().toISOString();
  const prevStatus = reg.status;
  const cleanReason = sanitizePlainText(params.reason || '', 260);
  const safeActor = sanitizePlainText(params.actor || 'admin', 80) || 'admin';
  const marker = `${ADMIN_ARCHIVE_MARKER} at=${nowIso} by=${safeActor}]${cleanReason ? ` Reason: ${cleanReason}` : ''}`;
  const prevNotes = String(reg.adminNotes || '').trim();
  const nextNotes = (prevNotes ? `${marker}\n${prevNotes}` : marker).slice(0, 1000);

  reg.status = 'CANCELLED';
  reg.adminNotes = nextNotes;
  reg.updatedAt = nowIso;

  await innovationChallengeDb.updateRegistrationStatusFields({
    id: reg.id,
    status: reg.status,
    adminNotes: reg.adminNotes,
    confirmedAt: reg.confirmedAt,
    updatedAt: reg.updatedAt,
  });

  await logAudit({
    registrationId: reg.id,
    action: 'ADMIN_TEAM_DELETED',
    actor: safeActor,
    actorType: 'ADMIN',
    details: `Soft-deleted team "${reg.teamName}" (${reg.registrationCode || reg.id}) from status ${prevStatus} -> CANCELLED (child records preserved)${cleanReason ? ` | reason: ${cleanReason}` : ''}`,
    metadata: {
      teamName: reg.teamName,
      registrationCode: reg.registrationCode,
      prevStatus,
      paymentStatus: reg.paymentStatus,
      feeAmountInr: reg.feeAmountInr,
      reason: cleanReason || null,
      softDelete: true,
      deletedAt: nowIso,
    },
    ipAddress: params.ipAddress,
  });

  return { registration: reg, alreadyDeleted: false };
}
