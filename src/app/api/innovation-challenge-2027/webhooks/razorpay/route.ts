import { NextResponse } from 'next/server';
import { getClientIp } from '@/lib/rateLimit';
import { processRazorpayWebhook, ServiceError } from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const ip = getClientIp(request);
  const signatureHeader = request.headers.get('x-razorpay-signature');
  const eventIdHeader = request.headers.get('x-razorpay-event-id');

  let rawBody = '';
  try {
    rawBody = await request.text();
  } catch {
    return NextResponse.json({ error: 'Unable to read request body.' }, { status: 400 });
  }

  try {
    const result = await processRazorpayWebhook({
      rawBody,
      signatureHeader,
      eventIdHeader,
      ipAddress: ip,
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: { 'Cache-Control': 'no-store' } }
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
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
