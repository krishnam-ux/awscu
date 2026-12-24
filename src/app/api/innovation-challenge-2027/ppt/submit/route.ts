import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/collaborationSecurity';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  IC27_SESSION_COOKIE,
  ServiceError,
  submitRound1Presentation,
} from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';

function extractCookieToken(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie') || '';
  const regex = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookieHeader.match(regex);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : null;
}

/**
 * POST /api/innovation-challenge-2027/ppt/submit
 * Accepts multipart/form-data with `file` (PPT/PPTX/PDF), optional `notes`,
 * and authenticates via either active registration session cookie OR
 * (`registrationCode` + `leaderEmail`).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403 });
  }

  const ip = getClientIp(request);
  const rl = checkRateLimit(`ic27_ppt_upload:${ip}`, {
    maxRequests: 10,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many upload requests. Please wait a moment.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter || 60) } }
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Invalid multipart upload request.' }, { status: 400 });
  }

  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: 'Please attach a PPT, PPTX, or PDF presentation file.' },
      { status: 400 }
    );
  }
  // Early pre-allocation size guard so oversized files are rejected before reading into RAM
  const HARD_MAX_PPT_BYTES = 50 * 1024 * 1024;
  if (file.size <= 0 || file.size > HARD_MAX_PPT_BYTES) {
    return NextResponse.json(
      { error: 'Presentation file is empty or exceeds the maximum allowed upload size.' },
      { status: 400 }
    );
  }

  const notesVal = formData.get('notes');
  const projectTitleVal = formData.get('projectTitle');
  const projectDescVal = formData.get('projectDescription');
  const githubUrlVal = formData.get('githubUrl');
  const demoUrlVal = formData.get('demoUrl');
  const awsServicesRaw = formData.get('awsServices');
  const awsPurposesRaw = formData.get('awsServicePurposes');
  const awsExplanationVal = formData.get('awsIntegrationExplanation');
  const awsDocVal = formData.get('awsDocumentation');
  const awsDocUrlVal = formData.get('awsDocumentationUrl');
  const awsArchEntry = formData.get('architectureFile');
  const awsEvEntry = formData.get('evidenceFile');
  const regCodeVal = formData.get('registrationCode');
  const leaderEmailVal = formData.get('leaderEmail');
  const formRegIdVal = formData.get('registrationId');

  const registrationId =
    (typeof formRegIdVal === 'string' && formRegIdVal.trim()) ||
    extractCookieToken(request, 'ic27_reg_id') ||
    '';
  const sessionToken = extractCookieToken(request, IC27_SESSION_COOKIE);

  let awsServices: string[] = [];
  if (typeof awsServicesRaw === 'string' && awsServicesRaw.trim()) {
    try {
      const parsed = JSON.parse(awsServicesRaw);
      if (Array.isArray(parsed)) awsServices = parsed.map((x) => String(x));
    } catch {
      awsServices = awsServicesRaw.split(',').map((x) => x.trim()).filter(Boolean);
    }
  }

  let awsServicePurposes: Array<{ service: string; purpose: string }> = [];
  if (typeof awsPurposesRaw === 'string' && awsPurposesRaw.trim()) {
    try {
      const parsed = JSON.parse(awsPurposesRaw);
      if (Array.isArray(parsed)) awsServicePurposes = parsed;
    } catch {
      awsServicePurposes = [];
    }
  }

  try {
    const hasArch = awsArchEntry instanceof File && awsArchEntry.size > 0;
    const hasEv = awsEvEntry instanceof File && awsEvEntry.size > 0;
    const MAX_AUX_BYTES = 10 * 1024 * 1024;
    if (hasArch && awsArchEntry.size > MAX_AUX_BYTES) {
      return NextResponse.json({ error: 'Architecture diagram file exceeds the 10 MB limit.' }, { status: 400 });
    }
    if (hasEv && awsEvEntry.size > MAX_AUX_BYTES) {
      return NextResponse.json({ error: 'Evidence file exceeds the 10 MB limit.' }, { status: 400 });
    }

    // Read validated multipart buffers concurrently instead of sequentially
    const [arrayBuffer, archBuf, evBuf] = await Promise.all([
      file.arrayBuffer(),
      hasArch ? awsArchEntry.arrayBuffer() : Promise.resolve(null),
      hasEv ? awsEvEntry.arrayBuffer() : Promise.resolve(null),
    ]);
    const buffer = Buffer.from(arrayBuffer);
    const awsArchitectureFile =
      hasArch && archBuf ? { fileName: awsArchEntry.name, buffer: Buffer.from(archBuf) } : null;
    const awsEvidenceFile =
      hasEv && evBuf ? { fileName: awsEvEntry.name, buffer: Buffer.from(evBuf) } : null;

    const result = await submitRound1Presentation({
      registrationId,
      sessionToken,
      registrationCode: typeof regCodeVal === 'string' ? regCodeVal.trim() : undefined,
      leaderEmail: typeof leaderEmailVal === 'string' ? leaderEmailVal.trim() : undefined,
      fileName: file.name,
      buffer,
      notes: typeof notesVal === 'string' ? notesVal : '',
      projectTitle: typeof projectTitleVal === 'string' ? projectTitleVal : undefined,
      projectDescription: typeof projectDescVal === 'string' ? projectDescVal : undefined,
      githubUrl: typeof githubUrlVal === 'string' ? githubUrlVal : undefined,
      demoUrl: typeof demoUrlVal === 'string' ? demoUrlVal : undefined,
      awsServices,
      awsServicePurposes,
      awsIntegrationExplanation: typeof awsExplanationVal === 'string' ? awsExplanationVal : undefined,
      awsDocumentation: typeof awsDocVal === 'string' ? awsDocVal : undefined,
      awsDocumentationUrl: typeof awsDocUrlVal === 'string' ? awsDocUrlVal : undefined,
      awsArchitectureFile,
      awsEvidenceFile,
      ipAddress: ip,
    });

    return NextResponse.json(
      {
        success: true,
        submission: result.submission,
        registration: result.registration,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    if (err instanceof ServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.statusCode, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    const e = err as { code?: string; message?: string };
    const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 200);
    console.error('[IC27] POST /ppt/submit failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
    return NextResponse.json(
      { error: 'Unable to upload presentation right now.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
