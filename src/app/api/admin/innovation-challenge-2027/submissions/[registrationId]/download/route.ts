import { NextResponse } from 'next/server';
import {
  extractAdminToken,
  isAuthorizedAdmin,
  unauthorizedAdminResponse,
  verifyAdminToken,
} from '@/lib/adminAuth';
import { innovationChallengeDb } from '@/lib/innovationChallengeDb';
import { generateS3PresignedGetUrl } from '@/lib/awsS3Storage';
import { logAudit } from '@/lib/innovationChallengeService';
import { getClientIp } from '@/lib/rateLimit';

export const dynamic = 'force-dynamic';

/**
 * Authorized Admin-Only secure download for Round 1 PPT/PPTX/PDF submissions.
 * Never exposes files publicly; forces attachment disposition & nosniff.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ registrationId: string }> }
) {
  if (!isAuthorizedAdmin(request)) {
    return unauthorizedAdminResponse();
  }

  const { registrationId } = await context.params;
  if (!registrationId) {
    return NextResponse.json({ error: 'Missing registration ID.' }, { status: 400 });
  }

  const actor = verifyAdminToken(extractAdminToken(request)).username || 'admin';
  const ip = getClientIp(request);

  const url = new URL(request.url);
  const asset = (url.searchParams.get('asset') || 'ppt').toLowerCase();

  try {
    const submission = await innovationChallengeDb.getRound1Submission(registrationId, true);
    if (!submission) {
      return NextResponse.json({ error: 'No submission found for this team.' }, { status: 404 });
    }

    let fileName = submission.fileName;
    let mimeType = submission.mimeType || 'application/octet-stream';
    let storageProvider = submission.storageProvider || 'DB_INLINE';
    let s3Key = submission.s3Key;
    let s3Bucket = submission.s3Bucket;
    let base64 = submission.storageDataBase64;

    if (asset === 'architecture') {
      if (!submission.awsArchitectureFile) {
        return NextResponse.json({ error: 'No AWS architecture diagram uploaded.' }, { status: 404 });
      }
      fileName = submission.awsArchitectureFile.fileName;
      mimeType = submission.awsArchitectureFile.mimeType;
      storageProvider = submission.awsArchitectureFile.storageProvider;
      s3Key = submission.awsArchitectureFile.s3Key;
      s3Bucket = submission.awsArchitectureFile.s3Bucket;
      base64 = submission.awsArchitectureDataBase64;
    } else if (asset === 'evidence') {
      if (!submission.awsEvidenceFile) {
        return NextResponse.json({ error: 'No AWS integration evidence uploaded.' }, { status: 404 });
      }
      fileName = submission.awsEvidenceFile.fileName;
      mimeType = submission.awsEvidenceFile.mimeType;
      storageProvider = submission.awsEvidenceFile.storageProvider;
      s3Key = submission.awsEvidenceFile.s3Key;
      s3Bucket = submission.awsEvidenceFile.s3Bucket;
      base64 = submission.awsEvidenceDataBase64;
    }

    await logAudit({
      registrationId,
      action: 'ADMIN_ASSET_DOWNLOADED',
      actor,
      actorType: 'ADMIN',
      details: `Downloaded ${asset} file "${fileName}" (${submission.registrationCode}, storage=${storageProvider})`,
      ipAddress: ip,
    });

    if (storageProvider === 'S3' && s3Key) {
      const signedUrl = generateS3PresignedGetUrl({
        key: s3Key,
        bucket: s3Bucket || undefined,
        expiresInSeconds: 300,
        downloadFileName: fileName,
      });
      return NextResponse.redirect(signedUrl, 302);
    }

    if (!base64) {
      return NextResponse.json({ error: 'Submission file content is unavailable.' }, { status: 404 });
    }

    const fileBuffer = Buffer.from(base64, 'base64');
    const safeDownloadName = fileName.replace(/["\r\n]/g, '_');

    // Stream file in 512 KB chunks so 13–15 MB decks avoid buffered response payload limits
    const CHUNK_SIZE = 512 * 1024;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < fileBuffer.length; offset += CHUNK_SIZE) {
          controller.enqueue(fileBuffer.subarray(offset, Math.min(offset + CHUNK_SIZE, fileBuffer.length)));
        }
        controller.close();
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Disposition': `attachment; filename="${safeDownloadName}"`,
        'Content-Length': String(fileBuffer.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Unable to download submission file.' }, { status: 500 });
  }
}
