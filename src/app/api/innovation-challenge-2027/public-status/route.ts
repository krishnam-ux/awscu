import { NextResponse } from 'next/server';
import { innovationChallengeDb } from '@/lib/innovationChallengeDb';
import { IC27_EVENT_META } from '@/lib/innovationChallengeConfig';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

const publicHeaders = {
  'Cache-Control': 'public, s-maxage=15, stale-while-revalidate=60',
  'X-Content-Type-Options': 'nosniff',
};
const noStoreHeaders = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

/**
 * Public-safe minimized status endpoint.
 * Returns ONLY fields actively consumed by the public landing & registration UI.
 * Never exposes internal registration IDs, participant info, payment records,
 * operational flags, fee tiers, domain allowlists, private Meet links, or secrets.
 */
export async function GET(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_public_status:${ip}`, { maxRequests: 120, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Please slow down.' },
      { status: 429, headers: { ...noStoreHeaders, 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  try {
    const settings = await innovationChallengeDb.getSettings();
    const publicWinners = settings.resultsPublished
      ? (settings.winners || []).map((w) => ({
          rank: w.rank,
          label: w.label,
          registrationCode: w.registrationCode,
          teamName: w.teamName,
          themeName: w.themeName,
          finalScore: w.finalScore,
        }))
      : [];

    return NextResponse.json(
      {
        registrationOpen: settings.registrationOpen,
        pptSubmissionsOpen: settings.pptSubmissionsOpen,
        pptMaxFileSizeMb: settings.pptMaxFileSizeMb,
        round2DateLabel: settings.round2DateLabel,
        round2DurationLabel: settings.round2DurationLabel,
        round2DetailsLabel: settings.round2DetailsLabel,
        resultsPublished: settings.resultsPublished,
        winners: publicWinners,
        rewardsSummary: settings.rewardsSummary || IC27_EVENT_META.prizeHeadline,
        schedulePhases: settings.schedulePhases,
      },
      { headers: publicHeaders }
    );
  } catch (err) {
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 300);
    console.error('[IC27] GET /public-status failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
    return NextResponse.json(
      { error: 'Unable to load challenge status.' },
      { status: 500, headers: noStoreHeaders }
    );
  }
}
