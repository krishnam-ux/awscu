'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { IC27_CHALLENGE_THEMES, getThemeById } from '@/lib/innovationChallengeConfig';
import type {
  AdminRegistrationSummary,
  CouponRecord,
  InnovationChallengeSettings,
  InnovationParticipant,
  JudgingRubricScores,
  PaymentTransactionRecord,
  RegistrationAuditLog,
  RegistrationStatus,
  Round1SubmissionMeta,
  Round1SubmissionStatus,
  Round2Status,
  SchedulePhase,
} from '@/types/innovationChallenge';

interface AdminRegistrationRow {
  id: string;
  registrationCode: string | null;
  teamName: string;
  teamSize: 2 | 3;
  themeId: string;
  projectTitle: string;
  projectDescription: string;
  status: RegistrationStatus;
  round1Status: Round1SubmissionStatus;
  round2Status: Round2Status;
  rubricScores: JudgingRubricScores | null;
  juryScore: number | null;
  juryFeedback: string;
  round2RubricScores: JudgingRubricScores | null;
  round2Score: number | null;
  round2Feedback: string;
  assignedJudge: string | null;
  winnerRank: number | null;
  winnerLabel: string | null;
  certificateEligible: boolean;
  pptSubmittedAt: string | null;
  pptFileName: string | null;
  githubUrl: string;
  demoUrl: string;
  awsIntegrationAcknowledged: boolean;
  awsServices: string[];
  awsIntegrationVerified: boolean;
  awsReviewNotes: string;
  round2QualifiedAt: string | null;
  internalFeeTier: 'CUUP_VERIFIED_WAIVED' | 'EXTERNAL_STANDARD_FEE' | 'UNCOMPUTED';
  originalAmountInr: number;
  couponCode: string | null;
  discountAmountInr: number;
  feeAmountInr: number;
  feeAmountPaise: number;
  currency: 'INR';
  approvedDomainMatchCount: number;
  paymentStatus: string;
  paymentGateway: string | null;
  latestGatewayOrderId: string | null;
  latestGatewayPaymentId: string | null;
  confirmationEmailStatus: string;
  confirmationEmailSentAt: string | null;
  receiptEmailStatus: string;
  receiptEmailSentAt: string | null;
  adminNotes: string;
  duplicateFlag: boolean;
  duplicateFlagReason: string;
  submittedAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
  participants: InnovationParticipant[];
  transactions: PaymentTransactionRecord[];
  round1Submission: Round1SubmissionMeta | null;
}

interface AwsIntegrationStatus {
  s3Configured: boolean;
  s3Bucket: string | null;
  s3Region: string | null;
  sesConfigured: boolean;
  emailProvider: 'AWS_SES' | 'RESEND_FALLBACK';
}

const EMPTY_RUBRIC: JudgingRubricScores = {
  innovation: 0,
  technical: 0,
  impact: 0,
  presentation: 0,
  documentation: 0,
};

function computeLiveWeighted(r: JudgingRubricScores): number {
  const val =
    (Number(r.innovation) || 0) * 0.25 +
    (Number(r.technical) || 0) * 0.25 +
    (Number(r.impact) || 0) * 0.2 +
    (Number(r.presentation) || 0) * 0.2 +
    (Number(r.documentation) || 0) * 0.1;
  return Math.round(val * 100) / 100;
}

interface InternalConfigView {
  approvedDomains: string[];
  gatewayMode: 'SANDBOX' | 'LIVE' | 'UNCONFIGURED';
  gatewayCanTransact: boolean;
  liveExplicitlyApproved: boolean;
  databaseStatus?: {
    mode: 'postgres' | 'memory' | 'json' | 'unconfigured';
    configured: boolean;
    poolerMode: 'transaction' | 'session' | 'direct' | 'local' | 'none';
    isNeonFallback: false;
  };
}

const STATUS_BADGE: Record<string, string> = {
  CONFIRMED: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  PAYMENT_PENDING: 'bg-amber-100 text-amber-800 border-amber-200',
  VERIFYING: 'bg-sky-100 text-sky-800 border-sky-200',
  DRAFT: 'bg-slate-100 text-slate-700 border-slate-200',
  WAITLISTED: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  REJECTED: 'bg-rose-100 text-rose-800 border-rose-200',
  CANCELLED: 'bg-slate-200 text-slate-600 border-slate-300',
};

const ROUND_BADGE: Record<string, string> = {
  NOT_SUBMITTED: 'bg-slate-100 text-slate-500',
  SUBMITTED: 'bg-sky-100 text-sky-800',
  UNDER_REVIEW: 'bg-amber-100 text-amber-800',
  SHORTLISTED: 'bg-emerald-100 text-emerald-800',
  REJECTED: 'bg-rose-100 text-rose-800',
  NOT_QUALIFIED: 'bg-slate-100 text-slate-500',
  QUALIFIED: 'bg-emerald-100 text-emerald-800',
  FINALIST: 'bg-orange-100 text-orange-800',
  PRESENTED: 'bg-indigo-100 text-indigo-800',
  ELIMINATED: 'bg-rose-100 text-rose-800',
};

export default function AdminInnovationChallengeManager({ token }: { token: string }) {
  const [subTab, setSubTab] = useState<'registrations' | 'coupons' | 'leaderboard' | 'analytics' | 'audit' | 'settings'>('registrations');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [autoSync, setAutoSync] = useState(true);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const settingsLoadedRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const pollInFlightRef = useRef(false);
  const activeRequestRef = useRef<AbortController | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);

  const [registrations, setRegistrations] = useState<AdminRegistrationRow[]>([]);
  const [pagination, setPagination] = useState<{
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalPages: number;
  }>({ page: 1, pageSize: 50, totalFiltered: 0, totalPages: 1 });
  const [coupons, setCoupons] = useState<CouponRecord[]>([]);
  const [awsStatus, setAwsStatus] = useState<AwsIntegrationStatus | null>(null);
  const [summary, setSummary] = useState<AdminRegistrationSummary | null>(null);
  const [auditLogs, setAuditLogs] = useState<RegistrationAuditLog[]>([]);
  const [settings, setSettings] = useState<InnovationChallengeSettings | null>(null);
  const [internalConfig, setInternalConfig] = useState<InternalConfigView | null>(null);

  const [couponCodeDraft, setCouponCodeDraft] = useState('BUILD50');
  const [couponDiscountDraft, setCouponDiscountDraft] = useState(50);
  const [couponLimitDraft, setCouponLimitDraft] = useState('');
  const [couponDescDraft, setCouponDescDraft] = useState('Flat ₹50 discount per team (final payable ₹150).');
  const [couponActiveDraft, setCouponActiveDraft] = useState(true);

  const [winnerSelection, setWinnerSelection] = useState<Record<string, { rank: number; label: string }>>({});
  const [resultsPublishedDraft, setResultsPublishedDraft] = useState(false);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [themeFilter, setThemeFilter] = useState('all');
  const [teamSizeFilter, setTeamSizeFilter] = useState('ALL');
  const [round1Filter, setRound1Filter] = useState('ALL');
  const [round2Filter, setRound2Filter] = useState('ALL');

  const [selectedReg, setSelectedReg] = useState<AdminRegistrationRow | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminRegistrationRow | null>(null);
  const [deleteReasonDraft, setDeleteReasonDraft] = useState('');
  const [deleteConfirmedCheck, setDeleteConfirmedCheck] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [adminNotesDraft, setAdminNotesDraft] = useState('');
  const [r1StatusDraft, setR1StatusDraft] = useState<Round1SubmissionStatus>('NOT_SUBMITTED');
  const [r2StatusDraft, setR2StatusDraft] = useState<Round2Status>('NOT_QUALIFIED');
  const [r1RubricDraft, setR1RubricDraft] = useState<JudgingRubricScores>({ ...EMPTY_RUBRIC });
  const [r2RubricDraft, setR2RubricDraft] = useState<JudgingRubricScores>({ ...EMPTY_RUBRIC });
  const [useR1Rubric, setUseR1Rubric] = useState(false);
  const [useR2Rubric, setUseR2Rubric] = useState(false);
  const [juryScoreDraft, setJuryScoreDraft] = useState<string>('');
  const [juryFeedbackDraft, setJuryFeedbackDraft] = useState<string>('');
  const [r2FeedbackDraft, setR2FeedbackDraft] = useState<string>('');
  const [assignedJudgeDraft, setAssignedJudgeDraft] = useState<string>('');
  const [certEligibleDraft, setCertEligibleDraft] = useState<boolean>(false);
  const [awsVerifiedDraft, setAwsVerifiedDraft] = useState<boolean>(false);
  const [awsReviewNotesDraft, setAwsReviewNotesDraft] = useState<string>('');
  const [saving, setSaving] = useState(false);

  const [scheduleDraft, setScheduleDraft] = useState<SchedulePhase[]>([]);
  const [regOpenDraft, setRegOpenDraft] = useState(true);
  const [pptOpenDraft, setPptOpenDraft] = useState(true);
  const [pptMaxMbDraft, setPptMaxMbDraft] = useState(15);
  const [r2DateDraft, setR2DateDraft] = useState('To be announced');
  const [r2DurationDraft, setR2DurationDraft] = useState('To be announced');
  const [r2MeetUrlDraft, setR2MeetUrlDraft] = useState('');
  const [r2DetailsDraft, setR2DetailsDraft] = useState('Shortlisted teams present their solution to the evaluation panel via Google Meet.');
  const [rewardsSummaryDraft, setRewardsSummaryDraft] = useState('REWARDS WORTH APPROXIMATELY ₹28,000');
  const [certsEnabledDraft, setCertsEnabledDraft] = useState(true);

  const applySettingsToDrafts = useCallback((s: InnovationChallengeSettings) => {
    setSettings(s);
    setScheduleDraft(s.schedulePhases || []);
    setRegOpenDraft(Boolean(s.registrationOpen));
    setPptOpenDraft(s.pptSubmissionsOpen !== false);
    setPptMaxMbDraft(s.pptMaxFileSizeMb || 15);
    setR2DateDraft(s.round2DateLabel || 'To be announced');
    setR2DurationDraft(s.round2DurationLabel || 'To be announced');
    setR2MeetUrlDraft(s.round2MeetUrl || '');
    setR2DetailsDraft(s.round2DetailsLabel || 'Shortlisted teams present their solution to the evaluation panel via Google Meet.');
    setRewardsSummaryDraft(s.rewardsSummary || 'REWARDS WORTH APPROXIMATELY ₹28,000');
    setCertsEnabledDraft(s.participationCertificatesEnabled !== false);
    setResultsPublishedDraft(Boolean(s.resultsPublished));
    const map: Record<string, { rank: number; label: string }> = {};
    for (const w of s.winners || []) {
      map[w.registrationId] = { rank: w.rank, label: w.label };
    }
    setWinnerSelection(map);
  }, []);

  // Debounce search input so typing does not fire a DB request on every keystroke
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [search]);

  const needAudit = subTab === 'audit';
  const needLeaderboardAll = subTab === 'leaderboard';

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedSearch) params.set('search', debouncedSearch);
    if (statusFilter !== 'ALL') params.set('status', statusFilter);
    if (themeFilter !== 'all') params.set('theme', themeFilter);
    if (teamSizeFilter !== 'ALL') params.set('teamSize', teamSizeFilter);
    if (round1Filter !== 'ALL') params.set('round1', round1Filter);
    if (round2Filter !== 'ALL') params.set('round2', round2Filter);
    if (needAudit) {
      params.set('includeAudit', '1');
      params.set('auditLimit', '250');
    } else {
      params.set('includeAudit', '0');
    }
    params.set('page', String(needLeaderboardAll ? 1 : page));
    params.set('pageSize', String(needLeaderboardAll ? 200 : pageSize));
    return params.toString();
  }, [debouncedSearch, statusFilter, themeFilter, teamSizeFilter, round1Filter, round2Filter, page, pageSize, needAudit, needLeaderboardAll]);

  const applySnapshot = useCallback(
    (data: Record<string, unknown>, silent: boolean) => {
      setError(null);
      setRegistrations((data.registrations as AdminRegistrationRow[]) || []);
      if (data.pagination && typeof data.pagination === 'object') {
        const p = data.pagination as { page: number; pageSize: number; totalFiltered: number; totalPages: number };
        setPagination(p);
      }
      setCoupons((data.coupons as CouponRecord[]) || []);
      setAwsStatus((data.awsIntegrationStatus as AwsIntegrationStatus) || null);
      setSummary((data.summary as AdminRegistrationSummary) || null);
      if (needAudit || Array.isArray(data.auditLogs)) {
        const nextLogs = (data.auditLogs as RegistrationAuditLog[]) || [];
        if (needAudit || nextLogs.length > 0) setAuditLogs(nextLogs);
      }
      setInternalConfig((data.internalConfig as InternalConfigView) || null);
      setHasLoaded(true);
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      if (data.settings && (!silent || !settingsLoadedRef.current)) {
        settingsLoadedRef.current = true;
        applySettingsToDrafts(data.settings as InnovationChallengeSettings);
      }
    },
    [needAudit, applySettingsToDrafts]
  );

  const fetchAdminSnapshot = useCallback(
    async (silent: boolean) => {
      if (silent && (pollInFlightRef.current || activeRequestRef.current)) return;

      let controller: AbortController;
      let timedOut = false;

      if (silent) {
        pollInFlightRef.current = true;
        controller = new AbortController();
      } else {
        // Cancel any superseded non-silent request to prevent pool pile-ups and stale overwrites
        if (activeRequestRef.current) activeRequestRef.current.abort();
        controller = new AbortController();
        activeRequestRef.current = controller;
        setLoading(true);
      }

      const timeoutId = window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, 15_000);

      try {
        const res = await fetch(`/api/admin/innovation-challenge-2027?${queryString}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) {
          if (!silent) setError(data.error || 'Failed to load HACKNOVA 2027 data.');
          return;
        }
        applySnapshot(data, silent);
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError' && !timedOut) {
          return;
        }
        if (!silent) {
          setError(
            timedOut
              ? 'Loading HACKNOVA 2027 records timed out. Please retry.'
              : 'Network error loading HACKNOVA 2027 records.'
          );
        }
      } finally {
        window.clearTimeout(timeoutId);
        if (silent) {
          pollInFlightRef.current = false;
        } else if (activeRequestRef.current === controller) {
          activeRequestRef.current = null;
          setLoading(false);
        }
      }
    },
    [token, queryString, applySnapshot]
  );

  const loadData = useCallback(async () => {
    setError(null);
    await fetchAdminSnapshot(false);
  }, [fetchAdminSnapshot]);

  useEffect(() => {
    if (activeRequestRef.current) activeRequestRef.current.abort();
    const controller = new AbortController();
    activeRequestRef.current = controller;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 15_000);

    fetch(`/api/admin/innovation-challenge-2027?${queryString}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (controller.signal.aborted) return;
        if (!ok) {
          setError(data.error || 'Failed to load HACKNOVA 2027 data.');
          return;
        }
        applySnapshot(data, false);
      })
      .catch((err) => {
        if ((err as { name?: string })?.name === 'AbortError' && !timedOut) return;
        setError(
          timedOut
            ? 'Loading HACKNOVA 2027 records timed out. Please retry.'
            : 'Network error loading HACKNOVA 2027 records.'
        );
      })
      .finally(() => {
        window.clearTimeout(timeoutId);
        if (activeRequestRef.current === controller) {
          activeRequestRef.current = null;
          setLoading(false);
        }
      });

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
      if (activeRequestRef.current === controller) activeRequestRef.current = null;
    };
  }, [token, queryString, applySnapshot]);

  // Secure server-side polling every 10s so new student registrations appear automatically
  useEffect(() => {
    if (!autoSync) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (selectedReg || deleteTarget) return;
      void fetchAdminSnapshot(true);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [autoSync, selectedReg, deleteTarget, fetchAdminSnapshot]);

  function openManageModal(r: AdminRegistrationRow) {
    setSelectedReg(r);
    setAdminNotesDraft(r.adminNotes || '');
    setR1StatusDraft(r.round1Status || 'NOT_SUBMITTED');
    setR2StatusDraft(r.round2Status || 'NOT_QUALIFIED');
    setR1RubricDraft(r.rubricScores ? { ...r.rubricScores } : { ...EMPTY_RUBRIC });
    setR2RubricDraft(r.round2RubricScores ? { ...r.round2RubricScores } : { ...EMPTY_RUBRIC });
    setUseR1Rubric(Boolean(r.rubricScores));
    setUseR2Rubric(Boolean(r.round2RubricScores));
    setJuryScoreDraft(r.juryScore !== null && r.juryScore !== undefined ? String(r.juryScore) : '');
    setJuryFeedbackDraft(r.juryFeedback || '');
    setR2FeedbackDraft(r.round2Feedback || '');
    setAssignedJudgeDraft(r.assignedJudge || '');
    setCertEligibleDraft(Boolean(r.certificateEligible));
    setAwsVerifiedDraft(Boolean(r.awsIntegrationVerified || r.round1Submission?.awsIntegrationVerified));
    setAwsReviewNotesDraft(r.awsReviewNotes || r.round1Submission?.awsReviewNotes || '');
  }

  function openDeleteModal(r: AdminRegistrationRow) {
    setDeleteTarget(r);
    setDeleteReasonDraft('');
    setDeleteConfirmedCheck(false);
    setError(null);
  }

  function closeDeleteModal() {
    if (deleting) return;
    setDeleteTarget(null);
    setDeleteReasonDraft('');
    setDeleteConfirmedCheck(false);
  }

  async function handleConfirmDeleteTeam() {
    if (!deleteTarget || !deleteConfirmedCheck) return;
    if (saveInFlightRef.current || deleting) return;
    saveInFlightRef.current = true;
    setDeleting(true);
    setSaving(true);
    setNotice(null);
    setError(null);
    const target = deleteTarget;
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch('/api/admin/innovation-challenge-2027', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          registrationId: target.id,
          reason: deleteReasonDraft.trim() || undefined,
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to delete team registration.');
        return;
      }

      const wasArchived = target.status === 'CANCELLED' && String(target.adminNotes || '').includes('[ARCHIVED_BY_ADMIN');
      if (statusFilter === 'CANCELLED') {
        setRegistrations((prev) =>
          prev.map((r) =>
            r.id === target.id && data.registration
              ? { ...r, ...data.registration, transactions: r.transactions, round1Submission: r.round1Submission }
              : r
          )
        );
      } else {
        setRegistrations((prev) => prev.filter((r) => r.id !== target.id));
        setPagination((prev) => ({
          ...prev,
          totalFiltered: Math.max(0, prev.totalFiltered - 1),
        }));
      }

      if (!wasArchived && !data.alreadyDeleted) {
        const size = target.teamSize === 2 || target.teamSize === 3 ? target.teamSize : target.participants.length;
        const r2Qualified = ['QUALIFIED', 'FINALIST', 'PRESENTED'].includes(target.round2Status || '');
        setSummary((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            total: Math.max(0, prev.total - 1),
            twoMemberCount: size === 2 ? Math.max(0, prev.twoMemberCount - 1) : prev.twoMemberCount,
            threeMemberCount: size === 3 ? Math.max(0, prev.threeMemberCount - 1) : prev.threeMemberCount,
            confirmed: target.status === 'CONFIRMED' ? Math.max(0, prev.confirmed - 1) : prev.confirmed,
            zeroFeeCount:
              target.internalFeeTier === 'CUUP_VERIFIED_WAIVED'
                ? Math.max(0, prev.zeroFeeCount - 1)
                : prev.zeroFeeCount,
            paidFeeCount:
              target.internalFeeTier === 'EXTERNAL_STANDARD_FEE'
                ? Math.max(0, prev.paidFeeCount - 1)
                : prev.paidFeeCount,
            couponUsedCount:
              target.couponCode && target.discountAmountInr > 0
                ? Math.max(0, (prev.couponUsedCount || 0) - 1)
                : prev.couponUsedCount,
            shortlistedCount:
              target.round1Status === 'SHORTLISTED'
                ? Math.max(0, prev.shortlistedCount - 1)
                : prev.shortlistedCount,
            round2QualifiedCount: r2Qualified
              ? Math.max(0, prev.round2QualifiedCount - 1)
              : prev.round2QualifiedCount,
          };
        });
      }

      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setNotice(
        data.alreadyDeleted
          ? `Team "${target.teamName}" was already archived.`
          : `Team "${target.teamName}" (${target.registrationCode || target.id}) was safely removed from active registrations. Payment, PPT, and audit records were preserved.`
      );
      setDeleteTarget(null);
      setDeleteReasonDraft('');
      setDeleteConfirmedCheck(false);
      if (selectedReg?.id === target.id) {
        setSelectedReg(null);
      }
    } catch (err) {
      setError(
        (err as { name?: string })?.name === 'AbortError'
          ? 'Delete request timed out. Please refresh to verify team status before retrying.'
          : 'Network error deleting team registration.'
      );
    } finally {
      window.clearTimeout(timeoutId);
      saveInFlightRef.current = false;
      setDeleting(false);
      setSaving(false);
    }
  }

  async function handleSaveCoupon(e: React.FormEvent) {
    e.preventDefault();
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch('/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: 'upsert_coupon',
          code: couponCodeDraft,
          discountInr: Number(couponDiscountDraft),
          active: couponActiveDraft,
          usageLimit: couponLimitDraft.trim() === '' ? null : Number(couponLimitDraft),
          description: couponDescDraft,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to save coupon.');
        return;
      }
      if (data.coupon) {
        setCoupons((prev) => {
          const exists = prev.some((c) => c.code === data.coupon.code);
          return exists
            ? prev.map((c) => (c.code === data.coupon.code ? data.coupon : c))
            : [...prev, data.coupon].sort((a, b) => a.code.localeCompare(b.code));
        });
      }
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setNotice(`Coupon ${data.coupon?.code || couponCodeDraft} saved.`);
    } catch {
      setError('Network error saving coupon.');
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleToggleCoupon(c: CouponRecord) {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: 'upsert_coupon',
          code: c.code,
          discountInr: c.discountInr,
          active: !c.active,
          usageLimit: c.usageLimit,
          description: c.description,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to update coupon.');
        return;
      }
      if (data.coupon) {
        setCoupons((prev) => prev.map((item) => (item.code === data.coupon.code ? data.coupon : item)));
      }
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setNotice(`Coupon ${c.code} ${!c.active ? 'activated' : 'deactivated'}.`);
    } catch {
      setError('Network error updating coupon.');
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handlePublishWinners() {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setNotice(null);
    setError(null);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const winners = Object.entries(winnerSelection).map(([registrationId, val]) => ({
        registrationId,
        rank: val.rank,
        label: val.label,
      }));
      const res = await fetch('/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: 'publish_winners',
          winners,
          resultsPublished: resultsPublishedDraft,
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to publish winners.');
        return;
      }
      const savedWinners: Array<{ registrationId: string; rank: number; label: string }> = Array.isArray(data.winners)
        ? data.winners
        : winners;
      const byId = new Map(savedWinners.map((w) => [w.registrationId, w]));
      setRegistrations((prev) =>
        prev.map((r) => {
          const w = byId.get(r.id);
          return {
            ...r,
            winnerRank: w ? w.rank : null,
            winnerLabel: w ? w.label : null,
            certificateEligible: w ? true : r.certificateEligible,
          };
        })
      );
      setSettings((prev) =>
        prev
          ? {
              ...prev,
              winners: data.winners ?? prev.winners,
              resultsPublished: typeof data.resultsPublished === 'boolean' ? data.resultsPublished : resultsPublishedDraft,
            }
          : prev
      );
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setNotice(`Saved ${savedWinners.length} winner(s). Published publicly: ${resultsPublishedDraft ? 'YES' : 'NO'}.`);
    } catch (err) {
      setError(
        (err as { name?: string })?.name === 'AbortError'
          ? 'Publishing winners timed out. Please retry.'
          : 'Network error updating winners.'
      );
    } finally {
      window.clearTimeout(timeoutId);
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleSendTeamEmail(registrationId: string, template: 'SHORTLISTED' | 'FINAL_ROUND' | 'WINNER') {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setNotice(null);
    setError(null);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch('/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'send_round_email', registrationId, template }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to dispatch email.');
        return;
      }
      setNotice(`${template} email dispatched (${data.deliveryStatus} via ${data.provider || 'provider'}).`);
    } catch (err) {
      setError(
        (err as { name?: string })?.name === 'AbortError'
          ? 'Email dispatch request timed out. Please verify before retrying.'
          : 'Network error sending notification email.'
      );
    } finally {
      window.clearTimeout(timeoutId);
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleStatusUpdate(registrationId: string, nextStatus: RegistrationStatus) {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setNotice(null);
    setError(null);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch('/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: 'update_status',
          registrationId,
          status: nextStatus,
          adminNotes: adminNotesDraft,
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to update registration status.');
        return;
      }
      // Update row & KPI count immediately from confirmed server response (no full table reload)
      let prevStatus: RegistrationStatus | null = null;
      setRegistrations((prev) =>
        prev.map((r) => {
          if (r.id !== registrationId) return r;
          prevStatus = r.status;
          return data.registration
            ? { ...r, ...data.registration, transactions: r.transactions, round1Submission: r.round1Submission }
            : { ...r, status: nextStatus, adminNotes: adminNotesDraft };
        })
      );
      if (prevStatus && prevStatus !== nextStatus) {
        setSummary((prev) => {
          if (!prev) return prev;
          const delta = nextStatus === 'CONFIRMED' ? 1 : prevStatus === 'CONFIRMED' ? -1 : 0;
          return delta === 0 ? prev : { ...prev, confirmed: Math.max(0, prev.confirmed + delta) };
        });
      }
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setNotice(`Updated registration status to ${nextStatus}.`);
      setSelectedReg(null);
    } catch (err) {
      setError(
        (err as { name?: string })?.name === 'AbortError'
          ? 'Status update timed out. Please retry.'
          : 'Network error updating registration status.'
      );
    } finally {
      window.clearTimeout(timeoutId);
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleRoundReviewSave(registrationId: string) {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setNotice(null);
    setError(null);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await fetch('/api/admin/innovation-challenge-2027', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: 'review_round',
          registrationId,
          round1Status: r1StatusDraft,
          round2Status: r2StatusDraft,
          rubricScores: useR1Rubric ? r1RubricDraft : undefined,
          juryScore: useR1Rubric
            ? computeLiveWeighted(r1RubricDraft)
            : juryScoreDraft.trim() === ''
              ? null
              : Number(juryScoreDraft),
          juryFeedback: juryFeedbackDraft,
          round2RubricScores: useR2Rubric ? r2RubricDraft : undefined,
          round2Feedback: r2FeedbackDraft,
          assignedJudge: assignedJudgeDraft.trim() || null,
          certificateEligible: certEligibleDraft,
          awsIntegrationVerified: awsVerifiedDraft,
          awsReviewNotes: awsReviewNotesDraft,
        }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to save round evaluation.');
        return;
      }
      // Update row & summary KPIs immediately from confirmed server response (no full table reload)
      let prevR1: Round1SubmissionStatus | null = null;
      let prevR2: Round2Status | null = null;
      const confirmed = data.registration as Partial<AdminRegistrationRow> | undefined;
      setRegistrations((prev) =>
        prev.map((r) => {
          if (r.id !== registrationId) return r;
          prevR1 = r.round1Status || 'NOT_SUBMITTED';
          prevR2 = r.round2Status || 'NOT_QUALIFIED';
          const mergedSubmission = r.round1Submission
            ? {
                ...r.round1Submission,
                status: confirmed?.round1Status ?? r1StatusDraft,
                rubricScores: confirmed?.rubricScores ?? r.round1Submission.rubricScores,
                juryScore: confirmed?.juryScore !== undefined ? confirmed.juryScore : r.round1Submission.juryScore,
                juryFeedback: confirmed?.juryFeedback ?? r.round1Submission.juryFeedback,
                round2RubricScores: confirmed?.round2RubricScores ?? r.round1Submission.round2RubricScores,
                round2Score: confirmed?.round2Score !== undefined ? confirmed.round2Score : r.round1Submission.round2Score,
                round2Feedback: confirmed?.round2Feedback ?? r.round1Submission.round2Feedback,
                assignedJudge: confirmed?.assignedJudge !== undefined ? confirmed.assignedJudge : r.round1Submission.assignedJudge,
                awsIntegrationVerified:
                  confirmed?.awsIntegrationVerified !== undefined ? confirmed.awsIntegrationVerified : awsVerifiedDraft,
                awsReviewNotes: confirmed?.awsReviewNotes ?? awsReviewNotesDraft,
              }
            : null;
          return {
            ...r,
            ...(confirmed || {}),
            transactions: r.transactions,
            round1Submission: mergedSubmission,
          };
        })
      );
      if (prevR1 !== null || prevR2 !== null) {
        const nextR1 = confirmed?.round1Status ?? r1StatusDraft;
        const nextR2 = confirmed?.round2Status ?? r2StatusDraft;
        const qualifiedSet = new Set<Round2Status>(['QUALIFIED', 'FINALIST', 'PRESENTED']);
        setSummary((prev) => {
          if (!prev) return prev;
          const shortlistDelta = (nextR1 === 'SHORTLISTED' ? 1 : 0) - (prevR1 === 'SHORTLISTED' ? 1 : 0);
          const r2Delta = (qualifiedSet.has(nextR2) ? 1 : 0) - (prevR2 && qualifiedSet.has(prevR2) ? 1 : 0);
          return shortlistDelta === 0 && r2Delta === 0
            ? prev
            : {
                ...prev,
                shortlistedCount: Math.max(0, prev.shortlistedCount + shortlistDelta),
                round2QualifiedCount: Math.max(0, prev.round2QualifiedCount + r2Delta),
              };
        });
      }
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setNotice('Saved Round 1 / Round 2 review and jury feedback.');
      setSelectedReg(null);
    } catch (err) {
      setError(
        (err as { name?: string })?.name === 'AbortError'
          ? 'Saving round review timed out. Please retry.'
          : 'Network error saving round review.'
      );
    } finally {
      window.clearTimeout(timeoutId);
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleDownloadPpt(
    registrationId: string,
    fileName: string,
    asset: 'ppt' | 'architecture' | 'evidence' = 'ppt'
  ) {
    try {
      const res = await fetch(
        `/api/admin/innovation-challenge-2027/submissions/${encodeURIComponent(registrationId)}/download?asset=${asset}`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || `Unable to download ${asset} file.`);
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || `submission-${asset}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError('Network error downloading submission.');
    }
  }

  async function handleSaveSettings() {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      // Send only fields that changed relative to last confirmed settings (falls back to full set on initial save)
      const payload: Record<string, unknown> = { action: 'update_settings' };
      const s = settings;
      if (!s || regOpenDraft !== Boolean(s.registrationOpen)) payload.registrationOpen = regOpenDraft;
      if (!s || pptOpenDraft !== (s.pptSubmissionsOpen !== false)) payload.pptSubmissionsOpen = pptOpenDraft;
      const nextMaxMb = Number(pptMaxMbDraft) || 15;
      if (!s || nextMaxMb !== (s.pptMaxFileSizeMb || 15)) payload.pptMaxFileSizeMb = nextMaxMb;
      if (!s || r2DateDraft !== (s.round2DateLabel || 'To be announced')) payload.round2DateLabel = r2DateDraft;
      if (!s || r2DurationDraft !== (s.round2DurationLabel || 'To be announced')) payload.round2DurationLabel = r2DurationDraft;
      if (!s || r2MeetUrlDraft !== (s.round2MeetUrl || '')) payload.round2MeetUrl = r2MeetUrlDraft;
      if (!s || r2DetailsDraft !== (s.round2DetailsLabel || '')) payload.round2DetailsLabel = r2DetailsDraft;
      if (!s || rewardsSummaryDraft !== (s.rewardsSummary || '')) payload.rewardsSummary = rewardsSummaryDraft;
      if (!s || certsEnabledDraft !== (s.participationCertificatesEnabled !== false)) {
        payload.participationCertificatesEnabled = certsEnabledDraft;
      }
      if (!s || JSON.stringify(scheduleDraft) !== JSON.stringify(s.schedulePhases || [])) {
        payload.schedulePhases = scheduleDraft;
      }

      if (Object.keys(payload).length === 1) {
        setNotice('No setting changes detected.');
        return;
      }

      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 15_000);
      let res: Response;
      try {
        res = await fetch('/api/admin/innovation-challenge-2027', {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } finally {
        window.clearTimeout(timeoutId);
      }

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to update settings.');
        return;
      }
      // Update UI immediately from confirmed DB response (no redundant 7-table reload!)
      if (data.settings) {
        settingsLoadedRef.current = true;
        applySettingsToDrafts(data.settings);
      }
      setLastSyncedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      setNotice('Event settings, Round 1 upload rules, and Round 2 schedule saved.');
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        setError('Save request timed out. Your unsaved changes are preserved — please retry.');
      } else {
        setError('Network error saving settings. Your unsaved changes are preserved.');
      }
    } finally {
      saveInFlightRef.current = false;
      setSaving(false);
    }
  }

  async function handleExportCsv(round?: 'shortlisted' | 'round2') {
    try {
      const params = new URLSearchParams();
      if (round) params.set('round', round);
      if (teamSizeFilter === '2' || teamSizeFilter === '3') params.set('teamSize', teamSizeFilter);
      const qs = params.toString();
      const res = await fetch(`/api/admin/innovation-challenge-2027/export${qs ? `?${qs}` : ''}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        setError('CSV export failed.');
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = round ? `hacknova27-${round}.csv` : 'hacknova27-registrations.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setError('Unable to download CSV export.');
    }
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-[#081A2A] text-white rounded-lg p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 border border-slate-800">
        <div>
          <div className="flex items-center gap-2 text-[10px] font-mono uppercase tracking-[0.2em] text-orange-400">
            <span>Admin Restricted View</span>
            <span>·</span>
            <span>Teams of 2–3 · Two-Round Challenge</span>
          </div>
          <h2 className="text-xl font-display font-extrabold mt-1">
            HACKNOVA 2027 — 2-Day Online Innovation Hackathon
          </h2>
          <p className="text-xs text-slate-300 mt-1">
            Manage 2–3 member teams, coupons (BUILD50), internal fee eligibility, S3/PPT reviews, weighted judging (25/25/20/20/10), Google Meet finals, winners &amp; emails.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/innovation-challenge-2027"
            target="_blank"
            rel="noopener noreferrer"
            className="px-3 py-2 rounded bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white transition-colors"
          >
            Landing Page &rarr;
          </a>
          <button
            type="button"
            onClick={() => handleExportCsv()}
            className="px-3 py-2 rounded bg-[#FF9900] hover:bg-[#E08800] text-[#081A2A] text-xs font-bold cursor-pointer"
          >
            Export All CSV
          </button>
          <button
            type="button"
            onClick={() => handleExportCsv('shortlisted')}
            className="px-3 py-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
          >
            Shortlisted CSV
          </button>
          <button
            type="button"
            onClick={() => handleExportCsv('round2')}
            className="px-3 py-2 rounded bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold cursor-pointer"
          >
            Round 2 CSV
          </button>
          <button
            type="button"
            onClick={() => setAutoSync((v) => !v)}
            className={`px-3 py-2 rounded border text-xs font-semibold cursor-pointer ${
              autoSync
                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-600 text-slate-300 hover:border-slate-400'
            }`}
          >
            {autoSync ? '● Auto-sync (10s)' : 'Auto-sync Off'}
          </button>
          <button
            type="button"
            onClick={loadData}
            className="px-3 py-2 rounded border border-slate-600 hover:border-slate-400 text-xs font-semibold text-slate-100 cursor-pointer"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Notices */}
      {error && (
        <div className="p-3 rounded bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] shrink-0 cursor-pointer disabled:opacity-50"
          >
            Retry
          </button>
        </div>
      )}
      {notice && (
        <div className="p-3 rounded bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-medium">
          {notice}
        </div>
      )}

      {/* KPI Summary */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          {[
            { label: 'Total Teams', value: summary.total, tone: 'text-slate-900' },
            { label: '2-Member', value: summary.twoMemberCount, tone: 'text-indigo-700' },
            { label: '3-Member', value: summary.threeMemberCount, tone: 'text-violet-700' },
            { label: 'Confirmed', value: summary.confirmed, tone: 'text-emerald-700' },
            { label: 'Waived (₹0)', value: summary.zeroFeeCount, tone: 'text-sky-700' },
            { label: 'Paid (₹150–200)', value: summary.paidFeeCount, tone: 'text-orange-700' },
            { label: 'Coupons Used', value: summary.couponUsedCount || 0, tone: 'text-emerald-700' },
            { label: 'Round 2 Qual.', value: summary.round2QualifiedCount, tone: 'text-emerald-800' },
          ].map((k) => (
            <div key={k.label} className="bg-white border border-slate-200 rounded-lg p-3.5">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">{k.label}</div>
              <div className={`text-xl font-display font-black mt-1 ${k.tone}`}>{k.value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Internal Config Strip */}
      {internalConfig && (
        <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              <strong>Internal Free Domain:</strong>{' '}
              <code className="bg-white border border-slate-200 px-1.5 py-0.5 rounded font-mono text-[11px]">
                {internalConfig.approvedDomains.join(', ')}
              </code>
            </span>
            <span>
              <strong>Gateway:</strong>{' '}
              <span className={internalConfig.gatewayCanTransact ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                {internalConfig.gatewayMode} {internalConfig.gatewayCanTransact ? '(Active)' : '(Inactive)'}
              </span>
            </span>
            {internalConfig.databaseStatus && (
              <span>
                <strong>IC27 DB:</strong>{' '}
                <span
                  className={
                    internalConfig.databaseStatus.mode === 'postgres'
                      ? 'text-emerald-700 font-semibold'
                      : 'text-amber-700 font-semibold'
                  }
                >
                  {internalConfig.databaseStatus.mode === 'postgres'
                    ? `Dedicated Postgres (${internalConfig.databaseStatus.poolerMode})`
                    : internalConfig.databaseStatus.mode.toUpperCase()}
                </span>
              </span>
            )}
            {lastSyncedAt && (
              <span className="text-slate-500">
                Synced: <strong className="text-slate-700 font-mono">{lastSyncedAt}</strong>
              </span>
            )}
            {summary && (
              <span>
                <strong>Revenue:</strong>{' '}
                <span className="text-emerald-800 font-bold">₹{summary.collectedRevenueInr}</span>
                {summary.totalDiscountInr > 0 && (
                  <span className="text-slate-500 ml-1">(Discounts: ₹{summary.totalDiscountInr})</span>
                )}
              </span>
            )}
            {awsStatus && (
              <span>
                <strong>Storage:</strong>{' '}
                <span className={awsStatus.s3Configured ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                  {awsStatus.s3Configured ? `S3 (${awsStatus.s3Bucket})` : 'DB Inline (S3 unconfigured)'}
                </span>
                {' · '}
                <strong>Email:</strong>{' '}
                <span className={awsStatus.sesConfigured ? 'text-emerald-700 font-semibold' : 'text-sky-700 font-semibold'}>
                  {awsStatus.sesConfigured ? 'AWS SES' : 'Resend Fallback'}
                </span>
              </span>
            )}
          </div>
          {summary && (
            <div className="text-slate-500">
              Shortlisted: <strong className="text-slate-800">{summary.shortlistedCount}</strong> · Emails Sent:{' '}
              <strong className="text-slate-800">{summary.emailsSent}</strong> · Failed:{' '}
              <strong className={summary.emailsFailed > 0 ? 'text-rose-700' : 'text-slate-800'}>
                {summary.emailsFailed}
              </strong>
            </div>
          )}
        </div>
      )}

      {/* Sub-tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {(
          [
            ['registrations', 'Teams & Round Reviews'],
            ['coupons', 'Coupons (BUILD50)'],
            ['leaderboard', 'Leaderboard & Winners'],
            ['analytics', 'Theme & College Stats'],
            ['audit', 'Audit Logs'],
            ['settings', 'Settings, Meet & Round 2'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors cursor-pointer ${
              subTab === id
                ? 'border-[#FF9900] text-[#081A2A]'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* REGISTRATIONS TAB */}
      {subTab === 'registrations' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-4 border-b border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <input
              type="text"
              placeholder="Search team, ID, name, email, phone, college, or order ID..."
              className="lg:col-span-2 px-3 py-2 border border-slate-300 rounded text-xs focus:outline-none focus:border-[#FF9900]"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              className="px-2.5 py-2 border border-slate-300 rounded text-xs bg-white"
              value={teamSizeFilter}
              onChange={(e) => {
                setTeamSizeFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All Sizes</option>
              <option value="2">2 Members</option>
              <option value="3">3 Members</option>
            </select>
            <select
              className="px-2.5 py-2 border border-slate-300 rounded text-xs bg-white"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All Reg Status</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="PAYMENT_PENDING">Payment Pending</option>
              <option value="VERIFYING">Verifying</option>
              <option value="WAITLISTED">Waitlisted</option>
              <option value="REJECTED">Rejected</option>
              <option value="CANCELLED">Archived / Deleted</option>
            </select>
            <select
              className="px-2.5 py-2 border border-slate-300 rounded text-xs bg-white"
              value={round1Filter}
              onChange={(e) => {
                setRound1Filter(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All Round 1</option>
              <option value="NOT_SUBMITTED">Not Submitted</option>
              <option value="SUBMITTED">Submitted</option>
              <option value="UNDER_REVIEW">Under Review</option>
              <option value="SHORTLISTED">Shortlisted</option>
              <option value="REJECTED">Rejected</option>
            </select>
            <select
              className="px-2.5 py-2 border border-slate-300 rounded text-xs bg-white"
              value={round2Filter}
              onChange={(e) => {
                setRound2Filter(e.target.value);
                setPage(1);
              }}
            >
              <option value="ALL">All Round 2</option>
              <option value="NOT_QUALIFIED">Not Qualified</option>
              <option value="QUALIFIED">Qualified</option>
              <option value="FINALIST">Finalist</option>
              <option value="PRESENTED">Presented</option>
              <option value="ELIMINATED">Eliminated</option>
            </select>
          </div>

          <div className="px-4 py-2 border-b border-slate-100 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-3">
              <span className="text-slate-500">Theme:</span>
              <select
                className="px-2 py-1 border border-slate-300 rounded text-xs bg-white"
                value={themeFilter}
                onChange={(e) => {
                  setThemeFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="all">All Themes</option>
                {IC27_CHALLENGE_THEMES.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-500">
              {loading && hasLoaded && (
                <span className="inline-flex items-center gap-1.5 text-orange-700 font-semibold">
                  <span className="h-2 w-2 rounded-full bg-orange-500 animate-pulse" />
                  Refreshing...
                </span>
              )}
              {hasLoaded && (
                <span>
                  {pagination.totalFiltered === 0
                    ? '0 matching teams'
                    : `Showing ${(pagination.page - 1) * pagination.pageSize + 1}–${Math.min(
                        pagination.page * pagination.pageSize,
                        pagination.totalFiltered
                      )} of ${pagination.totalFiltered}`}
                </span>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="px-3.5 py-3">Reg ID</th>
                  <th className="px-3.5 py-3">Team</th>
                  <th className="px-3.5 py-3">Size / OTP</th>
                  <th className="px-3.5 py-3">Internal Fee</th>
                  <th className="px-3.5 py-3">Round 1 PPT</th>
                  <th className="px-3.5 py-3">Round 2</th>
                  <th className="px-3.5 py-3">Score</th>
                  <th className="px-3.5 py-3">Status</th>
                  <th className="px-3.5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && registrations.length === 0 &&
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={`skeleton-${i}`} className="animate-pulse">
                      <td className="px-3.5 py-3.5">
                        <div className="h-3 w-20 bg-slate-200 rounded" />
                        <div className="h-2.5 w-14 bg-slate-100 rounded mt-1.5" />
                      </td>
                      <td className="px-3.5 py-3.5">
                        <div className="h-3 w-32 bg-slate-200 rounded" />
                        <div className="h-2.5 w-44 bg-slate-100 rounded mt-1.5" />
                      </td>
                      <td className="px-3.5 py-3.5"><div className="h-4 w-14 bg-slate-200 rounded" /></td>
                      <td className="px-3.5 py-3.5"><div className="h-4 w-20 bg-slate-200 rounded" /></td>
                      <td className="px-3.5 py-3.5"><div className="h-4 w-20 bg-slate-200 rounded" /></td>
                      <td className="px-3.5 py-3.5"><div className="h-4 w-16 bg-slate-200 rounded" /></td>
                      <td className="px-3.5 py-3.5"><div className="h-3 w-8 bg-slate-200 rounded" /></td>
                      <td className="px-3.5 py-3.5"><div className="h-4 w-16 bg-slate-200 rounded" /></td>
                      <td className="px-3.5 py-3.5 text-right"><div className="h-3 w-12 bg-slate-200 rounded ml-auto" /></td>
                    </tr>
                  ))}
                {!loading && registrations.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                      No registrations match the current filters.
                    </td>
                  </tr>
                )}
                {registrations.length > 0 &&
                  registrations.map((r) => {
                    const size = r.teamSize === 2 || r.teamSize === 3 ? r.teamSize : r.participants.length;
                    const verifiedCount = r.participants.filter((p) => p.emailVerified).length;
                    const themeName = getThemeById(r.themeId)?.shortTitle || r.themeId;
                    return (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="px-3.5 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          <div>{r.registrationCode || <span className="text-slate-400">Pending</span>}</div>
                          <div className="text-[10px] font-sans font-normal text-slate-500 mt-0.5">
                            {new Date(r.createdAt).toLocaleString([], {
                              month: 'short',
                              day: '2-digit',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </div>
                        </td>
                        <td className="px-3.5 py-3">
                          <div className="font-bold text-slate-900">{r.teamName}</div>
                          <div className="text-[11px] text-slate-500">
                            {themeName} · {r.participants[0]?.fullName || ''} ({r.participants[0]?.email || ''})
                          </div>
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-bold text-[10px] mr-1.5">
                            {size}M
                          </span>
                          <span className={`font-mono font-bold ${verifiedCount === size ? 'text-emerald-700' : 'text-amber-700'}`}>
                            {verifiedCount}/{size}
                          </span>
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          {r.internalFeeTier === 'CUUP_VERIFIED_WAIVED' ? (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-800">
                              ₹0 · {r.approvedDomainMatchCount}/{size}
                            </span>
                          ) : r.internalFeeTier === 'EXTERNAL_STANDARD_FEE' ? (
                            <div>
                              <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-orange-100 text-orange-800">
                                ₹{r.feeAmountInr} · {r.paymentStatus}
                              </span>
                              {r.couponCode && r.discountAmountInr > 0 && (
                                <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
                                  {r.couponCode} (−₹{r.discountAmountInr})
                                </div>
                              )}
                              {(r.latestGatewayPaymentId || r.latestGatewayOrderId) && (
                                <div className="text-[9px] font-mono text-slate-500 mt-0.5">
                                  {r.latestGatewayPaymentId || r.latestGatewayOrderId}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400 text-[10px]">Uncomputed</span>
                          )}
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${ROUND_BADGE[r.round1Status || 'NOT_SUBMITTED']}`}>
                            {(r.round1Status || 'NOT_SUBMITTED').replace('_', ' ')}
                          </span>
                          {r.pptFileName && (
                            <button
                              type="button"
                              onClick={() => handleDownloadPpt(r.id, r.pptFileName || 'submission')}
                              className="block mt-1 text-[10px] text-[#146EF5] hover:underline font-semibold cursor-pointer"
                            >
                              Download PPT
                            </button>
                          )}
                          {r.awsServices && r.awsServices.length > 0 ? (
                            <span
                              className={`inline-block mt-1 px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                r.awsIntegrationVerified ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              AWS: {r.awsServices.length} ({r.awsIntegrationVerified ? 'Verified' : 'Unverified'})
                            </span>
                          ) : (
                            <span className="inline-block mt-1 px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-50 text-rose-700">
                              AWS Missing
                            </span>
                          )}
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${ROUND_BADGE[r.round2Status || 'NOT_QUALIFIED']}`}>
                            {(r.round2Status || 'NOT_QUALIFIED').replace('_', ' ')}
                          </span>
                        </td>
                        <td className="px-3.5 py-3 font-mono font-bold text-slate-800 whitespace-nowrap">
                          {r.juryScore !== null && r.juryScore !== undefined ? r.juryScore : '—'}
                        </td>
                        <td className="px-3.5 py-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${STATUS_BADGE[r.status] || ''}`}>
                            {r.status}
                          </span>
                        </td>
                        <td className="px-3.5 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => openManageModal(r)}
                              className="text-[#146EF5] hover:underline font-semibold cursor-pointer"
                            >
                              Review
                            </button>
                            {!(r.status === 'CANCELLED' && String(r.adminNotes || '').includes('[ARCHIVED_BY_ADMIN')) && (
                              <button
                                type="button"
                                disabled={deleting}
                                onClick={() => openDeleteModal(r)}
                                className="text-rose-600 hover:text-rose-800 hover:underline font-semibold cursor-pointer disabled:opacity-40"
                              >
                                Delete Team
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          {pagination.totalPages > 1 && (
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs">
              <span className="text-slate-600">
                Page <strong className="text-slate-900">{pagination.page}</strong> of{' '}
                <strong className="text-slate-900">{pagination.totalPages}</strong> ({pagination.totalFiltered} teams)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loading || pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700 cursor-pointer disabled:opacity-40"
                >
                  &larr; Prev
                </button>
                <button
                  type="button"
                  disabled={loading || pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                  className="px-3 py-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700 cursor-pointer disabled:opacity-40"
                >
                  Next &rarr;
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* COUPONS TAB */}
      {subTab === 'coupons' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 font-display font-bold text-sm text-slate-900">
              Configured Coupons
            </div>
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Discount</th>
                  <th className="px-4 py-2.5">Usage</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {coupons.map((c) => (
                  <tr key={c.code}>
                    <td className="px-4 py-3 font-mono font-bold text-slate-900">
                      {c.code}
                      <div className="text-[10px] font-sans font-normal text-slate-500">{c.description}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-emerald-700 font-bold">−₹{c.discountInr}</td>
                    <td className="px-4 py-3 font-mono text-slate-700">
                      {c.usedCount} / {c.usageLimit ?? '∞'}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${c.active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>
                        {c.active ? 'ACTIVE' : 'INACTIVE'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right space-x-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleToggleCoupon(c)}
                        className="text-orange-700 font-semibold hover:underline cursor-pointer"
                      >
                        {c.active ? 'Deactivate' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCouponCodeDraft(c.code);
                          setCouponDiscountDraft(c.discountInr);
                          setCouponLimitDraft(c.usageLimit === null ? '' : String(c.usageLimit));
                          setCouponDescDraft(c.description);
                          setCouponActiveDraft(c.active);
                        }}
                        className="text-[#146EF5] font-semibold hover:underline cursor-pointer"
                      >
                        Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <form onSubmit={handleSaveCoupon} className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-3 text-xs">
            <h3 className="font-display font-bold text-sm text-slate-900">Create / Update Coupon</h3>
            <div>
              <label className="font-bold text-slate-700">Coupon Code</label>
              <input
                type="text"
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded font-mono uppercase"
                value={couponCodeDraft}
                onChange={(e) => setCouponCodeDraft(e.target.value.toUpperCase())}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-700">Flat Discount (₹ / team)</label>
                <input
                  type="number"
                  min={0}
                  max={200}
                  className="w-full mt-1 px-3 py-2 border border-slate-300 rounded"
                  value={couponDiscountDraft}
                  onChange={(e) => setCouponDiscountDraft(Number(e.target.value))}
                />
              </div>
              <div>
                <label className="font-bold text-slate-700">Usage Limit (blank = ∞)</label>
                <input
                  type="number"
                  min={1}
                  className="w-full mt-1 px-3 py-2 border border-slate-300 rounded"
                  value={couponLimitDraft}
                  onChange={(e) => setCouponLimitDraft(e.target.value)}
                />
              </div>
            </div>
            <div>
              <label className="font-bold text-slate-700">Description</label>
              <input
                type="text"
                className="w-full mt-1 px-3 py-2 border border-slate-300 rounded"
                value={couponDescDraft}
                onChange={(e) => setCouponDescDraft(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={couponActiveDraft}
                onChange={(e) => setCouponActiveDraft(e.target.checked)}
                className="accent-[#FF9900]"
              />
              Coupon Active
            </label>
            <button
              type="submit"
              disabled={saving}
              className="w-full py-2 rounded bg-[#081A2A] hover:bg-slate-800 text-white font-bold cursor-pointer"
            >
              {saving ? 'Saving...' : 'Save Coupon'}
            </button>
          </form>
        </div>
      )}

      {/* LEADERBOARD & WINNERS TAB */}
      {subTab === 'leaderboard' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display font-bold text-sm text-slate-900">Final Leaderboard &amp; Winner Publication</h3>
              <p className="text-[11px] text-slate-500">Ranked by Round 2 weighted score (falling back to Round 1 score).</p>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <label className="flex items-center gap-2 font-bold cursor-pointer">
                <input
                  type="checkbox"
                  checked={resultsPublishedDraft}
                  onChange={(e) => setResultsPublishedDraft(e.target.checked)}
                  className="accent-[#FF9900]"
                />
                Publish Winners Publicly
              </label>
              <button
                type="button"
                disabled={saving}
                onClick={handlePublishWinners}
                className="px-4 py-2 rounded bg-[#081A2A] hover:bg-slate-800 text-white font-bold cursor-pointer"
              >
                Save Winners
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-3">Team</th>
                  <th className="px-4 py-3">R1 Score</th>
                  <th className="px-4 py-3">R2 Score</th>
                  <th className="px-4 py-3">Judge</th>
                  <th className="px-4 py-3">Winner Award</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {registrations
                  .slice()
                  .sort((a, b) => (b.round2Score ?? b.juryScore ?? -1) - (a.round2Score ?? a.juryScore ?? -1))
                  .map((r) => {
                    const selected = winnerSelection[r.id];
                    return (
                      <tr key={r.id}>
                        <td className="px-4 py-3">
                          <div className="font-bold text-slate-900">{r.teamName}</div>
                          <div className="text-[10px] font-mono text-slate-500">{r.registrationCode || r.id}</div>
                        </td>
                        <td className="px-4 py-3 font-mono">{r.juryScore ?? '—'}</td>
                        <td className="px-4 py-3 font-mono font-bold text-emerald-700">{r.round2Score ?? '—'}</td>
                        <td className="px-4 py-3 text-slate-600">{r.assignedJudge || 'Unassigned'}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <select
                              className="px-2 py-1 border border-slate-300 rounded text-xs bg-white"
                              value={selected ? `${selected.rank}|${selected.label}` : ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setWinnerSelection((prev) => {
                                  const next = { ...prev };
                                  if (!val) delete next[r.id];
                                  else {
                                    const [rk, lb] = val.split('|');
                                    next[r.id] = { rank: Number(rk), label: lb };
                                  }
                                  return next;
                                });
                              }}
                            >
                              <option value="">None</option>
                              <option value="1|1st Place">1st Place</option>
                              <option value="2|2nd Place">2nd Place</option>
                              <option value="3|3rd Place">3rd Place</option>
                              <option value="4|Special Mention">Special Mention</option>
                            </select>
                            {selected && (
                              <button
                                type="button"
                                onClick={() => handleSendTeamEmail(r.id, 'WINNER')}
                                className="text-[10px] font-bold text-orange-700 hover:underline cursor-pointer"
                              >
                                Email Winner
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ANALYTICS TAB */}
      {subTab === 'analytics' && summary && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h3 className="font-display font-bold text-sm text-slate-900">Theme-Wise Registrations</h3>
            <div className="space-y-3">
              {summary.byTheme.map((item) => {
                const pct = summary.total > 0 ? Math.round((item.count / summary.total) * 100) : 0;
                return (
                  <div key={item.themeId} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-semibold text-slate-800">{item.themeName}</span>
                      <span className="font-mono text-slate-600">{item.count} teams ({pct}%)</span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded overflow-hidden">
                      <div className="h-full bg-[#FF9900]" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h3 className="font-display font-bold text-sm text-slate-900">College-Wise Breakdown</h3>
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 text-xs">
              {summary.byCollege.length === 0 && (
                <p className="text-slate-400 py-4">No participant records yet.</p>
              )}
              {summary.byCollege.map((c) => (
                <div key={c.college} className="py-2.5 flex items-center justify-between gap-4">
                  <span className="text-slate-800 font-medium truncate">{c.college}</span>
                  <span className="font-mono text-slate-500 whitespace-nowrap">
                    {c.participantCount} students · {c.teamCount} teams
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* AUDIT LOGS TAB */}
      {subTab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="max-h-[500px] overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px] sticky top-0">
                <tr>
                  <th className="px-4 py-3">Timestamp</th>
                  <th className="px-4 py-3">Action</th>
                  <th className="px-4 py-3">Actor</th>
                  <th className="px-4 py-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && auditLogs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                      Loading audit logs...
                    </td>
                  </tr>
                )}
                {!loading && auditLogs.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-slate-400">
                      No audit events recorded yet.
                    </td>
                  </tr>
                )}
                {auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 font-mono font-bold text-slate-800 whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 whitespace-nowrap">
                      {log.actor} <span className="text-[10px] text-slate-400">({log.actorType})</span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{log.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SETTINGS, PPT & ROUND 2 TAB */}
      {subTab === 'settings' && (
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 border-b border-slate-200 pb-5">
            <label className="flex items-center justify-between p-3 bg-slate-50 rounded border border-slate-200 text-xs font-bold cursor-pointer">
              <span>Team Registration Open</span>
              <input
                type="checkbox"
                checked={regOpenDraft}
                onChange={(e) => setRegOpenDraft(e.target.checked)}
                className="h-4 w-4 accent-[#FF9900]"
              />
            </label>
            <label className="flex items-center justify-between p-3 bg-slate-50 rounded border border-slate-200 text-xs font-bold cursor-pointer">
              <span>Round 1 PPT Uploads Open</span>
              <input
                type="checkbox"
                checked={pptOpenDraft}
                onChange={(e) => setPptOpenDraft(e.target.checked)}
                className="h-4 w-4 accent-[#FF9900]"
              />
            </label>
            <div className="p-3 bg-slate-50 rounded border border-slate-200 text-xs">
              <label className="block font-bold text-slate-700 mb-1">Max PPT File Size (MB)</label>
              <input
                type="number"
                min={1}
                max={50}
                className="w-full px-2.5 py-1 border border-slate-300 rounded bg-white"
                value={pptMaxMbDraft}
                onChange={(e) => setPptMaxMbDraft(Math.min(50, Math.max(1, Number(e.target.value) || 15)))}
              />
            </div>
          </div>

          <div className="space-y-3 border-b border-slate-200 pb-5">
            <h3 className="font-display font-bold text-sm text-slate-900">
              Round 2 — Final Round Configuration
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="text-[10px] uppercase font-bold text-slate-500">Round 2 Date / Window</label>
                <input
                  type="text"
                  className="w-full mt-1 px-2.5 py-2 border border-slate-300 rounded"
                  value={r2DateDraft}
                  onChange={(e) => setR2DateDraft(e.target.value)}
                />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold text-slate-500">Presentation Duration</label>
                <input
                  type="text"
                  className="w-full mt-1 px-2.5 py-2 border border-slate-300 rounded"
                  value={r2DurationDraft}
                  onChange={(e) => setR2DurationDraft(e.target.value)}
                />
              </div>
              <div className="md:col-span-2">
                <label className="text-[10px] uppercase font-bold text-slate-500">Round 2 Google Meet URL (Sent via Email Only)</label>
                <input
                  type="url"
                  placeholder="https://meet.google.com/xxx-yyyy-zzz"
                  className="w-full mt-1 px-2.5 py-2 border border-slate-300 rounded"
                  value={r2MeetUrlDraft}
                  onChange={(e) => setR2MeetUrlDraft(e.target.value)}
                />
              </div>
              <div className="md:col-span-2">
                <label className="text-[10px] uppercase font-bold text-slate-500">Round 2 Public Description</label>
                <textarea
                  rows={2}
                  className="w-full mt-1 px-2.5 py-2 border border-slate-300 rounded"
                  value={r2DetailsDraft}
                  onChange={(e) => setR2DetailsDraft(e.target.value)}
                />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold text-slate-500">Rewards Headline</label>
                <input
                  type="text"
                  className="w-full mt-1 px-2.5 py-2 border border-slate-300 rounded"
                  value={rewardsSummaryDraft}
                  onChange={(e) => setRewardsSummaryDraft(e.target.value)}
                />
              </div>
              <label className="flex items-center justify-between p-3 bg-slate-50 rounded border border-slate-200 text-xs font-bold cursor-pointer self-end">
                <span>Participation Certificates Enabled</span>
                <input
                  type="checkbox"
                  checked={certsEnabledDraft}
                  onChange={(e) => setCertsEnabledDraft(e.target.checked)}
                  className="h-4 w-4 accent-[#FF9900]"
                />
              </label>
            </div>
          </div>

          <div className="space-y-3">
            <h3 className="font-display font-bold text-sm text-slate-900">
              Configurable Workflow Schedule Timings
            </h3>
            {scheduleDraft.map((phase, idx) => (
              <div key={phase.id} className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 bg-slate-50 border border-slate-200 rounded">
                <div className="md:col-span-4">
                  <label className="text-[10px] uppercase font-bold text-slate-500">Phase {phase.stepNumber}</label>
                  <input
                    type="text"
                    className="w-full mt-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white"
                    value={phase.title}
                    onChange={(e) => {
                      const next = [...scheduleDraft];
                      next[idx] = { ...phase, title: e.target.value };
                      setScheduleDraft(next);
                    }}
                  />
                </div>
                <div className="md:col-span-4">
                  <label className="text-[10px] uppercase font-bold text-slate-500">Timing Label</label>
                  <input
                    type="text"
                    className="w-full mt-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white"
                    value={phase.timingLabel}
                    onChange={(e) => {
                      const next = [...scheduleDraft];
                      next[idx] = { ...phase, timingLabel: e.target.value };
                      setScheduleDraft(next);
                    }}
                  />
                </div>
                <div className="md:col-span-4">
                  <label className="text-[10px] uppercase font-bold text-slate-500">Subtitle</label>
                  <input
                    type="text"
                    className="w-full mt-1 px-2.5 py-1.5 border border-slate-300 rounded text-xs bg-white"
                    value={phase.subtitle}
                    onChange={(e) => {
                      const next = [...scheduleDraft];
                      next[idx] = { ...phase, subtitle: e.target.value };
                      setScheduleDraft(next);
                    }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="flex justify-end pt-3 border-t border-slate-200">
            <button
              type="button"
              disabled={saving}
              onClick={handleSaveSettings}
              className="px-5 py-2 rounded bg-[#081A2A] hover:bg-slate-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Settings & Round Rules'}
            </button>
          </div>
          {settings && (
            <p className="text-[11px] text-slate-400">
              Last updated by {settings.updatedBy} on {new Date(settings.updatedAt).toLocaleString()}
            </p>
          )}
        </div>
      )}

      {/* TEAM REVIEW & ROUND MANAGEMENT MODAL */}
      {selectedReg && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg max-w-3xl w-full max-h-[92vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
              <div>
                <div className="font-mono text-xs text-orange-600 font-bold">
                  {selectedReg.registrationCode || selectedReg.id} · {selectedReg.teamSize || selectedReg.participants.length} Members
                </div>
                <h3 className="text-xl font-display font-black text-slate-900">{selectedReg.teamName}</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Theme: {getThemeById(selectedReg.themeId)?.name || selectedReg.themeId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedReg(null)}
                className="text-slate-400 hover:text-slate-800 text-xl font-bold cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 p-3.5 rounded border border-slate-200">
              <div>
                <div className="text-slate-500">Internal Fee Tier</div>
                <div className="font-bold text-slate-900 mt-0.5">{selectedReg.internalFeeTier}</div>
              </div>
              <div>
                <div className="text-slate-500">Fee Breakdown</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  ₹{selectedReg.feeAmountInr}
                  {selectedReg.couponCode && (
                    <span className="text-[10px] text-emerald-700 ml-1">
                      ({selectedReg.couponCode} −₹{selectedReg.discountAmountInr})
                    </span>
                  )}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Approved Domains</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {selectedReg.approvedDomainMatchCount}/{selectedReg.teamSize || selectedReg.participants.length}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Payment Status</div>
                <div className="font-bold text-slate-900 mt-0.5">{selectedReg.paymentStatus}</div>
              </div>
            </div>

            {(selectedReg.githubUrl || selectedReg.demoUrl || selectedReg.round1Submission?.githubUrl || selectedReg.round1Submission?.demoUrl) && (
              <div className="flex flex-wrap gap-3 text-xs bg-sky-50 border border-sky-200 rounded p-3">
                {(selectedReg.githubUrl || selectedReg.round1Submission?.githubUrl) && (
                  <a
                    href={selectedReg.githubUrl || selectedReg.round1Submission?.githubUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-sky-800 hover:underline"
                  >
                    GitHub Repository &rarr;
                  </a>
                )}
                {(selectedReg.demoUrl || selectedReg.round1Submission?.demoUrl) && (
                  <a
                    href={selectedReg.demoUrl || selectedReg.round1Submission?.demoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-bold text-emerald-800 hover:underline"
                  >
                    Live Demo / Prototype &rarr;
                  </a>
                )}
              </div>
            )}

            {/* Participants */}
            <div className="space-y-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Participants ({selectedReg.participants.length})
              </h4>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded">
                {selectedReg.participants.map((p) => (
                  <div key={p.id} className="p-3 text-xs grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <div className="font-bold text-slate-900">
                        {p.fullName} <span className="text-orange-600">({p.role})</span>
                      </div>
                      <div className="font-mono text-slate-600">{p.email}</div>
                      <div className={p.emailVerified ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                        {p.emailVerified ? '✓ OTP Verified' : 'Pending Verification'}
                      </div>
                    </div>
                    <div className="text-slate-600">
                      <div>{p.college}</div>
                      <div>{p.course} · {p.academicYear}</div>
                    </div>
                    <div className="text-slate-600 sm:text-right">
                      <div>{p.mobile || 'No mobile'}</div>
                      <div className="text-[10px] text-slate-400">Domain: {p.emailDomain}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Round 1 PPT Review & Round 2 Qualification */}
            <div className="border border-orange-200 bg-orange-50/40 rounded-lg p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-orange-900">
                  Round 1 PPT Review &amp; Round 2 Qualification
                </h4>
                {selectedReg.pptFileName ? (
                  <button
                    type="button"
                    onClick={() => handleDownloadPpt(selectedReg.id, selectedReg.pptFileName || 'deck')}
                    className="px-3 py-1.5 rounded bg-[#081A2A] hover:bg-slate-800 text-white text-[11px] font-bold cursor-pointer"
                  >
                    Download {selectedReg.pptFileName}
                  </button>
                ) : (
                  <span className="text-[11px] text-slate-500">No PPT uploaded yet</span>
                )}
              </div>

              {selectedReg.round1Submission?.notes && (
                <p className="text-xs text-slate-700 bg-white border border-orange-100 rounded p-2.5">
                  <strong>Team Note:</strong> {selectedReg.round1Submission.notes}
                </p>
              )}

              {/* PARTICIPANT AWS TECHNOLOGY INTEGRATION REVIEW */}
              <div className="bg-white border border-slate-300 rounded-lg p-3.5 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                  <div className="font-bold text-slate-900 uppercase tracking-wider text-[11px]">
                    Participant AWS Integration Review
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      selectedReg.awsIntegrationAcknowledged
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    Reg Ack: {selectedReg.awsIntegrationAcknowledged ? 'Confirmed' : 'Not Recorded'}
                  </span>
                </div>

                {selectedReg.round1Submission?.awsServices && selectedReg.round1Submission.awsServices.length > 0 ? (
                  <div className="space-y-2.5">
                    <div>
                      <div className="text-[10px] font-bold uppercase text-slate-500 mb-1">
                        AWS Services Used ({selectedReg.round1Submission.awsServices.length})
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedReg.round1Submission.awsServices.map((svc) => (
                          <span key={svc} className="px-2 py-0.5 rounded bg-orange-100 text-orange-900 font-semibold text-[11px]">
                            {svc}
                          </span>
                        ))}
                      </div>
                    </div>

                    {selectedReg.round1Submission.awsServicePurposes?.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[10px] font-bold uppercase text-slate-500">Purpose Per Service</div>
                        <ul className="space-y-1 bg-slate-50 border border-slate-200 rounded p-2">
                          {selectedReg.round1Submission.awsServicePurposes.map((sp) => (
                            <li key={sp.service}>
                              <strong>{sp.service}:</strong> {sp.purpose}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {selectedReg.round1Submission.awsIntegrationExplanation && (
                      <div>
                        <div className="text-[10px] font-bold uppercase text-slate-500">Integration Explanation</div>
                        <p className="text-slate-700 mt-0.5 whitespace-pre-wrap">
                          {selectedReg.round1Submission.awsIntegrationExplanation}
                        </p>
                      </div>
                    )}

                    {(selectedReg.round1Submission.awsDocumentation || selectedReg.round1Submission.awsDocumentationUrl) && (
                      <div>
                        <div className="text-[10px] font-bold uppercase text-slate-500">Project Documentation</div>
                        {selectedReg.round1Submission.awsDocumentation && (
                          <p className="text-slate-700 mt-0.5">{selectedReg.round1Submission.awsDocumentation}</p>
                        )}
                        {selectedReg.round1Submission.awsDocumentationUrl && (
                          <a
                            href={selectedReg.round1Submission.awsDocumentationUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-block mt-1 font-bold text-[#146EF5] hover:underline"
                          >
                            Open Documentation Link &rarr;
                          </a>
                        )}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2 pt-1">
                      {selectedReg.round1Submission.awsArchitectureFile && (
                        <button
                          type="button"
                          onClick={() =>
                            handleDownloadPpt(
                              selectedReg.id,
                              selectedReg.round1Submission?.awsArchitectureFile?.fileName || 'aws-architecture',
                              'architecture'
                            )
                          }
                          className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          Download Architecture Diagram
                        </button>
                      )}
                      {selectedReg.round1Submission.awsEvidenceFile && (
                        <button
                          type="button"
                          onClick={() =>
                            handleDownloadPpt(
                              selectedReg.id,
                              selectedReg.round1Submission?.awsEvidenceFile?.fileName || 'aws-evidence',
                              'evidence'
                            )
                          }
                          className="px-2.5 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold cursor-pointer"
                        >
                          Download Evidence File
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-rose-700 font-medium">
                    No AWS integration details submitted yet. Assess AWS usage under Technical Implementation (25%) and GitHub/Documentation (10%) once uploaded.
                  </p>
                )}

                <div className="border-t border-slate-200 pt-2.5 space-y-2">
                  <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={awsVerifiedDraft}
                      onChange={(e) => setAwsVerifiedDraft(e.target.checked)}
                      className="accent-emerald-600"
                    />
                    Verified genuine AWS integration (not merely listed in PPT/README)
                  </label>
                  <textarea
                    rows={2}
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded text-xs"
                    placeholder="Judge notes on AWS architecture, service choice, security & implementation quality..."
                    value={awsReviewNotesDraft}
                    onChange={(e) => setAwsReviewNotesDraft(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Round 1 Status</label>
                  <select
                    className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                    value={r1StatusDraft}
                    onChange={(e) => setR1StatusDraft(e.target.value as Round1SubmissionStatus)}
                  >
                    <option value="NOT_SUBMITTED">Not Submitted</option>
                    <option value="SUBMITTED">Submitted (Received)</option>
                    <option value="UNDER_REVIEW">Under Review</option>
                    <option value="SHORTLISTED">Shortlisted for Round 2</option>
                    <option value="REJECTED">Rejected</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Round 2 Status</label>
                  <select
                    className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                    value={r2StatusDraft}
                    onChange={(e) => setR2StatusDraft(e.target.value as Round2Status)}
                  >
                    <option value="NOT_QUALIFIED">Not Qualified</option>
                    <option value="QUALIFIED">Qualified for Final Round</option>
                    <option value="FINALIST">Finalist</option>
                    <option value="PRESENTED">Presented</option>
                    <option value="ELIMINATED">Eliminated</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Jury Score (0–100)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                    placeholder="e.g. 84.5"
                    value={juryScoreDraft}
                    onChange={(e) => setJuryScoreDraft(e.target.value)}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Assigned Judge</label>
                  <input
                    type="text"
                    className="w-full px-2.5 py-2 border border-slate-300 rounded bg-white"
                    placeholder="e.g. Dr. A. Sharma"
                    value={assignedJudgeDraft}
                    onChange={(e) => setAssignedJudgeDraft(e.target.value)}
                  />
                </div>
                <label className="flex items-center gap-2 font-bold text-slate-700 cursor-pointer self-end pb-2">
                  <input
                    type="checkbox"
                    checked={certEligibleDraft}
                    onChange={(e) => setCertEligibleDraft(e.target.checked)}
                    className="accent-[#FF9900]"
                  />
                  Eligible for Participation Certificate
                </label>
              </div>

              <div className="bg-white border border-orange-200 rounded p-3 space-y-2 text-xs">
                <label className="flex items-center justify-between font-bold text-slate-800 cursor-pointer">
                  <span>Use Weighted Rubric (25/25/20/20/10) for Round 1</span>
                  <input
                    type="checkbox"
                    checked={useR1Rubric}
                    onChange={(e) => setUseR1Rubric(e.target.checked)}
                    className="accent-[#FF9900]"
                  />
                </label>
                {useR1Rubric && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                    {(
                      [
                        ['innovation', 'Innov. 25%'],
                        ['technical', 'Tech 25%'],
                        ['impact', 'Impact 20%'],
                        ['presentation', 'Present 20%'],
                        ['documentation', 'Docs 10%'],
                      ] as const
                    ).map(([key, label]) => (
                      <div key={key}>
                        <label className="text-[10px] font-bold text-slate-500">{label}</label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          className="w-full mt-0.5 px-2 py-1 border border-slate-300 rounded font-mono"
                          value={r1RubricDraft[key]}
                          onChange={(e) => setR1RubricDraft((p) => ({ ...p, [key]: Number(e.target.value) || 0 }))}
                        />
                      </div>
                    ))}
                    <div className="col-span-2 sm:col-span-5 text-right font-mono font-bold text-orange-700">
                      Round 1 Weighted Total: {computeLiveWeighted(r1RubricDraft)} / 100
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-white border border-orange-200 rounded p-3 space-y-2 text-xs">
                <label className="flex items-center justify-between font-bold text-slate-800 cursor-pointer">
                  <span>Use Weighted Rubric (25/25/20/20/10) for Round 2 Final</span>
                  <input
                    type="checkbox"
                    checked={useR2Rubric}
                    onChange={(e) => setUseR2Rubric(e.target.checked)}
                    className="accent-[#FF9900]"
                  />
                </label>
                {useR2Rubric && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-1">
                    {(
                      [
                        ['innovation', 'Innov. 25%'],
                        ['technical', 'Tech 25%'],
                        ['impact', 'Impact 20%'],
                        ['presentation', 'Present 20%'],
                        ['documentation', 'Docs 10%'],
                      ] as const
                    ).map(([key, label]) => (
                      <div key={key}>
                        <label className="text-[10px] font-bold text-slate-500">{label}</label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          className="w-full mt-0.5 px-2 py-1 border border-slate-300 rounded font-mono"
                          value={r2RubricDraft[key]}
                          onChange={(e) => setR2RubricDraft((p) => ({ ...p, [key]: Number(e.target.value) || 0 }))}
                        />
                      </div>
                    ))}
                    <div className="col-span-2 sm:col-span-5 text-right font-mono font-bold text-emerald-700">
                      Round 2 Final Weighted Total: {computeLiveWeighted(r2RubricDraft)} / 100
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Round 1 Jury Feedback</label>
                <textarea
                  rows={2}
                  className="w-full px-3 py-2 border border-slate-300 rounded text-xs bg-white"
                  placeholder="Review comments, strengths, feedback..."
                  value={juryFeedbackDraft}
                  onChange={(e) => setJuryFeedbackDraft(e.target.value)}
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Round 2 Final Presentation Feedback</label>
                <textarea
                  rows={2}
                  className="w-full px-3 py-2 border border-slate-300 rounded text-xs bg-white"
                  placeholder="Final Google Meet presentation feedback..."
                  value={r2FeedbackDraft}
                  onChange={(e) => setR2FeedbackDraft(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSendTeamEmail(selectedReg.id, 'SHORTLISTED')}
                    className="px-2.5 py-1.5 rounded border border-emerald-600 text-emerald-700 hover:bg-emerald-50 text-[11px] font-bold cursor-pointer"
                  >
                    Email Shortlist
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSendTeamEmail(selectedReg.id, 'FINAL_ROUND')}
                    className="px-2.5 py-1.5 rounded border border-sky-600 text-sky-700 hover:bg-sky-50 text-[11px] font-bold cursor-pointer"
                  >
                    Email Google Meet Invite
                  </button>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleRoundReviewSave(selectedReg.id)}
                  className="px-4 py-2 rounded bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Round Review & Score'}
                </button>
              </div>
            </div>

            {/* Admin Registration Notes & Status */}
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Internal Admin Notes</label>
              <textarea
                rows={2}
                className="w-full px-3 py-2 border border-slate-300 rounded text-xs"
                value={adminNotesDraft}
                onChange={(e) => setAdminNotesDraft(e.target.value)}
              />
            </div>

            <div className="flex flex-wrap justify-between items-center gap-3 pt-3 border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-3">
                <div className="text-[11px] text-slate-500">
                  Confirm Email: <strong>{selectedReg.confirmationEmailStatus}</strong> · Receipt:{' '}
                  <strong>{selectedReg.receiptEmailStatus}</strong>
                </div>
                {!(selectedReg.status === 'CANCELLED' && String(selectedReg.adminNotes || '').includes('[ARCHIVED_BY_ADMIN')) && (
                  <button
                    type="button"
                    disabled={saving || deleting}
                    onClick={() => openDeleteModal(selectedReg)}
                    className="px-2.5 py-1.5 rounded border border-rose-300 text-rose-700 hover:bg-rose-50 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                  >
                    Delete Team
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleStatusUpdate(selectedReg.id, 'CONFIRMED')}
                  className="px-3.5 py-2 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                >
                  Approve Reg
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleStatusUpdate(selectedReg.id, 'WAITLISTED')}
                  className="px-3.5 py-2 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
                >
                  Waitlist
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleStatusUpdate(selectedReg.id, 'REJECTED')}
                  className="px-3.5 py-2 rounded bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                >
                  Reject Reg
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECURE DELETE TEAM CONFIRMATION MODAL */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-team-modal-title"
        >
          <div className="bg-white rounded-lg max-w-lg w-full p-6 space-y-4 shadow-2xl border border-rose-200">
            <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
              <div>
                <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-rose-600">
                  Admin Action · Requires Confirmation
                </div>
                <h3 id="delete-team-modal-title" className="text-lg font-display font-black text-slate-900 mt-0.5">
                  Delete Team Registration
                </h3>
              </div>
              <button
                type="button"
                disabled={deleting}
                onClick={closeDeleteModal}
                className="text-slate-400 hover:text-slate-800 text-xl font-bold cursor-pointer disabled:opacity-40"
                aria-label="Close modal"
              >
                ×
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-md p-3.5 space-y-2 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Team Name</span>
                  <span className="font-bold text-slate-900">{deleteTarget.teamName}</span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Registration ID</span>
                  <span className="font-mono font-bold text-slate-900">
                    {deleteTarget.registrationCode || deleteTarget.id}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Team Leader</span>
                  <span className="text-slate-800">
                    {deleteTarget.participants[0]?.fullName || 'N/A'}
                  </span>
                  <span className="block font-mono text-[11px] text-slate-500 break-all">
                    {deleteTarget.participants[0]?.email || ''}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Size &amp; Status</span>
                  <span className="text-slate-800 font-semibold">
                    {deleteTarget.teamSize || deleteTarget.participants.length} Members · {deleteTarget.status}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Payment</span>
                  <span className="text-slate-800 font-semibold">
                    {deleteTarget.paymentStatus}
                    {deleteTarget.feeAmountInr > 0 ? ` (₹${deleteTarget.feeAmountInr})` : ''}
                  </span>
                  {(deleteTarget.latestGatewayPaymentId || deleteTarget.latestGatewayOrderId) && (
                    <span className="block font-mono text-[10px] text-slate-500 break-all">
                      {deleteTarget.latestGatewayPaymentId || deleteTarget.latestGatewayOrderId}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Round 1 PPT</span>
                  <span className="text-slate-800 font-semibold">
                    {(deleteTarget.round1Status || 'NOT_SUBMITTED').replace('_', ' ')}
                  </span>
                </div>
              </div>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 leading-relaxed">
              <strong>Data Safety Notice:</strong> This safely archives the team as <code className="font-mono font-bold">CANCELLED</code>,
              removes it from active listings and KPI counts, and frees the team name. Underlying participant, payment,
              webhook, PPT submission, and audit log records remain <strong>preserved</strong> for financial reconciliation.
            </div>

            <div>
              <label htmlFor="delete-team-reason" className="block text-xs font-bold text-slate-700 mb-1">
                Reason for deletion (optional, recorded in audit log)
              </label>
              <input
                id="delete-team-reason"
                type="text"
                maxLength={260}
                disabled={deleting}
                placeholder="e.g. Duplicate test registration, withdrawn by team leader..."
                value={deleteReasonDraft}
                onChange={(e) => setDeleteReasonDraft(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded text-xs focus:outline-none focus:border-rose-500 disabled:bg-slate-100"
              />
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={deleteConfirmedCheck}
                disabled={deleting}
                onChange={(e) => setDeleteConfirmedCheck(e.target.checked)}
                className="mt-0.5 accent-rose-600"
              />
              <span>
                I confirm I want to remove <strong>{deleteTarget.teamName}</strong> (
                <code className="font-mono">{deleteTarget.registrationCode || deleteTarget.id}</code>) from active
                HACKNOVA 2027 registrations.
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                disabled={deleting}
                onClick={closeDeleteModal}
                className="px-4 py-2 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!deleteConfirmedCheck || deleting}
                onClick={handleConfirmDeleteTeam}
                className="px-4 py-2 rounded bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {deleting ? 'Deleting...' : 'Confirm Delete Team'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
