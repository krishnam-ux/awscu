import { NextResponse } from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  getAuthorizedSession,
  IC27_SESSION_COOKIE,
  ServiceError,
  toPublicSessionView,
} from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function extractCookieToken(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie') || '';
  const regex = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookieHeader.match(regex);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : null;
}

export async function GET(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_session_read:${ip}`, { maxRequests: 60, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { session: null, error: 'Too many requests.' },
      { status: 429, headers: { ...noStore, 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  try {
    const url = new URL(request.url);
    const queryId = url.searchParams.get('registrationId');
    const cookieId = extractCookieToken(request, 'ic27_reg_id');
    const sessionToken = extractCookieToken(request, IC27_SESSION_COOKIE);
    const registrationId = queryId || cookieId;

    if (!registrationId || !sessionToken) {
      return NextResponse.json({ session: null }, { headers: noStore });
    }

    const reg = await getAuthorizedSession(registrationId, sessionToken);
    const publicView = await toPublicSessionView(reg);
    return NextResponse.json({ session: publicView }, { headers: noStore });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { session: null },
        { status: err.statusCode === 403 ? 403 : 200, headers: noStore }
      );
    }
    return NextResponse.json({ session: null }, { status: 500, headers: noStore });
  }
}
