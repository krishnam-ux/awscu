import { NextResponse } from 'next/server';
import {
  extractAdminToken,
  isAuthorizedAdmin,
  unauthorizedAdminResponse,
  verifyAdminToken,
} from '@/lib/adminAuth';
import { getIc27DatabaseStatus, innovationChallengeDb } from '@/lib/innovationChallengeDb';
import {
  computeAdminAnalyticsFromData,
  deleteTeamRegistrationByAdmin,
  dispatchTeamNotificationEmail,
  isAdminArchivedRegistration,
  logAudit,
  publishWinnersAndResults,
  reviewRound1AndRound2,
  ServiceError,
  updateAdminRegistrationStatus,
} from '@/lib/innovationChallengeService';
import { DEFAULT_EXTERNAL_TEAM_FEE_INR, getApprovedInternalEmailDomains, getRazorpayServerConfig } from '@/lib/innovationChallengePricing';
import { getAwsS3Config } from '@/lib/awsS3Storage';
import { getAwsSesStatus } from '@/lib/awsSesEmail';
import { resolveCanonicalThemeId } from '@/lib/innovationChallengeConfig';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { sanitizePlainText } from '@/lib/collaborationSecurity';
import type {
  JudgingRubricScores,
  RegistrationStatus,
  Round1SubmissionStatus,
  Round2Status,
  SchedulePhase,
} from '@/types/innovationChallenge';

function parseOptionalRubric(input: unknown): JudgingRubricScores | null | undefined {
  if (input === undefined) return undefined;
  if (input === null) return null;
  if (typeof input !== 'object') return undefined;
  const r = input as Record<string, unknown>;
  const innovation = Number(r.innovation);
  const technical = Number(r.technical);
  const impact = Number(r.impact);
  const presentation = Number(r.presentation);
  const documentation = Number(r.documentation);
  if ([innovation, technical, impact, presentation, documentation].some((n) => !Number.isFinite(n) || n < 0 || n > 100)) {
    throw new ServiceError('Each rubric criterion score must be between 0 and 100.', 400, 'INVALID_RUBRIC');
  }
  return { innovation, technical, impact, presentation, documentation };
}

export const dynamic = 'force-dynamic';

const noStore = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
  'X-Content-Type-Options': 'nosniff',
};

function getAdminActor(request: Request): string {
  const token = extractAdminToken(request);
  return verifyAdminToken(token).username || 'admin';
}

export async function GET(request: Request) {
  if (!isAuthorizedAdmin(request)) {
    return unauthorizedAdminResponse();
  }
  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_admin_get:${ip}`, { maxRequests: 120, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many admin requests. Please slow down.' },
      { status: 429, headers: { ...noStore, 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  try {
    const url = new URL(request.url);
    const search = (url.searchParams.get('search') || '').trim().toLowerCase();
    const statusFilter = (url.searchParams.get('status') || '').trim().toUpperCase();
    const includeArchived = url.searchParams.get('includeArchived') === '1' || statusFilter === 'CANCELLED';
    const themeFilter = (url.searchParams.get('theme') || '').trim().toLowerCase();
    const teamSizeFilter = (url.searchParams.get('teamSize') || '').trim();
    const round1Filter = (url.searchParams.get('round1') || '').trim().toUpperCase();
    const round2Filter = (url.searchParams.get('round2') || '').trim().toUpperCase();
    const includeAudit = url.searchParams.get('includeAudit') !== '0';
    const auditLimitRaw = Number(url.searchParams.get('auditLimit') || 60);
    const auditLimit = Number.isFinite(auditLimitRaw) ? Math.min(Math.max(Math.round(auditLimitRaw), 1), 250) : 60;
    const pageRaw = Number(url.searchParams.get('page') || 1);
    const pageSizeRaw = Number(url.searchParams.get('pageSize') || 50);
    const pageSize = Number.isFinite(pageSizeRaw) ? Math.min(Math.max(Math.round(pageSizeRaw), 10), 200) : 50;
    const requestedPage = Number.isFinite(pageRaw) ? Math.max(Math.round(pageRaw), 1) : 1;

    // Single parallel read per table (eliminates duplicate scans & skips audit fetch when unnecessary)
    const [allRegs, settings, auditLogs, payments, submissions, coupons] = await Promise.all([
      innovationChallengeDb.listRegistrations(),
      innovationChallengeDb.getSettings(),
      includeAudit ? innovationChallengeDb.listAuditLogs({ limit: auditLimit }) : Promise.resolve([]),
      innovationChallengeDb.listAllPayments(),
      innovationChallengeDb.listRound1SubmissionsMeta(),
      innovationChallengeDb.listCoupons(),
    ]);
    const summary = computeAdminAnalyticsFromData(allRegs, payments);

    const submissionByReg = new Map(submissions.map((s) => [s.registrationId, s]));

    const filtered = allRegs.filter((r) => {
      if (!includeArchived && isAdminArchivedRegistration(r)) return false;
      if (statusFilter && statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (themeFilter && themeFilter !== 'all') {
        const canonical = resolveCanonicalThemeId(r.themeId) || r.themeId;
        if (canonical !== themeFilter && r.themeId !== themeFilter) return false;
      }
      if (teamSizeFilter === '2' || teamSizeFilter === '3') {
        const effectiveSize = r.teamSize === 2 || r.teamSize === 3 ? r.teamSize : r.participants.length;
        if (String(effectiveSize) !== teamSizeFilter) return false;
      }
      if (round1Filter && round1Filter !== 'ALL' && (r.round1Status || 'NOT_SUBMITTED') !== round1Filter) {
        return false;
      }
      if (round2Filter && round2Filter !== 'ALL' && (r.round2Status || 'NOT_QUALIFIED') !== round2Filter) {
        return false;
      }
      if (search) {
        const hitTeam = r.teamName.toLowerCase().includes(search);
        const hitCode = (r.registrationCode || '').toLowerCase().includes(search);
        const hitEmail = r.participants.some((p) => p.email.toLowerCase().includes(search));
        const hitName = r.participants.some((p) => p.fullName.toLowerCase().includes(search));
        const hitMobile = r.participants.some((p) => (p.mobile || '').toLowerCase().includes(search));
        const hitCollege = r.participants.some((p) => (p.college || '').toLowerCase().includes(search));
        const hitOrder = (r.latestGatewayOrderId || '').toLowerCase().includes(search);
        const hitPayment = (r.latestGatewayPaymentId || '').toLowerCase().includes(search);
        if (!hitTeam && !hitCode && !hitEmail && !hitName && !hitMobile && !hitCollege && !hitOrder && !hitPayment) {
          return false;
        }
      }
      return true;
    });

    const paymentsByReg = new Map<string, typeof payments>();
    for (const tx of payments) {
      const list = paymentsByReg.get(tx.registrationId) || [];
      list.push(tx);
      paymentsByReg.set(tx.registrationId, list);
    }

    const rzp = getRazorpayServerConfig();
    const s3Cfg = getAwsS3Config();
    const sesCfg = getAwsSesStatus();

    const totalFiltered = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const startIdx = (page - 1) * pageSize;
    const pagedFiltered = filtered.slice(startIdx, startIdx + pageSize);

    // Strip sessionTokenHash even from admin responses for defense-in-depth
    const safeRegistrations = pagedFiltered.map((reg) => {
      const rest = { ...reg };
      delete (rest as Partial<typeof reg>).sessionTokenHash;
      return {
        ...rest,
        transactions: paymentsByReg.get(rest.id) || [],
        round1Submission: submissionByReg.get(rest.id) || null,
      };
    });

    return NextResponse.json(
      {
        success: true,
        summary,
        registrations: safeRegistrations,
        pagination: {
          page,
          pageSize,
          totalFiltered,
          totalPages,
        },
        coupons,
        settings,
        auditLogs,
        awsIntegrationStatus: {
          s3Configured: s3Cfg.configured,
          s3Bucket: s3Cfg.configured ? s3Cfg.bucket : null,
          s3Region: s3Cfg.configured ? s3Cfg.region : null,
          sesConfigured: sesCfg.configured,
          emailProvider: sesCfg.configured ? 'AWS_SES' : 'RESEND_FALLBACK',
        },
        internalConfig: {
          approvedDomains: getApprovedInternalEmailDomains(),
          gatewayMode: rzp.mode,
          gatewayCanTransact: rzp.canTransact,
          liveExplicitlyApproved: rzp.liveExplicitlyApproved,
          databaseStatus: getIc27DatabaseStatus(),
        },
      },
      { headers: noStore }
    );
  } catch (err) {
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 300);
    console.error('[IC27] GET /admin failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
    return NextResponse.json(
      { error: 'Unable to load Innovation Challenge admin data.' },
      { status: 500, headers: noStore }
    );
  }
}

export async function PATCH(request: Request) {
  if (!isAuthorizedAdmin(request)) {
    return unauthorizedAdminResponse();
  }

  const actor = getAdminActor(request);
  const ip = getClientIp(request);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: noStore });
  }

  try {
    if (body?.action === 'update_settings') {
      const nextRegistrationOpen =
        typeof body.registrationOpen === 'boolean' ? body.registrationOpen : undefined;
      const nextPptOpen =
        typeof body.pptSubmissionsOpen === 'boolean' ? body.pptSubmissionsOpen : undefined;
      const nextPptMaxMb =
        typeof body.pptMaxFileSizeMb === 'number' || typeof body.pptMaxFileSizeMb === 'string'
          ? Number(body.pptMaxFileSizeMb)
          : undefined;
      const nextR2Date =
        typeof body.round2DateLabel === 'string' ? sanitizePlainText(body.round2DateLabel, 160) : undefined;
      const nextR2Duration =
        typeof body.round2DurationLabel === 'string'
          ? sanitizePlainText(body.round2DurationLabel, 160)
          : undefined;
      const nextR2Details =
        typeof body.round2DetailsLabel === 'string'
          ? sanitizePlainText(body.round2DetailsLabel, 600)
          : undefined;
      const nextR2MeetUrl =
        typeof body.round2MeetUrl === 'string' ? body.round2MeetUrl.trim().slice(0, 400) : undefined;
      const nextRewardsSummary =
        typeof body.rewardsSummary === 'string' ? sanitizePlainText(body.rewardsSummary, 300) : undefined;
      const nextCertsEnabled =
        typeof body.participationCertificatesEnabled === 'boolean'
          ? body.participationCertificatesEnabled
          : undefined;

      let sanitizedPhases: SchedulePhase[] | undefined;
      if (Array.isArray(body.schedulePhases) && body.schedulePhases.length > 0) {
        sanitizedPhases = body.schedulePhases.slice(0, 12).map((item: unknown, idx: number) => {
          const p = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          return {
            id: sanitizePlainText(p.id || `phase_${idx + 1}`, 48),
            stepNumber: sanitizePlainText(p.stepNumber || String(idx + 1).padStart(2, '0'), 8),
            title: sanitizePlainText(p.title || '', 120),
            subtitle: sanitizePlainText(p.subtitle || '', 120),
            description: sanitizePlainText(p.description || '', 400),
            timingLabel: sanitizePlainText(p.timingLabel || 'Timing to be announced', 120),
          };
        });
      }

      const settings = await innovationChallengeDb.updateSettings(
        {
          registrationOpen: nextRegistrationOpen,
          pptSubmissionsOpen: nextPptOpen,
          pptMaxFileSizeMb: Number.isFinite(nextPptMaxMb) ? nextPptMaxMb : undefined,
          round2DateLabel: nextR2Date,
          round2DurationLabel: nextR2Duration,
          round2MeetUrl: nextR2MeetUrl,
          round2DetailsLabel: nextR2Details,
          rewardsSummary: nextRewardsSummary,
          participationCertificatesEnabled: nextCertsEnabled,
          schedulePhases: sanitizedPhases,
        },
        actor
      );

      await logAudit({
        registrationId: null,
        action: 'ADMIN_SETTINGS_UPDATED',
        actor,
        actorType: 'ADMIN',
        details: `Updated settings (registrationOpen=${settings.registrationOpen}, pptSubmissionsOpen=${settings.pptSubmissionsOpen}, maxMb=${settings.pptMaxFileSizeMb})`,
        ipAddress: ip,
      });

      return NextResponse.json({ success: true, settings }, { headers: noStore });
    }

    if (body?.action === 'upsert_coupon') {
      const code = sanitizePlainText(body.code, 40).toUpperCase().replace(/\s+/g, '');
      if (!code || !/^[A-Z0-9_-]{3,40}$/.test(code)) {
        return NextResponse.json({ error: 'Coupon code must be 3–40 uppercase letters, digits, _ or -.' }, { status: 400, headers: noStore });
      }
      const existing = await innovationChallengeDb.getCouponByCode(code);
      const discountInr = Number(body.discountInr ?? existing?.discountInr ?? 50);
      const maxStandardFee = Math.max(
        1,
        Math.round(Number(process.env.IC27_EXTERNAL_TEAM_FEE_INR || DEFAULT_EXTERNAL_TEAM_FEE_INR))
      );
      if (!Number.isFinite(discountInr) || discountInr < 0 || discountInr >= maxStandardFee) {
        return NextResponse.json(
          { error: `Coupon discount must be between ₹0 and ₹${maxStandardFee - 1} so external teams cannot drop to ₹0.` },
          { status: 400, headers: noStore }
        );
      }
      const usageLimit =
        body.usageLimit === null || body.usageLimit === ''
          ? null
          : body.usageLimit !== undefined
            ? Math.max(1, Math.round(Number(body.usageLimit)))
            : existing?.usageLimit ?? null;
      const saved = await innovationChallengeDb.upsertCoupon({
        code,
        discountInr: Math.round(discountInr),
        active: typeof body.active === 'boolean' ? body.active : existing?.active ?? true,
        usageLimit: Number.isFinite(usageLimit as number) ? usageLimit : null,
        usedCount: existing?.usedCount ?? 0,
        description: sanitizePlainText(body.description ?? existing?.description ?? '', 240),
        updatedAt: new Date().toISOString(),
        updatedBy: actor,
      });
      await logAudit({
        registrationId: null,
        action: 'ADMIN_COUPON_UPDATED',
        actor,
        actorType: 'ADMIN',
        details: `Coupon ${saved.code} saved (active=${saved.active}, discount=₹${saved.discountInr}, limit=${saved.usageLimit ?? 'unlimited'})`,
        ipAddress: ip,
      });
      return NextResponse.json({ success: true, coupon: saved }, { headers: noStore });
    }

    if (body?.action === 'publish_winners') {
      const rawWinners = Array.isArray(body.winners) ? body.winners : [];
      const winners = rawWinners.map((w: unknown, idx: number) => {
        const item = (w && typeof w === 'object' ? w : {}) as Record<string, unknown>;
        return {
          registrationId: sanitizePlainText(item.registrationId, 160),
          rank: Number(item.rank) || idx + 1,
          label: sanitizePlainText(item.label || `Rank #${idx + 1}`, 120),
        };
      });
      const result = await publishWinnersAndResults({
        winners,
        resultsPublished: Boolean(body.resultsPublished),
        actor,
        ipAddress: ip,
      });
      return NextResponse.json({ success: true, ...result }, { headers: noStore });
    }

    if (body?.action === 'send_round_email') {
      const registrationId = sanitizePlainText(body.registrationId, 160);
      const template = String(body.template || '').toUpperCase() as 'SHORTLISTED' | 'FINAL_ROUND' | 'WINNER';
      if (!['SHORTLISTED', 'FINAL_ROUND', 'WINNER'].includes(template)) {
        return NextResponse.json({ error: 'Invalid notification template.' }, { status: 400, headers: noStore });
      }
      const dispatch = await dispatchTeamNotificationEmail({
        registrationId,
        template,
        actor,
        ipAddress: ip,
      });
      return NextResponse.json({ success: true, ...dispatch }, { headers: noStore });
    }

    if (body?.action === 'review_round') {
      const registrationId = sanitizePlainText(body?.registrationId, 160);
      const r1 =
        typeof body?.round1Status === 'string' && body.round1Status.trim()
          ? (sanitizePlainText(body.round1Status, 32).toUpperCase() as Round1SubmissionStatus)
          : undefined;
      const r2 =
        typeof body?.round2Status === 'string' && body.round2Status.trim()
          ? (sanitizePlainText(body.round2Status, 32).toUpperCase() as Round2Status)
          : undefined;
      const score =
        body?.juryScore === null || body?.juryScore === ''
          ? null
          : body?.juryScore !== undefined
            ? Number(body.juryScore)
            : undefined;
      const r2Score =
        body?.round2Score === null || body?.round2Score === ''
          ? null
          : body?.round2Score !== undefined
            ? Number(body.round2Score)
            : undefined;
      const updated = await reviewRound1AndRound2({
        registrationId,
        round1Status: r1,
        round2Status: r2,
        rubricScores: parseOptionalRubric(body?.rubricScores),
        juryScore: score,
        juryFeedback: typeof body?.juryFeedback === 'string' ? body.juryFeedback : undefined,
        round2RubricScores: parseOptionalRubric(body?.round2RubricScores),
        round2Score: r2Score,
        round2Feedback: typeof body?.round2Feedback === 'string' ? body.round2Feedback : undefined,
        assignedJudge:
          body?.assignedJudge === null
            ? null
            : typeof body?.assignedJudge === 'string'
              ? body.assignedJudge
              : undefined,
        certificateEligible:
          typeof body?.certificateEligible === 'boolean' ? body.certificateEligible : undefined,
        awsIntegrationVerified:
          typeof body?.awsIntegrationVerified === 'boolean' ? body.awsIntegrationVerified : undefined,
        awsReviewNotes:
          typeof body?.awsReviewNotes === 'string' ? body.awsReviewNotes : undefined,
        actor,
        ipAddress: ip,
      });
      const safe = { ...updated };
      delete (safe as Partial<typeof updated>).sessionTokenHash;
      return NextResponse.json({ success: true, registration: safe }, { headers: noStore });
    }

    if (body?.action === 'update_status') {
      const registrationId = sanitizePlainText(body?.registrationId, 160);
      const status = sanitizePlainText(body?.status, 32).toUpperCase() as RegistrationStatus;
      const updated = await updateAdminRegistrationStatus({
        registrationId,
        status,
        adminNotes: typeof body?.adminNotes === 'string' ? body.adminNotes : undefined,
        actor,
        ipAddress: ip,
      });
      const safe = { ...updated };
      delete (safe as Partial<typeof updated>).sessionTokenHash;
      return NextResponse.json({ success: true, registration: safe }, { headers: noStore });
    }

    if (body?.action === 'delete_team') {
      const registrationId = sanitizePlainText(body?.registrationId, 160);
      const reason = typeof body?.reason === 'string' ? body.reason : undefined;
      const { registration: updated, alreadyDeleted } = await deleteTeamRegistrationByAdmin({
        registrationId,
        reason,
        actor,
        ipAddress: ip,
      });
      const safe = { ...updated };
      delete (safe as Partial<typeof updated>).sessionTokenHash;
      return NextResponse.json(
        { success: true, alreadyDeleted, registration: safe },
        { headers: noStore }
      );
    }

    return NextResponse.json({ error: 'Unsupported admin action.' }, { status: 400, headers: noStore });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: noStore }
      );
    }
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 300);
    console.error('[IC27] PATCH /admin failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
    return NextResponse.json(
      { error: 'Unable to update Innovation Challenge record.' },
      { status: 500, headers: noStore }
    );
  }
}

export async function DELETE(request: Request) {
  if (!isAuthorizedAdmin(request)) {
    return unauthorizedAdminResponse();
  }

  const actor = getAdminActor(request);
  const ip = getClientIp(request);

  try {
    const url = new URL(request.url);
    let registrationId = sanitizePlainText(url.searchParams.get('registrationId') || '', 160);
    let reason = sanitizePlainText(url.searchParams.get('reason') || '', 260);

    if (!registrationId) {
      try {
        const body = (await request.json()) as Record<string, unknown>;
        registrationId = sanitizePlainText(body?.registrationId, 160);
        if (typeof body?.reason === 'string') {
          reason = sanitizePlainText(body.reason, 260);
        }
      } catch {
        // Ignore empty body when query param missing; validation below returns 400
      }
    }

    if (!registrationId) {
      return NextResponse.json(
        { error: 'registrationId is required.' },
        { status: 400, headers: noStore }
      );
    }

    const { registration: updated, alreadyDeleted } = await deleteTeamRegistrationByAdmin({
      registrationId,
      reason,
      actor,
      ipAddress: ip,
    });
    const safe = { ...updated };
    delete (safe as Partial<typeof updated>).sessionTokenHash;
    return NextResponse.json(
      { success: true, alreadyDeleted, registration: safe },
      { headers: noStore }
    );
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: noStore }
      );
    }
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 300);
    console.error('[IC27] DELETE /admin failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
    return NextResponse.json(
      { error: 'Unable to delete team registration.' },
      { status: 500, headers: noStore }
    );
  }
}
