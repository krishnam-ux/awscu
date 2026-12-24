import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/collaborationSecurity';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  expireAuthorizedSession,
  getAuthorizedSession,
  IC27_SESSION_COOKIE,
  ServiceError,
  toPublicSessionView,
  touchAuthorizedSessionActivity,
} from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';
const noStore = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, private',
  Pragma: 'no-cache',
  Expires: '0',
  'X-Content-Type-Options': 'nosniff',
};

function extractCookieToken(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie') || '';
  const regex = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookieHeader.match(regex);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : null;
}

function clearSessionCookies(res: NextResponse): NextResponse {
  const opts = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 0,
  };
  res.cookies.set(IC27_SESSION_COOKIE, '', opts);
  res.cookies.set('ic27_reg_id', '', opts);
  return res;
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

    const reg = await getAuthorizedSession(registrationId, sessionToken, { ipAddress: ip });
    // Never restore a CONFIRMED registration success view or registration code across
    // refreshes, Back navigation, direct URL access, or reopened browser tabs.
    // The confirmed registration, payment, and DB records remain completely unchanged.
    if (reg.status === 'CONFIRMED') {
      return clearSessionCookies(
        NextResponse.json(
          { session: null, cleared: true },
          { status: 200, headers: noStore }
        )
      );
    }
    const publicView = await toPublicSessionView(reg);
    return NextResponse.json({ session: publicView }, { headers: noStore });
  } catch (err) {
    if (err instanceof ServiceError) {
      if (err.code === 'SESSION_EXPIRED') {
        return clearSessionCookies(
          NextResponse.json(
            {
              session: null,
              expired: true,
              code: 'SESSION_EXPIRED',
              error: 'Session Expired – Please Start Again',
            },
            { status: 401, headers: noStore }
          )
        );
      }
      return NextResponse.json(
        { session: null },
        { status: err.statusCode === 403 ? 403 : 200, headers: noStore }
      );
    }
    return NextResponse.json({ session: null }, { status: 500, headers: noStore });
  }
}

/**
 * POST /api/innovation-challenge-2027/session
 * - action: 'heartbeat' — keeps an active DRAFT/VERIFYING session alive on real user activity.
 * - action: 'expire'    — securely invalidates server-side session token & clears cookies on timeout.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403, headers: noStore });
  }

  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_session_activity:${ip}`, { maxRequests: 60, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many requests.' },
      { status: 429, headers: { ...noStore, 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  let body: { action?: unknown; registrationId?: unknown } = {};
  try {
    body = (await request.json()) as { action?: unknown; registrationId?: unknown };
  } catch {
    body = {};
  }

  const action = String(body.action || '').toLowerCase();
  const registrationId =
    (typeof body.registrationId === 'string' && body.registrationId.trim()) ||
    extractCookieToken(request, 'ic27_reg_id') ||
    '';
  const sessionToken = extractCookieToken(request, IC27_SESSION_COOKIE);

  if (action === 'clear_confirmed_cookie') {
    return clearSessionCookies(
      NextResponse.json({ success: true, cleared: true }, { status: 200, headers: noStore })
    );
  }

  if (action === 'expire') {
    await expireAuthorizedSession({ registrationId, sessionToken, ipAddress: ip }).catch(() => null);
    return clearSessionCookies(
      NextResponse.json(
        {
          success: true,
          expired: true,
          code: 'SESSION_EXPIRED',
          error: 'Session Expired – Please Start Again',
        },
        { status: 200, headers: noStore }
      )
    );
  }

  if (action === 'heartbeat') {
    if (!registrationId || !sessionToken) {
      return NextResponse.json({ active: false }, { status: 200, headers: noStore });
    }
    try {
      const result = await touchAuthorizedSessionActivity({
        registrationId,
        sessionToken,
        ipAddress: ip,
      });
      return NextResponse.json({ success: true, ...result }, { headers: noStore });
    } catch (err) {
      if (err instanceof ServiceError && err.code === 'SESSION_EXPIRED') {
        return clearSessionCookies(
          NextResponse.json(
            {
              active: false,
              expired: true,
              code: 'SESSION_EXPIRED',
              error: 'Session Expired – Please Start Again',
            },
            { status: 401, headers: noStore }
          )
        );
      }
      if (err instanceof ServiceError) {
        return NextResponse.json(
          { active: false, error: err.message, code: err.code },
          { status: err.statusCode, headers: noStore }
        );
      }
      return NextResponse.json({ active: false }, { status: 500, headers: noStore });
    }
  }

  return NextResponse.json({ error: 'Unsupported session action.' }, { status: 400, headers: noStore });
}
