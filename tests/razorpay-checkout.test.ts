import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { POST as createOrderPost } from '../src/app/api/create-order/route';
import { POST as verifyPaymentPost } from '../src/app/api/verify-payment/route';
import { POST as webhookPost } from '../src/app/api/innovation-challenge-2027/webhooks/razorpay/route';
import {
  getRazorpayClient,
  getRazorpayCredentials,
  RazorpayConfigError,
  verifyRazorpayPaymentSignature,
} from '../src/lib/razorpay';
import { getRazorpayServerConfig } from '../src/lib/innovationChallengePricing';
import {
  resetInnovationChallengeMemoryStore,
  setInnovationChallengeMemoryMode,
  innovationChallengeDb,
} from '../src/lib/innovationChallengeDb';
import {
  saveRegistrationDraft,
  issueOtpForParticipant,
  verifyParticipantOtp,
  validateAndApplyCoupon,
  finalizeRegistration,
  verifyAndConfirmIc27Payment,
  processRazorpayWebhook,
  processPendingEmailOutbox,
  ServiceError,
} from '../src/lib/innovationChallengeService';

process.env.IC27_STORAGE_MODE = 'memory';
process.env.IC27_DISABLE_REAL_EMAIL = 'true';

function signPayment(orderId: string, paymentId: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');
}

function signWebhook(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

async function setupVerifiedPaidTeam(teamName: string, emails: [string, string, string]) {
  const { registration, sessionToken } = await saveRegistrationDraft({
    teamName,
    themeId: 'fintech-digital',
    participants: [
      { slot: 1, fullName: 'One', email: emails[0], college: 'Ext College', course: 'B.Tech', academicYear: '2nd Year', mobile: '9876543210' },
      { slot: 2, fullName: 'Two', email: emails[1], college: 'Ext College', course: 'B.Tech', academicYear: '2nd Year' },
      { slot: 3, fullName: 'Three', email: emails[2], college: 'Ext College', course: 'B.Tech', academicYear: '2nd Year' },
    ],
    ipAddress: '127.0.0.1',
  });

  for (const slot of [1, 2, 3] as const) {
    let code = '';
    await issueOtpForParticipant({
      registrationId: registration.id,
      sessionToken,
      slot,
      ipAddress: '127.0.0.1',
      __onGeneratedOtpForTest: (otp) => {
        code = otp;
      },
    });
    await verifyParticipantOtp({
      registrationId: registration.id,
      sessionToken,
      slot,
      otp: code,
      ipAddress: '127.0.0.1',
    });
  }

  return { registration, sessionToken };
}

describe('Razorpay Standard Web Checkout Integration & Hardening', () => {
  const testSecret = 'rzp_unit_test_secret_value';
  const testWebhookSecret = 'rzp_unit_test_webhook_secret';

  beforeEach(() => {
    setInnovationChallengeMemoryMode(true);
    resetInnovationChallengeMemoryStore();
    process.env.RAZORPAY_KEY_SECRET = testSecret;
    process.env.RAZORPAY_WEBHOOK_SECRET = testWebhookSecret;
  });

  it('POST /api/create-order is permanently disabled with HTTP 410 Gone', async () => {
    const res = await createOrderPost();
    assert.equal(res.status, 410);
    const json = await res.json();
    assert.equal(json.code, 'ENDPOINT_DISABLED');
  });

  it('POST /api/verify-payment is permanently disabled with HTTP 410 Gone', async () => {
    const sig = signPayment('order_abc', 'pay_xyz', testSecret);
    assert.equal(verifyRazorpayPaymentSignature('order_abc', 'pay_xyz', sig, testSecret), true);

    const res = await verifyPaymentPost();
    assert.equal(res.status, 410);
    const json = await res.json();
    assert.equal(json.code, 'ENDPOINT_DISABLED');
  });

  it('rejects unrecognized RAZORPAY_KEY_ID prefixes instead of treating them as LIVE', () => {
    const prevKey = process.env.RAZORPAY_KEY_ID;
    const prevSec = process.env.RAZORPAY_KEY_SECRET;
    try {
      process.env.RAZORPAY_KEY_SECRET = testSecret;
      for (const badPrefix of ['rzp_invalid_123', 'random_key', 'pk_live_abc', 'test_123']) {
        process.env.RAZORPAY_KEY_ID = badPrefix;

        const creds = getRazorpayCredentials();
        assert.equal(creds.mode, 'UNCONFIGURED');
        assert.equal(creds.canCreateOrders, false);
        assert.equal(creds.keyId, null);

        const cfg = getRazorpayServerConfig();
        assert.equal(cfg.mode, 'UNCONFIGURED');
        assert.equal(cfg.isConfigured, false);
        assert.equal(cfg.canTransact, false);
        assert.equal(cfg.keyId, null);

        assert.throws(
          () => getRazorpayClient(),
          (err: unknown) => err instanceof RazorpayConfigError && err.statusCode === 401
        );
      }
    } finally {
      if (prevKey === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = prevKey;
      if (prevSec === undefined) delete process.env.RAZORPAY_KEY_SECRET;
      else process.env.RAZORPAY_KEY_SECRET = prevSec;
    }
  });

  it('separates checkoutVerifiedAt from webhookVerifiedAt and confirms idempotently', async () => {
    const { registration, sessionToken } = await setupVerifiedPaidTeam('Razorpay Checkout Squad', [
      'one@ext.edu',
      'two@ext.edu',
      'three@ext.edu',
    ]);

    const fin = await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_ic27_sig_01',
        amount: amountPaise,
        currency,
      }),
    });
    assert.equal(fin.state, 'PAYMENT_REQUIRED');

    // Invalid signature must NOT confirm
    await assert.rejects(
      () =>
        verifyAndConfirmIc27Payment({
          registrationId: registration.id,
          sessionToken,
          orderId: 'order_ic27_sig_01',
          paymentId: 'pay_ic27_01',
          signature: signPayment('order_ic27_sig_01', 'pay_ic27_01', 'bad_secret'),
          ipAddress: '127.0.0.1',
          __secretOverride: testSecret,
        }),
      (err: unknown) => err instanceof ServiceError && err.code === 'INVALID_PAYMENT_SIGNATURE'
    );
    assert.equal((await innovationChallengeDb.getRegistrationById(registration.id))?.status, 'PAYMENT_PENDING');

    let confirmCalls = 0;
    let receiptCalls = 0;
    const sendConfirm = async () => {
      confirmCalls += 1;
      return { deliveryStatus: 'SENT' as const };
    };
    const sendReceipt = async () => {
      receiptCalls += 1;
      return { deliveryStatus: 'SENT' as const };
    };

    // Valid checkout signature confirms & sets checkoutVerifiedAt ONLY (webhookVerifiedAt remains null)
    const ok = await verifyAndConfirmIc27Payment({
      registrationId: registration.id,
      sessionToken,
      orderId: 'order_ic27_sig_01',
      paymentId: 'pay_ic27_01',
      signature: signPayment('order_ic27_sig_01', 'pay_ic27_01', testSecret),
      ipAddress: '127.0.0.1',
      __secretOverride: testSecret,
      __sendConfirmationOverride: sendConfirm,
      __sendReceiptOverride: sendReceipt,
    });
    assert.equal(ok.state, 'CONFIRMED');
    assert.equal(confirmCalls, 1);
    assert.equal(receiptCalls, 1);

    const txAfterCheckout = await innovationChallengeDb.findPaymentByOrderId('order_ic27_sig_01');
    assert.ok(txAfterCheckout?.checkoutVerifiedAt, 'checkoutVerifiedAt must be recorded');
    assert.equal(txAfterCheckout?.webhookVerifiedAt, null, 'webhookVerifiedAt must remain null on checkout verify');

    // Subsequent webhook backfills webhookVerifiedAt without clearing checkoutVerifiedAt or duplicating emails
    const whBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_ic27_01',
            order_id: 'order_ic27_sig_01',
            amount: 20000,
            currency: 'INR',
          },
        },
      },
    });
    const whRes = await processRazorpayWebhook({
      rawBody: whBody,
      signatureHeader: signWebhook(whBody, testWebhookSecret),
      eventIdHeader: 'evt_after_checkout_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
      __sendConfirmationOverride: sendConfirm,
      __sendReceiptOverride: sendReceipt,
    });
    assert.equal(whRes.duplicate, true);
    assert.equal(confirmCalls, 1);
    assert.equal(receiptCalls, 1);

    const txAfterWebhook = await innovationChallengeDb.findPaymentByOrderId('order_ic27_sig_01');
    assert.equal(txAfterWebhook?.checkoutVerifiedAt, txAfterCheckout?.checkoutVerifiedAt);
    assert.ok(txAfterWebhook?.webhookVerifiedAt, 'webhookVerifiedAt must be backfilled by verified webhook');
    assert.equal(txAfterWebhook?.webhookEventId, 'evt_after_checkout_1');
  });

  it('handles concurrent checkout + webhook atomically with single capture, single coupon increment, and zero duplicate emails', async () => {
    const { registration, sessionToken } = await setupVerifiedPaidTeam('Atomic Race Squad', [
      'race1@ext.edu',
      'race2@ext.edu',
      'race3@ext.edu',
    ]);

    await validateAndApplyCoupon({
      registrationId: registration.id,
      sessionToken,
      couponCode: 'BUILD50',
      ipAddress: '127.0.0.1',
    });

    const fin = await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_atomic_race_01',
        amount: amountPaise,
        currency,
      }),
    });
    assert.equal(fin.state, 'PAYMENT_REQUIRED');
    // Abandoned/pending order must NOT consume coupon usage
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 0);

    const whBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_race_01',
            order_id: 'order_atomic_race_01',
            amount: 15000,
            currency: 'INR',
          },
        },
      },
    });

    let confirmEmails = 0;
    let receiptEmails = 0;
    const sendConfirm = async () => {
      confirmEmails += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { deliveryStatus: 'SENT' as const };
    };
    const sendReceipt = async () => {
      receiptEmails += 1;
      await new Promise((r) => setTimeout(r, 15));
      return { deliveryStatus: 'SENT' as const };
    };

    const [checkoutRes, webhookRes] = await Promise.all([
      verifyAndConfirmIc27Payment({
        registrationId: registration.id,
        sessionToken,
        orderId: 'order_atomic_race_01',
        paymentId: 'pay_race_01',
        signature: signPayment('order_atomic_race_01', 'pay_race_01', testSecret),
        ipAddress: '127.0.0.1',
        __secretOverride: testSecret,
        __sendConfirmationOverride: sendConfirm,
        __sendReceiptOverride: sendReceipt,
      }),
      processRazorpayWebhook({
        rawBody: whBody,
        signatureHeader: signWebhook(whBody, testWebhookSecret),
        eventIdHeader: 'evt_race_1',
        ipAddress: '127.0.0.1',
        __webhookSecretOverride: testWebhookSecret,
        __sendConfirmationOverride: sendConfirm,
        __sendReceiptOverride: sendReceipt,
      }),
    ]);

    assert.equal(checkoutRes.state, 'CONFIRMED');
    assert.equal(webhookRes.ok, true);
    assert.equal(Boolean(checkoutRes.duplicate) !== Boolean(webhookRes.duplicate), true, 'Exactly one caller must win the atomic claim');
    assert.equal(confirmEmails, 1, 'Confirmation email must be sent exactly once');
    assert.equal(receiptEmails, 1, 'Receipt email must be sent exactly once');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 1, 'Coupon must increment exactly once');

    const tx = await innovationChallengeDb.findPaymentByOrderId('order_atomic_race_01');
    assert.ok(tx?.checkoutVerifiedAt);
    assert.ok(tx?.webhookVerifiedAt);
  });

  it('does not consume BUILD50 coupon on failed payment and recovers failed emails via transactional outbox', async () => {
    const { registration, sessionToken } = await setupVerifiedPaidTeam('Outbox Retry Squad', [
      'ob1@ext.edu',
      'ob2@ext.edu',
      'ob3@ext.edu',
    ]);

    await validateAndApplyCoupon({
      registrationId: registration.id,
      sessionToken,
      couponCode: 'BUILD50',
      ipAddress: '127.0.0.1',
    });

    await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({
        id: 'order_outbox_01',
        amount: amountPaise,
        currency,
      }),
    });

    // Simulate payment failure first — coupon usage MUST remain 0
    const failBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: 'pay_outbox_fail',
            order_id: 'order_outbox_01',
            amount: 15000,
            currency: 'INR',
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Declined',
          },
        },
      },
    });
    const failRes = await processRazorpayWebhook({
      rawBody: failBody,
      signatureHeader: signWebhook(failBody, testWebhookSecret),
      eventIdHeader: 'evt_fail_ob',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
    });
    assert.equal(failRes.status, 'FAILED');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 0);

    // Retry payment succeeds, but confirmation email fails transiently on first send
    let confirmAttempts = 0;
    let receiptAttempts = 0;
    const captureBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_outbox_ok',
            order_id: 'order_outbox_01',
            amount: 15000,
            currency: 'INR',
          },
        },
      },
    });

    const capRes = await processRazorpayWebhook({
      rawBody: captureBody,
      signatureHeader: signWebhook(captureBody, testWebhookSecret),
      eventIdHeader: 'evt_ok_ob',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
      __sendConfirmationOverride: async () => {
        confirmAttempts += 1;
        return { deliveryStatus: 'FAILED', error: 'Simulated SMTP outage' };
      },
      __sendReceiptOverride: async () => {
        receiptAttempts += 1;
        return { deliveryStatus: 'SENT' };
      },
    });
    assert.equal(capRes.status, 'CONFIRMED');
    assert.equal(confirmAttempts, 1);
    assert.equal(receiptAttempts, 1);
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 1);

    const outboxBefore = await innovationChallengeDb.listEmailOutboxForRegistration(registration.id);
    const confirmEntry = outboxBefore.find((e) => e.emailType === 'REGISTRATION_CONFIRMATION');
    const receiptEntry = outboxBefore.find((e) => e.emailType === 'PAYMENT_RECEIPT');
    assert.equal(confirmEntry?.status, 'PENDING');
    assert.equal(confirmEntry?.attempts, 1);
    assert.equal(confirmEntry?.lastError, 'Simulated SMTP outage');
    assert.equal(receiptEntry?.status, 'SENT');

    // Backdate nextAttemptAt so retry worker picks up ONLY the pending confirmation email
    assert.ok(confirmEntry);
    await innovationChallengeDb.updateEmailOutboxNextAttemptForTest(
      confirmEntry.id,
      new Date(Date.now() - 1000).toISOString()
    );
    const retryRes = await processPendingEmailOutbox({
      registrationId: registration.id,
      __sendConfirmationOverride: async () => {
        confirmAttempts += 1;
        return { deliveryStatus: 'SENT' };
      },
      __sendReceiptOverride: async () => {
        receiptAttempts += 1;
        return { deliveryStatus: 'SENT' };
      },
    });
    assert.equal(retryRes.processed, 1);
    assert.equal(retryRes.sent, 1);
    assert.equal(confirmAttempts, 2);
    assert.equal(receiptAttempts, 1, 'Already-sent receipt email must NOT be resent');

    const regAfterRetry = await innovationChallengeDb.getRegistrationById(registration.id);
    assert.equal(regAfterRetry?.confirmationEmailStatus, 'SENT');
    assert.equal(regAfterRetry?.receiptEmailStatus, 'SENT');
  });

  it('prevents duplicate Razorpay order creation under concurrent clicks', async () => {
    const { registration, sessionToken } = await saveRegistrationDraft({
      teamName: 'Concurrent Click Squad',
      themeId: 'ai-automation',
      participants: [
        { slot: 1, fullName: 'One', email: 'c1@ext.edu', college: 'Ext College', course: 'B.Tech', academicYear: '2nd Year', mobile: '9876543210' },
        { slot: 2, fullName: 'Two', email: 'c2@ext.edu', college: 'Ext College', course: 'B.Tech', academicYear: '2nd Year' },
        { slot: 3, fullName: 'Three', email: 'c3@ext.edu', college: 'Ext College', course: 'B.Tech', academicYear: '2nd Year' },
      ],
      ipAddress: '127.0.0.1',
    });

    for (const slot of [1, 2, 3] as const) {
      let code = '';
      await issueOtpForParticipant({
        registrationId: registration.id,
        sessionToken,
        slot,
        ipAddress: '127.0.0.1',
        __onGeneratedOtpForTest: (otp) => {
          code = otp;
        },
      });
      await verifyParticipantOtp({
        registrationId: registration.id,
        sessionToken,
        slot,
        otp: code,
        ipAddress: '127.0.0.1',
      });
    }

    let orderCalls = 0;
    const [r1, r2] = await Promise.all([
      finalizeRegistration({
        registrationId: registration.id,
        sessionToken,
        ipAddress: '127.0.0.1',
        __forceGatewayModeForTest: 'SANDBOX',
        __createOrderOverride: async ({ amountPaise, currency }) => {
          orderCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return { id: `order_once_${orderCalls}`, amount: amountPaise, currency };
        },
      }),
      finalizeRegistration({
        registrationId: registration.id,
        sessionToken,
        ipAddress: '127.0.0.1',
        __forceGatewayModeForTest: 'SANDBOX',
        __createOrderOverride: async ({ amountPaise, currency }) => {
          orderCalls += 1;
          await new Promise((r) => setTimeout(r, 25));
          return { id: `order_once_${orderCalls}`, amount: amountPaise, currency };
        },
      }),
    ]);

    assert.equal(orderCalls, 1);
    assert.equal(r1.state, 'PAYMENT_REQUIRED');
    assert.equal(r2.state, 'PAYMENT_REQUIRED');
    if (r1.state === 'PAYMENT_REQUIRED' && r2.state === 'PAYMENT_REQUIRED') {
      assert.equal(r1.payment.orderId, r2.payment.orderId);
    }

    // Calling finalize again after modal close reuses the existing ORDER_CREATED order
    const r3 = await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => {
        orderCalls += 1;
        return { id: `order_once_${orderCalls}`, amount: amountPaise, currency };
      },
    });
    assert.equal(orderCalls, 1);
    assert.equal(r3.state, 'PAYMENT_REQUIRED');
  });

  it('captured followed by failed never overwrites CAPTURED and preserves BUILD50 + outbox', async () => {
    const { registration, sessionToken } = await setupVerifiedPaidTeam('Cap Then Fail Squad', [
      'cf1@ext.edu',
      'cf2@ext.edu',
      'cf3@ext.edu',
    ]);
    await validateAndApplyCoupon({ registrationId: registration.id, sessionToken, couponCode: 'BUILD50', ipAddress: '127.0.0.1' });
    await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({ id: 'order_cap_then_fail', amount: amountPaise, currency }),
    });

    const capBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_cf_1', order_id: 'order_cap_then_fail', amount: 15000, currency: 'INR' } } } });
    const failBody = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_cf_2', order_id: 'order_cap_then_fail', amount: 15000, currency: 'INR', error_code: 'GATEWAY_ERROR', error_description: 'Late failure' } } } });

    let confirms = 0;
    let receipts = 0;
    const capRes = await processRazorpayWebhook({
      rawBody: capBody,
      signatureHeader: signWebhook(capBody, testWebhookSecret),
      eventIdHeader: 'evt_cf_cap',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
      __sendConfirmationOverride: async () => { confirms += 1; return { deliveryStatus: 'SENT' }; },
      __sendReceiptOverride: async () => { receipts += 1; return { deliveryStatus: 'SENT' }; },
    });
    assert.equal(capRes.status, 'CONFIRMED');

    const failRes = await processRazorpayWebhook({
      rawBody: failBody,
      signatureHeader: signWebhook(failBody, testWebhookSecret),
      eventIdHeader: 'evt_cf_fail',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
    });
    assert.equal(failRes.duplicate, true);
    assert.equal(failRes.status, 'IGNORED_ALREADY_CAPTURED');

    const reg = await innovationChallengeDb.getRegistrationById(registration.id);
    const pay = await innovationChallengeDb.findPaymentByOrderId('order_cap_then_fail');
    assert.equal(reg?.status, 'CONFIRMED');
    assert.equal(reg?.paymentStatus, 'CAPTURED');
    assert.equal(pay?.status, 'CAPTURED');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 1);
    assert.equal(confirms, 1);
    assert.equal(receipts, 1);
    const outbox = await innovationChallengeDb.listEmailOutboxForRegistration(registration.id);
    assert.equal(outbox.length, 2);
    assert.ok(outbox.every((o) => o.status === 'SENT'));
  });

  it('failed followed by captured transitions cleanly and increments BUILD50 once', async () => {
    const { registration, sessionToken } = await setupVerifiedPaidTeam('Fail Then Cap Squad', [
      'fc1@ext.edu',
      'fc2@ext.edu',
      'fc3@ext.edu',
    ]);
    await validateAndApplyCoupon({ registrationId: registration.id, sessionToken, couponCode: 'BUILD50', ipAddress: '127.0.0.1' });
    await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({ id: 'order_fail_then_cap', amount: amountPaise, currency }),
    });

    const failBody = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_fc_1', order_id: 'order_fail_then_cap', amount: 15000, currency: 'INR', error_code: 'BAD_REQUEST_ERROR', error_description: 'Declined' } } } });
    const capBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_fc_2', order_id: 'order_fail_then_cap', amount: 15000, currency: 'INR' } } } });

    const failRes = await processRazorpayWebhook({
      rawBody: failBody,
      signatureHeader: signWebhook(failBody, testWebhookSecret),
      eventIdHeader: 'evt_fc_fail',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
    });
    assert.equal(failRes.status, 'FAILED');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 0);

    let confirms = 0;
    let receipts = 0;
    const capRes = await processRazorpayWebhook({
      rawBody: capBody,
      signatureHeader: signWebhook(capBody, testWebhookSecret),
      eventIdHeader: 'evt_fc_cap',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
      __sendConfirmationOverride: async () => { confirms += 1; return { deliveryStatus: 'SENT' }; },
      __sendReceiptOverride: async () => { receipts += 1; return { deliveryStatus: 'SENT' }; },
    });
    assert.equal(capRes.status, 'CONFIRMED');
    assert.equal((await innovationChallengeDb.getRegistrationById(registration.id))?.paymentStatus, 'CAPTURED');
    assert.equal((await innovationChallengeDb.findPaymentByOrderId('order_fail_then_cap'))?.status, 'CAPTURED');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 1);
    assert.equal(confirms, 1);
    assert.equal(receipts, 1);
  });

  it('simultaneous captured and failed webhooks leave final state strictly CAPTURED with single coupon + outbox', async () => {
    const { registration, sessionToken } = await setupVerifiedPaidTeam('Simultaneous CapFail Squad', [
      'sc1@ext.edu',
      'sc2@ext.edu',
      'sc3@ext.edu',
    ]);
    await validateAndApplyCoupon({ registrationId: registration.id, sessionToken, couponCode: 'BUILD50', ipAddress: '127.0.0.1' });
    await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({ id: 'order_sim_cap_fail', amount: amountPaise, currency }),
    });

    const capBody = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { id: 'pay_sc_cap', order_id: 'order_sim_cap_fail', amount: 15000, currency: 'INR' } } } });
    const failBody = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_sc_fail', order_id: 'order_sim_cap_fail', amount: 15000, currency: 'INR', error_code: 'DECLINED', error_description: 'Race failure' } } } });

    let confirms = 0;
    let receipts = 0;
    await Promise.all([
      processRazorpayWebhook({
        rawBody: capBody,
        signatureHeader: signWebhook(capBody, testWebhookSecret),
        eventIdHeader: 'evt_sc_cap',
        ipAddress: '127.0.0.1',
        __webhookSecretOverride: testWebhookSecret,
        __sendConfirmationOverride: async () => { confirms += 1; return { deliveryStatus: 'SENT' }; },
        __sendReceiptOverride: async () => { receipts += 1; return { deliveryStatus: 'SENT' }; },
      }),
      processRazorpayWebhook({
        rawBody: failBody,
        signatureHeader: signWebhook(failBody, testWebhookSecret),
        eventIdHeader: 'evt_sc_fail',
        ipAddress: '127.0.0.1',
        __webhookSecretOverride: testWebhookSecret,
      }),
    ]);

    const reg = await innovationChallengeDb.getRegistrationById(registration.id);
    const pay = await innovationChallengeDb.findPaymentByOrderId('order_sim_cap_fail');
    assert.equal(reg?.status, 'CONFIRMED');
    assert.equal(reg?.paymentStatus, 'CAPTURED');
    assert.equal(pay?.status, 'CAPTURED');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 1);
    assert.equal(confirms, 1);
    assert.equal(receipts, 1);
    const outbox = await innovationChallengeDb.listEmailOutboxForRegistration(registration.id);
    assert.equal(outbox.length, 2);
  });

  it('duplicate failed webhook delivery is idempotent and does not consume BUILD50', async () => {
    const { registration, sessionToken } = await setupVerifiedPaidTeam('Dup Fail Squad', [
      'df1@ext.edu',
      'df2@ext.edu',
      'df3@ext.edu',
    ]);
    await validateAndApplyCoupon({ registrationId: registration.id, sessionToken, couponCode: 'BUILD50', ipAddress: '127.0.0.1' });
    await finalizeRegistration({
      registrationId: registration.id,
      sessionToken,
      ipAddress: '127.0.0.1',
      __forceGatewayModeForTest: 'SANDBOX',
      __createOrderOverride: async ({ amountPaise, currency }) => ({ id: 'order_dup_fail', amount: amountPaise, currency }),
    });

    const failBody = JSON.stringify({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_df_1', order_id: 'order_dup_fail', amount: 15000, currency: 'INR', error_code: 'DECLINED', error_description: 'Insufficient balance' } } } });
    const f1 = await processRazorpayWebhook({
      rawBody: failBody,
      signatureHeader: signWebhook(failBody, testWebhookSecret),
      eventIdHeader: 'evt_df_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
    });
    const f2 = await processRazorpayWebhook({
      rawBody: failBody,
      signatureHeader: signWebhook(failBody, testWebhookSecret),
      eventIdHeader: 'evt_df_1',
      ipAddress: '127.0.0.1',
      __webhookSecretOverride: testWebhookSecret,
    });
    assert.equal(f1.status, 'FAILED');
    assert.equal(f2.duplicate, true);
    assert.equal(f2.status, 'ALREADY_FAILED');
    assert.equal((await innovationChallengeDb.getCouponByCode('BUILD50'))?.usedCount, 0);
    assert.equal((await innovationChallengeDb.findPaymentByOrderId('order_dup_fail'))?.status, 'FAILED');
    const logs = await innovationChallengeDb.listAuditLogs({ registrationId: registration.id });
    assert.equal(logs.filter((l) => l.action === 'PAYMENT_FAILED').length, 1);
  });

  it('invalid webhook signature still returns 401 when audit database is unavailable', async () => {
    const origAppend = innovationChallengeDb.appendAuditLog;
    innovationChallengeDb.appendAuditLog = async () => {
      throw Object.assign(new Error('connect ECONNREFUSED postgresql://user:secret@db.internal:5432/postgres'), {
        code: 'ECONNREFUSED',
      });
    };
    try {
      await assert.rejects(
        () =>
          processRazorpayWebhook({
            rawBody: JSON.stringify({ event: 'ping', payload: {} }),
            signatureHeader: 'invalid_sig_0000',
            ipAddress: '127.0.0.1',
            __webhookSecretOverride: testWebhookSecret,
          }),
        (err: unknown) =>
          err instanceof ServiceError &&
          err.statusCode === 401 &&
          err.code === 'INVALID_WEBHOOK_SIGNATURE'
      );

      // Verify full route handler returns HTTP 401 (not 500) with invalid or missing signature
      for (const sig of ['invalid_sig_0000', '']) {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (sig) headers['x-razorpay-signature'] = sig;
        const res = await webhookPost(
          new Request('http://localhost/api/innovation-challenge-2027/webhooks/razorpay', {
            method: 'POST',
            headers,
            body: JSON.stringify({ event: 'ping', payload: {} }),
          })
        );
        assert.equal(res.status, 401);
        const json = await res.json();
        assert.equal(json.code, 'INVALID_WEBHOOK_SIGNATURE');
      }
    } finally {
      innovationChallengeDb.appendAuditLog = origAppend;
    }
  });

  it('next.config.ts CSP allows Razorpay iframes via frame-src and child-src', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const cfg = fs.readFileSync(path.join(process.cwd(), 'next.config.ts'), 'utf-8');
    assert.ok(cfg.includes('frame-src'), 'Missing frame-src directive');
    assert.ok(cfg.includes('https://api.razorpay.com'), 'frame-src must allow https://api.razorpay.com');
    assert.ok(cfg.includes('https://checkout.razorpay.com'), 'frame-src must allow https://checkout.razorpay.com');
    assert.ok(cfg.includes('child-src'), 'Missing child-src directive');
    assert.ok(cfg.includes("frame-ancestors 'self'"), 'Keep frame-ancestors clickjacking protection');
  });
});
