import type { InternalFeeTier, InnovationParticipant } from '@/types/innovationChallenge';

/**
 * STRICT SERVER-ONLY PRICING & PAYMENT CONFIGURATION
 *
 * WARNING: Never import this file from any Client Component, public page,
 * or public API response serializer that could expose internal pricing rules.
 */

export const DEFAULT_EXTERNAL_TEAM_FEE_INR = 200;
export const DEFAULT_COUPON_CODE = 'BUILD50';
export const DEFAULT_COUPON_DISCOUNT_INR = 50;

/**
 * Computes exact weighted rubric score on a 0–100 scale:
 * Innovation 25% + Technical 25% + Impact 20% + Presentation 20% + Documentation 10% = 100%
 */
export function calculateWeightedJudgingScore(scores: {
  innovation: number;
  technical: number;
  impact: number;
  presentation: number;
  documentation: number;
}): number {
  const clamp = (v: number) => {
    if (!Number.isFinite(v)) throw new Error('All rubric criteria scores must be valid numbers.');
    if (v < 0 || v > 100) throw new Error('Each rubric criterion score must be between 0 and 100.');
    return v;
  };
  const total =
    clamp(scores.innovation) * 0.25 +
    clamp(scores.technical) * 0.25 +
    clamp(scores.impact) * 0.2 +
    clamp(scores.presentation) * 0.2 +
    clamp(scores.documentation) * 0.1;
  return Math.round(total * 100) / 100;
}

/**
 * Returns the configurable allowlist of verified email domains eligible for
 * internal fee waiver. Configured via server environment variable
 * `IC27_FREE_EMAIL_DOMAINS` (comma-separated). Defaults to `culkomail.in`.
 */
export function getApprovedInternalEmailDomains(): string[] {
  const raw = process.env.IC27_FREE_EMAIL_DOMAINS;
  if (raw && raw.trim().length > 0) {
    const parsed = raw
      .split(',')
      .map((d) => d.trim().toLowerCase().replace(/^@+/, ''))
      .filter((d) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d));
    if (parsed.length > 0) {
      return Array.from(new Set(parsed));
    }
  }
  return ['culkomail.in'];
}

export function extractNormalizedEmailDomain(email: string): string {
  const normalized = (email || '').trim().toLowerCase();
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === normalized.length - 1) return '';
  return normalized.slice(atIndex + 1).trim();
}

export function isApprovedInternalEmailDomain(email: string): boolean {
  const domain = extractNormalizedEmailDomain(email);
  if (!domain) return false;
  const allowlist = getApprovedInternalEmailDomains();
  // Exact match only — prevents spoofed domains like fakeculkomail.in or culkomail.in.evil.com
  return allowlist.includes(domain);
}

export interface ServerFeeCalculationResult {
  internalFeeTier: InternalFeeTier;
  originalAmountInr: number;
  couponCode: string | null;
  discountAmountInr: number;
  feeAmountInr: number;
  feeAmountPaise: number;
  currency: 'INR';
  requiresPayment: boolean;
  approvedDomainMatchCount: number;
}

/**
 * Authoritatively computes the team registration fee strictly from
 * server-side verified participant email addresses + optional validated coupon.
 * Standard external team fee: ₹200 per team (regardless of 2 or 3 members).
 * With valid BUILD50 coupon: flat ₹50 discount → ₹150 per team.
 * Eligible CUUP team (all verified members match allowlist): ₹0.
 */
export function calculateTeamFeeServerSide(
  participants: Pick<InnovationParticipant, 'email' | 'emailVerified'>[],
  appliedCoupon?: { code: string; discountInr: number } | null
): ServerFeeCalculationResult {
  if (!Array.isArray(participants) || (participants.length !== 2 && participants.length !== 3)) {
    throw new Error('Teams must have either 2 or 3 participants to compute the team fee.');
  }

  for (const p of participants) {
    if (!p.emailVerified) {
      throw new Error('All registered participant email addresses must be OTP-verified before fee calculation.');
    }
  }

  const matchedCount = participants.filter((p) => isApprovedInternalEmailDomain(p.email)).length;

  // All actual registered participants (2/2 or 3/3) must match approved domain for fee waiver
  if (matchedCount === participants.length) {
    return {
      internalFeeTier: 'CUUP_VERIFIED_WAIVED',
      originalAmountInr: 0,
      couponCode: null,
      discountAmountInr: 0,
      feeAmountInr: 0,
      feeAmountPaise: 0,
      currency: 'INR',
      requiresPayment: false,
      approvedDomainMatchCount: matchedCount,
    };
  }

  const configuredFee = Number(process.env.IC27_EXTERNAL_TEAM_FEE_INR || DEFAULT_EXTERNAL_TEAM_FEE_INR);
  const originalAmountInr =
    Number.isFinite(configuredFee) && configuredFee > 0
      ? Math.round(configuredFee)
      : DEFAULT_EXTERNAL_TEAM_FEE_INR;

  let discountAmountInr = 0;
  let couponCode: string | null = null;
  if (appliedCoupon) {
    const rawDiscount = Number(appliedCoupon.discountInr);
    if (!Number.isFinite(rawDiscount) || rawDiscount < 0) {
      throw new Error('Invalid coupon discount amount.');
    }
    discountAmountInr = Math.round(rawDiscount);
    if (discountAmountInr >= originalAmountInr) {
      throw new Error('Coupon discount cannot reduce an external team registration fee to zero or below.');
    }
    if (discountAmountInr > 0) {
      couponCode = appliedCoupon.code.trim().toUpperCase();
    }
  }

  const feeAmountInr = originalAmountInr - discountAmountInr;
  const feeAmountPaise = feeAmountInr * 100;
  if (feeAmountInr < 1 || feeAmountPaise < 100) {
    throw new Error('Calculated payable amount for external teams must be at least INR 1 (100 paise).');
  }

  return {
    internalFeeTier: 'EXTERNAL_STANDARD_FEE',
    originalAmountInr,
    couponCode,
    discountAmountInr,
    feeAmountInr,
    feeAmountPaise,
    currency: 'INR',
    requiresPayment: true,
    approvedDomainMatchCount: matchedCount,
  };
}

export interface RazorpayServerConfig {
  keyId: string | null;
  keySecret: string | null;
  webhookSecret: string | null;
  isConfigured: boolean;
  mode: 'SANDBOX' | 'LIVE' | 'UNCONFIGURED';
  liveExplicitlyApproved: boolean;
  canTransact: boolean;
}

export function getRazorpayServerConfig(): RazorpayServerConfig {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || null;
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || null;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || null;
  const liveExplicitlyApproved = process.env.IC27_ALLOW_LIVE_PAYMENTS === 'true';

  if (!keyId || !keySecret) {
    return {
      keyId: null,
      keySecret: null,
      webhookSecret,
      isConfigured: false,
      mode: 'UNCONFIGURED',
      liveExplicitlyApproved,
      canTransact: false,
    };
  }

  const isLiveKey = keyId.startsWith('rzp_live_');
  const isTestKey = keyId.startsWith('rzp_test_');

  // Reject all unrecognized Key ID prefixes — never treat unknown prefixes as LIVE
  if (!isTestKey && !isLiveKey) {
    return {
      keyId: null,
      keySecret: null,
      webhookSecret,
      isConfigured: false,
      mode: 'UNCONFIGURED',
      liveExplicitlyApproved: false,
      canTransact: false,
    };
  }

  if (isLiveKey && !liveExplicitlyApproved) {
    return {
      keyId,
      keySecret,
      webhookSecret,
      isConfigured: true,
      mode: 'LIVE',
      liveExplicitlyApproved: false,
      canTransact: false, // Never activate live payments without explicit approval
    };
  }

  return {
    keyId,
    keySecret,
    webhookSecret,
    isConfigured: true,
    mode: isTestKey ? 'SANDBOX' : 'LIVE',
    liveExplicitlyApproved,
    canTransact: true,
  };
}

/**
 * Resolves the OTP hashing pepper/secret from server environment.
 */
export function getOtpSecretKey(): string {
  const secret =
    process.env.IC27_OTP_SECRET ||
    process.env.ADMIN_SECRET_KEY ||
    process.env.NEXTAUTH_SECRET;
  if (secret && secret.trim().length >= 16) {
    return secret.trim();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Server misconfiguration: IC27_OTP_SECRET or ADMIN_SECRET_KEY is required in production.');
  }
  return 'ic27-local-dev-otp-hmac-secret-key-not-for-prod';
}
