import { NextResponse } from 'next/server';
import {
  extractAdminToken,
  isAuthorizedAdmin,
  unauthorizedAdminResponse,
  verifyAdminToken,
} from '@/lib/adminAuth';
import { innovationChallengeDb } from '@/lib/innovationChallengeDb';
import { isAdminArchivedRegistration, logAudit } from '@/lib/innovationChallengeService';
import { escapeCsvCell } from '@/lib/collaborationSecurity';
import { getThemeById } from '@/lib/innovationChallengeConfig';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

/**
 * Authorized Admin-Only CSV export for 48 Hours Innovation Challenge 2027.
 * Includes internal fee classification and payment fields strictly for admins.
 */
export async function GET(request: Request) {
  if (!isAuthorizedAdmin(request)) {
    return unauthorizedAdminResponse();
  }

  const actor = verifyAdminToken(extractAdminToken(request)).username || 'admin';
  const ip = getClientIp(request);

  try {
    const url = new URL(request.url);
    const teamSizeParam = (url.searchParams.get('teamSize') || '').trim();
    const roundFilter = (url.searchParams.get('round') || '').trim().toLowerCase();
    const includeArchived = url.searchParams.get('includeArchived') === '1';

    const allRegs = await innovationChallengeDb.listRegistrations();
    const regs = allRegs.filter((r) => {
      if (!includeArchived && isAdminArchivedRegistration(r)) return false;
      if (teamSizeParam === '2' || teamSizeParam === '3') {
        const effectiveSize = r.teamSize === 2 || r.teamSize === 3 ? r.teamSize : r.participants.length;
        if (String(effectiveSize) !== teamSizeParam) return false;
      }
      if (roundFilter === 'shortlisted' && r.round1Status !== 'SHORTLISTED') return false;
      if (
        roundFilter === 'round2' &&
        !['QUALIFIED', 'FINALIST', 'PRESENTED'].includes(r.round2Status || '')
      ) {
        return false;
      }
      return true;
    });

    const headers = [
      'Registration ID',
      'Team Name',
      'Team Size',
      'Challenge Theme',
      'Project Idea Title',
      'Registration Status',
      'Round 1 Status',
      'PPT File Name',
      'Storage Provider',
      'GitHub URL',
      'Demo URL',
      'AWS Acknowledged',
      'AWS Services Used',
      'AWS Integration Verified',
      'AWS Review Notes',
      'PPT Submitted At',
      'Round 2 Status',
      'Assigned Judge',
      'Round 1 Score',
      'Round 1 Feedback',
      'Round 2 Score',
      'Round 2 Feedback',
      'Winner Rank',
      'Winner Label',
      'Certificate Eligible',
      'Internal Fee Tier',
      'Original Amount (INR)',
      'Coupon Code',
      'Discount Amount (INR)',
      'Final Fee Amount (INR)',
      'Approved Domain Matches',
      'Payment Status',
      'Order ID',
      'Payment ID',
      'Confirmation Email Status',
      'Receipt Email Status',
      'Duplicate Flag',
      'Duplicate Reason',
      'P1 Leader Name',
      'P1 Email',
      'P1 Verified',
      'P1 College',
      'P1 Course',
      'P1 Year',
      'P1 Mobile',
      'P2 Name',
      'P2 Email',
      'P2 Verified',
      'P2 College',
      'P2 Course',
      'P2 Year',
      'P2 Mobile',
      'P3 Name',
      'P3 Email',
      'P3 Verified',
      'P3 College',
      'P3 Course',
      'P3 Year',
      'P3 Mobile',
      'Admin Notes',
      'Created At',
      'Confirmed At',
    ];

    const rows = regs.map((r) => {
      const sorted = r.participants.slice().sort((a, b) => a.slot - b.slot);
      const p1 = sorted[0];
      const p2 = sorted[1];
      const p3 = sorted[2];
      const themeName = getThemeById(r.themeId)?.name || r.themeId;

      return [
        r.registrationCode || '',
        r.teamName,
        r.teamSize || r.participants.length,
        themeName,
        r.projectTitle,
        r.status,
        r.round1Status || 'NOT_SUBMITTED',
        r.pptFileName || '',
        r.pptFileName ? 'DB_OR_S3' : '',
        r.githubUrl || '',
        r.demoUrl || '',
        r.awsIntegrationAcknowledged ? 'YES' : 'NO',
        (r.awsServices || []).join('; '),
        r.awsIntegrationVerified ? 'YES' : 'NO',
        r.awsReviewNotes || '',
        r.pptSubmittedAt || '',
        r.round2Status || 'NOT_QUALIFIED',
        r.assignedJudge || '',
        r.juryScore ?? '',
        r.juryFeedback || '',
        r.round2Score ?? '',
        r.round2Feedback || '',
        r.winnerRank ?? '',
        r.winnerLabel || '',
        r.certificateEligible ? 'YES' : 'NO',
        r.internalFeeTier,
        r.originalAmountInr || r.feeAmountInr,
        r.couponCode || '',
        r.discountAmountInr || 0,
        r.feeAmountInr,
        r.approvedDomainMatchCount,
        r.paymentStatus,
        r.latestGatewayOrderId || '',
        r.latestGatewayPaymentId || '',
        r.confirmationEmailStatus,
        r.receiptEmailStatus,
        r.duplicateFlag ? 'YES' : 'NO',
        r.duplicateFlagReason,
        p1?.fullName || '',
        p1?.email || '',
        p1?.emailVerified ? 'YES' : 'NO',
        p1?.college || '',
        p1?.course || '',
        p1?.academicYear || '',
        p1?.mobile || '',
        p2?.fullName || '',
        p2?.email || '',
        p2?.emailVerified ? 'YES' : 'NO',
        p2?.college || '',
        p2?.course || '',
        p2?.academicYear || '',
        p2?.mobile || '',
        p3?.fullName || '',
        p3?.email || '',
        p3?.emailVerified ? 'YES' : 'NO',
        p3?.college || '',
        p3?.course || '',
        p3?.academicYear || '',
        p3?.mobile || '',
        r.adminNotes,
        r.createdAt,
        r.confirmedAt || '',
      ]
        .map(escapeCsvCell)
        .join(',');
    });

    const csv = [headers.map(escapeCsvCell).join(','), ...rows].join('\r\n');

    await logAudit({
      registrationId: null,
      action: 'ADMIN_CSV_EXPORTED',
      actor,
      actorType: 'ADMIN',
      details: `Exported ${regs.length} Innovation Challenge registrations to CSV`,
      ipAddress: ip,
    });

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="build-for-tomorrow-registrations.csv"',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Failed to export CSV.' }, { status: 500 });
  }
}
