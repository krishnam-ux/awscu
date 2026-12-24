import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/collaborationSecurity';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  finalizeRegistration,
  IC27_SESSION_COOKIE,
  ServiceError,
} from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function extractCookieToken(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie') || '';
  const regex = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookieHeader.match(regex);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : null;
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_finalize:${ip}`, { maxRequests: 12, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Please wait a moment.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  let body: { registrationId?: unknown; couponCode?: unknown } = {};
  try {
    body = (await request.json()) as { registrationId?: unknown; couponCode?: unknown };
  } catch {
    body = {};
  }

  const registrationId =
    (typeof body?.registrationId === 'string' && body.registrationId) ||
    extractCookieToken(request, 'ic27_reg_id') ||
    '';
  const sessionToken = extractCookieToken(request, IC27_SESSION_COOKIE);
  const couponCode = typeof body?.couponCode === 'string' ? body.couponCode : undefined;

  // NOTE: Intentionally ignore any fee, amount, college, or discount fields
  // sent in `body`. Only an optional couponCode string is read and validated
  // strictly against server-side coupon records.
  try {
    const result = await finalizeRegistration({
      registrationId,
      sessionToken,
      couponCode,
      ipAddress: ip,
    });

    return NextResponse.json(result, { headers: noStore });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: noStore }
      );
    }
    return NextResponse.json(
      { error: 'Unable to complete registration right now.' },
      { status: 500, headers: noStore }
    );
  }
}
