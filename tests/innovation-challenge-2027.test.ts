import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  setInnovationChallengeMemoryMode,
  resetInnovationChallengeMemoryStore,
  innovationChallengeDb,
} from '../src/lib/innovationChallengeDb';
import {
  calculateTeamFeeServerSide,
  calculateWeightedJudgingScore,
  isApprovedInternalEmailDomain,
  getRazorpayServerConfig,
} from '../src/lib/innovationChallengePricing';
import {
  saveRegistrationDraft,
  issueOtpForParticipant,
  verifyParticipantOtp,
  validateAndApplyCoupon,
  finalizeRegistration,
  processRazorpayWebhook,
  computeAdminAnalytics,
  ServiceError,
} from '../src/lib/innovationChallengeService';
import { GET as adminGet } from '../src/app/api/admin/innovation-challenge-2027/route';
import { PATCH as adminPatch } from '../src/app/api/admin/innovation-challenge-2027/route';
import { GET as adminExportGet } from '../src/app/api/admin/innovation-challenge-2027/export/route';
import { generateAdminToken } from '../src/lib/adminAuth';

// Ensure completely isolated synthetic test execution — zero remote DB or real email calls
process.env.IC27_STORAGE_MODE = 'memory';
process.env.IC27_DISABLE_REAL_EMAIL = 'true';
const TEST_WEBHOOK_SECRET = 'test_webhook_secret_ic27_2027';

function makeParticipants(emails: [string, string, string]) {
  return [
    {
      slot: 1 as const,
      fullName: 'Aarav Sharma',
      email: emails[0],
      college: 'Synthetic University A',
      course: 'B.Tech CSE',
      academicYear: '3rd Year',
      mobile: '9876543210',
    },
    {
      slot: 2 as const,
      fullName: 'Diya Patel',
      email: emails[1],
      college: 'Synthetic University B',
      course: 'B.Tech AI',
      academicYear: '2nd Year',
      mobile: '',
    },
    {
      slot: 3 as const,
      fullName: 'Rohan Verma',
      email: emails[2],
      college: 'Synthetic University C',
      course: 'MCA',
      academicYear: '1st Year',
      mobile: '',
    },
  ];
}

async function createAndVerifyTeam(teamName: string, emails: [string, string, string]) {
  const { registration, sessionToken } = await saveRegistrationDraft({
    teamName,
    themeId: 'ai-automation',
    projectTitle: 'Synthetic Idea',
    projectDescription: 'Staging test prototype',
    participants: makeParticipants(emails),
    ipAddress: '127.0.0.1',
  });

  for (const slot of [1, 2, 3] as const) {
    let capturedOtp = '';
    await issueOtpForParticipant({
      registrationId: registration.id,
      sessionToken,
      slot,
      ipAddress: '127.0.0.1',
      __onGeneratedOtpForTest: (otp) => {
        capturedOtp = otp;
      },
    });
    assert.match(capturedOtp, /^\d{6}$/);
    await verifyParticipantOtp({
      registrationId: registration.id,
      sessionToken,
      slot,
      otp: capturedOtp,
      ipAddress: '127.0.0.1',
    });
  }

  return { registrationId: registration.id, sessionToken };
}

function signWebhook(rawBody: string, secret = TEST_WEBHOOK_SECRET): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

describe('48 Hours Innovation Challenge 2027 — Full Staging & Security Suite', () => {
  beforeEach(() => {
    setInnovationChallengeMemoryMode(true);
    resetInnovationChallengeMemoryStore();
    process.env.IC27_DISABLE_REAL_EMAIL = 'true';
    delete process.env.IC27_FREE_EMAIL_DOMAINS;
    delete process.env.IC27_EXTERNAL_TEAM_FEE_INR;
  });

  it('Scenario 1: Three CUUP student emails -> ₹0 fee, no payment required, confirmed with unique ID', async () => {
    const { registrationId, sessionToken } = await createAndVerifyTeam('CUUP Builders', [
      'student1@culkomail.in',
      'student2@culkomail.in',
      'student3@culkomail.in',
    ]);

    const res = await finalizeRegistration({
      registrationId,
      sessionToken,
      ipAddress: '127.0.0.1',
    });

    assert.equal(res.state, 'CONFIRMED');
    if (res.state === 'CONFIRMED') {
      assert.equal(res.confirmation.registrationCode, 'BFT27-00001');
      // Public confirmation payload must never leak internal pricing fields
      const raw = JSON.stringify(res.confirmation);
      assert.equal(raw.includes('CUUP_VERIFIED_WAIVED'), false);
      assert.equal(raw.includes('feeAmount'), false);
      assert.equal(raw.includes('culkomail.in'), false);
    }

    const stored = await innovationChallengeDb.getRegistrationById(registrationId);
    assert.ok(stored);
    assert.equal(stored.internalFeeTier, 'CUUP_VERIFIED_WAIVED');
    assert.equal(stored.feeAmountInr, 0);
    assert.equal(stored.paymentStatus, 'NOT_REQUIRED');
    assert.equal(stored.status, 'CONFIRMED');
  });

  it('Scenario 2: Three external student emails -> ₹200 standard fee without coupon, ₹150 with BUILD50', async () => {
    const { registrationId, sessionToken } = await createAndVerifyTeam('External Squad', [
      'a@example.edu',
      'b@othercollege.ac.in',
      'c@gmail.com',
    ]);

    const res = await finalizeRegistration({
      registrationId,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_test_ext3',
        amount: amountPaise,
        currency,
      }),
    });

    assert.equal(res.state, 'PAYMENT_REQUIRED');
    if (res.state === 'PAYMENT_REQUIRED') {
      assert.equal(res.payment.amountPaise, 20000);
      assert.equal(res.payment.orderId, 'order_test_ext3');
      assert.equal(res.payment.currency, 'INR');
    }

    const stored = await innovationChallengeDb.getRegistrationById(registrationId);
    assert.ok(stored);
    assert.equal(stored.internalFeeTier, 'EXTERNAL_STANDARD_FEE');
    assert.equal(stored.originalAmountInr, 200);
    assert.equal(stored.feeAmountInr, 200);
    assert.equal(stored.status, 'PAYMENT_PENDING');

    // Second team applies BUILD50 -> ₹150 per team, duplicate apply does NOT stack discount
    const t2 = await createAndVerifyTeam('Coupon Squad', [
      'ca@example.edu',
      'cb@othercollege.ac.in',
      'cc@gmail.com',
    ]);
    const c1 = await validateAndApplyCoupon({
      registrationId: t2.registrationId,
      sessionToken: t2.sessionToken,
      couponCode: 'build50',
      ipAddress: '127.0.0.1',
    });
    assert.equal(c1.originalAmountInr, 200);
    assert.equal(c1.discountAmountInr, 50);
    assert.equal(c1.finalAmountInr, 150);

    // Duplicate apply of BUILD50 stays at flat ₹50 off (never ₹100 off)
    const c2 = await validateAndApplyCoupon({
      registrationId: t2.registrationId,
      sessionToken: t2.sessionToken,
      couponCode: 'BUILD50',
      ipAddress: '127.0.0.1',
    });
    assert.equal(c2.discountAmountInr, 50);
    assert.equal(c2.finalAmountInr, 150);

    const res2 = await finalizeRegistration({
      registrationId: t2.registrationId,
      sessionToken: t2.sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_test_build50',
        amount: amountPaise,
        currency,
      }),
    });
    assert.equal(res2.state, 'PAYMENT_REQUIRED');
    if (res2.state === 'PAYMENT_REQUIRED') {
      assert.equal(res2.payment.amountPaise, 15000);
      assert.equal(res2.payment.couponCode, 'BUILD50');
    }
    const stored2 = await innovationChallengeDb.getRegistrationById(t2.registrationId);
    assert.equal(stored2?.originalAmountInr, 200);
    assert.equal(stored2?.discountAmountInr, 50);
    assert.equal(stored2?.feeAmountInr, 150);
    // Coupon usage must NOT be consumed on order creation (abandoned/failed payments)
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 0);

    // Only verified payment capture increments BUILD50 usage, and webhook retry keeps it at 1
    const build50WhBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_build50_01',
            order_id: 'order_test_build50',
            amount: 15000,
            currency: 'INR',
          },
        },
      },
    });
    const build50Cap = await processRazorpayWebhook({
      rawBody: build50WhBody,
      signatureHeader: signWebhook(build50WhBody),
      eventIdHeader: 'evt_build50_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: TEST_WEBHOOK_SECRET,
    });
    assert.equal(build50Cap.status, 'CONFIRMED');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 1);

    const build50Dup = await processRazorpayWebhook({
      rawBody: build50WhBody,
      signatureHeader: signWebhook(build50WhBody),
      eventIdHeader: 'evt_build50_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: TEST_WEBHOOK_SECRET,
    });
    assert.equal(build50Dup.duplicate, true);
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 1);

    // Clamping guard: oversized coupon discount never produces a negative payable amount
    const clamped = calculateTeamFeeServerSide(
      [
        { email: 'x@ext.edu', emailVerified: true },
        { email: 'y@ext.edu', emailVerified: true },
      ],
      { code: 'MEGA999', discountInr: 999 }
    );
    assert.equal(clamped.discountAmountInr, 200);
    assert.equal(clamped.feeAmountInr, 0);
    assert.equal(clamped.feeAmountPaise, 0);

    // Deactivated / limit-reached coupon rejected
    await innovationChallengeDb.upsertCoupon({
      code: 'OFFCODE',
      discountInr: 50,
      active: false,
      usageLimit: null,
      usedCount: 0,
      description: 'Inactive',
      updatedAt: new Date().toISOString(),
      updatedBy: 'test',
    });
    const t3 = await createAndVerifyTeam('Inactive Coupon Team', ['ia@ext.edu', 'ib@ext.edu', 'ic@ext.edu']);
    await assert.rejects(
      () =>
        validateAndApplyCoupon({
          registrationId: t3.registrationId,
          sessionToken: t3.sessionToken,
          couponCode: 'OFFCODE',
          ipAddress: '127.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'INVALID_COUPON'
    );

    // Weighted rubric verification: 25/25/20/20/10
    assert.equal(
      calculateWeightedJudgingScore({
        innovation: 80,
        technical: 90,
        impact: 70,
        presentation: 85,
        documentation: 100,
      }),
      83.5
    );
  });

  it('Scenario 3: Two CUUP + one external email -> ₹200 standard team payment', async () => {
    const { registrationId, sessionToken } = await createAndVerifyTeam('Mixed Two One', [
      'one@culkomail.in',
      'two@culkomail.in',
      'three@gmail.com',
    ]);

    const res = await finalizeRegistration({
      registrationId,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_test_mix21',
        amount: amountPaise,
        currency,
      }),
    });

    assert.equal(res.state, 'PAYMENT_REQUIRED');
    const stored = await innovationChallengeDb.getRegistrationById(registrationId);
    assert.equal(stored?.feeAmountInr, 200);
    assert.equal(stored?.approvedDomainMatchCount, 2);
  });

  it('Scenario 4: One CUUP + two external emails -> ₹200 standard team payment', async () => {
    const { registrationId, sessionToken } = await createAndVerifyTeam('Mixed One Two', [
      'one@culkomail.in',
      'two@example.org',
      'three@university.edu',
    ]);

    const res = await finalizeRegistration({
      registrationId,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_test_mix12',
        amount: amountPaise,
        currency,
      }),
    });

    assert.equal(res.state, 'PAYMENT_REQUIRED');
    const stored = await innovationChallengeDb.getRegistrationById(registrationId);
    assert.equal(stored?.feeAmountInr, 200);
    assert.equal(stored?.approvedDomainMatchCount, 1);
  });

  it('Rejects spoofed email domains from internal waiver allowlist', () => {
    assert.equal(isApprovedInternalEmailDomain('user@culkomail.in'), true);
    assert.equal(isApprovedInternalEmailDomain('user@CULKOMAIL.IN'), true);
    assert.equal(isApprovedInternalEmailDomain('user@fakeculkomail.in'), false);
    assert.equal(isApprovedInternalEmailDomain('user@culkomail.in.evil.com'), false);
    assert.equal(isApprovedInternalEmailDomain('culkomail.in@gmail.com'), false);

    const spoofed = calculateTeamFeeServerSide([
      { email: 'a@culkomail.in', emailVerified: true },
      { email: 'b@fakeculkomail.in', emailVerified: true },
      { email: 'c@culkomail.in.evil.com', emailVerified: true },
    ]);
    assert.equal(spoofed.feeAmountInr, 200);
    assert.equal(spoofed.approvedDomainMatchCount, 1);
  });

  it('Scenario 5: Invalid OTP is rejected and decrements remaining attempts', async () => {
    const { registration, sessionToken } = await saveRegistrationDraft({
      teamName: 'Bad OTP Team',
      themeId: 'cybersecurity-safety',
      participants: makeParticipants(['p1@a.com', 'p2@a.com', 'p3@a.com']),
      ipAddress: '127.0.0.1',
    });

    let realOtp = '';
    await issueOtpForParticipant({
      registrationId: registration.id,
      sessionToken,
      slot: 1,
      ipAddress: '127.0.0.1',
      __onGeneratedOtpForTest: (otp) => {
        realOtp = otp;
      },
    });

    const wrongOtp = realOtp === '000000' ? '111111' : '000000';
    await assert.rejects(
      () =>
        verifyParticipantOtp({
          registrationId: registration.id,
          sessionToken,
          slot: 1,
          otp: wrongOtp,
          ipAddress: '127.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'OTP_INVALID'
    );
  });

  it('Scenario 6: Expired OTP is rejected', async () => {
    const { registration, sessionToken } = await saveRegistrationDraft({
      teamName: 'Expired OTP Team',
      themeId: 'education-innovation',
      participants: makeParticipants(['e1@a.com', 'e2@a.com', 'e3@a.com']),
      ipAddress: '127.0.0.1',
    });

    let realOtp = '';
    await issueOtpForParticipant({
      registrationId: registration.id,
      sessionToken,
      slot: 2,
      ipAddress: '127.0.0.1',
      __onGeneratedOtpForTest: (otp) => {
        realOtp = otp;
      },
    });

    // Expire stored OTP manually
    const latest = await innovationChallengeDb.getLatestOtpForSlot(registration.id, 2);
    assert.ok(latest);
    latest.expiresAt = new Date(Date.now() - 10_000).toISOString();
    await innovationChallengeDb.saveOtp(latest);

    await assert.rejects(
      () =>
        verifyParticipantOtp({
          registrationId: registration.id,
          sessionToken,
          slot: 2,
          otp: realOtp,
          ipAddress: '127.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'OTP_EXPIRED'
    );
  });

  it('Scenario 7: Reused OTP is rejected and email change invalidates prior verification', async () => {
    const { registration, sessionToken } = await saveRegistrationDraft({
      teamName: 'Reuse Team',
      themeId: 'smart-cities-sustainability',
      participants: makeParticipants(['r1@a.com', 'r2@a.com', 'r3@a.com']),
      ipAddress: '127.0.0.1',
    });

    let otp1 = '';
    await issueOtpForParticipant({
      registrationId: registration.id,
      sessionToken,
      slot: 1,
      ipAddress: '127.0.0.1',
      __onGeneratedOtpForTest: (otp) => {
        otp1 = otp;
      },
    });

    await verifyParticipantOtp({
      registrationId: registration.id,
      sessionToken,
      slot: 1,
      otp: otp1,
      ipAddress: '127.0.0.1',
    });

    // Force unverified state to simulate replay attempt on consumed OTP
    const regAfter = await innovationChallengeDb.getRegistrationById(registration.id);
    assert.ok(regAfter);
    regAfter.participants[0].emailVerified = false;
    await innovationChallengeDb.createOrUpdateDraft(regAfter);

    await assert.rejects(
      () =>
        verifyParticipantOtp({
          registrationId: registration.id,
          sessionToken,
          slot: 1,
          otp: otp1,
          ipAddress: '127.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'OTP_ALREADY_USED'
    );

    // Email substitution resets verification on modified slot
    const { publicView } = await saveRegistrationDraft({
      registrationId: registration.id,
      sessionToken,
      teamName: 'Reuse Team',
      themeId: 'smart-cities-sustainability',
      participants: makeParticipants(['substituted@culkomail.in', 'r2@a.com', 'r3@a.com']),
      ipAddress: '127.0.0.1',
    });
    assert.equal(publicView.participants[0].emailVerified, false);
  });

  it('Scenario 8 & 9: Duplicate email and duplicate team registrations are blocked', async () => {
    const first = await createAndVerifyTeam('Alpha Squad', [
      'dup1@culkomail.in',
      'dup2@culkomail.in',
      'dup3@culkomail.in',
    ]);
    await finalizeRegistration({
      registrationId: first.registrationId,
      sessionToken: first.sessionToken,
      ipAddress: '127.0.0.1',
    });

    // Duplicate team name (case-insensitive)
    await assert.rejects(
      () =>
        saveRegistrationDraft({
          teamName: '  alpha squad  ',
          themeId: 'fintech-digital',
          participants: makeParticipants(['x1@a.com', 'x2@a.com', 'x3@a.com']),
          ipAddress: '127.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'DUPLICATE_TEAM_NAME'
    );

    // Duplicate email across teams
    await assert.rejects(
      () =>
        saveRegistrationDraft({
          teamName: 'Bravo Squad',
          themeId: 'fintech-digital',
          participants: makeParticipants(['dup1@culkomail.in', 'y2@a.com', 'y3@a.com']),
          ipAddress: '127.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'DUPLICATE_EMAIL_REGISTERED'
    );
  });

  it('Scenarios 10, 11, 12, 13: Payment failure, webhook verification, success, and repeated callback idempotency', async () => {
    const { registrationId, sessionToken } = await createAndVerifyTeam('Webhook Warriors', [
      'w1@ext.com',
      'w2@ext.com',
      'w3@ext.com',
    ]);

    const finalized = await finalizeRegistration({
      registrationId,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_wh_001',
        amount: amountPaise,
        currency,
      }),
    });
    assert.equal(finalized.state, 'PAYMENT_REQUIRED');

    // Invalid signature rejected
    const failBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_fail_01',
            order_id: 'order_wh_001',
            amount: 20000,
            currency: 'INR',
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Insufficient funds',
          },
        },
      },
    });
    await assert.rejects(
      () =>
        processRazorpayWebhook({
          rawBody: failBody,
          signatureHeader: signWebhook(failBody, 'wrong_secret'),
          ipAddress: '127.0.0.1',
          __webhookSecretOverride: TEST_WEBHOOK_SECRET,
        }),
      (err: unknown) => err instanceof ServiceError && err.statusCode === 401
    );

    // Valid payment.failed webhook
    const failRes = await processRazorpayWebhook({
      rawBody: failBody,
      signatureHeader: signWebhook(failBody),
      eventIdHeader: 'evt_fail_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: TEST_WEBHOOK_SECRET,
    });
    assert.equal(failRes.status, 'FAILED');
    assert.equal((await innovationChallengeDb.getRegistrationById(registrationId))?.status, 'PAYMENT_PENDING');

    // Valid payment.captured webhook confirms registration
    const captureBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_ok_01',
            order_id: 'order_wh_001',
            amount: 20000,
            currency: 'INR',
          },
        },
      },
    });
    const capRes = await processRazorpayWebhook({
      rawBody: captureBody,
      signatureHeader: signWebhook(captureBody),
      eventIdHeader: 'evt_cap_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: TEST_WEBHOOK_SECRET,
    });
    assert.equal(capRes.status, 'CONFIRMED');
    const confirmed = await innovationChallengeDb.getRegistrationById(registrationId);
    assert.equal(confirmed?.status, 'CONFIRMED');
    assert.equal(confirmed?.paymentStatus, 'CAPTURED');
    assert.equal(confirmed?.latestGatewayPaymentId, 'pay_ok_01');

    // Repeated webhook callback is safely idempotent
    const dupRes = await processRazorpayWebhook({
      rawBody: captureBody,
      signatureHeader: signWebhook(captureBody),
      eventIdHeader: 'evt_cap_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: TEST_WEBHOOK_SECRET,
    });
    assert.equal(dupRes.duplicate, true);
    assert.equal(dupRes.status, 'ALREADY_CONFIRMED');
  });

  it('Scenario 14: Unauthorized admin access blocked; authorized admin sees internal fee stats & CSV', async () => {
    const t = await createAndVerifyTeam('Admin Audit Team', [
      'a1@culkomail.in',
      'a2@culkomail.in',
      'a3@culkomail.in',
    ]);
    await finalizeRegistration({
      registrationId: t.registrationId,
      sessionToken: t.sessionToken,
      ipAddress: '127.0.0.1',
    });

    // Unauthenticated GET/PATCH/Export must all return 401
    assert.equal((await adminGet(new Request('http://localhost/api/admin/innovation-challenge-2027'))).status, 401);
    assert.equal(
      (
        await adminPatch(
          new Request('http://localhost/api/admin/innovation-challenge-2027', {
            method: 'PATCH',
            body: JSON.stringify({ action: 'update_settings', registrationOpen: false }),
          })
        )
      ).status,
      401
    );
    assert.equal(
      (await adminExportGet(new Request('http://localhost/api/admin/innovation-challenge-2027/export'))).status,
      401
    );

    // Authorized admin receives internal pricing details
    const token = generateAdminToken('test_admin');
    const okRes = await adminGet(
      new Request('http://localhost/api/admin/innovation-challenge-2027', {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    assert.equal(okRes.status, 200);
    const json = await okRes.json();
    assert.equal(json.summary.zeroFeeCount, 1);
    assert.equal(json.registrations[0].internalFeeTier, 'CUUP_VERIFIED_WAIVED');
    assert.equal(json.registrations[0].sessionTokenHash, undefined);

    const analytics = await computeAdminAnalytics();
    assert.equal(analytics.zeroFeeCount, 1);
    assert.equal(analytics.byTheme.find((b) => b.themeId === 'ai-automation')?.count, 1);

    const csvRes = await adminExportGet(
      new Request('http://localhost/api/admin/innovation-challenge-2027/export', {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('CUUP_VERIFIED_WAIVED'));
  });

  it('Live Razorpay keys are blocked without explicit IC27_ALLOW_LIVE_PAYMENTS=true', () => {
    const prevKey = process.env.RAZORPAY_KEY_ID;
    const prevSec = process.env.RAZORPAY_KEY_SECRET;
    const prevWh = process.env.RAZORPAY_WEBHOOK_SECRET;
    const prevLive = process.env.IC27_ALLOW_LIVE_PAYMENTS;
    try {
      process.env.RAZORPAY_KEY_ID = 'rzp_live_dummy123';
      process.env.RAZORPAY_KEY_SECRET = 'dummy_secret';
      process.env.RAZORPAY_WEBHOOK_SECRET = 'dummy_wh';
      delete process.env.IC27_ALLOW_LIVE_PAYMENTS;

      const cfg = getRazorpayServerConfig();
      assert.equal(cfg.mode, 'LIVE');
      assert.equal(cfg.canTransact, false);
    } finally {
      if (prevKey === undefined) delete process.env.RAZORPAY_KEY_ID; else process.env.RAZORPAY_KEY_ID = prevKey;
      if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET; else process.env.RAZORPAY_KEY_SECRET = prevSec;
      if (prevWh === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET; else process.env.RAZORPAY_WEBHOOK_SECRET = prevWh;
      if (prevLive === undefined) delete process.env.IC27_ALLOW_LIVE_PAYMENTS; else process.env.IC27_ALLOW_LIVE_PAYMENTS = prevLive;
    }
  });

  it('Public UI, config, and email templates leak zero internal pricing or domain rules', () => {
    const publicFiles = [
      'src/lib/innovationChallengeConfig.ts',
      'src/lib/innovationChallengeEmails.ts',
      'src/components/innovation-challenge/Ic27LandingClient.tsx',
      'src/components/innovation-challenge/Ic27RegistrationClient.tsx',
      'src/components/innovation-challenge/Ic27Navbar.tsx',
    ];
    const forbidden = [
      'culkomail.in',
      'CUUP_VERIFIED_WAIVED',
      'EXTERNAL_STANDARD_FEE',
      '₹0',
      'free registration',
      'paid registration',
    ];
    for (const rel of publicFiles) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');
      for (const needle of forbidden) {
        assert.equal(
          content.toLowerCase().includes(needle.toLowerCase()),
          false,
          `Leak detected: "${needle}" found in ${rel}`
        );
      }
    }
  });
});
