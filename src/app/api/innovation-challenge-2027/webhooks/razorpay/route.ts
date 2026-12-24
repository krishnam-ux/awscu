import { NextResponse } from 'next/server';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import { processRazorpayWebhook, ServiceError } from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const MAX_WEBHOOK_BYTES = 256 * 1024;

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_webhook:${ip}`, { maxRequests: 180, windowMs: 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many webhook requests.' },
      { status: 429, headers: { ...noStore, 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  const signatureHeader = request.headers.get('x-razorpay-signature');
  const eventIdHeader = request.headers.get('x-razorpay-event-id');

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json({ error: 'Unable to read request body.' }, { status: 400, headers: noStore });
  }

  if (rawBody.length > MAX_WEBHOOK_BYTES) {
    return NextResponse.json({ error: 'Webhook payload too large.' }, { status: 413, headers: noStore });
  }

  try {
    const result = await processRazorpayWebhook({
      rawBody,
      signatureHeader,
      eventIdHeader,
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
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err)
      .replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]')
      .slice(0, 200);
    console.error('[IC27] POST /webhooks/razorpay failed:', {
      code: e?.code || 'UNKNOWN',
      message: safeMsg,
    });
    return NextResponse.json(
      { error: 'Webhook processing failed.' },
      { status: 500, headers: noStore }
    );
  }
}
