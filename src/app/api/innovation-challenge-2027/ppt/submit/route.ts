import { NextResponse } from 'next/server';
import { isSameOriginRequest } from '@/lib/collaborationSecurity';
import { checkRateLimit, getClientIp } from '@/lib/rateLimit';
import {
  abortRound1ChunkedUploadService,
  appendRound1UploadChunkService,
  finalizeRound1ChunkedUploadService,
  IC27_SESSION_COOKIE,
  initRound1ChunkedUploadService,
  ServiceError,
  submitRound1Presentation,
} from '@/lib/innovationChallengeService';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'no-store' };

function extractCookieToken(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie') || '';
  const regex = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`);
  const match = cookieHeader.match(regex);
  return match?.[1] ? decodeURIComponent(match[1].trim()) : null;
}

function handleError(err: unknown) {
  if (err instanceof ServiceError) {
    return NextResponse.json(
      { error: err.message, code: err.code, ...(err.payload || {}) },
      { status: err.statusCode, headers: noStore }
    );
  }
  const e = err as { code?: string; message?: string };
  const safeMsg = String(e?.message || err).replace(/postgres(ql)?:\/\/\S+/gi, '[REDACTED_URL]').slice(0, 200);
  console.error('[IC27] POST /ppt/submit failed:', { code: e?.code || 'UNKNOWN', message: safeMsg });
  return NextResponse.json(
    { error: 'Unable to upload presentation right now. Please try again.' },
    { status: 500, headers: noStore }
  );
}

/**
 * POST /api/innovation-challenge-2027/ppt/submit
 * Supports:
 *  1) Chunked JSON upload protocol (phase=init | chunk | finalize | abort) with ≤2 MB raw
 *     chunks (~2.8 MB base64) so files up to 15 MB bypass Vercel's 4.5 MB body limit cleanly.
 *  2) Legacy single-request multipart/form-data upload for small files / automated tests.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Invalid request origin.' }, { status: 403, headers: noStore });
  }

  const ip = getClientIp(request);
  const contentType = (request.headers.get('content-type') || '').toLowerCase();

  // ---- 1) Chunked Upload JSON Protocol ----
  if (contentType.includes('application/json')) {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: 'Invalid JSON upload request.' }, { status: 400, headers: noStore });
    }

    const phase = String(body.phase || '').toLowerCase();
    const isChunk = phase === 'chunk';
    const rl = checkRateLimit(isChunk ? `ic27_ppt_chunk:${ip}` : `ic27_ppt_upload:${ip}`, {
      maxRequests: isChunk ? 180 : 20,
      windowMs: 60 * 1000,
    });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many upload requests. Please wait a moment and retry.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfter || 60), ...noStore } }
      );
    }

    const registrationId =
      (typeof body.registrationId === 'string' && body.registrationId.trim()) ||
      extractCookieToken(request, 'ic27_reg_id') ||
      '';
    const sessionToken = extractCookieToken(request, IC27_SESSION_COOKIE);
    const registrationCode = typeof body.registrationCode === 'string' ? body.registrationCode.trim() : undefined;
    const leaderEmail = typeof body.leaderEmail === 'string' ? body.leaderEmail.trim() : undefined;

    try {
      if (phase === 'init') {
        const result = await initRound1ChunkedUploadService({
          registrationId,
          sessionToken,
          registrationCode,
          leaderEmail,
          fileName: String(body.fileName || ''),
          fileSizeBytes: Number(body.fileSizeBytes || 0),
          architectureMeta:
            body.architectureMeta && typeof body.architectureMeta === 'object'
              ? {
                  fileName: String((body.architectureMeta as Record<string, unknown>).fileName || ''),
                  sizeBytes: Number((body.architectureMeta as Record<string, unknown>).sizeBytes || 0),
                }
              : null,
          evidenceMeta:
            body.evidenceMeta && typeof body.evidenceMeta === 'object'
              ? {
                  fileName: String((body.evidenceMeta as Record<string, unknown>).fileName || ''),
                  sizeBytes: Number((body.evidenceMeta as Record<string, unknown>).sizeBytes || 0),
                }
              : null,
          notes: typeof body.notes === 'string' ? body.notes : '',
          projectTitle: typeof body.projectTitle === 'string' ? body.projectTitle : undefined,
          projectDescription: typeof body.projectDescription === 'string' ? body.projectDescription : undefined,
          githubUrl: typeof body.githubUrl === 'string' ? body.githubUrl : undefined,
          demoUrl: typeof body.demoUrl === 'string' ? body.demoUrl : undefined,
          awsServices: Array.isArray(body.awsServices) ? body.awsServices.map((x) => String(x)) : [],
          awsServicePurposes: Array.isArray(body.awsServicePurposes)
            ? (body.awsServicePurposes as Array<{ service: string; purpose: string }>)
            : [],
          awsIntegrationExplanation:
            typeof body.awsIntegrationExplanation === 'string' ? body.awsIntegrationExplanation : undefined,
          awsDocumentation: typeof body.awsDocumentation === 'string' ? body.awsDocumentation : undefined,
          awsDocumentationUrl: typeof body.awsDocumentationUrl === 'string' ? body.awsDocumentationUrl : undefined,
        });
        return NextResponse.json({ success: true, ...result }, { status: 200, headers: noStore });
      }

      if (phase === 'chunk') {
        const assetRaw = String(body.asset || 'ppt');
        if (assetRaw !== 'ppt' && assetRaw !== 'architecture' && assetRaw !== 'evidence') {
          return NextResponse.json({ error: 'Invalid upload asset type.' }, { status: 400, headers: noStore });
        }
        const res = await appendRound1UploadChunkService({
          registrationId,
          sessionToken,
          registrationCode,
          leaderEmail,
          uploadId: String(body.uploadId || ''),
          asset: assetRaw,
          expectedOffset: Number(body.expectedOffset || 0),
          chunkBase64: typeof body.chunkBase64 === 'string' ? body.chunkBase64 : '',
        });
        return NextResponse.json({ success: true, ...res }, { status: 200, headers: noStore });
      }

      if (phase === 'finalize') {
        const result = await finalizeRound1ChunkedUploadService({
          registrationId,
          sessionToken,
          registrationCode,
          leaderEmail,
          uploadId: String(body.uploadId || ''),
          fileName: String(body.fileName || ''),
          fileSizeBytes: Number(body.fileSizeBytes || 0),
          architectureMeta:
            body.architectureMeta && typeof body.architectureMeta === 'object'
              ? {
                  fileName: String((body.architectureMeta as Record<string, unknown>).fileName || ''),
                  sizeBytes: Number((body.architectureMeta as Record<string, unknown>).sizeBytes || 0),
                }
              : null,
          evidenceMeta:
            body.evidenceMeta && typeof body.evidenceMeta === 'object'
              ? {
                  fileName: String((body.evidenceMeta as Record<string, unknown>).fileName || ''),
                  sizeBytes: Number((body.evidenceMeta as Record<string, unknown>).sizeBytes || 0),
                }
              : null,
          notes: typeof body.notes === 'string' ? body.notes : '',
          projectTitle: typeof body.projectTitle === 'string' ? body.projectTitle : undefined,
          projectDescription: typeof body.projectDescription === 'string' ? body.projectDescription : undefined,
          githubUrl: typeof body.githubUrl === 'string' ? body.githubUrl : undefined,
          demoUrl: typeof body.demoUrl === 'string' ? body.demoUrl : undefined,
          awsServices: Array.isArray(body.awsServices) ? body.awsServices.map((x) => String(x)) : [],
          awsServicePurposes: Array.isArray(body.awsServicePurposes)
            ? (body.awsServicePurposes as Array<{ service: string; purpose: string }>)
            : [],
          awsIntegrationExplanation:
            typeof body.awsIntegrationExplanation === 'string' ? body.awsIntegrationExplanation : undefined,
          awsDocumentation: typeof body.awsDocumentation === 'string' ? body.awsDocumentation : undefined,
          awsDocumentationUrl: typeof body.awsDocumentationUrl === 'string' ? body.awsDocumentationUrl : undefined,
          ipAddress: ip,
        });
        return NextResponse.json(
          {
            success: true,
            submission: result.submission,
            registration: result.registration,
          },
          { status: 200, headers: noStore }
        );
      }

      if (phase === 'abort') {
        await abortRound1ChunkedUploadService({
          registrationId,
          sessionToken,
          registrationCode,
          leaderEmail,
          uploadId: String(body.uploadId || ''),
        });
        return NextResponse.json({ success: true }, { status: 200, headers: noStore });
      }

      return NextResponse.json({ error: 'Unsupported upload phase.' }, { status: 400, headers: noStore });
    } catch (err) {
      return handleError(err);
    }
  }

  // ---- 2) Legacy Single-Request Multipart Upload (small payloads / tests) ----
  const rl = checkRateLimit(`ic27_ppt_upload:${ip}`, {
    maxRequests: 10,
    windowMs: 60 * 1000,
  });
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many upload requests. Please wait a moment.' },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter || 60), ...noStore } }
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: 'Invalid multipart upload request.' }, { status: 400, headers: noStore });
  }

  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json(
      { error: 'Please attach a PPT, PPTX, or PDF presentation file.' },
      { status: 400, headers: noStore }
    );
  }
  const HARD_MAX_PPT_BYTES = 50 * 1024 * 1024;
  if (file.size <= 0 || file.size > HARD_MAX_PPT_BYTES) {
    return NextResponse.json(
      { error: 'Presentation file is empty or exceeds the maximum allowed upload size.' },
      { status: 400, headers: noStore }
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
      return NextResponse.json({ error: 'Architecture diagram file exceeds the 10 MB limit.' }, { status: 400, headers: noStore });
    }
    if (hasEv && awsEvEntry.size > MAX_AUX_BYTES) {
      return NextResponse.json({ error: 'Evidence file exceeds the 10 MB limit.' }, { status: 400, headers: noStore });
    }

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
      { status: 200, headers: noStore }
    );
  } catch (err) {
    return handleError(err);
  }
}
