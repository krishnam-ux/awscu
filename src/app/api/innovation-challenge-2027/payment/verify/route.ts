import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/collaborationSecurity';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  IC27_SESSION_COOKIE,
  ServiceError,
  verifyAndConfirmIc27Payment,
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
 * POST /api/innovation-challenge-2027/payment/verify
 * Verifies Razorpay Standard Checkout signature (HMAC-SHA256) against the
 * stored order for the authenticated registration session, then confirms
 * the registration idempotently and sends confirmation + receipt emails.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_pay_verify:${ip}`, {
    maxRequests: 20,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many verification requests. Please wait a moment.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  let body: {
    registrationId?: unknown;
    razorpay_order_id?: unknown;
    razorpay_payment_id?: unknown;
    razorpay_signature?: unknown;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const registrationId =
    (typeof body?.registrationId === 'string' && body.registrationId.trim()) ||
    extractCookieToken(request, 'ic27_reg_id') ||
    '';
  const sessionToken = extractCookieToken(request, IC27_SESSION_COOKIE);
  const orderId = typeof body?.razorpay_order_id === 'string' ? body.razorpay_order_id.trim() : '';
  const paymentId = typeof body?.razorpay_payment_id === 'string' ? body.razorpay_payment_id.trim() : '';
  const signature = typeof body?.razorpay_signature === 'string' ? body.razorpay_signature.trim() : '';

  if (!orderId || !paymentId || !signature) {
    return NextResponse.json(
      { error: 'Missing required payment verification fields.' },
      { status: 400, headers: noStore }
    );
  }

  try {
    const result = await verifyAndConfirmIc27Payment({
      registrationId,
      sessionToken,
      orderId,
      paymentId,
      signature,
      ipAddress: ip,
    });
    return NextResponse.json(result, { status: 200, headers: noStore });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: noStore }
      );
    }
    return NextResponse.json(
      { error: 'Unable to verify payment right now.' },
      { status: 500, headers: noStore }
    );
  }
}
