import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  innovationChallengeDb,
  resetInnovationChallengeMemoryStore,
  setInnovationChallengeMemoryMode,
} from '@/lib/innovationChallengeDb';
import {
  computeAdminAnalyticsFromData,
  deleteTeamRegistrationByAdmin,
  isAdminArchivedRegistration,
} from '@/lib/innovationChallengeService';
import {
  DELETE as adminDeleteHandler,
  GET as adminGetHandler,
  PATCH as adminPatchHandler,
} from '@/app/api/admin/innovation-challenge-2027/route';
import { generateAdminToken } from '@/lib/adminAuth';
import type { InnovationRegistration, PaymentTransactionRecord } from '@/types/innovationChallenge';

function makeReg(id: string, code: string, teamName: string, teamSize: 2 | 3 = 2): InnovationRegistration {
  const now = new Date().toISOString();
  const participants = Array.from({ length: teamSize }).map((_, idx) => ({
    id: `${id}_p${idx + 1}`,
    registrationId: id,
    slot: (idx + 1) as 1 | 2 | 3,
    role: idx === 0 ? ('LEADER' as const) : ('MEMBER' as const),
    fullName: `Student ${idx + 1}`,
    email: `${id}.m${idx + 1}@example.com`,
    emailDomain: 'example.com',
    college: 'Test Engineering College',
    course: 'B.Tech CSE',
    academicYear: '3rd Year',
    mobile: '9876543210',
    emailVerified: true,
    emailVerifiedAt: now,
    otpLastSentAt: now,
    createdAt: now,
    updatedAt: now,
  }));

  return {
    id,
    registrationCode: code,
    sessionTokenHash: `hash_${id}`,
    teamName,
    teamNameNormalized: teamName.toLowerCase(),
    teamSize,
    themeId: 'ai-automation',
    projectTitle: 'Smart Grid Demo',
    projectDescription: 'Demo project description',
    status: 'CONFIRMED',
    internalFeeTier: 'EXTERNAL_STANDARD_FEE',
    originalAmountInr: 200,
    couponCode: 'BUILD50',
    discountAmountInr: 50,
    feeAmountInr: 150,
    feeAmountPaise: 15000,
    currency: 'INR',
    approvedDomainMatchCount: 0,
    paymentStatus: 'CAPTURED',
    paymentGateway: 'RAZORPAY',
    latestGatewayOrderId: `order_${id}`,
    latestGatewayPaymentId: `pay_${id}`,
    confirmationEmailStatus: 'SENT',
    confirmationEmailSentAt: now,
    receiptEmailStatus: 'SENT',
    receiptEmailSentAt: now,
    adminNotes: '',
    duplicateFlag: false,
    duplicateFlagReason: '',
    ipAddress: '127.0.0.1',
    round1Status: 'SUBMITTED',
    round2Status: 'NOT_QUALIFIED',
    rubricScores: null,
    juryScore: null,
    juryFeedback: '',
    round2RubricScores: null,
    round2Score: null,
    round2Feedback: '',
    assignedJudge: null,
    winnerRank: null,
    winnerLabel: null,
    certificateEligible: false,
    pptSubmittedAt: now,
    pptFileName: 'deck.pdf',
    githubUrl: 'https://github.com/example/demo',
    demoUrl: '',
    awsIntegrationAcknowledged: true,
    awsServices: ['Amazon S3'],
    awsIntegrationVerified: false,
    awsReviewNotes: '',
    round2QualifiedAt: null,
    submittedAt: now,
    confirmedAt: now,
    createdAt: now,
    updatedAt: now,
    participants,
  };
}

function makePayment(id: string, regId: string): PaymentTransactionRecord {
  const now = new Date().toISOString();
  return {
    id,
    registrationId: regId,
    idempotencyKey: `idem_${id}`,
    gateway: 'RAZORPAY',
    gatewayOrderId: `order_${regId}`,
    gatewayPaymentId: `pay_${regId}`,
    gatewaySignature: 'sig_verified',
    amountPaise: 15000,
    currency: 'INR',
    status: 'CAPTURED',
    failureCode: null,
    failureDescription: null,
    webhookEventId: `evt_${id}`,
    checkoutVerifiedAt: now,
    webhookVerifiedAt: now,
    rawPayloadMeta: {},
    createdAt: now,
    updatedAt: now,
  };
}

describe('HACKNOVA 2027 Admin Team Deletion & Email Branding', () => {
  const prevDisableEmail = process.env.IC27_DISABLE_REAL_EMAIL;

  beforeEach(() => {
    process.env.IC27_DISABLE_REAL_EMAIL = 'true';
    setInnovationChallengeMemoryMode(true);
    resetInnovationChallengeMemoryStore();
  });

  afterEach(() => {
    if (prevDisableEmail === undefined) delete process.env.IC27_DISABLE_REAL_EMAIL;
    else process.env.IC27_DISABLE_REAL_EMAIL = prevDisableEmail;
  });

  it('rejects unauthorized DELETE and PATCH delete_team requests with 401', async () => {
    const reg = makeReg('reg_unauth', 'HN27-0001', 'Team Alpha', 2);
    await innovationChallengeDb.createOrUpdateDraft(reg);

    const delRes = await adminDeleteHandler(
      new Request('http://localhost/api/admin/innovation-challenge-2027?registrationId=reg_unauth', {
        method: 'DELETE',
      })
    );
    assert.equal(delRes.status, 401);

    const patchRes = await adminPatchHandler(
      new Request('http://localhost/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete_team', registrationId: 'reg_unauth' }),
      })
    );
    assert.equal(patchRes.status, 401);

    const persisted = await innovationChallengeDb.getRegistrationById('reg_unauth');
    assert.equal(persisted?.status, 'CONFIRMED');
  });

  it('soft-deletes team safely, logs audit, preserves child records & other teams, and updates default listings/KPIs', async () => {
    const regA = makeReg('reg_a', 'HN27-0001', 'Team Alpha', 2);
    const regB = makeReg('reg_b', 'HN27-0002', 'Team Beta', 3);
    await innovationChallengeDb.createOrUpdateDraft(regA);
    await innovationChallengeDb.createOrUpdateDraft(regB);
    await innovationChallengeDb.savePaymentTransaction(makePayment('pay_a', 'reg_a'));
    await innovationChallengeDb.savePaymentTransaction(makePayment('pay_b', 'reg_b'));

    const token = generateAdminToken('test-admin');

    const delRes = await adminDeleteHandler(
      new Request('http://localhost/api/admin/innovation-challenge-2027', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ registrationId: 'reg_a', reason: 'Duplicate test team' }),
      })
    );
    assert.equal(delRes.status, 200);
    const delBody = await delRes.json();
    assert.equal(delBody.success, true);
    assert.equal(delBody.alreadyDeleted, false);
    assert.equal(delBody.registration.status, 'CANCELLED');
    assert.equal('sessionTokenHash' in delBody.registration, false);

    // Repeating delete is safely idempotent
    const delAgainRes = await adminDeleteHandler(
      new Request('http://localhost/api/admin/innovation-challenge-2027', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ registrationId: 'reg_a' }),
      })
    );
    assert.equal(delAgainRes.status, 200);
    const delAgainBody = await delAgainRes.json();
    assert.equal(delAgainBody.alreadyDeleted, true);

    // Verify financial payment & participant records are preserved (NOT cascaded!)
    const storedA = await innovationChallengeDb.getRegistrationById('reg_a');
    assert.ok(storedA);
    assert.equal(isAdminArchivedRegistration(storedA), true);
    assert.equal(storedA.participants.length, 2);
    assert.equal(storedA.adminNotes.includes('[ARCHIVED_BY_ADMIN'), true);
    assert.equal(storedA.adminNotes.includes('Duplicate test team'), true);

    const payments = await innovationChallengeDb.listAllPayments();
    assert.equal(payments.length, 2);
    assert.ok(payments.some((p) => p.registrationId === 'reg_a' && p.status === 'CAPTURED'));

    // Verify Team Beta untouched
    const storedB = await innovationChallengeDb.getRegistrationById('reg_b');
    assert.equal(storedB?.status, 'CONFIRMED');
    assert.equal(storedB?.participants.length, 3);

    // Verify audit log recorded exactly once for delete action
    const logs = await innovationChallengeDb.listAuditLogs({ registrationId: 'reg_a', limit: 20 });
    const deleteLogs = logs.filter((l) => l.action === 'ADMIN_TEAM_DELETED');
    assert.equal(deleteLogs.length, 1);
    assert.equal(deleteLogs[0].actor, 'test-admin');
    assert.equal(deleteLogs[0].actorType, 'ADMIN');

    // Verify default GET listing excludes archived team & KPI totals reflect only active team,
    // while collectedRevenueInr preserves BOTH captured payments for reconciliation
    const listRes = await adminGetHandler(
      new Request('http://localhost/api/admin/innovation-challenge-2027', {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.registrations.length, 1);
    assert.equal(listBody.registrations[0].id, 'reg_b');
    assert.equal(listBody.summary.total, 1);
    assert.equal(listBody.summary.twoMemberCount, 0);
    assert.equal(listBody.summary.threeMemberCount, 1);
    assert.equal(listBody.summary.collectedRevenueInr, 300);

    // Verify archived team remains viewable under explicit status=CANCELLED filter
    const archivedRes = await adminGetHandler(
      new Request('http://localhost/api/admin/innovation-challenge-2027?status=CANCELLED', {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    assert.equal(archivedRes.status, 200);
    const archivedBody = await archivedRes.json();
    assert.equal(archivedBody.registrations.length, 1);
    assert.equal(archivedBody.registrations[0].id, 'reg_a');

    // Direct helper consistency check
    const summaryDirect = computeAdminAnalyticsFromData([storedA, storedB!], payments);
    assert.equal(summaryDirect.total, 1);
    assert.equal(summaryDirect.collectedRevenueInr, 300);
  });

  it('returns 404 when deleting a non-existent registration', async () => {
    await assert.rejects(
      () =>
        deleteTeamRegistrationByAdmin({
          registrationId: 'does_not_exist',
          actor: 'test-admin',
          ipAddress: '127.0.0.1',
        }),
      /not found/i
    );
  });
});
