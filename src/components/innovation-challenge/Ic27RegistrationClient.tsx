'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import Link from 'next/link';
import Ic27Navbar from './Ic27Navbar';
import {
  IC27_ACADEMIC_YEARS,
  IC27_CHALLENGE_THEMES,
  IC27_EVENT_META,
  IC27_SUGGESTED_AWS_SERVICES,
  getThemeById,
  resolveCanonicalThemeId,
} from '@/lib/innovationChallengeConfig';
import type {
  ChallengeThemeId,
  PublicConfirmationView,
  PublicPaymentOrderView,
  PublicRegistrationSessionView,
  TeamSize,
} from '@/types/innovationChallenge';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, cb: (resp: Record<string, unknown>) => void) => void;
    };
  }
}

interface ParticipantFormState {
  slot: 1 | 2 | 3;
  fullName: string;
  email: string;
  college: string;
  course: string;
  academicYear: string;
  mobile: string;
}

const EMPTY_PARTICIPANTS: ParticipantFormState[] = [
  { slot: 1, fullName: '', email: '', college: '', course: '', academicYear: '1st Year', mobile: '' },
  { slot: 2, fullName: '', email: '', college: '', course: '', academicYear: '1st Year', mobile: '' },
  { slot: 3, fullName: '', email: '', college: '', course: '', academicYear: '1st Year', mobile: '' },
];

const STEPS = [
  { num: 1, label: 'Team & Theme' },
  { num: 2, label: 'Team Size' },
  { num: 3, label: 'Participants' },
  { num: 4, label: 'OTP Verify' },
  { num: 5, label: 'Finalize & Pay' },
] as const;

function loadRazorpayCheckoutScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve(false);
    if (window.Razorpay) return resolve(true);
    const existing = document.querySelector<HTMLScriptElement>('script[data-rzp="checkout"]');
    if (existing) {
      const state = existing.getAttribute('data-rzp-status');
      if (state === 'loaded') return resolve(Boolean(window.Razorpay));
      if (state === 'error') {
        existing.remove();
      } else {
        existing.addEventListener('load', () => resolve(Boolean(window.Razorpay)), { once: true });
        existing.addEventListener('error', () => resolve(false), { once: true });
        return;
      }
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.setAttribute('data-rzp', 'checkout');
    script.setAttribute('data-rzp-status', 'loading');
    script.onload = () => {
      script.setAttribute('data-rzp-status', 'loaded');
      resolve(Boolean(window.Razorpay));
    };
    script.onerror = () => {
      script.setAttribute('data-rzp-status', 'error');
      resolve(false);
    };
    document.body.appendChild(script);
  });
}

function OtpDigitInput({
  slot,
  value,
  disabled,
  onChange,
}: {
  slot: 1 | 2 | 3;
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const digits = Array.from({ length: 6 }, (_, i) => value[i] || '');

  function handleDigit(idx: number, raw: string) {
    const cleaned = raw.replace(/\D/g, '');
    if (!cleaned) {
      const next = digits.slice();
      next[idx] = '';
      onChange(next.join(''));
      return;
    }
    if (cleaned.length > 1) {
      const merged = cleaned.slice(0, 6);
      onChange(merged);
      const focusIdx = Math.min(5, merged.length - 1);
      inputRefs.current[focusIdx]?.focus();
      return;
    }
    const next = digits.slice();
    next[idx] = cleaned;
    onChange(next.join(''));
    if (idx < 5) inputRefs.current[idx + 1]?.focus();
  }

  function handleKeyDown(idx: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Backspace' && !digits[idx] && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    }
  }

  return (
    <div className="flex items-center gap-1.5 sm:gap-2" role="group" aria-label={`Participant ${slot} 6-digit OTP`}>
      {digits.map((d, idx) => (
        <input
          key={idx}
          ref={(el) => {
            inputRefs.current[idx] = el;
          }}
          id={`otp-slot-${slot}-digit-${idx}`}
          name={`otp_slot_${slot}_${idx}`}
          type="text"
          inputMode="numeric"
          autoComplete={idx === 0 ? 'one-time-code' : 'off'}
          maxLength={6}
          disabled={disabled}
          value={d}
          aria-label={`Participant ${slot} OTP digit ${idx + 1}`}
          onChange={(e) => handleDigit(idx, e.target.value)}
          onKeyDown={(e) => handleKeyDown(idx, e)}
          className="h-11 w-9 sm:w-10 text-center hn-mono text-base font-semibold bg-white border border-[#0A0A0C]/20 text-[#0A0A0C] focus:outline-none focus:border-[#E8491D] focus:ring-1 focus:ring-[#E8491D] disabled:opacity-50"
        />
      ))}
    </div>
  );
}

function Round1PptUploader({
  mode,
  registrationId,
  initialCode,
  initialFileName,
  initialProjectTitle,
  initialSubmittedAt,
  initialRound1Status,
  maxFileSizeMb,
  submissionsOpen,
  onUploaded,
}: {
  mode: 'session' | 'lookup';
  registrationId?: string;
  initialCode?: string;
  initialFileName?: string | null;
  initialProjectTitle?: string | null;
  initialSubmittedAt?: string | null;
  initialRound1Status?: string;
  maxFileSizeMb: number;
  submissionsOpen: boolean;
  onUploaded?: (fileName: string, submittedAt: string, status: string, projectTitle?: string) => void;
}) {
  const [regCode, setRegCode] = useState(initialCode || '');
  const [leaderEmail, setLeaderEmail] = useState('');
  const [projectTitle, setProjectTitle] = useState('');
  const [projectDescription, setProjectDescription] = useState('');
  const [githubUrl, setGithubUrl] = useState('');
  const [demoUrl, setDemoUrl] = useState('');
  const [awsServices, setAwsServices] = useState<string[]>([]);
  const [customAwsService, setCustomAwsService] = useState('');
  const [awsPurposes, setAwsPurposes] = useState<Record<string, string>>({});
  const [awsExplanation, setAwsExplanation] = useState('');
  const [awsDocumentation, setAwsDocumentation] = useState('');
  const [awsDocumentationUrl, setAwsDocumentationUrl] = useState('');
  const [archFile, setArchFile] = useState<File | null>(null);
  const [evidenceFile, setEvidenceFile] = useState<File | null>(null);
  const [awsDocsConfirmed, setAwsDocsConfirmed] = useState(false);
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [uploadStage, setUploadStage] = useState('');
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(initialFileName || null);
  const [submittedProjectTitle, setSubmittedProjectTitle] = useState<string>(initialProjectTitle || '');
  const [submittedRegCode, setSubmittedRegCode] = useState<string>(initialCode || '');
  const [uploadedAt, setUploadedAt] = useState<string | null>(initialSubmittedAt || null);
  const [roundStatus, setRoundStatus] = useState<string>(initialRound1Status || 'NOT_SUBMITTED');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submitInFlightRef = useRef(false);

  // Permanently lock the submission UI once a team has submitted their Round 1 PPT
  const isSubmittedLocked = Boolean(uploadedFileName) || (Boolean(roundStatus) && roundStatus !== 'NOT_SUBMITTED');
  const locked = isSubmittedLocked;

  function applyLockedSubmissionFromServer(data: Record<string, unknown>) {
    const existing = data.existingSubmission as
      | { fileName?: string | null; projectTitle?: string | null; submittedAt?: string | null; status?: string | null; registrationCode?: string | null }
      | undefined;
    if (!existing) return false;
    setUploadedFileName(existing.fileName || 'Submitted Round 01 Deck');
    if (existing.projectTitle) setSubmittedProjectTitle(existing.projectTitle);
    if (existing.submittedAt) setUploadedAt(existing.submittedAt);
    if (existing.registrationCode) setSubmittedRegCode(existing.registrationCode);
    setRoundStatus(existing.status || 'SUBMITTED');
    setFile(null);
    setMsg(null);
    if (existing.fileName) {
      onUploaded?.(existing.fileName, existing.submittedAt || '', existing.status || 'SUBMITTED', existing.projectTitle || undefined);
    }
    return true;
  }

  function pickFile(candidate: File | null) {
    setMsg(null);
    if (!candidate) return;
    const lower = candidate.name.toLowerCase();
    if (!lower.endsWith('.ppt') && !lower.endsWith('.pptx') && !lower.endsWith('.pdf')) {
      setMsg({ type: 'err', text: 'Unsupported file format. Please choose a .ppt, .pptx, or .pdf file.' });
      return;
    }
    if (candidate.size > maxFileSizeMb * 1024 * 1024) {
      setMsg({ type: 'err', text: `File exceeds the ${maxFileSizeMb} MB limit.` });
      return;
    }
    setFile(candidate);
  }

  function toggleAwsService(serviceName: string) {
    setAwsServices((prev) =>
      prev.includes(serviceName) ? prev.filter((s) => s !== serviceName) : [...prev, serviceName]
    );
  }

  function addCustomAwsService() {
    const clean = customAwsService.trim().slice(0, 80);
    if (!clean) return;
    if (!awsServices.includes(clean)) setAwsServices((prev) => [...prev, clean]);
    setCustomAwsService('');
  }

  function pickAwsAsset(candidate: File | null, kind: 'arch' | 'evidence') {
    setMsg(null);
    if (!candidate) return;
    const lower = candidate.name.toLowerCase();
    const ok = ['.png', '.jpg', '.jpeg', '.webp', '.pdf'].some((ext) => lower.endsWith(ext));
    if (!ok) {
      setMsg({ type: 'err', text: `${kind === 'arch' ? 'Architecture diagram' : 'Integration evidence'} must be PNG, JPG, JPEG, WebP, or PDF.` });
      return;
    }
    if (candidate.size > 10 * 1024 * 1024) {
      setMsg({ type: 'err', text: 'AWS diagram/evidence files must be 10 MB or smaller.' });
      return;
    }
    if (kind === 'arch') setArchFile(candidate);
    else setEvidenceFile(candidate);
  }

  async function blobSliceToBase64(blob: Blob): Promise<string> {
    const ab = await blob.arrayBuffer();
    const bytes = new Uint8Array(ab);
    const SLICE = 0x8000; // 32 KB slices avoid JS call-stack limits
    let binary = '';
    for (let i = 0; i < bytes.length; i += SLICE) {
      binary += String.fromCharCode(...bytes.subarray(i, i + SLICE));
    }
    return btoa(binary);
  }

  function extractActionableError(status: number, rawText: string, parsed: Record<string, unknown>): string {
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error;
    }
    if (status === 413 || rawText.includes('FUNCTION_PAYLOAD_TOO_LARGE') || rawText.includes('Entity Too Large')) {
      return 'Upload chunk exceeded the server payload limit (HTTP 413). Please refresh the page and try again.';
    }
    if (status === 429) {
      return 'Too many upload requests. Please wait a few seconds and retry.';
    }
    if (status === 502 || status === 503 || status === 504) {
      return `Upload temporarily interrupted by the server (HTTP ${status}). Please retry — your form details are preserved.`;
    }
    if (status >= 500) {
      return `Server error while saving presentation (HTTP ${status}). Please retry — your form details are preserved.`;
    }
    return status > 0
      ? `Upload failed (HTTP ${status}). Please check your details and try again.`
      : 'Upload failed. Please check your connection and try again.';
  }

  async function postJsonWithTimeout(payload: Record<string, unknown>, timeoutMs = 45_000): Promise<{ ok: boolean; status: number; data: Record<string, unknown>; rawText: string }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch('/api/innovation-challenge-2027/ppt/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const rawText = await res.text();
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(rawText || '{}') as Record<string, unknown>;
      } catch {
        data = {};
      }
      return { ok: res.ok, status: res.status, data, rawText };
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (submitInFlightRef.current || uploading || locked) return;
    setMsg(null);
    if (!file) {
      setMsg({ type: 'err', text: 'Attach a PPT, PPTX, or PDF file before uploading.' });
      return;
    }
    if (mode === 'lookup' && (!regCode.trim() || !leaderEmail.trim())) {
      setMsg({ type: 'err', text: 'Enter both your Registration ID and Team Leader email.' });
      return;
    }
    if (awsServices.length === 0) {
      setMsg({ type: 'err', text: 'Mandatory AWS Integration: select at least one AWS service used in your project.' });
      return;
    }
    for (const svc of awsServices) {
      if ((awsPurposes[svc] || '').trim().length < 5) {
        setMsg({ type: 'err', text: `Describe the purpose of "${svc}" in your project.` });
        return;
      }
    }
    if (awsExplanation.trim().length < 15) {
      setMsg({ type: 'err', text: 'Explain how AWS services are integrated into your project (minimum 15 characters).' });
      return;
    }
    if (!archFile) {
      setMsg({ type: 'err', text: 'Upload your AWS architecture diagram or workflow (PNG, JPG, WebP, or PDF).' });
      return;
    }
    if (!evidenceFile) {
      setMsg({ type: 'err', text: 'Upload sanitized integration evidence (screenshot or PDF).' });
      return;
    }
    if (!awsDocumentation.trim() && !awsDocumentationUrl.trim()) {
      setMsg({ type: 'err', text: 'Provide AWS project documentation details or a documentation URL.' });
      return;
    }
    if (!awsDocsConfirmed) {
      setMsg({ type: 'err', text: 'Confirm that AWS details are included in your PPT/README and no AWS credentials/secrets are shared.' });
      return;
    }

    const authPayload: Record<string, unknown> =
      mode === 'session' && registrationId
        ? { registrationId }
        : { registrationCode: regCode.trim().toUpperCase(), leaderEmail: leaderEmail.trim() };

    const metadataPayload: Record<string, unknown> = {
      ...authPayload,
      fileName: file.name,
      fileSizeBytes: file.size,
      architectureMeta: { fileName: archFile.name, sizeBytes: archFile.size },
      evidenceMeta: { fileName: evidenceFile.name, sizeBytes: evidenceFile.size },
      awsServices,
      awsServicePurposes: awsServices.map((service) => ({ service, purpose: (awsPurposes[service] || '').trim() })),
      awsIntegrationExplanation: awsExplanation.trim(),
      awsDocumentation: awsDocumentation.trim() || undefined,
      awsDocumentationUrl: awsDocumentationUrl.trim() || undefined,
      projectTitle: projectTitle.trim() || undefined,
      projectDescription: projectDescription.trim() || undefined,
      githubUrl: githubUrl.trim() || undefined,
      demoUrl: demoUrl.trim() || undefined,
      notes: notes.trim(),
    };

    submitInFlightRef.current = true;
    setUploading(true);
    setProgress(2);
    setUploadStage('Preparing upload session...');

    let activeUploadId = '';
    try {
      const initRes = await postJsonWithTimeout({ phase: 'init', ...metadataPayload }, 30_000);
      if (!initRes.ok) {
        setProgress(0);
        if (initRes.status === 409 && initRes.data.code === 'SUBMISSION_LOCKED' && applyLockedSubmissionFromServer(initRes.data)) {
          return;
        }
        setMsg({ type: 'err', text: extractActionableError(initRes.status, initRes.rawText, initRes.data) });
        return;
      }

      const uploadId = String(initRes.data.uploadId || '');
      const chunkSizeBytes = Math.max(512 * 1024, Number(initRes.data.chunkSizeBytes || 2_097_150));
      if (!uploadId) {
        setProgress(0);
        setMsg({ type: 'err', text: 'Server did not return an upload session ID. Please retry.' });
        return;
      }
      activeUploadId = uploadId;

      const assets: Array<{ asset: 'ppt' | 'architecture' | 'evidence'; blob: File; label: string }> = [
        { asset: 'ppt', blob: file, label: 'presentation deck' },
        { asset: 'architecture', blob: archFile, label: 'architecture diagram' },
        { asset: 'evidence', blob: evidenceFile, label: 'integration evidence' },
      ];
      const totalBytes = assets.reduce((sum, a) => sum + a.blob.size, 0);
      let uploadedBytes = 0;

      for (const item of assets) {
        const totalChunks = Math.max(1, Math.ceil(item.blob.size / chunkSizeBytes));
        let expectedOffset = 0;

        for (let idx = 0; idx < totalChunks; idx += 1) {
          const start = idx * chunkSizeBytes;
          const end = Math.min(start + chunkSizeBytes, item.blob.size);
          setUploadStage(`Uploading ${item.label} (${idx + 1}/${totalChunks})...`);
          const chunkBase64 = await blobSliceToBase64(item.blob.slice(start, end));

          let chunkOk = false;
          let lastErrText = '';
          for (let attempt = 0; attempt < 2; attempt += 1) {
            try {
              const cRes = await postJsonWithTimeout(
                {
                  phase: 'chunk',
                  ...authPayload,
                  uploadId,
                  asset: item.asset,
                  expectedOffset,
                  chunkBase64,
                },
                60_000
              );
              if (cRes.ok) {
                chunkOk = true;
                break;
              }
              lastErrText = extractActionableError(cRes.status, cRes.rawText, cRes.data);
              const retryable = cRes.status === 429 || cRes.status === 502 || cRes.status === 503 || cRes.status === 504;
              if (!retryable) break;
            } catch (err) {
              lastErrText =
                (err as { name?: string })?.name === 'AbortError'
                  ? 'A chunk upload timed out. Retrying...'
                  : 'Network interruption during upload. Retrying...';
            }
          }

          if (!chunkOk) {
            await postJsonWithTimeout({ phase: 'abort', ...authPayload, uploadId }, 10_000).catch(() => null);
            activeUploadId = '';
            setProgress(0);
            setMsg({ type: 'err', text: lastErrText || `Failed while uploading ${item.label}. Please retry.` });
            return;
          }

          expectedOffset += chunkBase64.length;
          uploadedBytes += end - start;
          const pct = Math.min(94, Math.max(5, Math.round((uploadedBytes / totalBytes) * 90) + 4));
          setProgress(pct);
        }
      }

      setUploadStage('Verifying and finalizing submission...');
      setProgress(96);

      const finRes = await postJsonWithTimeout({ phase: 'finalize', uploadId, ...metadataPayload }, 45_000);
      if (!finRes.ok) {
        setProgress(0);
        if (finRes.status === 409 && finRes.data.code === 'SUBMISSION_LOCKED' && applyLockedSubmissionFromServer(finRes.data)) {
          return;
        }
        setMsg({ type: 'err', text: extractActionableError(finRes.status, finRes.rawText, finRes.data) });
        return;
      }

      activeUploadId = '';
      const sub = (finRes.data.submission || {}) as {
        fileName?: string;
        projectTitle?: string;
        submittedAt?: string;
        status?: string;
        registrationCode?: string;
      };
      const subName = sub.fileName || file.name;
      const subTitle = sub.projectTitle || projectTitle.trim() || submittedProjectTitle;
      const subAt = sub.submittedAt || new Date().toISOString();
      const nextStatus = sub.status || 'SUBMITTED';
      setProgress(100);
      setUploadStage('Upload complete');
      setUploadedFileName(subName);
      setSubmittedProjectTitle(subTitle);
      if (sub.registrationCode) setSubmittedRegCode(sub.registrationCode);
      setUploadedAt(subAt);
      setRoundStatus(nextStatus);
      setFile(null);
      setArchFile(null);
      setEvidenceFile(null);
      setMsg(null);
      onUploaded?.(subName, subAt, nextStatus, subTitle);
    } catch (err) {
      if (activeUploadId) {
        await postJsonWithTimeout({ phase: 'abort', ...authPayload, uploadId: activeUploadId }, 10_000).catch(() => null);
      }
      setProgress(0);
      const isAbort = (err as { name?: string })?.name === 'AbortError';
      setMsg({
        type: 'err',
        text: isAbort
          ? 'Upload timed out. Check your connection and retry — your form details are preserved.'
          : 'Network error while uploading. Please retry — your form details are preserved.',
      });
    } finally {
      submitInFlightRef.current = false;
      setUploading(false);
    }
  }

  if (isSubmittedLocked) {
    return (
      <div id="ppt-submission" className="border-t-2 border-emerald-700 bg-[#FAF8F3] p-6 sm:p-10 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#0A0A0C]/12 pb-5">
          <div className="flex items-start gap-4">
            <div className="w-11 h-11 rounded-full bg-emerald-700 text-white flex items-center justify-center shrink-0">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="20 6 9 17 4 12" />
              </svg>
            </div>
            <div>
              <div className="hn-mono text-[10px] uppercase tracking-[0.2em] text-emerald-800 font-semibold">
                Round 01 · Submission Locked
              </div>
              <h3 className="hn-display font-semibold text-2xl sm:text-3xl text-[#0A0A0C] mt-1">
                Submission Successful
              </h3>
            </div>
          </div>
          <span className="hn-mono text-[10px] uppercase tracking-[0.14em] px-3 py-1.5 bg-emerald-700/10 border border-emerald-700/30 text-emerald-900 font-semibold">
            {roundStatus === 'NOT_SUBMITTED' ? 'SUBMITTED' : roundStatus.replace('_', ' ')}
          </span>
        </div>

        <p className="text-sm sm:text-base text-[#3E3B35] leading-relaxed">
          Your team&apos;s Round 01 presentation has been <strong className="text-[#0A0A0C]">received, securely stored, and permanently locked</strong> for evaluation. Further uploads or replacements through this portal are disabled to protect submission integrity.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-white border border-[#0A0A0C]/15 p-5">
          <div>
            <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#6B665D]">
              Submitted PPT File
            </div>
            <div className="hn-mono text-sm font-semibold text-[#0A0A0C] mt-1 break-all">
              {uploadedFileName || 'Round 01 Presentation'}
            </div>
          </div>
          <div>
            <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#6B665D]">
              Project Title
            </div>
            <div className="text-sm font-semibold text-[#0A0A0C] mt-1">
              {submittedProjectTitle || 'Not specified'}
            </div>
          </div>
          <div>
            <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#6B665D]">
              Submission Date &amp; Time
            </div>
            <div className="hn-mono text-sm text-[#0A0A0C] mt-1">
              {uploadedAt ? new Date(uploadedAt).toLocaleString() : 'Recorded securely'}
            </div>
          </div>
          <div>
            <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#6B665D]">
              Registration ID
            </div>
            <div className="hn-mono text-sm font-semibold text-[#0A0A0C] mt-1">
              {submittedRegCode || regCode || 'Confirmed Team'}
            </div>
          </div>
        </div>

        <div className="border-l-2 border-[#E8491D] bg-[#E8491D]/8 px-5 py-4 space-y-2">
          <div className="hn-mono text-[10px] uppercase tracking-[0.18em] text-[#E8491D] font-semibold">
            Need to Submit an Updated PPT?
          </div>
          <p className="text-xs sm:text-sm text-[#2F2C27] leading-relaxed">
            If your team requires an update to the submitted presentation, email the updated PPT along with your <strong>Registration ID</strong>, <strong>Team Name</strong>, <strong>Team Leader Email</strong>, and a brief reason for the update to{' '}
            <a
              href="mailto:awssbgchandigarhuniversity@gmail.com?subject=HACKNOVA%202027%20-%20Updated%20Round%201%20PPT%20Request"
              className="font-semibold text-[#0A0A0C] underline decoration-[#E8491D] underline-offset-2 hover:text-[#E8491D] break-all"
            >
              awssbgchandigarhuniversity@gmail.com
            </a>
            .
          </p>
        </div>

        <div className="flex flex-wrap gap-3 pt-1">
          <Link href="/innovation-challenge-2027" className="hn-btn-outline-light">
            Back to Event Page
          </Link>
          <button type="button" onClick={() => window.print()} className="hn-btn-outline-light">
            Print Receipt
          </button>
        </div>
      </div>
    );
  }

  return (
    <div id="ppt-submission" className="border-t-2 border-[#0A0A0C] bg-[#FAF8F3] p-6 sm:p-8 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#0A0A0C]/12 pb-4">
        <div>
          <div className="hn-mono text-[10px] uppercase tracking-[0.2em] text-[#E8491D] font-medium">
            Round 01 · Deck Upload
          </div>
          <h3 className="hn-display font-semibold text-2xl text-[#0A0A0C] mt-1">
            Presentation Submission
          </h3>
        </div>
        <span className="hn-mono text-[10px] uppercase tracking-[0.14em] px-2.5 py-1 border border-[#0A0A0C]/25 text-[#0A0A0C]">
          {roundStatus.replace('_', ' ')}
        </span>
      </div>

      <p className="text-sm text-[#4A463F] leading-relaxed">
        Upload a <strong className="text-[#0A0A0C]">PPT, PPTX, or PDF</strong> (max {maxFileSizeMb}&nbsp;MB) covering Problem Statement, Proposed Solution, Innovation &amp; Uniqueness, Technology Stack, Implementation Approach, and Expected Impact. <strong className="text-[#0A0A0C]">Note:</strong> submissions are permanently locked once uploaded.
      </p>

      {!submissionsOpen && (
        <div className="border-l-2 border-amber-600 bg-amber-50 px-4 py-3 text-xs text-amber-900">
          Round 01 PPT submissions are currently closed by the organizers.
        </div>
      )}

      {msg && (
        <div
          className={`border-l-2 px-4 py-3 text-xs ${
            msg.type === 'ok'
              ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
              : 'border-red-700 bg-red-50 text-red-900'
          }`}
        >
          {msg.text}
        </div>
      )}

      {submissionsOpen && !locked && (
        <form onSubmit={handleUpload} className="space-y-5">
          {mode === 'lookup' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="ppt-reg-code" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                  Registration ID *
                </label>
                <input
                  id="ppt-reg-code"
                  name="registrationCode"
                  type="text"
                  className="hn-input-light hn-mono uppercase"
                  placeholder="BFT27-00001"
                  value={regCode}
                  onChange={(e) => setRegCode(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="ppt-leader-email" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                  Team Leader Email *
                </label>
                <input
                  id="ppt-leader-email"
                  name="leaderEmail"
                  type="email"
                  className="hn-input-light"
                  placeholder="leader@university.edu"
                  value={leaderEmail}
                  onChange={(e) => setLeaderEmail(e.target.value)}
                />
              </div>
            </div>
          )}

          {/* Drag & Drop Zone */}
          <label
            htmlFor="ppt-file-input"
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              pickFile(e.dataTransfer.files?.[0] || null);
            }}
            className={`block border border-dashed p-7 text-center transition-colors cursor-pointer ${
              dragging
                ? 'border-[#E8491D] bg-[#E8491D]/8'
                : file
                  ? 'border-[#0A0A0C] bg-white'
                  : 'border-[#0A0A0C]/30 bg-white/70 hover:border-[#E8491D]'
            }`}
          >
            <input
              ref={fileInputRef}
              id="ppt-file-input"
              name="presentationFile"
              type="file"
              accept=".ppt,.pptx,.pdf,application/pdf,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation"
              onChange={(e) => pickFile(e.target.files?.[0] || null)}
              className="sr-only"
            />
            {file ? (
              <div className="space-y-1">
                <div className="hn-mono text-[11px] uppercase tracking-[0.16em] text-[#E8491D]">
                  Ready to upload
                </div>
                <div className="hn-display font-semibold text-base text-[#0A0A0C] break-all">
                  {file.name}
                </div>
                <div className="hn-mono text-xs text-[#5C574F]">
                  {(file.size / (1024 * 1024)).toFixed(2)} MB · Click to change file
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="hn-display font-semibold text-base text-[#0A0A0C]">
                  Drop your presentation here, or browse
                </div>
                <div className="hn-mono text-[11px] uppercase tracking-[0.14em] text-[#5C574F]">
                  PPT · PPTX · PDF — Max {maxFileSizeMb}&nbsp;MB
                </div>
              </div>
            )}
          </label>

          {uploading && (
            <div className="space-y-1.5" aria-live="polite">
              <div className="flex justify-between hn-mono text-[11px] uppercase tracking-[0.12em] text-[#3E3B35]">
                <span>Uploading deck...</span>
                <span>{progress}%</span>
              </div>
              <div className="h-1.5 w-full bg-[#0A0A0C]/10 overflow-hidden">
                <div
                  className="h-full bg-[#E8491D] transition-all duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label htmlFor="sub-project-title" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                Project Title
              </label>
              <input
                id="sub-project-title"
                name="projectTitle"
                type="text"
                className="hn-input-light"
                placeholder="e.g. SmartTriage AI"
                maxLength={180}
                value={projectTitle}
                onChange={(e) => setProjectTitle(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="sub-github-url" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                GitHub Repository URL
              </label>
              <input
                id="sub-github-url"
                name="githubUrl"
                type="url"
                className="hn-input-light"
                placeholder="https://github.com/org/repo"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="sub-demo-url" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                Live Demo URL <span className="text-[#8C867C]">(Optional)</span>
              </label>
              <input
                id="sub-demo-url"
                name="demoUrl"
                type="url"
                className="hn-input-light"
                placeholder="https://your-demo.vercel.app"
                value={demoUrl}
                onChange={(e) => setDemoUrl(e.target.value)}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="sub-project-desc" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                Project Description &amp; Tech Stack <span className="text-[#8C867C]">(Optional)</span>
              </label>
              <textarea
                id="sub-project-desc"
                name="projectDescription"
                className="hn-input-light min-h-[78px] resize-y text-sm"
                maxLength={1200}
                placeholder="Brief overview of your solution, technologies used, and key features..."
                value={projectDescription}
                onChange={(e) => setProjectDescription(e.target.value)}
              />
            </div>
          </div>

          {/* MANDATORY AWS TECHNOLOGY INTEGRATION SECTION */}
          <div className="border-t-2 border-[#E8491D] bg-white p-5 sm:p-6 space-y-5">
            <div className="space-y-1">
              <div className="hn-mono text-[10px] uppercase tracking-[0.2em] text-[#E8491D] font-semibold">
                Mandatory · AWS Project Integration
              </div>
              <h4 className="hn-display font-bold text-lg text-[#0A0A0C]">
                AWS Services Integrated in Your Project
              </h4>
              <p className="text-xs text-[#5C574F] leading-relaxed">
                Select at least <strong>one genuine AWS service</strong> powering your project. Do <strong>NOT</strong> paste AWS access keys, secret keys, passwords, or private tokens.
              </p>
            </div>

            <div className="space-y-2.5">
              <span className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35]">
                1. AWS Services Used *
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {IC27_SUGGESTED_AWS_SERVICES.map((svc) => {
                  const checked = awsServices.includes(svc.name);
                  return (
                    <label
                      key={svc.name}
                      className={`flex items-start gap-2.5 p-2.5 border text-xs cursor-pointer transition-colors ${
                        checked ? 'border-[#E8491D] bg-[#E8491D]/8 text-[#0A0A0C]' : 'border-[#0A0A0C]/15 bg-[#FAF8F3] text-[#3E3B35] hover:border-[#0A0A0C]/35'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleAwsService(svc.name)}
                        className="mt-0.5 accent-[#E8491D]"
                      />
                      <span>
                        <strong className="block">{svc.name}</strong>
                        <span className="text-[11px] text-[#5C574F]">{svc.description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <div className="flex gap-2 pt-1">
                <input
                  type="text"
                  className="hn-input-light text-xs flex-1"
                  placeholder="Other AWS service (e.g. Amazon Route 53, AWS Step Functions)"
                  value={customAwsService}
                  onChange={(e) => setCustomAwsService(e.target.value)}
                />
                <button
                  type="button"
                  onClick={addCustomAwsService}
                  className="hn-btn-outline-light !py-2 !px-4 !text-[10px] shrink-0"
                >
                  + Add
                </button>
              </div>
            </div>

            {awsServices.length > 0 && (
              <div className="space-y-2.5">
                <span className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35]">
                  2. Purpose of Each Selected Service *
                </span>
                <div className="space-y-2">
                  {awsServices.map((svc) => (
                    <div key={svc} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <label htmlFor={`aws-purpose-${svc}`} className="font-semibold text-[#0A0A0C]">
                          {svc} *
                        </label>
                        <button
                          type="button"
                          onClick={() => toggleAwsService(svc)}
                          className="hn-mono text-[10px] text-red-700 hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                      <input
                        id={`aws-purpose-${svc}`}
                        type="text"
                        className="hn-input-light text-xs"
                        placeholder={`How does ${svc} contribute to your solution?`}
                        maxLength={400}
                        value={awsPurposes[svc] || ''}
                        onChange={(e) => setAwsPurposes((p) => ({ ...p, [svc]: e.target.value }))}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label htmlFor="aws-explanation" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                3. How AWS Is Integrated Into Your Project *
              </label>
              <textarea
                id="aws-explanation"
                className="hn-input-light min-h-[86px] resize-y text-sm"
                maxLength={2500}
                placeholder="Explain your end-to-end architecture, data flow, and how your application actually calls/uses the selected AWS services..."
                value={awsExplanation}
                onChange={(e) => setAwsExplanation(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="aws-arch-file" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                  4. Architecture Diagram *
                </label>
                <input
                  id="aws-arch-file"
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.pdf"
                  onChange={(e) => pickAwsAsset(e.target.files?.[0] || null, 'arch')}
                  className="block w-full text-xs text-[#3E3B35] file:mr-3 file:py-2 file:px-3 file:border file:border-[#0A0A0C]/25 file:bg-[#FAF8F3] file:text-[#0A0A0C] file:hn-mono file:text-[10px] file:uppercase file:cursor-pointer"
                />
                {archFile && <p className="hn-mono text-[10px] text-emerald-800 mt-1 break-all">✓ {archFile.name}</p>}
              </div>
              <div>
                <label htmlFor="aws-evidence-file" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                  5. Sanitized Evidence *
                </label>
                <input
                  id="aws-evidence-file"
                  type="file"
                  accept=".png,.jpg,.jpeg,.webp,.pdf"
                  onChange={(e) => pickAwsAsset(e.target.files?.[0] || null, 'evidence')}
                  className="block w-full text-xs text-[#3E3B35] file:mr-3 file:py-2 file:px-3 file:border file:border-[#0A0A0C]/25 file:bg-[#FAF8F3] file:text-[#0A0A0C] file:hn-mono file:text-[10px] file:uppercase file:cursor-pointer"
                />
                {evidenceFile && <p className="hn-mono text-[10px] text-emerald-800 mt-1 break-all">✓ {evidenceFile.name}</p>}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label htmlFor="aws-doc-notes" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                  6. Relevant Project Documentation *
                </label>
                <textarea
                  id="aws-doc-notes"
                  className="hn-input-light min-h-[68px] resize-y text-sm"
                  maxLength={1500}
                  placeholder="Reference the slide numbers in your PPT and README sections documenting AWS setup & usage..."
                  value={awsDocumentation}
                  onChange={(e) => setAwsDocumentation(e.target.value)}
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="aws-doc-url" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
                  Documentation Link <span className="text-[#8C867C]">(Optional — e.g. README section URL)</span>
                </label>
                <input
                  id="aws-doc-url"
                  type="url"
                  className="hn-input-light text-xs"
                  placeholder="https://github.com/org/repo#aws-architecture"
                  value={awsDocumentationUrl}
                  onChange={(e) => setAwsDocumentationUrl(e.target.value)}
                />
              </div>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#3E3B35] bg-[#FAF8F3] border border-[#0A0A0C]/15 p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={awsDocsConfirmed}
                onChange={(e) => setAwsDocsConfirmed(e.target.checked)}
                className="mt-0.5 accent-[#E8491D]"
              />
              <span>
                I confirm our PPT and GitHub README include AWS integration details, our evidence is sanitized, and <strong>no AWS secret access keys, passwords, or private tokens</strong> are included anywhere in this submission.
              </span>
            </label>
          </div>

          <div>
            <label htmlFor="ppt-notes" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-1.5">
              Notes for Reviewers <span className="text-[#8C867C]">(Optional)</span>
            </label>
            <textarea
              id="ppt-notes"
              name="notes"
              className="hn-input-light min-h-[68px] resize-y text-sm"
              maxLength={600}
              placeholder="Any setup instructions or judge notes..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {uploading && (
            <div className="space-y-1.5 border border-[#0A0A0C]/15 bg-white p-3">
              <div className="flex items-center justify-between text-[11px] hn-mono text-[#0A0A0C]">
                <span>{uploadStage || 'Uploading...'}</span>
                <span className="font-bold">{progress}%</span>
              </div>
              <div className="h-2 w-full bg-[#E5E2DC] overflow-hidden">
                <div
                  className="h-full bg-[#E8491D] transition-all duration-200"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={uploading || !file}
            className="hn-btn-primary w-full sm:w-auto"
          >
            {uploading ? `Uploading ${progress}%` : uploadedFileName ? 'Replace Round 01 Deck' : 'Upload Round 01 Deck'}
          </button>
        </form>
      )}
    </div>
  );
}

export default function Ic27RegistrationClient() {
  const [viewMode, setViewMode] = useState<'register' | 'ppt'>('register');
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [registrationOpen, setRegistrationOpen] = useState<boolean | null>(null);
  const [pptSubmissionsOpen, setPptSubmissionsOpen] = useState<boolean>(true);
  const [pptMaxFileSizeMb, setPptMaxFileSizeMb] = useState<number>(IC27_EVENT_META.defaultPptMaxFileSizeMb);
  const [loadingSession, setLoadingSession] = useState(true);

  const [teamName, setTeamName] = useState('');
  const [themeId, setThemeId] = useState<ChallengeThemeId>(IC27_CHALLENGE_THEMES[0].id);
  const [projectTitle, setProjectTitle] = useState('');
  const [projectDescription, setProjectDescription] = useState('');
  const [awsAck, setAwsAck] = useState(false);
  const [teamSize, setTeamSize] = useState<TeamSize>(2);
  const [participants, setParticipants] = useState<ParticipantFormState[]>(EMPTY_PARTICIPANTS);

  const [session, setSession] = useState<PublicRegistrationSessionView | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [otpInputs, setOtpInputs] = useState<Record<1 | 2 | 3, string>>({ 1: '', 2: '', 3: '' });
  const [otpBusy, setOtpBusy] = useState<Record<number, boolean>>({});
  const [otpFeedback, setOtpFeedback] = useState<Record<number, { type: 'ok' | 'err'; text: string } | null>>({});
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<PublicConfirmationView | null>(null);
  const [pendingPayment, setPendingPayment] = useState<PublicPaymentOrderView | null>(null);
  const [pollingPayment, setPollingPayment] = useState(false);
  const [couponInput, setCouponInput] = useState('');
  const [couponBusy, setCouponBusy] = useState(false);
  const [couponFeedback, setCouponFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [feeSummary, setFeeSummary] = useState<{
    originalAmountInr: number;
    couponCode: string | null;
    discountAmountInr: number;
    finalAmountInr: number;
  }>({
    originalAmountInr: IC27_EVENT_META.standardFeeInr,
    couponCode: null,
    discountAmountInr: 0,
    finalAmountInr: IC27_EVENT_META.standardFeeInr,
  });
  const finalizeLockRef = useRef(false);
  const checkoutOpenRef = useRef(false);
  const autoSentKeysRef = useRef<Set<string>>(new Set());
  const otpInFlightSlotsRef = useRef<Set<number>>(new Set());
  const lastActivityRef = useRef<number>(0);
  const lastHeartbeatSentRef = useRef<number>(0);
  const expiryTriggeredRef = useRef<boolean>(false);
  const [step3EmailConfirmed, setStep3EmailConfirmed] = useState<Record<number, boolean>>({});
  const emailDebounceTimersRef = useRef<Record<number, number>>({});

  useEffect(() => {
    const timers = emailDebounceTimersRef.current;
    return () => {
      Object.values(timers).forEach((t) => window.clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    if (step === 5 && !confirmation) {
      void loadRazorpayCheckoutScript();
    }
  }, [step, confirmation]);

  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // One-time confirmation view protection:
  // Once a student completes registration, strip query/hash from URL and clear
  // the session cookies whenever they navigate away, close/reload the tab, or
  // restore the page from browser Back/Forward cache (bfcache).
  const hasConfirmation = Boolean(confirmation);
  useEffect(() => {
    if (!hasConfirmation) return;

    if (typeof window !== 'undefined' && (window.location.search || window.location.hash)) {
      window.history.replaceState(null, '', '/innovation-challenge-2027/register');
    }

    const clearConfirmedCookie = () => {
      try {
        void fetch('/api/innovation-challenge-2027/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'clear_confirmed_cookie' }),
          keepalive: true,
        }).catch(() => {});
      } catch {
        // Ignore network errors during unload
      }
    };

    const handlePageHide = () => {
      clearConfirmedCookie();
    };

    const handlePageShow = (evt: PageTransitionEvent) => {
      if (evt.persisted) {
        clearConfirmedCookie();
        setConfirmation(null);
        setSession(null);
        setPendingPayment(null);
        setStep(1);
        setTeamName('');
        setProjectTitle('');
        setProjectDescription('');
        setAwsAck(false);
        setParticipants(EMPTY_PARTICIPANTS);
      }
    };

    const handlePopState = () => {
      clearConfirmedCookie();
      setConfirmation(null);
      setSession(null);
      setPendingPayment(null);
      setStep(1);
    };

    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('popstate', handlePopState);

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('popstate', handlePopState);
      clearConfirmedCookie();
    };
  }, [hasConfirmation]);

  const handleSessionExpired = useCallback((notifyServer: boolean) => {
    if (expiryTriggeredRef.current) return;
    expiryTriggeredRef.current = true;
    setSessionExpired(true);
    setSession(null);
    setPendingPayment(null);
    setOtpInputs({ 1: '', 2: '', 3: '' });
    setOtpFeedback({});
    setCouponInput('');
    setCouponFeedback(null);
    setErrorMsg(null);
    setStep(1);
    autoSentKeysRef.current.clear();
    if (notifyServer) {
      void fetch('/api/innovation-challenge-2027/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'expire' }),
      }).catch(() => {});
    }
  }, []);

  const handleRestartAfterExpiry = useCallback(() => {
    expiryTriggeredRef.current = false;
    lastActivityRef.current = Date.now();
    lastHeartbeatSentRef.current = Date.now();
    setSessionExpired(false);
    setSession(null);
    setPendingPayment(null);
    setErrorMsg(null);
    setTeamName('');
    setProjectTitle('');
    setProjectDescription('');
    setAwsAck(false);
    setParticipants(EMPTY_PARTICIPANTS);
    setStep3EmailConfirmed({});
    setStep(1);
  }, []);

  // 2-minute inactivity timeout for active registration sessions (DRAFT / VERIFYING / unsaved form).
  // Pauses on Confirmation, PPT Submission tab, Registration Closed, and while Razorpay payment is open/pending.
  useEffect(() => {
    const isActiveRegistration =
      viewMode === 'register' &&
      !loadingSession &&
      !sessionExpired &&
      !confirmation &&
      registrationOpen !== false &&
      !checkoutOpenRef.current &&
      (!session || session.status === 'DRAFT' || session.status === 'VERIFYING');

    if (!isActiveRegistration) return;

    const INACTIVITY_MS = 2 * 60 * 1000;
    const HEARTBEAT_MS = 30 * 1000;
    if (lastActivityRef.current === 0) {
      lastActivityRef.current = Date.now();
    }
    lastHeartbeatSentRef.current = Date.now();
    let dirtySinceHeartbeat = false;

    const markActivity = () => {
      lastActivityRef.current = Date.now();
      dirtySinceHeartbeat = true;
    };

    const events: Array<keyof WindowEventMap> = [
      'keydown',
      'input',
      'pointerdown',
      'mousedown',
      'change',
      'submit',
      'touchstart',
      'scroll',
    ];
    for (const evt of events) {
      window.addEventListener(evt, markActivity, { passive: true });
    }

    const timer = window.setInterval(() => {
      if (checkoutOpenRef.current) {
        lastActivityRef.current = Date.now();
        return;
      }
      const now = Date.now();
      if (now - lastActivityRef.current >= INACTIVITY_MS) {
        handleSessionExpired(true);
        return;
      }
      if (
        session &&
        (session.status === 'DRAFT' || session.status === 'VERIFYING') &&
        dirtySinceHeartbeat &&
        now - lastHeartbeatSentRef.current >= HEARTBEAT_MS
      ) {
        dirtySinceHeartbeat = false;
        lastHeartbeatSentRef.current = now;
        void fetch('/api/innovation-challenge-2027/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'heartbeat', registrationId: session.registrationId }),
        })
          .then(async (res) => {
            if (res.status === 401) {
              const data = await res.json().catch(() => ({}));
              if (data?.code === 'SESSION_EXPIRED') {
                handleSessionExpired(false);
              }
            }
          })
          .catch(() => {});
      }
    }, 2000);

    return () => {
      window.clearInterval(timer);
      for (const evt of events) {
        window.removeEventListener(evt, markActivity);
      }
    };
  }, [viewMode, loadingSession, sessionExpired, confirmation, registrationOpen, session, handleSessionExpired]);

  const hydrateFromSession = useCallback((s: PublicRegistrationSessionView) => {
    const resolvedSize: TeamSize = s.teamSize === 2 ? 2 : s.participants.length === 2 ? 2 : 3;
    const canonical = resolveCanonicalThemeId(s.themeId) || IC27_CHALLENGE_THEMES[0].id;
    setSession(s);
    setTeamName(s.teamName);
    setTeamSize(resolvedSize);
    setThemeId(canonical);
    setProjectTitle(s.projectTitle || '');
    setProjectDescription(s.projectDescription || '');
    if (s.awsIntegrationAcknowledged) setAwsAck(true);
    setParticipants((prev) =>
      EMPTY_PARTICIPANTS.map((empty) => {
        const match = s.participants.find((p) => p.slot === empty.slot);
        if (match) {
          return {
            slot: match.slot,
            fullName: match.fullName,
            email: match.email,
            college: match.college,
            course: match.course,
            academicYear: match.academicYear,
            mobile: match.mobile,
          };
        }
        return prev.find((p) => p.slot === empty.slot) || empty;
      })
    );
    if (s.feePreview) {
      setFeeSummary({
        originalAmountInr: s.feePreview.originalAmountInr,
        couponCode: s.feePreview.couponCode,
        discountAmountInr: s.feePreview.discountAmountInr,
        finalAmountInr: s.feePreview.finalAmountInr,
      });
    } else {
      setFeeSummary({
        originalAmountInr: IC27_EVENT_META.standardFeeInr,
        couponCode: null,
        discountAmountInr: 0,
        finalAmountInr: IC27_EVENT_META.standardFeeInr,
      });
    }
  }, []);

  useEffect(() => {
    const wantsPptHash = typeof window !== 'undefined' && window.location.hash === '#ppt-submission';
    const urlThemeParam =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('theme') : null;
    const preselectedTheme = urlThemeParam ? resolveCanonicalThemeId(urlThemeParam) : null;

    let active = true;
    const fetchJsonWithTimeout = async (url: string, timeoutMs = 6000) => {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), timeoutMs);
      try {
        const r = await fetch(url, { cache: 'no-store', signal: controller.signal });
        const json = await r.json().catch(() => null);
        return { status: r.status, ok: r.ok, data: json };
      } catch {
        return { status: 0, ok: false, data: null };
      } finally {
        window.clearTimeout(timer);
      }
    };

    // Safety net: never leave the student stuck on "Loading registration session..."
    const unblockTimer = window.setTimeout(() => {
      if (active) {
        setRegistrationOpen((prev) => (prev === null ? true : prev));
        setLoadingSession(false);
      }
    }, 6500);

    // Fetch public config and session independently so neither blocks the other
    fetchJsonWithTimeout('/api/innovation-challenge-2027/public-status', 6000)
      .then((res) => {
        if (!active) return;
        const statusData = res.ok ? res.data : null;
        if (wantsPptHash) setViewMode('ppt');
        if (preselectedTheme) setThemeId(preselectedTheme);
        if (statusData) {
          setRegistrationOpen(typeof statusData.registrationOpen === 'boolean' ? statusData.registrationOpen : true);
          if (typeof statusData.pptSubmissionsOpen === 'boolean') setPptSubmissionsOpen(statusData.pptSubmissionsOpen);
          if (typeof statusData.pptMaxFileSizeMb === 'number' && statusData.pptMaxFileSizeMb >= 1) {
            setPptMaxFileSizeMb(statusData.pptMaxFileSizeMb);
          }
        } else {
          setRegistrationOpen((prev) => (prev === null ? true : prev));
        }
      });

    fetchJsonWithTimeout('/api/innovation-challenge-2027/session', 6000)
      .then((res) => {
        if (!active) return;
        if (res.status === 401 && res.data?.code === 'SESSION_EXPIRED') {
          handleSessionExpired(false);
          return;
        }
        const sessionData = res.ok ? res.data : null;
        const s = sessionData?.session as PublicRegistrationSessionView | null;
        // Safety guard: never restore a CONFIRMED success screen from session fetch
        if (s && s.status !== 'CONFIRMED') {
          hydrateFromSession(s);
          if (s.allEmailsVerified) {
            setStep(5);
          } else {
            setStep(4);
          }
        }
      })
      .finally(() => {
        window.clearTimeout(unblockTimer);
        if (active) {
          setRegistrationOpen((prev) => (prev === null ? true : prev));
          setLoadingSession(false);
        }
      });

    return () => {
      active = false;
      window.clearTimeout(unblockTimer);
    };
  }, [hydrateFromSession, handleSessionExpired]);

  function updateParticipant(slot: 1 | 2 | 3, field: keyof ParticipantFormState, value: string) {
    setParticipants((prev) => prev.map((p) => (p.slot === slot ? { ...p, [field]: value } : p)));
  }

  const activeParticipants = useMemo(
    () => participants.filter((p) => p.slot <= teamSize),
    [participants, teamSize]
  );

  function validateStep1(): string | null {
    if (teamName.trim().length < 2) return 'Please enter a team name (at least 2 characters).';
    if (!getThemeById(themeId)) return 'Please select a challenge theme.';
    if (!awsAck) return 'Please acknowledge the mandatory AWS Technology Integration requirement before continuing.';
    return null;
  }

  function validateStep3(): string | null {
    const emailSet = new Set<string>();
    for (const p of activeParticipants) {
      if (p.fullName.trim().length < 2) return `Participant ${p.slot}: full name is required.`;
      const mail = p.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
        return `Participant ${p.slot}: enter a valid email address.`;
      }
      if (emailSet.has(mail)) return 'Each participant must provide a unique email address.';
      emailSet.add(mail);
      if (p.college.trim().length < 2) return `Participant ${p.slot}: college/university is required.`;
      if (p.course.trim().length < 2) return `Participant ${p.slot}: course is required.`;
      const digits = p.mobile.replace(/\D/g, '');
      if (p.slot === 1 && (digits.length < 10 || digits.length > 15)) {
        return 'Participant 1 (Team Leader): enter a valid 10–15 digit mobile number.';
      }
      if (p.slot !== 1 && digits.length > 0 && (digits.length < 10 || digits.length > 15)) {
        return `Participant ${p.slot}: mobile number must be 10–15 digits if provided.`;
      }
    }
    return null;
  }

  async function handleSaveDraftAndVerifyStep() {
    setErrorMsg(null);
    const err1 = validateStep1();
    if (err1) {
      setErrorMsg(err1);
      setStep(1);
      return;
    }
    const err3 = validateStep3();
    if (err3) {
      setErrorMsg(err3);
      return;
    }
    setSubmitting(true);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch('/api/innovation-challenge-2027/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          registrationId: session?.registrationId || undefined,
          teamName: teamName.trim(),
          teamSize,
          themeId,
          projectTitle: projectTitle.trim(),
          projectDescription: projectDescription.trim(),
          awsIntegrationAcknowledged: awsAck,
          participants: activeParticipants,
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 && data?.code === 'SESSION_EXPIRED') {
          handleSessionExpired(false);
          return;
        }
        setErrorMsg(data.error || 'Could not save registration details.');
        return;
      }
      hydrateFromSession(data.session);
      setStep(4);
      setOtpFeedback({});
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setErrorMsg('Request timed out while saving. Your entered details are preserved — please retry.');
      } else {
        setErrorMsg('Network error while saving registration details. Your entered details are preserved.');
      }
    } finally {
      window.clearTimeout(timeoutId);
      setSubmitting(false);
    }
  }

  const handleSendOtp = useCallback(
    async (slot: 1 | 2 | 3, opts?: { auto?: boolean; targetSession?: PublicRegistrationSessionView }) => {
      const activeSession = opts?.targetSession || session;
      if (!activeSession) return;
      if (otpInFlightSlotsRef.current.has(slot)) return;
      otpInFlightSlotsRef.current.add(slot);

      const p = activeSession.participants.find((item) => item.slot === slot);
      const emailKey = p ? `${activeSession.registrationId}:${slot}:${p.email.trim().toLowerCase()}` : '';
      if (emailKey) {
        autoSentKeysRef.current.add(emailKey);
        try {
          window.sessionStorage.setItem(`ic27_otp_sent_${emailKey}`, '1');
        } catch {
          // Ignore storage unavailability (server enforces rate limit authoritatively)
        }
      }

      setOtpBusy((b) => ({ ...b, [slot]: true }));
      setOtpFeedback((f) => ({
        ...f,
        [slot]: opts?.auto
          ? { type: 'ok', text: `Sending verification code automatically to ${p?.email || 'your email'}...` }
          : null,
      }));
      if (!opts?.auto) setErrorMsg(null);
      try {
        const res = await fetch('/api/innovation-challenge-2027/otp/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ registrationId: activeSession.registrationId, slot }),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 401 && data?.code === 'SESSION_EXPIRED') {
            handleSessionExpired(false);
            return;
          }
          setOtpFeedback((f) => ({
            ...f,
            [slot]: { type: 'err', text: data.error || 'Failed to send code.' },
          }));
          if (data.session) hydrateFromSession(data.session);
          return;
        }
        if (data.session) hydrateFromSession(data.session);
        const remaining = typeof data.sendsRemaining === 'number' ? data.sendsRemaining : undefined;
        const maxSends = typeof data.maxSends === 'number' ? data.maxSends : 3;
        setOtpFeedback((f) => ({
          ...f,
          [slot]: {
            type: 'ok',
            text: `6-digit verification code sent${p?.email ? ` to ${p.email}` : ''}. Valid for 5 minutes.${
              remaining !== undefined ? ` (${remaining} of ${maxSends} resend${remaining === 1 ? '' : 's'} left in 15 min)` : ''
            }`,
          },
        }));
      } catch {
        // Allow retry on transient network error
        if (emailKey) {
          autoSentKeysRef.current.delete(emailKey);
          try {
            window.sessionStorage.removeItem(`ic27_otp_sent_${emailKey}`);
          } catch {
            // Ignore
          }
        }
        setOtpFeedback((f) => ({ ...f, [slot]: { type: 'err', text: 'Network error sending code. Please use Retry below.' } }));
      } finally {
        otpInFlightSlotsRef.current.delete(slot);
        setOtpBusy((b) => ({ ...b, [slot]: false }));
      }
    },
    [session, hydrateFromSession, handleSessionExpired]
  );

  // Automatically send the first OTP when entering Step 04 for each unverified email.
  // Deferred slightly and strictly guarded by server `otpSent`, ref, and sessionStorage
  // so rerenders, React StrictMode double-effects, and page refreshes never send duplicates.
  useEffect(() => {
    if (step !== 4 || !session || viewMode !== 'register') return;
    if (['CONFIRMED', 'WAITLISTED', 'REJECTED', 'PAYMENT_PENDING'].includes(session.status)) return;

    const now = Date.now();
    const pendingSlots: Array<1 | 2 | 3> = [];
    for (const p of session.participants) {
      if (p.emailVerified || p.otpSent) continue;
      const sendsRemaining = typeof p.otpSendsRemaining === 'number' ? p.otpSendsRemaining : 3;
      if (sendsRemaining <= 0) continue;
      const cooldownMs = p.resendAvailableAt ? new Date(p.resendAvailableAt).getTime() : 0;
      if (cooldownMs > now) continue;

      const emailKey = `${session.registrationId}:${p.slot}:${p.email.trim().toLowerCase()}`;
      if (autoSentKeysRef.current.has(emailKey) || otpInFlightSlotsRef.current.has(p.slot)) continue;
      let alreadyInStorage = false;
      try {
        alreadyInStorage = window.sessionStorage.getItem(`ic27_otp_sent_${emailKey}`) === '1';
      } catch {
        alreadyInStorage = false;
      }
      if (alreadyInStorage) continue;
      pendingSlots.push(p.slot);
    }

    if (pendingSlots.length === 0) return;
    const timer = window.setTimeout(() => {
      for (const slot of pendingSlots) {
        void handleSendOtp(slot, { auto: true, targetSession: session });
      }
    }, 80);

    return () => {
      window.clearTimeout(timer);
    };
  }, [step, session, viewMode, handleSendOtp]);

  async function handleVerifyOtp(slot: 1 | 2 | 3) {
    if (!session) return;
    const otp = (otpInputs[slot] || '').trim();
    if (!/^\d{6}$/.test(otp)) {
      setOtpFeedback((f) => ({ ...f, [slot]: { type: 'err', text: 'Enter all 6 digits of your OTP.' } }));
      return;
    }
    setOtpBusy((b) => ({ ...b, [slot]: true }));
    setOtpFeedback((f) => ({ ...f, [slot]: null }));
    try {
      const res = await fetch('/api/innovation-challenge-2027/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registrationId: session.registrationId, slot, otp }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 && data?.code === 'SESSION_EXPIRED') {
          handleSessionExpired(false);
          return;
        }
        setOtpFeedback((f) => ({ ...f, [slot]: { type: 'err', text: data.error || 'Verification failed.' } }));
        return;
      }
      if (data.session) hydrateFromSession(data.session);
      setOtpInputs((prev) => ({ ...prev, [slot]: '' }));
      setOtpFeedback((f) => ({ ...f, [slot]: { type: 'ok', text: 'Email verified.' } }));
    } catch {
      setOtpFeedback((f) => ({ ...f, [slot]: { type: 'err', text: 'Network error verifying code.' } }));
    } finally {
      setOtpBusy((b) => ({ ...b, [slot]: false }));
    }
  }

  async function pollAuthoritativePaymentStatus(registrationId: string) {
    setPollingPayment(true);
    setErrorMsg(null);
    let attempts = 0;
    while (attempts < 8) {
      attempts++;
      try {
        const res = await fetch(
          `/api/innovation-challenge-2027/payment-status?registrationId=${encodeURIComponent(registrationId)}`,
          { cache: 'no-store' }
        );
        const data = await res.json();
        if (res.ok && data.state === 'CONFIRMED' && data.confirmation) {
          setConfirmation(data.confirmation);
          setPendingPayment(null);
          setPollingPayment(false);
          return;
        }
        if (res.ok && data.paymentStatus === 'FAILED') {
          setErrorMsg('Payment was not completed. Please retry to confirm your registration.');
          setPollingPayment(false);
          return;
        }
      } catch {
        // retry silently
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    setPollingPayment(false);
    setErrorMsg('Payment verification is in progress. Refresh or check your email shortly.');
  }

  async function openRazorpayCheckout(payment: PublicPaymentOrderView, registrationId: string) {
    if (checkoutOpenRef.current) return;
    const publicKeyId = payment.keyId || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    if (!payment.orderId || !publicKeyId || !payment.amountPaise) {
      setErrorMsg('Payment configuration is incomplete. Please contact the organizers.');
      return;
    }
    checkoutOpenRef.current = true;
    const loaded = await loadRazorpayCheckoutScript();
    if (!loaded || !window.Razorpay) {
      checkoutOpenRef.current = false;
      setErrorMsg('Unable to load Razorpay Checkout (checkout.js). Check your connection or ad-blocker and retry.');
      return;
    }
    try {
      const rzp = new window.Razorpay({
        key: publicKeyId,
        amount: payment.amountPaise,
        currency: payment.currency || 'INR',
        name: IC27_EVENT_META.brandName,
        description: `Team Registration (${payment.registrationCode})`,
        order_id: payment.orderId,
        prefill: payment.prefill,
        theme: { color: '#E8491D' },
        handler: async (response: Record<string, unknown>) => {
          checkoutOpenRef.current = false;
          setPollingPayment(true);
          setErrorMsg(null);
          try {
            const verifyRes = await fetch('/api/innovation-challenge-2027/payment/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                registrationId,
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok) {
              setErrorMsg(verifyData.error || 'Payment signature verification failed. Please retry.');
              setPollingPayment(false);
              return;
            }
            if (verifyData.state === 'CONFIRMED' && verifyData.confirmation) {
              setConfirmation(verifyData.confirmation);
              setPendingPayment(null);
              setPollingPayment(false);
              return;
            }
            await pollAuthoritativePaymentStatus(registrationId);
          } catch {
            setPollingPayment(false);
            setErrorMsg('Network error verifying payment. Please click Check Status below.');
          }
        },
        modal: {
          ondismiss: () => {
            checkoutOpenRef.current = false;
            setErrorMsg('Payment cancelled before completion. You can retry below.');
          },
        },
      });
      rzp.on('payment.failed', (resp: Record<string, unknown>) => {
        checkoutOpenRef.current = false;
        const errObj =
          resp && typeof resp.error === 'object' && resp.error !== null
            ? (resp.error as { description?: string })
            : null;
        setErrorMsg(errObj?.description || 'Payment failed. Please retry with another method.');
      });
      rzp.open();
    } catch {
      checkoutOpenRef.current = false;
      setErrorMsg('Could not open the Razorpay payment window. Please retry.');
    }
  }

  async function handleApplyCoupon(codeOverride?: string) {
    if (!session) return;
    const code = (codeOverride !== undefined ? codeOverride : couponInput).trim().toUpperCase();
    setCouponBusy(true);
    setCouponFeedback(null);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/innovation-challenge-2027/coupon/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ registrationId: session.registrationId, couponCode: code }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCouponFeedback({ type: 'err', text: data.error || 'Could not apply coupon code.' });
        return;
      }
      setFeeSummary({
        originalAmountInr: Number(data.originalAmountInr ?? IC27_EVENT_META.standardFeeInr),
        couponCode: data.couponCode || null,
        discountAmountInr: Number(data.discountAmountInr ?? 0),
        finalAmountInr: Number(data.finalAmountInr ?? IC27_EVENT_META.standardFeeInr),
      });
      if (!code) setCouponInput('');
      setCouponFeedback({ type: 'ok', text: data.message || 'Pricing updated.' });
    } catch {
      setCouponFeedback({ type: 'err', text: 'Network error validating coupon.' });
    } finally {
      setCouponBusy(false);
    }
  }

  async function handleFinalizeRegistration() {
    if (finalizeLockRef.current || submitting) return;
    if (!session || !session.allEmailsVerified) {
      setErrorMsg(`All ${teamSize} team participants must complete email OTP verification first.`);
      return;
    }
    finalizeLockRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/innovation-challenge-2027/finalize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          registrationId: session.registrationId,
          couponCode: feeSummary.couponCode || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401 && data?.code === 'SESSION_EXPIRED') {
          handleSessionExpired(false);
          return;
        }
        setErrorMsg(data.error || 'Could not complete registration.');
        return;
      }
      if (data.state === 'CONFIRMED' && data.confirmation) {
        setConfirmation(data.confirmation);
        setPendingPayment(null);
        return;
      }
      if (data.state === 'PAYMENT_REQUIRED' && data.payment) {
        setPendingPayment(data.payment);
        if (data.payment.mode === 'UNCONFIGURED') {
          setErrorMsg(data.payment.message || 'Online payment gateway is pending activation.');
          return;
        }
        if (data.payment.orderId) {
          await openRazorpayCheckout(data.payment, session.registrationId);
        } else {
          setErrorMsg('Payment order could not be initialized. Please retry.');
        }
      }
    } catch {
      setErrorMsg('Network error finalizing registration. Please try again.');
    } finally {
      finalizeLockRef.current = false;
      setSubmitting(false);
    }
  }

  const allVerified = useMemo(() => Boolean(session && session.allEmailsVerified), [session]);
  const selectedTheme = getThemeById(themeId) || IC27_CHALLENGE_THEMES[0];
  const verifiedSlots = session ? session.participants.filter((p) => p.emailVerified).length : 0;

  const sideImagePath =
    viewMode === 'ppt' ? '/images/ic27/team-presentation.jpg' : selectedTheme.imagePath;
  const sideImageAlt =
    viewMode === 'ppt'
      ? 'Team presenting Round 01 prototype deck'
      : selectedTheme.imageAlt;

  return (
    <div className="min-h-screen bg-[#F2EEE6] text-[#0A0A0C]">
      <Ic27Navbar registrationPage />

      <div className="pt-[72px] grid grid-cols-1 lg:grid-cols-12 min-h-[100svh]">
        {/* =============================================================== */}
        {/* LEFT STICKY EDITORIAL SIDEBAR (OBSIDIAN INK)                     */}
        {/* =============================================================== */}
        <aside className="lg:col-span-5 bg-[#0A0A0C] text-[#F2EEE6] lg:sticky lg:top-[72px] lg:h-[calc(100svh-72px)] flex flex-col justify-between overflow-hidden border-b lg:border-b-0 lg:border-r border-[#F2EEE6]/12">
          {/* Dynamic Contextual Artwork */}
          <div className="relative h-44 sm:h-56 lg:flex-1 lg:min-h-[240px] overflow-hidden bg-[#131317]">
            <img
              key={sideImagePath}
              src={sideImagePath}
              alt={sideImageAlt}
              className="h-full w-full object-cover object-center opacity-85 hn-step-in"
            />
            <div
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(180deg, rgba(10,10,12,0.22) 0%, rgba(10,10,12,0.58) 52%, rgba(10,10,12,0.94) 100%)',
              }}
            />
            <div className="absolute bottom-5 left-6 right-6 sm:left-8 sm:right-8">
              <div className="hn-mono text-[10px] uppercase tracking-[0.2em] text-[#E8491D]">
                {viewMode === 'ppt' ? 'Round 01 · Deck Submission' : `Track ${selectedTheme.code} / 06`}
              </div>
              <div className="hn-display font-semibold text-xl sm:text-2xl text-[#F2EEE6] mt-1 leading-tight">
                {viewMode === 'ppt' ? 'PPT Submission Portal' : selectedTheme.name}
              </div>
            </div>
          </div>

          {/* Live Registration Summary Ledger */}
          <div className="p-6 sm:p-8 space-y-5 bg-[#0A0A0C]">
            <div className="hidden lg:block space-y-2 pb-5 border-b border-[#F2EEE6]/12">
              <div className="hn-mono text-[10px] uppercase tracking-[0.2em] text-[#9C978D]">
                {IC27_EVENT_META.tagline}
              </div>
              <p className="text-sm text-[#B8B3AA] leading-relaxed">
                Presented by {IC27_EVENT_META.organizer}.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4 text-xs">
              <div>
                <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#9C978D]">Team</div>
                <div className="hn-display font-semibold text-sm text-[#F2EEE6] mt-0.5 truncate">
                  {confirmation?.teamName || teamName.trim() || '—'}
                </div>
              </div>
              <div>
                <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#9C978D]">Team Size</div>
                <div className="hn-display font-semibold text-sm text-[#F2EEE6] mt-0.5">
                  {confirmation?.teamSize || session?.teamSize || teamSize} Members
                </div>
              </div>
              <div>
                <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#9C978D]">Fee / Team</div>
                <div className="hn-mono font-semibold text-sm text-[#E8491D] mt-0.5">
                  ₹{feeSummary.finalAmountInr}{' '}
                  {feeSummary.couponCode && (
                    <span className="text-[10px] text-emerald-400">({feeSummary.couponCode})</span>
                  )}
                </div>
              </div>
              <div>
                <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#9C978D]">OTP Status</div>
                <div className="flex items-center gap-1.5 mt-1.5">
                  {Array.from({ length: confirmation?.teamSize || session?.teamSize || teamSize }, (_, i) => {
                    const done = confirmation ? true : i < verifiedSlots;
                    return (
                      <span
                        key={i}
                        className={`h-2 w-6 ${done ? 'bg-emerald-500' : 'bg-[#F2EEE6]/20'}`}
                        aria-label={done ? `Member ${i + 1} verified` : `Member ${i + 1} pending`}
                      />
                    );
                  })}
                  <span className="hn-mono text-[10px] text-[#9C978D] ml-1">
                    {confirmation ? `${confirmation.teamSize}/${confirmation.teamSize}` : `${verifiedSlots}/${session?.teamSize || teamSize}`}
                  </span>
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-[#F2EEE6]/12 flex items-center justify-between hn-mono text-[10px] uppercase tracking-[0.14em] text-[#9C978D]">
              <Link href="/innovation-challenge-2027" className="hover:text-[#F2EEE6] transition-colors">
                &larr; Back to Event
              </Link>
              <span>Round 01 &rarr; Round 02</span>
            </div>
          </div>
        </aside>

        {/* =============================================================== */}
        {/* RIGHT WORKSPACE (WARM ARCHITECTURAL BONE)                        */}
        {/* =============================================================== */}
        <section aria-label="Registration workspace" className="lg:col-span-7 px-5 sm:px-10 lg:px-14 py-10 sm:py-14">
          <div className="max-w-2xl mx-auto space-y-8">
            {/* Mode Switcher */}
            {!confirmation && (
              <div className="flex flex-wrap items-center gap-6 border-b border-[#0A0A0C]/14 pb-4">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setViewMode('register');
                  }}
                  className={`hn-mono text-xs uppercase tracking-[0.16em] pb-2 -mb-[17px] border-b-2 transition-colors cursor-pointer ${
                    viewMode === 'register'
                      ? 'border-[#E8491D] text-[#0A0A0C] font-semibold'
                      : 'border-transparent text-[#5C574F] hover:text-[#0A0A0C]'
                  }`}
                >
                  Team Registration
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setViewMode('ppt');
                  }}
                  className={`hn-mono text-xs uppercase tracking-[0.16em] pb-2 -mb-[17px] border-b-2 transition-colors cursor-pointer ${
                    viewMode === 'ppt'
                      ? 'border-[#E8491D] text-[#0A0A0C] font-semibold'
                      : 'border-transparent text-[#5C574F] hover:text-[#0A0A0C]'
                  }`}
                >
                  Returning Team: Submit PPT
                </button>
              </div>
            )}

            {/* Returning Team PPT Mode */}
            {viewMode === 'ppt' && !confirmation && (
              <div className="hn-step-in space-y-6">
                <div>
                  <h1 className="hn-display font-bold text-3xl sm:text-4xl tracking-[-0.03em] text-[#0A0A0C]">
                    Submit Round 01 Deck
                  </h1>
                  <p className="text-sm text-[#5C574F] mt-2">
                    Already confirmed? Upload or update your presentation using your Registration ID and Team Leader email.
                  </p>
                </div>
                <Round1PptUploader
                  mode="lookup"
                  maxFileSizeMb={pptMaxFileSizeMb}
                  submissionsOpen={pptSubmissionsOpen}
                />
              </div>
            )}

            {/* Loading Skeleton */}
            {viewMode === 'register' && loadingSession && (
              <div className="space-y-6 py-4" aria-busy="true" aria-label="Loading registration session">
                <div className="grid grid-cols-5 gap-2 border-b border-[#0A0A0C]/10 pb-3">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <div key={n} className="h-4 bg-[#0A0A0C]/8 animate-pulse rounded" />
                  ))}
                </div>
                <div className="space-y-3">
                  <div className="h-8 w-64 bg-[#0A0A0C]/8 animate-pulse rounded" />
                  <div className="h-4 w-96 max-w-full bg-[#0A0A0C]/6 animate-pulse rounded" />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {[1, 2, 3, 4].map((n) => (
                    <div key={n} className="h-12 bg-[#0A0A0C]/6 animate-pulse rounded" />
                  ))}
                </div>
                <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">
                  Checking active session...
                </div>
              </div>
            )}

            {/* Session Expired */}
            {viewMode === 'register' && !loadingSession && sessionExpired && !confirmation && (
              <div className="border-t-2 border-[#E8491D] bg-[#FAF8F3] p-8 sm:p-10 space-y-5" role="alert">
                <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D] font-semibold">
                  Inactivity Timeout
                </div>
                <h1 className="hn-display font-bold text-3xl tracking-[-0.02em] text-[#0A0A0C]">
                  Session Expired – Please Start Again
                </h1>
                <p className="text-sm text-[#5C574F] max-w-xl leading-relaxed">
                  For your security, your registration session expired after 2 minutes of inactivity and your temporary session token has been invalidated. Please start a fresh registration to continue.
                </p>
                <div className="flex flex-wrap gap-3 pt-1">
                  <button
                    type="button"
                    onClick={handleRestartAfterExpiry}
                    className="hn-btn-primary"
                  >
                    Start Again &rarr;
                  </button>
                  <Link href="/innovation-challenge-2027" className="hn-btn-outline-light">
                    &larr; Return Home
                  </Link>
                </div>
              </div>
            )}

            {/* Closed */}
            {viewMode === 'register' && !loadingSession && !sessionExpired && registrationOpen === false && !confirmation && (
              <div className="border-t-2 border-[#E8491D] bg-[#FAF8F3] p-10 space-y-4">
                <h1 className="hn-display font-bold text-3xl text-[#0A0A0C]">Registration Closed</h1>
                <p className="text-sm text-[#5C574F]">
                  Registrations for {IC27_EVENT_META.brandName} are currently closed by the organizers.
                </p>
                <Link href="/innovation-challenge-2027" className="hn-btn-outline-light">
                  &larr; Return Home
                </Link>
              </div>
            )}

            {/* Confirmation Screen + Integrated Round 01 Upload */}
            {!loadingSession && confirmation && (
              <div className="hn-confirm-pop space-y-8">
                <div className="border-t-2 border-emerald-700 bg-[#FAF8F3] p-7 sm:p-10 space-y-7">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#0A0A0C]/12 pb-6">
                    <div>
                      <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-emerald-800 font-semibold">
                        ✓ Registration Confirmed
                      </div>
                      <h1 className="hn-display font-bold text-3xl text-[#0A0A0C] mt-1">
                        {confirmation.teamName}
                      </h1>
                    </div>
                    <div className="bg-[#0A0A0C] text-[#F2EEE6] px-4 py-2.5">
                      <div className="hn-mono text-[9px] uppercase tracking-[0.2em] text-[#9C978D]">
                        Registration ID
                      </div>
                      <div className="hn-mono text-base sm:text-lg font-semibold text-[#E8491D]">
                        {confirmation.registrationCode}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 text-sm">
                    <div>
                      <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">Theme</div>
                      <div className="font-semibold text-[#0A0A0C] mt-1">{confirmation.themeName}</div>
                    </div>
                    <div>
                      <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">Team Size</div>
                      <div className="font-semibold text-[#0A0A0C] mt-1">{confirmation.teamSize} Members</div>
                    </div>
                    <div>
                      <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">Event</div>
                      <div className="font-semibold text-[#0A0A0C] mt-1">{IC27_EVENT_META.brandName}</div>
                    </div>
                  </div>

                  <div className="divide-y divide-[#0A0A0C]/12 border-t border-b border-[#0A0A0C]/12">
                    {confirmation.participants.map((p) => (
                      <div key={p.slot} className="py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                        <div>
                          <span className="font-semibold text-[#0A0A0C]">{p.fullName}</span>
                          <span className="ml-2 hn-mono text-[10px] uppercase tracking-[0.12em] text-[#E8491D]">
                            {p.role === 'LEADER' ? 'Leader' : `Member ${p.slot}`}
                          </span>
                        </div>
                        <span className="text-xs text-[#5C574F]">{p.college}</span>
                      </div>
                    ))}
                  </div>

                  <p className="text-xs sm:text-sm text-[#4A463F] leading-relaxed">
                    {confirmation.round1Status !== 'NOT_SUBMITTED' || confirmation.pptFileName
                      ? 'A confirmation email has been dispatched to the Team Leader. Your Round 01 presentation has been submitted and permanently locked below.'
                      : 'A confirmation email has been dispatched to the Team Leader. Upload your Round 01 presentation deck below — only shortlisted teams advance to Round 02 (Final Round).'}
                  </p>

                  <div className="flex flex-wrap gap-3">
                    <Link
                      href="/innovation-challenge-2027"
                      onClick={() => {
                        void fetch('/api/innovation-challenge-2027/session', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ action: 'clear_confirmed_cookie' }),
                          keepalive: true,
                        }).catch(() => {});
                      }}
                      className="hn-btn-outline-light"
                    >
                      Back to Event Page
                    </Link>
                    <button type="button" onClick={() => window.print()} className="hn-btn-outline-light">
                      Print Summary
                    </button>
                  </div>
                </div>

                <Round1PptUploader
                  mode="session"
                  registrationId={session?.registrationId}
                  initialCode={confirmation.registrationCode}
                  initialFileName={confirmation.pptFileName}
                  initialProjectTitle={confirmation.projectTitle}
                  initialSubmittedAt={confirmation.pptSubmittedAt}
                  initialRound1Status={confirmation.round1Status}
                  maxFileSizeMb={pptMaxFileSizeMb}
                  submissionsOpen={pptSubmissionsOpen}
                  onUploaded={(fn, ts, st, pt) => {
                    setConfirmation((prev) =>
                      prev
                        ? {
                            ...prev,
                            pptFileName: fn,
                            pptSubmittedAt: ts,
                            round1Status: st as PublicConfirmationView['round1Status'],
                            projectTitle: pt || prev.projectTitle,
                          }
                        : prev
                    );
                  }}
                />
              </div>
            )}

            {/* Active 5-Step Registration Flow */}
            {viewMode === 'register' && !loadingSession && !sessionExpired && registrationOpen !== false && !confirmation && (
              <div className="space-y-8">
                {/* Step Progress Rail */}
                <nav aria-label="Registration steps" className="grid grid-cols-5 border-b border-[#0A0A0C]/14 gap-2">
                  {STEPS.map((s) => {
                    const active = step === s.num;
                    const done = (s.num === 1 && teamName.trim().length >= 2 && step > 1) || (s.num < step && s.num !== 1) || (s.num === 4 && allVerified);
                    return (
                      <button
                        key={s.num}
                        type="button"
                        disabled={
                          pendingPayment !== null ||
                          (s.num === 4 && !session) ||
                          (s.num === 5 && !allVerified)
                        }
                        onClick={() => {
                          setErrorMsg(null);
                          if (s.num === 1) {
                            setStep(1);
                            return;
                          }
                          if (s.num <= 3) {
                            const err1 = validateStep1();
                            if (err1) {
                              setErrorMsg(err1);
                              setStep(1);
                              return;
                            }
                            setStep(s.num);
                            return;
                          }
                          if ((s.num === 4 && session) || (s.num === 5 && allVerified)) setStep(s.num);
                        }}
                        className={`text-left pb-3 pt-1 border-b-2 -mb-[1px] flex flex-col justify-start transition-colors disabled:opacity-40 cursor-pointer ${
                          active ? 'border-[#E8491D]' : 'border-transparent hover:border-[#0A0A0C]/25'
                        }`}
                      >
                        <span
                          className={`hn-mono text-[10px] font-semibold leading-none ${
                            active ? 'text-[#E8491D]' : done ? 'text-emerald-700' : 'text-[#8C867C]'
                          }`}
                        >
                          {done && !active ? '✓' : `0${s.num}`}
                        </span>
                        <span
                          className={`hidden sm:block hn-mono text-[10px] uppercase tracking-[0.08em] mt-1.5 truncate ${
                            active ? 'text-[#0A0A0C] font-semibold' : 'text-[#5C574F]'
                          }`}
                        >
                          {s.label}
                        </span>
                      </button>
                    );
                  })}
                </nav>

                {errorMsg && (
                  <div role="alert" className="border-l-2 border-red-700 bg-red-50 px-4 py-3 text-sm text-red-900">
                    {errorMsg}
                  </div>
                )}

                {/* STEP 1 — TEAM & THEME */}
                {step === 1 && (
                  <div className="hn-step-in space-y-8">
                    <div>
                      <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D]">
                        Step 01 of 05
                      </div>
                      <h1 className="hn-display font-bold text-3xl sm:text-4xl tracking-[-0.03em] text-[#0A0A0C] mt-1">
                        Team &amp; Challenge Theme
                      </h1>
                    </div>

                    <div>
                      <label htmlFor="ic27-team-name" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-2">
                        Team Name *
                      </label>
                      <input
                        id="ic27-team-name"
                        name="teamName"
                        type="text"
                        className="hn-input-light"
                        placeholder="e.g. CivicPulse Builders"
                        maxLength={120}
                        value={teamName}
                        onChange={(e) => setTeamName(e.target.value)}
                      />
                    </div>

                    <div>
                      <span className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-3">
                        Select One Final Theme *
                      </span>
                      <div className="divide-y divide-[#0A0A0C]/12 border-t border-b border-[#0A0A0C]/12">
                        {IC27_CHALLENGE_THEMES.map((t) => {
                          const selected = themeId === t.id;
                          return (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => setThemeId(t.id)}
                              className={`w-full text-left py-4 px-3 flex items-center gap-4 transition-colors cursor-pointer ${
                                selected ? 'bg-[#0A0A0C] text-[#F2EEE6]' : 'hover:bg-[#0A0A0C]/[0.04] text-[#0A0A0C]'
                              }`}
                            >
                              <span
                                className={`hn-mono text-xs shrink-0 ${
                                  selected ? 'text-[#E8491D]' : 'text-[#5C574F]'
                                }`}
                              >
                                {t.code}
                              </span>
                              <div className="flex-1 min-w-0">
                                <div className="hn-display font-semibold text-sm sm:text-base">
                                  {t.name}
                                </div>
                                <div className={`text-xs mt-0.5 truncate ${selected ? 'text-[#B8B3AA]' : 'text-[#5C574F]'}`}>
                                  {t.description}
                                </div>
                              </div>
                              <span className={`hn-mono text-[10px] uppercase tracking-[0.14em] shrink-0 ${selected ? 'text-[#E8491D]' : 'text-[#8C867C]'}`}>
                                {selected ? 'Selected' : 'Pick'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-5">
                      <div>
                        <label htmlFor="ic27-project-title" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-2">
                          Working Idea Title <span className="text-[#8C867C]">(Optional)</span>
                        </label>
                        <input
                          id="ic27-project-title"
                          name="projectTitle"
                          type="text"
                          className="hn-input-light"
                          placeholder="Short title for your proposed solution"
                          maxLength={160}
                          value={projectTitle}
                          onChange={(e) => setProjectTitle(e.target.value)}
                        />
                      </div>
                      <div>
                        <label htmlFor="ic27-project-desc" className="block hn-mono text-[11px] uppercase tracking-[0.14em] text-[#3E3B35] mb-2">
                          Brief Summary <span className="text-[#8C867C]">(Optional)</span>
                        </label>
                        <textarea
                          id="ic27-project-desc"
                          name="projectDescription"
                          className="hn-input-light min-h-[88px] resize-y"
                          placeholder="Summarize the problem you plan to solve..."
                          maxLength={1000}
                          value={projectDescription}
                          onChange={(e) => setProjectDescription(e.target.value)}
                        />
                      </div>
                    </div>

                    <label
                      htmlFor="ic27-aws-ack"
                      className={`flex items-start gap-3 p-4 border text-sm cursor-pointer transition-colors ${
                        awsAck ? 'border-emerald-700 bg-emerald-50/70 text-[#0A0A0C]' : 'border-[#E8491D] bg-[#E8491D]/8 text-[#0A0A0C]'
                      }`}
                    >
                      <input
                        id="ic27-aws-ack"
                        name="awsIntegrationAcknowledged"
                        type="checkbox"
                        checked={awsAck}
                        onChange={(e) => setAwsAck(e.target.checked)}
                        className="mt-1 h-4 w-4 accent-[#E8491D] shrink-0"
                      />
                      <span className="leading-relaxed">
                        <strong>Mandatory AWS Integration Acknowledgement *:</strong> Our team understands that our hackathon project must genuinely integrate at least <strong>one AWS service</strong> (with architecture diagram &amp; sanitized evidence at submission). AWS Free Tier is encouraged; we will never share AWS credentials or secret keys.
                      </span>
                    </label>

                    <div className="flex justify-end pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          const err = validateStep1();
                          if (err) return setErrorMsg(err);
                          setErrorMsg(null);
                          setStep(2);
                        }}
                        className="hn-btn-primary"
                      >
                        <span>Continue to Team Size</span>
                        <span aria-hidden="true">&rarr;</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* STEP 2 — TEAM SIZE */}
                {step === 2 && (
                  <div className="hn-step-in space-y-8">
                    <div>
                      <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D]">
                        Step 02 of 05
                      </div>
                      <h1 className="hn-display font-bold text-3xl sm:text-4xl tracking-[-0.03em] text-[#0A0A0C] mt-1">
                        Choose Team Size
                      </h1>
                      <p className="text-sm text-[#5C574F] mt-2">
                        Register with either 2 or 3 participants. Standard fee is <strong className="text-[#0A0A0C]">₹200 per team</strong>, regardless of team size.
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {([2, 3] as const).map((size) => {
                        const selected = teamSize === size;
                        return (
                          <button
                            key={size}
                            type="button"
                            onClick={() => setTeamSize(size)}
                            className={`text-left p-7 border transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#0A0A0C] text-[#F2EEE6] border-[#0A0A0C]'
                                : 'bg-[#FAF8F3] text-[#0A0A0C] border-[#0A0A0C]/18 hover:border-[#E8491D]'
                            }`}
                          >
                            <div className="flex items-center justify-between mb-6">
                              <span className={`hn-mono text-[10px] uppercase tracking-[0.18em] ${selected ? 'text-[#E8491D]' : 'text-[#5C574F]'}`}>
                                {selected ? 'Selected' : 'Option'}
                              </span>
                              <span className="hn-mono text-[10px] uppercase tracking-[0.14em] opacity-70">
                                ₹200 / Team
                              </span>
                            </div>
                            <div className="hn-display font-bold text-4xl tracking-[-0.03em]">
                              {size} Members
                            </div>
                            <p className={`text-xs mt-3 leading-relaxed ${selected ? 'text-[#B8B3AA]' : 'text-[#5C574F]'}`}>
                              {size === 2
                                ? '1 Team Leader + 1 Member. Only 2 OTP verifications required.'
                                : '1 Team Leader + 2 Members. All 3 verify their email via OTP.'}
                            </p>
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-col-reverse sm:flex-row justify-between gap-3 pt-2">
                      <button type="button" onClick={() => setStep(1)} className="hn-btn-outline-light">
                        &larr; Back
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setErrorMsg(null);
                          setStep(3);
                        }}
                        className="hn-btn-primary"
                      >
                        <span>Enter {teamSize} Participants</span>
                        <span aria-hidden="true">&rarr;</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* STEP 3 — PARTICIPANTS */}
                {step === 3 && (
                  <div className="hn-step-in space-y-8">
                    <div>
                      <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D]">
                        Step 03 of 05
                      </div>
                      <h1 className="hn-display font-bold text-3xl sm:text-4xl tracking-[-0.03em] text-[#0A0A0C] mt-1">
                        Participant Details
                      </h1>
                    </div>

                    {activeParticipants.map((p) => {
                      const isLeader = p.slot === 1;
                      return (
                        <fieldset key={p.slot} className="border-t-2 border-[#0A0A0C] bg-[#FAF8F3] p-6 sm:p-7 space-y-5">
                          <legend className="sr-only">
                            {isLeader ? 'Participant 1 — Team Leader' : `Participant ${p.slot} — Team Member`}
                          </legend>
                          <div className="flex items-center justify-between border-b border-[#0A0A0C]/10 pb-3">
                            <span className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D] font-semibold">
                              {isLeader ? '01 · Team Leader' : `0${p.slot} · Team Member`}
                            </span>
                            <span className="hn-mono text-[10px] uppercase tracking-[0.14em] text-[#5C574F]">
                              {isLeader ? 'Primary Contact' : `Member ${p.slot} of ${teamSize}`}
                            </span>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                            <div>
                              <label htmlFor={`p${p.slot}-name`} className="block hn-mono text-[10px] uppercase tracking-[0.14em] text-[#5C574F] mb-1.5">
                                Full Name *
                              </label>
                              <input
                                id={`p${p.slot}-name`}
                                name={`participant_${p.slot}_name`}
                                type="text"
                                className="hn-input-light"
                                placeholder="Full name"
                                value={p.fullName}
                                onChange={(e) => updateParticipant(p.slot, 'fullName', e.target.value)}
                              />
                            </div>
                            <div>
                              <label htmlFor={`p${p.slot}-email`} className="block hn-mono text-[10px] uppercase tracking-[0.14em] text-[#5C574F] mb-1.5">
                                Email Address *
                              </label>
                              <input
                                id={`p${p.slot}-email`}
                                name={`participant_${p.slot}_email`}
                                type="email"
                                className="hn-input-light"
                                placeholder="Auto-verified via OTP after saving"
                                value={p.email}
                                onChange={(e) => {
                                  const nextVal = e.target.value;
                                  updateParticipant(p.slot, 'email', nextVal);
                                  setStep3EmailConfirmed((prev) => ({ ...prev, [p.slot]: false }));
                                  const prevTimer = emailDebounceTimersRef.current[p.slot];
                                  if (prevTimer) window.clearTimeout(prevTimer);
                                  const normalized = nextVal.trim().toLowerCase();
                                  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
                                    emailDebounceTimersRef.current[p.slot] = window.setTimeout(() => {
                                      setStep3EmailConfirmed((prev) => ({ ...prev, [p.slot]: true }));
                                    }, 700);
                                  }
                                }}
                                onBlur={(e) => {
                                  const prevTimer = emailDebounceTimersRef.current[p.slot];
                                  if (prevTimer) window.clearTimeout(prevTimer);
                                  const normalized = e.target.value.trim().toLowerCase();
                                  setStep3EmailConfirmed((prev) => ({
                                    ...prev,
                                    [p.slot]: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized),
                                  }));
                                }}
                              />
                              {step3EmailConfirmed[p.slot] && (
                                <p className="hn-mono text-[10px] text-emerald-700 mt-1">
                                  Valid email detected &mdash; OTP will be sent automatically on the next step.
                                </p>
                              )}
                            </div>
                            <div className="sm:col-span-2">
                              <label htmlFor={`p${p.slot}-college`} className="block hn-mono text-[10px] uppercase tracking-[0.14em] text-[#5C574F] mb-1.5">
                                College / University *
                              </label>
                              <input
                                id={`p${p.slot}-college`}
                                name={`participant_${p.slot}_college`}
                                type="text"
                                className="hn-input-light"
                                placeholder="Institution name"
                                value={p.college}
                                onChange={(e) => updateParticipant(p.slot, 'college', e.target.value)}
                              />
                            </div>
                            <div>
                              <label htmlFor={`p${p.slot}-course`} className="block hn-mono text-[10px] uppercase tracking-[0.14em] text-[#5C574F] mb-1.5">
                                Course *
                              </label>
                              <input
                                id={`p${p.slot}-course`}
                                name={`participant_${p.slot}_course`}
                                type="text"
                                className="hn-input-light"
                                placeholder="e.g. B.Tech CSE"
                                value={p.course}
                                onChange={(e) => updateParticipant(p.slot, 'course', e.target.value)}
                              />
                            </div>
                            <div>
                              <label htmlFor={`p${p.slot}-year`} className="block hn-mono text-[10px] uppercase tracking-[0.14em] text-[#5C574F] mb-1.5">
                                Academic Year *
                              </label>
                              <select
                                id={`p${p.slot}-year`}
                                name={`participant_${p.slot}_year`}
                                className="hn-input-light"
                                value={p.academicYear}
                                onChange={(e) => updateParticipant(p.slot, 'academicYear', e.target.value)}
                              >
                                {IC27_ACADEMIC_YEARS.map((y) => (
                                  <option key={y} value={y}>{y}</option>
                                ))}
                              </select>
                            </div>
                            <div className="sm:col-span-2">
                              <label htmlFor={`p${p.slot}-mobile`} className="block hn-mono text-[10px] uppercase tracking-[0.14em] text-[#5C574F] mb-1.5">
                                Mobile Number {isLeader ? '*' : <span className="text-[#8C867C]">(Optional)</span>}
                              </label>
                              <input
                                id={`p${p.slot}-mobile`}
                                name={`participant_${p.slot}_mobile`}
                                type="tel"
                                className="hn-input-light"
                                placeholder="+91 9876543210"
                                value={p.mobile}
                                onChange={(e) => updateParticipant(p.slot, 'mobile', e.target.value)}
                              />
                            </div>
                          </div>
                        </fieldset>
                      );
                    })}

                    <div className="flex flex-col-reverse sm:flex-row justify-between gap-3 pt-2">
                      <button type="button" onClick={() => setStep(2)} className="hn-btn-outline-light">
                        &larr; Team Size
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={handleSaveDraftAndVerifyStep}
                        className="hn-btn-primary"
                      >
                        {submitting ? 'Saving Details...' : 'Proceed to OTP Verification →'}
                      </button>
                    </div>
                  </div>
                )}

                {/* STEP 4 — OTP VERIFICATION */}
                {step === 4 && session && (
                  <div className="hn-step-in space-y-7">
                    <div>
                      <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-[#E8491D]">
                        Step 04 of 05
                      </div>
                      <h1 className="hn-display font-bold text-3xl sm:text-4xl tracking-[-0.03em] text-[#0A0A0C] mt-1">
                        Verify {session.teamSize} Email Addresses
                      </h1>
                      <p className="text-sm text-[#5C574F] mt-2">
                        Each actual team member receives a unique 6-digit code (valid for 5 minutes). Final submission unlocks once all {session.teamSize} members verify.
                      </p>
                    </div>

                    <div className="space-y-4">
                      {session.participants.map((p) => {
                        const cooldownSec = p.resendAvailableAt
                          ? Math.max(0, Math.ceil((new Date(p.resendAvailableAt).getTime() - nowTick) / 1000))
                          : 0;
                        const maxSends = typeof p.otpMaxSends === 'number' ? p.otpMaxSends : 3;
                        const sendsUsed = typeof p.otpSendsUsed === 'number' ? p.otpSendsUsed : p.otpSent ? 1 : 0;
                        const sendsRemaining =
                          typeof p.otpSendsRemaining === 'number'
                            ? p.otpSendsRemaining
                            : Math.max(0, maxSends - sendsUsed);
                        const rateResetSec = p.otpRateLimitResetAt
                          ? Math.max(0, Math.ceil((new Date(p.otpRateLimitResetAt).getTime() - nowTick) / 1000))
                          : 0;
                        const rateLimited = sendsRemaining <= 0 && rateResetSec > 0;
                        const resetMin = Math.floor(rateResetSec / 60);
                        const resetSecRem = String(rateResetSec % 60).padStart(2, '0');
                        const busy = Boolean(otpBusy[p.slot]);
                        const feedback = otpFeedback[p.slot];
                        const showOtpInput = p.otpSent || feedback?.type === 'ok' || busy;

                        return (
                          <div
                            key={p.slot}
                            className={`border p-5 sm:p-6 space-y-4 ${
                              p.emailVerified
                                ? 'border-emerald-700/40 bg-emerald-50/70'
                                : 'border-[#0A0A0C]/16 bg-[#FAF8F3]'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="hn-display font-semibold text-base text-[#0A0A0C]">
                                  {p.fullName}{' '}
                                  <span className="hn-mono text-[10px] uppercase tracking-[0.14em] text-[#E8491D] ml-1.5">
                                    {p.role === 'LEADER' ? 'Leader' : `Member ${p.slot}`}
                                  </span>
                                </div>
                                <div className="hn-mono text-xs text-[#5C574F] mt-0.5">{p.email}</div>
                              </div>

                              <span
                                className={`hn-mono text-[10px] font-semibold uppercase tracking-[0.14em] px-2.5 py-1 border ${
                                  p.emailVerified
                                    ? 'border-emerald-700 text-emerald-800 bg-white'
                                    : busy && !p.otpSent
                                      ? 'border-sky-700 text-sky-800 bg-white'
                                      : 'border-[#E8491D]/60 text-[#E8491D] bg-white'
                                }`}
                              >
                                {p.emailVerified ? 'Verified' : busy && !p.otpSent ? 'Sending...' : 'Pending'}
                              </span>
                            </div>

                            {!p.emailVerified && (
                              <div className="flex flex-col gap-3 pt-1">
                                {busy && !p.otpSent && (
                                  <p className="hn-mono text-[11px] text-sky-800">
                                    Sending 6-digit verification code automatically to {p.email}...
                                  </p>
                                )}

                                {p.otpMaxAttemptsReached && (
                                  <p className="text-xs font-medium text-red-800 bg-red-50 border border-red-200 px-3 py-2">
                                    Maximum 5 incorrect attempts reached. This code has been invalidated &mdash; please request a new code when available.
                                  </p>
                                )}

                                {showOtpInput && (
                                  <div className="flex flex-wrap items-center gap-3">
                                    <OtpDigitInput
                                      slot={p.slot}
                                      value={otpInputs[p.slot] || ''}
                                      disabled={busy || Boolean(p.otpMaxAttemptsReached)}
                                      onChange={(next) => setOtpInputs((prev) => ({ ...prev, [p.slot]: next }))}
                                    />
                                    <button
                                      type="button"
                                      disabled={busy || Boolean(p.otpMaxAttemptsReached) || (otpInputs[p.slot] || '').length !== 6}
                                      onClick={() => handleVerifyOtp(p.slot)}
                                      className="hn-btn-primary !py-2.5 !px-5 !text-[11px]"
                                    >
                                      Verify
                                    </button>
                                  </div>
                                )}

                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    disabled={busy || cooldownSec > 0 || rateLimited}
                                    onClick={() => handleSendOtp(p.slot)}
                                    className="self-start hn-mono text-[11px] uppercase tracking-[0.14em] text-[#0A0A0C] underline underline-offset-4 hover:text-[#E8491D] disabled:opacity-45 cursor-pointer disabled:cursor-not-allowed"
                                  >
                                    {rateLimited
                                      ? `OTP limit reached — retry in ${resetMin}:${resetSecRem}`
                                      : cooldownSec > 0
                                        ? `Resend code in ${cooldownSec}s`
                                        : p.otpSent
                                          ? 'Resend 6-digit code'
                                          : 'Send 6-digit code'}
                                  </button>
                                  <span className="hn-mono text-[10px] text-[#5C574F]">
                                    {rateLimited
                                      ? `Max ${maxSends} sends / 15 min reached`
                                      : `${sendsRemaining} of ${maxSends} sends remaining (15 min)`}
                                  </span>
                                </div>
                              </div>
                            )}

                            {feedback && (
                              <p className={`text-xs font-medium ${feedback.type === 'ok' ? 'text-emerald-800' : 'text-red-800'}`}>
                                {feedback.text}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {allVerified && (
                      <div
                        className={`border px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs font-medium ${
                          feeSummary.finalAmountInr === 0
                            ? 'border-emerald-700/40 bg-emerald-50 text-emerald-900'
                            : 'border-[#0A0A0C]/16 bg-[#FAF8F3] text-[#0A0A0C]'
                        }`}
                      >
                        <span>
                          All {session.teamSize} team emails verified.
                        </span>
                        <span className="hn-mono font-bold">
                          Payable Amount: ₹{feeSummary.finalAmountInr}
                          {feeSummary.finalAmountInr === 0 ? ' (FREE)' : ''}
                        </span>
                      </div>
                    )}

                    <div className="flex flex-col-reverse sm:flex-row justify-between gap-3 pt-2">
                      <button type="button" onClick={() => setStep(3)} className="hn-btn-outline-light">
                        &larr; Edit Details
                      </button>
                      <button
                        type="button"
                        disabled={!allVerified}
                        onClick={() => {
                          setErrorMsg(null);
                          setStep(5);
                        }}
                        className="hn-btn-primary"
                      >
                        {allVerified ? 'Continue to Finalize →' : `Verify All ${session.teamSize} Emails`}
                      </button>
                    </div>
                  </div>
                )}

                {/* STEP 5 — FINALIZE & PAY */}
                {step === 5 && session && (
                  <div className="hn-step-in space-y-7">
                    <div>
                      <div className="hn-mono text-[11px] uppercase tracking-[0.18em] text-emerald-800 font-semibold">
                        Step 05 of 05 · All {session.teamSize} Verified
                      </div>
                      <h1 className="hn-display font-bold text-3xl sm:text-4xl tracking-[-0.03em] text-[#0A0A0C] mt-1">
                        Review &amp; Complete
                      </h1>
                    </div>

                    <div className="border-t-2 border-[#0A0A0C] bg-[#FAF8F3] p-6 space-y-5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm">
                        <div>
                          <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">Team</div>
                          <div className="font-semibold text-[#0A0A0C] mt-1">{session.teamName}</div>
                        </div>
                        <div>
                          <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">Theme</div>
                          <div className="font-semibold text-[#0A0A0C] mt-1">{selectedTheme.name}</div>
                        </div>
                        <div>
                          <div className="hn-mono text-[10px] uppercase tracking-[0.16em] text-[#5C574F]">Team Size</div>
                          <div className="font-semibold text-[#0A0A0C] mt-1">{session.teamSize} Members</div>
                        </div>
                      </div>

                      <div className="divide-y divide-[#0A0A0C]/12 border-t border-[#0A0A0C]/12">
                        {session.participants.map((p) => (
                          <div key={p.slot} className="py-3 flex flex-wrap items-center justify-between gap-2 text-sm">
                            <div>
                              <span className="font-semibold text-[#0A0A0C]">{p.fullName}</span>
                              <span className="ml-2 hn-mono text-[10px] text-[#E8491D] uppercase">
                                {p.role === 'LEADER' ? 'Leader' : `Member ${p.slot}`}
                              </span>
                              <div className="hn-mono text-[11px] text-[#5C574F]">{p.email}</div>
                            </div>
                            <span className="hn-mono text-[10px] uppercase tracking-[0.14em] text-emerald-800 font-semibold">
                              ✓ Verified
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {!pendingPayment && (
                      <div className={`border-t-2 ${feeSummary.finalAmountInr === 0 ? 'border-emerald-700' : 'border-[#E8491D]'} bg-[#FAF8F3] p-6 space-y-5`}>
                        {feeSummary.finalAmountInr === 0 ? (
                          <div className="space-y-2 text-sm">
                            <div className="hn-mono text-[10px] uppercase tracking-[0.18em] text-emerald-800 font-semibold">
                              Registration Fee Summary
                            </div>
                            <div className="flex justify-between">
                              <span className="text-[#5C574F]">Team Registration Fee ({session.teamSize} members)</span>
                              <span className="hn-mono font-semibold text-emerald-800">
                                ₹{feeSummary.finalAmountInr} (FREE)
                              </span>
                            </div>
                            <div className="flex justify-between border-t border-[#0A0A0C]/12 pt-2 text-base font-bold">
                              <span className="text-[#0A0A0C]">Payable Amount (Per Team)</span>
                              <span className="hn-mono text-emerald-800">
                                ₹{feeSummary.finalAmountInr} (FREE)
                              </span>
                            </div>
                            <p className="text-xs text-emerald-800 pt-1">
                              No payment is required. Click Complete Registration below to confirm your team immediately.
                            </p>
                          </div>
                        ) : (
                          <>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <div className="hn-mono text-[10px] uppercase tracking-[0.18em] text-[#E8491D] font-semibold">
                                  Team Fee &amp; Coupon
                                </div>
                                <div className="text-xs text-[#5C574F] mt-0.5">
                                  Flat per-team pricing ({session.teamSize} members). Have a coupon code? Apply it below.
                                </div>
                              </div>
                              {feeSummary.couponCode && (
                                <button
                                  type="button"
                                  disabled={couponBusy}
                                  onClick={() => handleApplyCoupon('')}
                                  className="hn-mono text-[10px] uppercase tracking-[0.14em] text-red-700 underline cursor-pointer"
                                >
                                  Remove {feeSummary.couponCode}
                                </button>
                              )}
                            </div>

                            <div className="flex flex-col sm:flex-row gap-2.5">
                              <input
                                id="ic27-coupon-code"
                                type="text"
                                className="hn-input-light hn-mono uppercase flex-1"
                                placeholder="Enter coupon code"
                                maxLength={40}
                                value={couponInput}
                                onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                              />
                              <button
                                type="button"
                                disabled={couponBusy || !couponInput.trim()}
                                onClick={() => handleApplyCoupon()}
                                className="hn-btn-outline-light shrink-0"
                              >
                                {couponBusy ? 'Applying...' : 'Apply Coupon'}
                              </button>
                            </div>

                            {couponFeedback && (
                              <p className={`text-xs font-medium ${couponFeedback.type === 'ok' ? 'text-emerald-800' : 'text-red-800'}`}>
                                {couponFeedback.text}
                              </p>
                            )}

                            <div className="border-t border-[#0A0A0C]/12 pt-4 space-y-2 text-sm">
                              <div className="flex justify-between">
                                <span className="text-[#5C574F]">Standard Team Fee</span>
                                <span className="hn-mono font-semibold text-[#0A0A0C]">₹{feeSummary.originalAmountInr}</span>
                              </div>
                              {feeSummary.discountAmountInr > 0 && (
                                <div className="flex justify-between text-emerald-800">
                                  <span>Coupon Discount ({feeSummary.couponCode})</span>
                                  <span className="hn-mono font-semibold">&minus;₹{feeSummary.discountAmountInr}</span>
                                </div>
                              )}
                              <div className="flex justify-between border-t border-[#0A0A0C]/12 pt-2 text-base font-bold">
                                <span className="text-[#0A0A0C]">Payable Amount (Per Team)</span>
                                <span className="hn-mono text-[#E8491D]">₹{feeSummary.finalAmountInr}</span>
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    )}

                    {pendingPayment && (
                      <div className="border border-[#E8491D] bg-white p-6 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="hn-mono text-[10px] uppercase tracking-[0.18em] text-[#E8491D]">
                              Reference: {pendingPayment.registrationCode}
                            </div>
                            <h2 className="hn-display font-bold text-xl text-[#0A0A0C] mt-0.5">
                              {pendingPayment.mode === 'UNCONFIGURED'
                                ? 'Payment Activation Pending'
                                : 'Complete Registration Payment'}
                            </h2>
                          </div>
                          {pendingPayment.amountPaise && pendingPayment.mode !== 'UNCONFIGURED' && (
                            <div className="hn-display font-bold text-2xl text-[#0A0A0C]">
                              ₹{(pendingPayment.amountPaise / 100).toFixed(0)}
                            </div>
                          )}
                        </div>
                        {pendingPayment.couponCode && pendingPayment.discountAmountInr ? (
                          <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-2 hn-mono">
                            Original ₹{pendingPayment.originalAmountInr ?? IC27_EVENT_META.standardFeeInr} &minus; {pendingPayment.couponCode} (₹{pendingPayment.discountAmountInr}) = Final ₹{pendingPayment.finalAmountInr ?? (pendingPayment.amountPaise || 0) / 100}
                          </div>
                        ) : null}
                        <p className="text-sm text-[#4A463F]">{pendingPayment.message}</p>
                        {pendingPayment.mode !== 'UNCONFIGURED' && pendingPayment.orderId && (
                          <div className="flex flex-wrap gap-3">
                            <button
                              type="button"
                              disabled={pollingPayment}
                              onClick={() => openRazorpayCheckout(pendingPayment, session.registrationId)}
                              className="hn-btn-primary"
                            >
                              {pollingPayment ? 'Verifying Payment...' : 'Proceed to Payment'}
                            </button>
                            <button
                              type="button"
                              disabled={pollingPayment}
                              onClick={() => pollAuthoritativePaymentStatus(session.registrationId)}
                              className="hn-btn-outline-light"
                            >
                              Check Status
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {!pendingPayment && (
                      <div className="flex flex-col-reverse sm:flex-row justify-between gap-3 pt-2">
                        <button type="button" onClick={() => setStep(4)} className="hn-btn-outline-light">
                          &larr; Back
                        </button>
                        <button
                          type="button"
                          disabled={submitting || !allVerified}
                          onClick={handleFinalizeRegistration}
                          className="hn-btn-primary"
                        >
                          {submitting ? 'Processing...' : 'Complete Registration →'}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
