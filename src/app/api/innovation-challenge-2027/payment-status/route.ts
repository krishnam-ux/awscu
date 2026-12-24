import { NextResponse } from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  getAuthorizedSession,
  IC27_SESSION_COOKIE,
  ServiceError,
  toPublicConfirmationView,
} from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function extractCookieToken(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie') || '';
  const regex = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookieHeader.match(regex);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : null;
}

/**
 * Authoritative read-only status check used after Razorpay checkout closes.
 * Frontend callbacks are NEVER trusted as proof of payment — only the verified
 * server-side signature or webhook transitions status to CONFIRMED.
 */
export async function GET(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_pay_status:${ip}`, { maxRequests: 60, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many status checks. Please wait a moment.' },
      { status: 429, headers: { ...noStore, 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  try {
    const url = new URL(request.url);
    const registrationId =
      url.searchParams.get('registrationId') ||
      extractCookieToken(request, 'ic27_reg_id') ||
      '';
    const sessionToken = extractCookieToken(request, IC27_SESSION_COOKIE);

    const reg = await getAuthorizedSession(registrationId, sessionToken);

    if (reg.status === 'CONFIRMED') {
      return NextResponse.json(
        {
          state: 'CONFIRMED',
          paymentStatus: reg.paymentStatus === 'CAPTURED' ? 'VERIFIED' : 'COMPLETE',
          confirmation: toPublicConfirmationView(reg),
        },
        { headers: noStore }
      );
    }

    return NextResponse.json(
      {
        state: reg.status,
        paymentStatus: reg.paymentStatus === 'FAILED' ? 'FAILED' : 'PENDING',
        registrationCode: reg.registrationCode,
      },
      { headers: noStore }
    );
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: noStore }
      );
    }
    return NextResponse.json(
      { error: 'Unable to check payment status.' },
      { status: 500, headers: noStore }
    );
  }
}
