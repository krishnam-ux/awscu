import { NextResponse } from 'next/server';
import { innovationChallengeDb } from '@/lib/innovationChallengeDb';

import { IC27_EVENT_META } from '@/lib/innovationChallengeConfig';

export const dynamic = 'force-dynamic';

/**
 * Public-safe status endpoint (registration open flag, rewards, published winners & configurable schedule phases).
 * Never exposes internal fee tiers, domain allowlists, private Google Meet links, or payment secrets.
 */
export async function GET() {
  try {
    const settings = await innovationChallengeDb.getSettings();
    return NextResponse.json(
      {
        registrationOpen: settings.registrationOpen,
        pptSubmissionsOpen: settings.pptSubmissionsOpen,
        pptMaxFileSizeMb: settings.pptMaxFileSizeMb,
        round2DateLabel: settings.round2DateLabel,
        round2DurationLabel: settings.round2DurationLabel,
        round2DetailsLabel: settings.round2DetailsLabel,
        resultsPublished: settings.resultsPublished,
        winners: settings.resultsPublished ? settings.winners : [],
        participationCertificatesEnabled: settings.participationCertificatesEnabled,
        rewardsSummary: settings.rewardsSummary || IC27_EVENT_META.prizeHeadline,
        standardFeeInr: IC27_EVENT_META.standardFeeInr,
        schedulePhases: settings.schedulePhases,
      },
      { headers: { 'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=60' } }
    );
  } catch (err) {
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 300);
    console.error('[IC27] GET /public-status failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
    return NextResponse.json(
      { error: 'Unable to load challenge status.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
