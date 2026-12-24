import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  innovationChallengeDb,
  resetInnovationChallengeMemoryStore,
  setInnovationChallengeMemoryMode,
} from '@/lib/innovationChallengeDb';
import { calculateTeamFeeServerSide } from '@/lib/innovationChallengePricing';
import {
  finalizeRegistration,
  issueOtpForParticipant,
  OTP_SEND_WINDOW_MS,
  SESSION_INACTIVITY_TIMEOUT_MS,
  touchAuthorizedSessionActivity,
  processRazorpayWebhook,
  saveRegistrationDraft,
  ServiceError,
  toPublicSessionView,
  validateAndApplyCoupon,
  verifyAndConfirmIc27Payment,
  verifyParticipantOtp,
} from '@/lib/innovationChallengeService';
import { GET as publicStatusGet } from '@/app/api/innovation-challenge-2027/public-status/route';
import {
  GET as sessionGet,
  POST as sessionPost,
} from '@/app/api/innovation-challenge-2027/session/route';
import { GET as paymentStatusGet } from '@/app/api/innovation-challenge-2027/payment-status/route';
import { POST as otpSendPost } from '@/app/api/innovation-challenge-2027/otp/send/route';
import { POST as finalizePost } from '@/app/api/innovation-challenge-2027/finalize/route';
import {
  DELETE as adminDelete,
  GET as adminGet,
  PATCH as adminPatch,
} from '@/app/api/admin/innovation-challenge-2027/route';
import { generateAdminToken } from '@/lib/adminAuth';

function makeParticipants(emails: [string, string] | [string, string, string]) {
  return emails.map((email, idx) => ({
    slot: (idx + 1) as 1 | 2 | 3,
    fullName: `Student ${idx + 1}`,
    email,
    college: 'Test University',
    course: 'B.Tech CSE',
    academicYear: '3rd Year',
    mobile: idx === 0 ? '9876543210' : '',
  }));
}

async function createAndVerifyTeam(teamName: string, emails: [string, string] | [string, string, string]) {
  const draft = await saveRegistrationDraft({
    teamName,
    teamSize: emails.length,
    themeId: 'ai-automation',
    awsIntegrationAcknowledged: true,
    participants: makeParticipants(emails),
    ipAddress: '10.0.0.1',
  });
  for (let slot = 1; slot <= emails.length; slot++) {
    let code = '';
    await issueOtpForParticipant({
      registrationId: draft.registration.id,
      sessionToken: draft.sessionToken,
      slot: slot as 1 | 2 | 3,
      ipAddress: '10.0.0.1',
      __onGeneratedOtpForTest: (otp) => {
        code = otp;
      },
    });
    await verifyParticipantOtp({
      registrationId: draft.registration.id,
      sessionToken: draft.sessionToken,
      slot: slot as 1 | 2 | 3,
      otp: code,
      ipAddress: '10.0.0.1',
    });
  }
  return draft;
}

describe('HACKNOVA 2027 Complete Security Hardening Suite', () => {
  const prevDisableEmail = process.env.IC27_DISABLE_REAL_EMAIL;
  const prevRzpKey = process.env.RAZORPAY_KEY_ID;
  const prevRzpSec = process.env.RAZORPAY_KEY_SECRET;
  const prevWhSec = process.env.RAZORPAY_WEBHOOK_SECRET;

  beforeEach(() => {
    process.env.IC27_DISABLE_REAL_EMAIL = 'true';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_sec_suite_key';
    process.env.RAZORPAY_KEY_SECRET = 'rzp_test_sec_suite_secret';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test_sec_suite_12345';
    setInnovationChallengeMemoryMode(true);
    resetInnovationChallengeMemoryStore();
  });

  afterEach(() => {
    if (prevDisableEmail === undefined) delete process.env.IC27_DISABLE_REAL_EMAIL;
    else process.env.IC27_DISABLE_REAL_EMAIL = prevDisableEmail;
    if (prevRzpKey === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = prevRzpKey;
    if (prevRzpSec === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = prevRzpSec;
    if (prevWhSec === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
    else process.env.RAZORPAY_WEBHOOK_SECRET = prevWhSec;
  });

  // ---- PART 1: API SECURITY & PUBLIC-STATUS MINIMIZATION ----
  it('minimizes public-status response and strips internal registrationId from winners', async () => {
    await innovationChallengeDb.updateSettings(
      {
        resultsPublished: true,
        winners: [
          {
            rank: 1,
            label: '1st Place',
            registrationId: 'internal_secret_reg_id_999',
            registrationCode: 'HN27-0001',
            teamName: 'Winner Team',
            themeName: 'AI & Automation',
            finalScore: 95,
          },
        ],
      },
      'admin'
    );

    const res = await publicStatusGet(
      new Request('http://localhost/api/innovation-challenge-2027/public-status', {
        headers: { 'x-forwarded-for': '203.0.113.10' },
      })
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const data = await res.json();

    // Removed unnecessary/operational fields
    assert.equal('participationCertificatesEnabled' in data, false);
    assert.equal('standardFeeInr' in data, false);
    assert.equal('round2MeetUrl' in data, false);
    assert.equal('approvedDomains' in data, false);

    // Winners stripped of internal registrationId
    assert.equal(data.winners.length, 1);
    assert.equal('registrationId' in data.winners[0], false);
    assert.equal(data.winners[0].teamName, 'Winner Team');
    assert.equal(data.winners[0].registrationCode, 'HN27-0001');
  });

  it('blocks unauthorized access to session, payment-status, otp, and admin APIs', async () => {
    const draft = await saveRegistrationDraft({
      teamName: 'Private Team',
      teamSize: 2,
      themeId: 'ai-automation',
      awsIntegrationAcknowledged: true,
      participants: makeParticipants(['priv1@ext.com', 'priv2@ext.com']),
      ipAddress: '10.0.0.5',
    });

    // Wrong session token on GET /session -> 403
    const badSess = await sessionGet(
      new Request(`http://localhost/api/innovation-challenge-2027/session?registrationId=${draft.registration.id}`, {
        headers: {
          cookie: 'ic27_reg_session=forged_token_xyz',
          'x-forwarded-for': '203.0.113.11',
        },
      })
    );
    assert.equal(badSess.status, 403);
    assert.equal(badSess.headers.get('x-content-type-options'), 'nosniff');

    // Unauthorized GET /payment-status -> 403
    const badPay = await paymentStatusGet(
      new Request(
        `http://localhost/api/innovation-challenge-2027/payment-status?registrationId=${draft.registration.id}`,
        { headers: { 'x-forwarded-for': '203.0.113.12' } }
      )
    );
    assert.equal(badPay.status, 403);

    // Unauthorized OTP cross-origin or wrong cookie
    const badOriginOtp = await otpSendPost(
      new Request('http://localhost/api/innovation-challenge-2027/otp/send', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'https://evil.example.com',
          host: 'localhost',
        },
        body: JSON.stringify({ registrationId: draft.registration.id, slot: 1 }),
      })
    );
    assert.equal(badOriginOtp.status, 403);

    // Unauthorized admin endpoints
    assert.equal((await adminGet(new Request('http://localhost/api/admin/innovation-challenge-2027'))).status, 401);
    assert.equal(
      (
        await adminPatch(
          new Request('http://localhost/api/admin/innovation-challenge-2027', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'update_settings', registrationOpen: false }),
          })
        )
      ).status,
      401
    );
    assert.equal(
      (
        await adminDelete(
          new Request(`http://localhost/api/admin/innovation-challenge-2027?registrationId=${draft.registration.id}`, {
            method: 'DELETE',
          })
        )
      ).status,
      401
    );
  });

  it('applies rate limiting on sensitive session endpoint (returns 429)', async () => {
    const ip = '198.51.100.77';
    let hit429 = false;
    for (let i = 0; i < 65; i++) {
      const r = await sessionGet(
        new Request('http://localhost/api/innovation-challenge-2027/session', {
          headers: { 'x-forwarded-for': ip },
        })
      );
      if (r.status === 429) {
        hit429 = true;
        assert.ok(r.headers.get('retry-after'));
        break;
      }
    }
    assert.equal(hit429, true);
  });

  // ---- PART 2: RAZORPAY PAYMENT AMOUNT PROTECTION ----
  it('blocks client amount manipulation, negative discounts, zero-value external bypass, expired & maxed coupons', async () => {
    const draft = await createAndVerifyTeam('Pay Guard Team', ['pg1@ext.com', 'pg2@ext.com']);

    // Direct pricing function rejects negative & zero-forcing external discounts
    const verifiedParticipants = draft.registration.participants.map((p) => ({
      email: p.email,
      emailVerified: true,
    }));
    assert.throws(() => calculateTeamFeeServerSide(verifiedParticipants, { code: 'NEG', discountInr: -50 }));
    assert.throws(() => calculateTeamFeeServerSide(verifiedParticipants, { code: 'FREE', discountInr: 200 }));
    assert.throws(() => calculateTeamFeeServerSide(verifiedParticipants, { code: 'OVER', discountInr: 999 }));

    // Admin endpoint rejects coupon discount >= standard fee
    const adminTok = generateAdminToken('sec-admin');
    const badCouponRes = await adminPatch(
      new Request('http://localhost/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminTok}`,
        },
        body: JSON.stringify({ action: 'upsert_coupon', code: 'FREEALL', discountInr: 200, active: true }),
      })
    );
    assert.equal(badCouponRes.status, 400);

    // Expired coupon rejected
    await innovationChallengeDb.upsertCoupon({
      code: 'OLDEXP',
      discountInr: 50,
      active: true,
      usageLimit: null,
      usedCount: 0,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      description: 'Expired coupon',
      updatedAt: new Date().toISOString(),
      updatedBy: 'admin',
    });
    await assert.rejects(
      () =>
        validateAndApplyCoupon({
          registrationId: draft.registration.id,
          sessionToken: draft.sessionToken,
          couponCode: 'OLDEXP',
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'COUPON_EXPIRED'
    );

    // Usage-limit maxed coupon rejected
    await innovationChallengeDb.upsertCoupon({
      code: 'MAXED1',
      discountInr: 50,
      active: true,
      usageLimit: 1,
      usedCount: 1,
      description: 'Maxed coupon',
      updatedAt: new Date().toISOString(),
      updatedBy: 'admin',
    });
    await assert.rejects(
      () =>
        validateAndApplyCoupon({
          registrationId: draft.registration.id,
          sessionToken: draft.sessionToken,
          couponCode: 'MAXED1',
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'COUPON_LIMIT_REACHED'
    );

    // Invalid coupon rejected
    await assert.rejects(
      () =>
        validateAndApplyCoupon({
          registrationId: draft.registration.id,
          sessionToken: draft.sessionToken,
          couponCode: 'DOESNOTEXIST',
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'INVALID_COUPON'
    );

    // Direct finalize POST attempting to inject amount: 1 / feeAmountInr: 0 / discountAmountInr: 199
    // Server completely ignores forged client fields & computes exact ₹200 / ₹150 (with BUILD50)
    await validateAndApplyCoupon({
      registrationId: draft.registration.id,
      sessionToken: draft.sessionToken,
      couponCode: 'BUILD50',
      ipAddress: '10.0.0.1',
    });

    const finRes = await finalizeRegistration({
      registrationId: draft.registration.id,
      sessionToken: draft.sessionToken,
      couponCode: 'BUILD50',
      ipAddress: '10.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => {
        assert.equal(amountPaise, 15000);
        assert.equal(currency, 'INR');
        return { id: 'order_sec_150', amount: 15000, currency: 'INR' };
      },
    });
    assert.equal(finRes.state, 'PAYMENT_REQUIRED');
    if (finRes.state === 'PAYMENT_REQUIRED') {
      assert.equal(finRes.payment.amountPaise, 15000);
      assert.equal(finRes.payment.finalAmountInr, 150);
    }

    // Invalid non-hex signature rejected
    await assert.rejects(
      () =>
        verifyAndConfirmIc27Payment({
          registrationId: draft.registration.id,
          sessionToken: draft.sessionToken,
          orderId: 'order_sec_150',
          paymentId: 'pay_bad',
          signature: 'not-a-hex-signature!!',
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'INVALID_PAYMENT_FIELDS'
    );

    // Webhook amount mismatch rejected
    const badWebhookBody = JSON.stringify({
      event: 'payment.captured',
      id: 'evt_bad_amt',
      payload: {
        payment: {
          entity: {
            id: 'pay_tampered',
            order_id: 'order_sec_150',
            amount: 100, // tampered ₹1 instead of ₹150
            currency: 'INR',
          },
        },
      },
    });
    const badSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET!)
      .update(badWebhookBody)
      .digest('hex');
    await assert.rejects(
      () =>
        processRazorpayWebhook({
          rawBody: badWebhookBody,
          signatureHeader: badSig,
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'AMOUNT_MISMATCH'
    );

    // Finalize HTTP route ignores forged fields
    const httpFin = await finalizePost(
      new Request('http://localhost/api/innovation-challenge-2027/finalize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost',
          host: 'localhost',
          cookie: `ic27_reg_session=${draft.sessionToken}; ic27_reg_id=${draft.registration.id}`,
        },
        body: JSON.stringify({
          registrationId: draft.registration.id,
          amount: 0,
          feeAmountInr: 0,
          discountAmountInr: 200,
        }),
      })
    );
    assert.equal(httpFin.status, 200);
    const httpFinData = await httpFin.json();
    assert.equal(httpFinData.payment.amountPaise, 15000);
  });

  it('rejects Razorpay order creation response with mismatched amount and preserves CUUP ₹0 eligibility', async () => {
    const ext = await createAndVerifyTeam('Mismatch Order Team', ['mm1@ext.com', 'mm2@ext.com']);
    await assert.rejects(
      () =>
        finalizeRegistration({
          registrationId: ext.registration.id,
          sessionToken: ext.sessionToken,
          ipAddress: '10.0.0.1',
          __forceGatewayModeForTest: 'SANDBOX',
          __createOrderOverride: async () => ({ id: 'order_wrong', amount: 100, currency: 'INR' }),
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'AMOUNT_MISMATCH'
    );

    // Legitimate CUUP verified 2-member team stays ₹0 CONFIRMED
    const cuup = await createAndVerifyTeam('CUUP Valid Team', ['a@culkomail.in', 'b@culkomail.in']);
    const cuupRes = await finalizeRegistration({
      registrationId: cuup.registration.id,
      sessionToken: cuup.sessionToken,
      ipAddress: '10.0.0.1',
    });
    assert.equal(cuupRes.state, 'CONFIRMED');
  });

  // ---- PART 4: OTP SECURITY, COOLDOWN, 3/15m LIMIT, CONCURRENCY & 5 ATTEMPTS ----
  it('enforces 60s cooldown, persistent 3-sends/15-min limit across refreshes/sessions, and previous OTP invalidation', async () => {
    const email = 'limit.student@example.com';
    const d1 = await saveRegistrationDraft({
      teamName: 'OTP Policy Team',
      teamSize: 2,
      themeId: 'ai-automation',
      awsIntegrationAcknowledged: true,
      participants: makeParticipants([email, 'partner@example.com']),
      ipAddress: '10.0.0.1',
    });

    // Send #1 succeeds and NEVER leaks OTP in publicView
    let otp1 = '';
    const r1 = await issueOtpForParticipant({
      registrationId: d1.registration.id,
      sessionToken: d1.sessionToken,
      slot: 1,
      ipAddress: '10.0.0.1',
      __onGeneratedOtpForTest: (o) => {
        otp1 = o;
      },
    });
    assert.equal(r1.sendsUsed, 1);
    assert.equal(r1.sendsRemaining, 2);
    assert.equal(JSON.stringify(r1.publicView).includes(otp1), false);

    // Immediate resend blocked by 60s cooldown
    await assert.rejects(
      () =>
        issueOtpForParticipant({
          registrationId: d1.registration.id,
          sessionToken: d1.sessionToken,
          slot: 1,
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'RESEND_COOLDOWN'
    );

    // Cross-session bypass attempt with same email ALSO blocked by persistent cooldown
    const d2 = await saveRegistrationDraft({
      teamName: 'OTP Bypass Team',
      teamSize: 2,
      themeId: 'ai-automation',
      awsIntegrationAcknowledged: true,
      participants: makeParticipants([email, 'other@example.com']),
      ipAddress: '10.0.0.2',
    });
    await assert.rejects(
      () =>
        issueOtpForParticipant({
          registrationId: d2.registration.id,
          sessionToken: d2.sessionToken,
          slot: 1,
          ipAddress: '10.0.0.2',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'RESEND_COOLDOWN'
    );

    // Fast-forward cooldown of OTP #1 (simulate 65s elapsed) & issue Send #2
    const otpsAfter1 = await innovationChallengeDb.listOtpsForRegistration(d1.registration.id);
    otpsAfter1[0].resendAvailableAt = new Date(Date.now() - 1000).toISOString();
    await innovationChallengeDb.saveOtp(otpsAfter1[0]);

    let otp2 = '';
    const r2 = await issueOtpForParticipant({
      registrationId: d1.registration.id,
      sessionToken: d1.sessionToken,
      slot: 1,
      ipAddress: '10.0.0.1',
      __onGeneratedOtpForTest: (o) => {
        otp2 = o;
      },
    });
    assert.equal(r2.sendsUsed, 2);
    assert.equal(r2.sendsRemaining, 1);

    // Fast-forward cooldown of OTP #2 & issue Send #3
    const otpsAfter2 = await innovationChallengeDb.listOtpsForRegistration(d1.registration.id);
    otpsAfter2[0].resendAvailableAt = new Date(Date.now() - 1000).toISOString();
    await innovationChallengeDb.saveOtp(otpsAfter2[0]);

    let otp3 = '';
    const r3 = await issueOtpForParticipant({
      registrationId: d1.registration.id,
      sessionToken: d1.sessionToken,
      slot: 1,
      ipAddress: '10.0.0.1',
      __onGeneratedOtpForTest: (o) => {
        otp3 = o;
      },
    });
    assert.equal(r3.sendsUsed, 3);
    assert.equal(r3.sendsRemaining, 0);
    assert.ok(r3.rateLimitResetAt);

    // Old OTP #1/#2 is strictly invalidated and cannot verify
    if (otp1 !== otp3) {
      await assert.rejects(
        () =>
          verifyParticipantOtp({
            registrationId: d1.registration.id,
            sessionToken: d1.sessionToken,
            slot: 1,
            otp: otp1,
            ipAddress: '10.0.0.1',
          }),
        (err: unknown) => err instanceof ServiceError && err.code === 'OTP_INVALID'
      );
    }

    // Even after cooldown expires, 4th send within 15 minutes is strictly BLOCKED (OTP_RATE_LIMIT)
    const otpsAfter3 = await innovationChallengeDb.listOtpsForRegistration(d1.registration.id);
    otpsAfter3[0].resendAvailableAt = new Date(Date.now() - 1000).toISOString();
    await innovationChallengeDb.saveOtp(otpsAfter3[0]);

    const pubView = await toPublicSessionView(d1.registration);
    assert.equal(pubView.participants[0].otpSendsUsed, 3);
    assert.equal(pubView.participants[0].otpSendsRemaining, 0);
    assert.ok(pubView.participants[0].otpRateLimitResetAt);

    await assert.rejects(
      () =>
        issueOtpForParticipant({
          registrationId: d1.registration.id,
          sessionToken: d1.sessionToken,
          slot: 1,
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'OTP_RATE_LIMIT'
    );

    // 5 total incorrect verification attempts invalidate OTP #3 (otp1 above already used 1 if different)
    const alreadyUsedAttempt = otp1 !== otp3 ? 1 : 0;
    const remainingWrongAttempts = 5 - alreadyUsedAttempt;
    const wrongOtp = otp3 === '000000' ? '111111' : '000000';
    for (let i = 0; i < remainingWrongAttempts; i++) {
      await assert.rejects(
        () =>
          verifyParticipantOtp({
            registrationId: d1.registration.id,
            sessionToken: d1.sessionToken,
            slot: 1,
            otp: wrongOtp,
            ipAddress: '10.0.0.1',
          }),
        (err: unknown) => err instanceof ServiceError && err.code === 'OTP_INVALID'
      );
    }
    // Even the correct OTP #3 is now invalidated after 5 failed attempts!
    await assert.rejects(
      () =>
        verifyParticipantOtp({
          registrationId: d1.registration.id,
          sessionToken: d1.sessionToken,
          slot: 1,
          otp: otp3,
          ipAddress: '10.0.0.1',
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'OTP_INVALIDATED'
    );
    assert.ok(otp2.length === 6);
    assert.ok(OTP_SEND_WINDOW_MS === 15 * 60 * 1000);
  });

  it('prevents duplicate concurrent OTP sends for the same email', async () => {
    const d = await saveRegistrationDraft({
      teamName: 'Concurrent OTP Team',
      teamSize: 2,
      themeId: 'ai-automation',
      awsIntegrationAcknowledged: true,
      participants: makeParticipants(['conc@example.com', 'conc2@example.com']),
      ipAddress: '10.0.0.9',
    });

    const outcomes = await Promise.allSettled([
      issueOtpForParticipant({
        registrationId: d.registration.id,
        sessionToken: d.sessionToken,
        slot: 1,
        ipAddress: '10.0.0.9',
      }),
      issueOtpForParticipant({
        registrationId: d.registration.id,
        sessionToken: d.sessionToken,
        slot: 1,
        ipAddress: '10.0.0.9',
      }),
    ]);

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);

    const otps = await innovationChallengeDb.listOtpsForRegistration(d.registration.id);
    assert.equal(otps.length, 1);
  });

  // ---- PART 5: 2-MINUTE INACTIVITY SESSION TIMEOUT ----
  it('expires inactive DRAFT/VERIFYING sessions after 2 minutes, invalidates token & OTPs, and preserves active/PAYMENT_PENDING/CONFIRMED sessions', async () => {
    const d = await saveRegistrationDraft({
      teamName: 'Timeout Test Team',
      teamSize: 2,
      themeId: 'ai-automation',
      awsIntegrationAcknowledged: true,
      participants: makeParticipants(['idle1@example.com', 'idle2@example.com']),
      ipAddress: '10.0.0.21',
    });

    // Issue an OTP to verify open OTP gets invalidated on session expiry
    await issueOtpForParticipant({
      registrationId: d.registration.id,
      sessionToken: d.sessionToken,
      slot: 1,
      ipAddress: '10.0.0.21',
    });

    // Active heartbeat keeps session alive
    const hbRes = await touchAuthorizedSessionActivity({
      registrationId: d.registration.id,
      sessionToken: d.sessionToken,
      ipAddress: '10.0.0.21',
    });
    assert.equal(hbRes.active, true);
    assert.equal(hbRes.timeoutMs, 120_000);
    assert.equal(SESSION_INACTIVITY_TIMEOUT_MS, 120_000);

    // Simulate 2 min 5 sec of inactivity on server-side updatedAt
    const staleIso = new Date(Date.now() - 125_000).toISOString();
    await innovationChallengeDb.touchRegistrationActivity(d.registration.id, staleIso);

    // Page refresh (GET /session) MUST reject with 401 SESSION_EXPIRED and clear cookies
    const expGet = await sessionGet(
      new Request(`http://localhost/api/innovation-challenge-2027/session?registrationId=${d.registration.id}`, {
        headers: {
          cookie: `ic27_reg_session=${d.sessionToken}; ic27_reg_id=${d.registration.id}`,
          'x-forwarded-for': '203.0.113.90',
        },
      })
    );
    assert.equal(expGet.status, 401);
    const expBody = await expGet.json();
    assert.equal(expBody.code, 'SESSION_EXPIRED');
    assert.equal(expBody.expired, true);
    assert.match(expBody.error, /Session Expired/i);
    assert.match(expGet.headers.get('set-cookie') || '', /Max-Age=0/i);

    // Direct API replay with old cookie token MUST be blocked (token hash rotated!)
    const replayGet = await sessionGet(
      new Request(`http://localhost/api/innovation-challenge-2027/session?registrationId=${d.registration.id}`, {
        headers: {
          cookie: `ic27_reg_session=${d.sessionToken}; ic27_reg_id=${d.registration.id}`,
          'x-forwarded-for': '203.0.113.91',
        },
      })
    );
    assert.equal(replayGet.status, 403);

    // Open OTPs were invalidated on expiry
    const otpsAfter = await innovationChallengeDb.listOtpsForRegistration(d.registration.id);
    assert.ok(otpsAfter[0].invalidatedAt);

    // Direct heartbeat on a second expired session also fails with 401 SESSION_EXPIRED
    const d2 = await saveRegistrationDraft({
      teamName: 'Explicit Expire Team',
      teamSize: 2,
      themeId: 'ai-automation',
      awsIntegrationAcknowledged: true,
      participants: makeParticipants(['exp1@example.com', 'exp2@example.com']),
      ipAddress: '10.0.0.22',
    });
    const expPost = await sessionPost(
      new Request('http://localhost/api/innovation-challenge-2027/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost',
          host: 'localhost',
          cookie: `ic27_reg_session=${d2.sessionToken}; ic27_reg_id=${d2.registration.id}`,
          'x-forwarded-for': '203.0.113.92',
        },
        body: JSON.stringify({ action: 'expire', registrationId: d2.registration.id }),
      })
    );
    assert.equal(expPost.status, 200);
    const afterExp = await sessionGet(
      new Request(`http://localhost/api/innovation-challenge-2027/session?registrationId=${d2.registration.id}`, {
        headers: {
          cookie: `ic27_reg_session=${d2.sessionToken}; ic27_reg_id=${d2.registration.id}`,
          'x-forwarded-for': '203.0.113.93',
        },
      })
    );
    assert.equal(afterExp.status, 403);

    // Confirmed team MUST NOT expire due to inactivity in DB, AND GET /session MUST
    // NOT restore the Success page / Registration Code on refresh/back/direct access
    const cuup = await createAndVerifyTeam('CUUP No Expire Team', ['ne1@culkomail.in', 'ne2@culkomail.in']);
    const fin = await finalizeRegistration({
      registrationId: cuup.registration.id,
      sessionToken: cuup.sessionToken,
      ipAddress: '10.0.0.23',
    });
    assert.equal(fin.state, 'CONFIRMED');
    const storedCuup = await innovationChallengeDb.getRegistrationById(cuup.registration.id);
    assert.ok(storedCuup);
    storedCuup.updatedAt = new Date(Date.now() - 600_000).toISOString();
    await innovationChallengeDb.createOrUpdateDraft(storedCuup);

    const cuupGet = await sessionGet(
      new Request(`http://localhost/api/innovation-challenge-2027/session?registrationId=${cuup.registration.id}`, {
        headers: {
          cookie: `ic27_reg_session=${cuup.sessionToken}; ic27_reg_id=${cuup.registration.id}`,
          'x-forwarded-for': '203.0.113.94',
        },
      })
    );
    assert.equal(cuupGet.status, 200);
    const cuupData = await cuupGet.json();
    assert.equal(cuupData.session, null);
    assert.equal(cuupData.cleared, true);
    assert.match(cuupGet.headers.get('set-cookie') || '', /Max-Age=0/i);
    assert.match(cuupGet.headers.get('cache-control') || '', /no-store/i);

    // Database record remains permanently CONFIRMED with its registration code untouched
    const cuupStillInDb = await innovationChallengeDb.getRegistrationById(cuup.registration.id);
    assert.equal(cuupStillInDb?.status, 'CONFIRMED');
    assert.ok(cuupStillInDb?.registrationCode);

    // Explicit clear_confirmed_cookie endpoint also clears session cookies cleanly
    const clearRes = await sessionPost(
      new Request('http://localhost/api/innovation-challenge-2027/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: 'http://localhost',
          host: 'localhost',
          cookie: `ic27_reg_session=${cuup.sessionToken}; ic27_reg_id=${cuup.registration.id}`,
          'x-forwarded-for': '203.0.113.95',
        },
        body: JSON.stringify({ action: 'clear_confirmed_cookie' }),
      })
    );
    assert.equal(clearRes.status, 200);
    assert.match(clearRes.headers.get('set-cookie') || '', /Max-Age=0/i);
  });

  // ---- PART 6: CUUP IMMEDIATE ₹0 FEE PREVIEW & ZERO-LEAK VERIFICATION ----
  it('returns server-computed ₹0 feePreview immediately once all CUUP emails verify, and ₹200 for mixed teams', async () => {
    // 2-member CUUP team: unverified -> feePreview is null (no pre-verification leak)
    const cuupDraft = await saveRegistrationDraft({
      teamName: 'CUUP Instant Free',
      teamSize: 2,
      themeId: 'ai-automation',
      awsIntegrationAcknowledged: true,
      participants: makeParticipants(['cu1@culkomail.in', 'cu2@culkomail.in']),
      ipAddress: '10.0.0.31',
    });
    assert.equal(cuupDraft.publicView.feePreview, null);

    // Verify member 1 only -> still null
    let otp1 = '';
    await issueOtpForParticipant({
      registrationId: cuupDraft.registration.id,
      sessionToken: cuupDraft.sessionToken,
      slot: 1,
      ipAddress: '10.0.0.31',
      __onGeneratedOtpForTest: (o) => { otp1 = o; },
    });
    const after1 = await verifyParticipantOtp({
      registrationId: cuupDraft.registration.id,
      sessionToken: cuupDraft.sessionToken,
      slot: 1,
      otp: otp1,
      ipAddress: '10.0.0.31',
    });
    assert.equal(after1.publicView.feePreview, null);

    // Verify member 2 -> IMMEDIATELY returns ₹0, requiresPayment: false (no tier/domain leak)
    let otp2 = '';
    await issueOtpForParticipant({
      registrationId: cuupDraft.registration.id,
      sessionToken: cuupDraft.sessionToken,
      slot: 2,
      ipAddress: '10.0.0.31',
      __onGeneratedOtpForTest: (o) => { otp2 = o; },
    });
    const after2 = await verifyParticipantOtp({
      registrationId: cuupDraft.registration.id,
      sessionToken: cuupDraft.sessionToken,
      slot: 2,
      otp: otp2,
      ipAddress: '10.0.0.31',
    });
    assert.deepEqual(after2.publicView.feePreview, {
      originalAmountInr: 0,
      couponCode: null,
      discountAmountInr: 0,
      finalAmountInr: 0,
      requiresPayment: false,
    });
    assert.equal(JSON.stringify(after2.publicView).includes('CUUP_VERIFIED_WAIVED'), false);

    // Coupon apply on eligible ₹0 team stays ₹0
    const coupRes = await validateAndApplyCoupon({
      registrationId: cuupDraft.registration.id,
      sessionToken: cuupDraft.sessionToken,
      couponCode: 'BUILD50',
      ipAddress: '10.0.0.31',
    });
    assert.equal(coupRes.finalAmountInr, 0);
    assert.equal(coupRes.couponCode, null);

    // Finalize skips Razorpay and stores ₹0 in DB & Admin view
    const finRes = await finalizeRegistration({
      registrationId: cuupDraft.registration.id,
      sessionToken: cuupDraft.sessionToken,
      ipAddress: '10.0.0.31',
    });
    assert.equal(finRes.state, 'CONFIRMED');
    const savedCuup = await innovationChallengeDb.getRegistrationById(cuupDraft.registration.id);
    assert.equal(savedCuup?.feeAmountInr, 0);
    assert.equal(savedCuup?.feeAmountPaise, 0);
    assert.equal(savedCuup?.originalAmountInr, 0);
    assert.equal(savedCuup?.paymentStatus, 'NOT_REQUIRED');
    assert.equal(savedCuup?.internalFeeTier, 'CUUP_VERIFIED_WAIVED');

    // Mixed-domain team (1 CUUP + 1 external) -> ₹200 required
    const mixed = await createAndVerifyTeam('Mixed Domain Squad', ['m1@culkomail.in', 'm2@gmail.com']);
    const mixedView = await toPublicSessionView(
      (await innovationChallengeDb.getRegistrationById(mixed.registration.id))!
    );
    assert.deepEqual(mixedView.feePreview, {
      originalAmountInr: 200,
      couponCode: null,
      discountAmountInr: 0,
      finalAmountInr: 200,
      requiresPayment: true,
    });

    // 3-member CUUP team -> ₹0 immediately after all 3 verify
    const cuup3 = await createAndVerifyTeam('CUUP Trio Free', [
      't1@culkomail.in',
      't2@culkomail.in',
      't3@culkomail.in',
    ]);
    const cuup3View = await toPublicSessionView(
      (await innovationChallengeDb.getRegistrationById(cuup3.registration.id))!
    );
    assert.equal(cuup3View.feePreview?.finalAmountInr, 0);
    assert.equal(cuup3View.feePreview?.requiresPayment, false);
  });
});
