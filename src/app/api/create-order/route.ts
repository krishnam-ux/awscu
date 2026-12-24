import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Disabled standalone Razorpay order endpoint.
 * HACKNOVA 2027 creates orders strictly server-side via
 * POST /api/innovation-challenge-2027/finalize.
 */
export async function POST() {
  return NextResponse.json(
    {
      error: 'This endpoint has been disabled. Use the official registration flow.',
      code: 'ENDPOINT_DISABLED',
    },
    { status: 410, headers: { 'Cache-Control': 'no-store' } }
  );
}
