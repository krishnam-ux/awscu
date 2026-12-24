import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Disabled standalone Razorpay verification endpoint.
 * HACKNOVA 2027 verifies payments strictly via
 * POST /api/innovation-challenge-2027/payment/verify and
 * POST /api/innovation-challenge-2027/webhooks/razorpay.
 */
export async function POST() {
  return NextResponse.json(
    {
      error: 'This endpoint has been disabled. Use the official registration verification endpoints.',
      code: 'ENDPOINT_DISABLED',
    },
    { status: 410, headers: { 'Cache-Control': 'no-store' } }
  );
}
