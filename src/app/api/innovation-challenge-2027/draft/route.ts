import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/collaborationSecurity';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  IC27_SESSION_COOKIE,
  saveRegistrationDraft,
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
  const rl = checkRateLimit(`ic27_draft:${ip}`, { maxRequests: 20, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Please wait a moment and try again.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  let body: {
    registrationId?: unknown;
    teamName?: unknown;
    teamSize?: unknown;
    themeId?: unknown;
    projectTitle?: unknown;
    projectDescription?: unknown;
    awsIntegrationAcknowledged?: unknown;
    participants?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  try {
    const cookieToken = extractCookieToken(request, IC27_SESSION_COOKIE);
    const { registration, sessionToken, publicView } = await saveRegistrationDraft({
      registrationId: typeof body?.registrationId === 'string' ? body.registrationId : null,
      sessionToken: cookieToken,
      teamName: typeof body?.teamName === 'string' ? body.teamName : '',
      teamSize: body?.teamSize !== undefined ? Number(body.teamSize) : undefined,
      themeId: typeof body?.themeId === 'string' ? body.themeId : '',
      projectTitle: typeof body?.projectTitle === 'string' ? body.projectTitle : '',
      projectDescription: typeof body?.projectDescription === 'string' ? body.projectDescription : '',
      awsIntegrationAcknowledged: body?.awsIntegrationAcknowledged === true,
      participants: Array.isArray(body?.participants)
        ? (body.participants as Parameters<typeof saveRegistrationDraft>[0]['participants'])
        : [],
      ipAddress: ip,
    });

    const response = NextResponse.json(
      {
        success: true,
        session: publicView,
      },
      { headers: noStore }
    );

    response.cookies.set(IC27_SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24, // 24 hours
    });
    response.cookies.set('ic27_reg_id', registration.id, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 60 * 60 * 24,
    });

    return response;
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: noStore }
      );
    }
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 300);
    console.error('[IC27] POST /draft failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
    return NextResponse.json(
      { error: 'Unable to save registration details right now.' },
      { status: 500, headers: noStore }
    );
  }
}
