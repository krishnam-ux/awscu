export type TeamSize = 2 | 3;

export type Round1SubmissionStatus =
  | 'NOT_SUBMITTED'
  | 'SUBMITTED'
  | 'UNDER_REVIEW'
  | 'SHORTLISTED'
  | 'REJECTED';

export type Round2Status =
  | 'NOT_QUALIFIED'
  | 'QUALIFIED'
  | 'FINALIST'
  | 'PRESENTED'
  | 'ELIMINATED';

export type ChallengeThemeId =
  | 'ai-automation'
  | 'healthcare-wellness'
  | 'education-innovation'
  | 'smart-cities-sustainability'
  | 'cybersecurity-safety'
  | 'fintech-digital';

export type LegacyChallengeThemeId =
  | 'ai-ml'
  | 'web-development'
  | 'app-development'
  | 'cloud-devops'
  | 'cybersecurity'
  | 'open-innovation';

export type ParticipantRole = 'LEADER' | 'MEMBER';

export type RegistrationStatus =
  | 'DRAFT'
  | 'VERIFYING'
  | 'PAYMENT_PENDING'
  | 'CONFIRMED'
  | 'WAITLISTED'
  | 'REJECTED'
  | 'CANCELLED';

export type PaymentStatus =
  | 'PENDING'
  | 'NOT_REQUIRED'
  | 'ORDER_CREATED'
  | 'CAPTURED'
  | 'FAILED'
  | 'CANCELLED'
  | 'REFUNDED';

export type InternalFeeTier =
  | 'CUUP_VERIFIED_WAIVED'
  | 'EXTERNAL_STANDARD_FEE'
  | 'UNCOMPUTED';

export type EmailDeliveryState =
  | 'NOT_SENT'
  | 'SENT'
  | 'SIMULATED'
  | 'FAILED';

export interface ChallengeTheme {
  id: ChallengeThemeId;
  name: string;
  shortTitle: string;
  description: string;
  focusAreas: string[];
  code: string;
  imagePath: string;
  imageAlt: string;
  accentHex: string;
}

export interface SchedulePhase {
  id: string;
  stepNumber: string;
  title: string;
  subtitle: string;
  description: string;
  timingLabel: string; // e.g., "Timing TBA" or admin-configured string (no invented dates)
}

export interface JudgingRubricScores {
  innovation: number; // 25% (0-100 scale)
  technical: number; // 25% (0-100 scale)
  impact: number; // 20% (0-100 scale)
  presentation: number; // 20% (0-100 scale)
  documentation: number; // 10% (0-100 scale)
}

export interface CouponRecord {
  code: string;
  discountInr: number;
  active: boolean;
  usageLimit: number | null; // null = unlimited
  usedCount: number;
  expiresAt?: string | null; // optional ISO expiry timestamp (backward-compatible)
  description: string;
  updatedAt: string;
  updatedBy: string;
}

export interface WinnerAnnouncement {
  rank: number; // 1, 2, 3, or special mention
  label: string; // e.g., "1st Place", "Best Innovation"
  registrationId: string;
  registrationCode: string;
  teamName: string;
  themeName: string;
  finalScore: number | null;
}

export interface InnovationChallengeSettings {
  registrationOpen: boolean;
  pptSubmissionsOpen: boolean;
  pptMaxFileSizeMb: number;
  round2DateLabel: string;
  round2DurationLabel: string;
  round2MeetUrl: string;
  round2DetailsLabel: string;
  resultsPublished: boolean;
  winners: WinnerAnnouncement[];
  participationCertificatesEnabled: boolean;
  rewardsSummary: string;
  updatedAt: string;
  updatedBy: string;
  schedulePhases: SchedulePhase[];
}

export interface AwsServiceEntry {
  service: string;
  purpose: string;
}

export interface AwsAssetMeta {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storageProvider: 'DB_INLINE' | 'S3';
  s3Bucket: string | null;
  s3Key: string | null;
}

export interface Round1SubmissionRecord {
  id: string;
  registrationId: string;
  registrationCode: string;
  projectTitle: string;
  projectDescription: string;
  githubUrl: string;
  demoUrl: string;
  awsServices: string[];
  awsServicePurposes: AwsServiceEntry[];
  awsIntegrationExplanation: string;
  awsDocumentation: string;
  awsDocumentationUrl: string;
  awsArchitectureFile: AwsAssetMeta | null;
  awsArchitectureDataBase64: string; // STRICTLY server-only — omitted from list APIs
  awsEvidenceFile: AwsAssetMeta | null;
  awsEvidenceDataBase64: string; // STRICTLY server-only — omitted from list APIs
  awsIntegrationVerified: boolean;
  awsReviewNotes: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storageProvider: 'DB_INLINE' | 'S3';
  s3Bucket: string | null;
  s3Key: string | null;
  storageDataBase64: string; // STRICTLY server-only — omitted from list APIs
  uploadedByEmail: string;
  notes: string;
  status: Round1SubmissionStatus;
  rubricScores: JudgingRubricScores | null;
  juryScore: number | null;
  juryFeedback: string;
  round2RubricScores: JudgingRubricScores | null;
  round2Score: number | null;
  round2Feedback: string;
  assignedJudge: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  submittedAt: string;
  updatedAt: string;
}

export type Round1SubmissionMeta = Omit<
  Round1SubmissionRecord,
  'storageDataBase64' | 'awsArchitectureDataBase64' | 'awsEvidenceDataBase64'
>;

export interface InnovationParticipant {
  id: string;
  registrationId: string;
  slot: 1 | 2 | 3;
  role: ParticipantRole;
  fullName: string;
  email: string;
  emailDomain: string;
  college: string;
  course: string;
  academicYear: string;
  mobile: string;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  otpLastSentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InnovationRegistration {
  id: string;
  registrationCode: string | null; // e.g. 48HIC27-00001 once finalized/ordered
  sessionTokenHash: string;
  teamName: string;
  teamNameNormalized: string;
  teamSize: TeamSize;
  themeId: ChallengeThemeId;
  projectTitle: string;
  projectDescription: string;
  status: RegistrationStatus;
  // Internal server-only fields — NEVER expose to public API responses
  internalFeeTier: InternalFeeTier;
  originalAmountInr: number;
  couponCode: string | null;
  discountAmountInr: number;
  feeAmountInr: number;
  feeAmountPaise: number;
  currency: 'INR';
  approvedDomainMatchCount: number;
  paymentStatus: PaymentStatus;
  paymentGateway: string | null;
  latestGatewayOrderId: string | null;
  latestGatewayPaymentId: string | null;
  confirmationEmailStatus: EmailDeliveryState;
  confirmationEmailSentAt: string | null;
  receiptEmailStatus: EmailDeliveryState;
  receiptEmailSentAt: string | null;
  adminNotes: string;
  duplicateFlag: boolean;
  duplicateFlagReason: string;
  ipAddress: string;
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
  submittedAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
  participants: InnovationParticipant[];
}

export interface EmailOtpRecord {
  id: string;
  registrationId: string;
  participantSlot: 1 | 2 | 3;
  email: string;
  otpHash: string; // HMAC-SHA256 hash — plaintext OTP is never stored
  otpSalt: string;
  expiresAt: string;
  resendAvailableAt: string;
  attempts: number;
  maxAttempts: number;
  consumedAt: string | null;
  invalidatedAt: string | null;
  deliveryStatus: EmailDeliveryState;
  providerMessageId: string | null;
  createdAt: string;
}

export interface PaymentTransactionRecord {
  id: string;
  registrationId: string;
  idempotencyKey: string;
  gateway: 'RAZORPAY';
  gatewayOrderId: string;
  gatewayPaymentId: string | null;
  gatewaySignature: string | null;
  amountPaise: number;
  currency: 'INR';
  status: PaymentStatus;
  failureCode: string | null;
  failureDescription: string | null;
  webhookEventId: string | null;
  checkoutVerifiedAt?: string | null;
  webhookVerifiedAt: string | null;
  rawPayloadMeta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export type EmailOutboxType = 'REGISTRATION_CONFIRMATION' | 'PAYMENT_RECEIPT';
export type EmailOutboxStatus = 'PENDING' | 'PROCESSING' | 'SENT' | 'SIMULATED' | 'FAILED';

export interface EmailOutboxRecord {
  id: string;
  idempotencyKey: string;
  registrationId: string;
  paymentOrderId: string | null;
  emailType: EmailOutboxType;
  status: EmailOutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lockedAt: string | null;
  sentAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RegistrationAuditLog {
  id: string;
  registrationId: string | null;
  action: string;
  actor: string;
  actorType: 'PARTICIPANT' | 'SYSTEM' | 'WEBHOOK' | 'ADMIN';
  details: string;
  metadata: Record<string, unknown>;
  ipAddress: string;
  createdAt: string;
}

/**
 * STRICTLY PUBLIC-SAFE VIEW — Never includes internalFeeTier, feeAmountInr,
 * approvedDomainMatchCount, emailDomain allowlist checks, or adminNotes.
 */
export interface PublicParticipantStatus {
  slot: 1 | 2 | 3;
  role: ParticipantRole;
  fullName: string;
  email: string;
  college: string;
  course: string;
  academicYear: string;
  mobile: string;
  emailVerified: boolean;
  emailVerifiedAt: string | null;
  otpSent: boolean;
  otpExpiresAt: string | null;
  resendAvailableAt: string | null;
  otpSendsUsed?: number;
  otpSendsRemaining?: number;
  otpMaxSends?: number;
  otpRateLimitResetAt?: string | null;
  otpAttemptsRemaining?: number | null;
  otpMaxAttemptsReached?: boolean;
}

export interface PublicFeePreview {
  originalAmountInr: number;
  couponCode: string | null;
  discountAmountInr: number;
  finalAmountInr: number;
  requiresPayment: boolean;
}

export interface PublicRegistrationSessionView {
  registrationId: string;
  registrationCode: string | null;
  teamName: string;
  teamSize: TeamSize;
  themeId: ChallengeThemeId;
  themeName: string;
  projectTitle: string;
  projectDescription: string;
  status: RegistrationStatus;
  allEmailsVerified: boolean;
  awsIntegrationAcknowledged: boolean;
  feePreview?: PublicFeePreview | null;
  participants: PublicParticipantStatus[];
  round1Status: Round1SubmissionStatus;
  round2Status: Round2Status;
  pptSubmittedAt: string | null;
  pptFileName: string | null;
  confirmedAt: string | null;
}

export interface PublicConfirmationView {
  registrationCode: string;
  teamName: string;
  teamSize: TeamSize;
  themeId: ChallengeThemeId;
  themeName: string;
  projectTitle: string;
  status: RegistrationStatus;
  round1Status: Round1SubmissionStatus;
  round2Status: Round2Status;
  pptSubmittedAt: string | null;
  pptFileName: string | null;
  participants: Array<{
    slot: 1 | 2 | 3;
    role: ParticipantRole;
    fullName: string;
    college: string;
  }>;
  confirmedAt: string;
  eventName: string;
}

export interface PublicPaymentOrderView {
  required: true;
  gateway: 'RAZORPAY';
  mode: 'SANDBOX' | 'LIVE' | 'UNCONFIGURED';
  registrationCode: string;
  originalAmountInr?: number;
  couponCode?: string | null;
  discountAmountInr?: number;
  finalAmountInr?: number;
  orderId?: string;
  keyId?: string;
  amountPaise?: number;
  currency?: 'INR';
  teamName: string;
  prefill?: {
    name: string;
    email: string;
    contact: string;
  };
  message: string;
}

export interface AdminRegistrationSummary {
  total: number;
  twoMemberCount: number;
  threeMemberCount: number;
  confirmed: number;
  paymentPending: number;
  verifying: number;
  waitlisted: number;
  rejected: number;
  duplicateFlagged: number;
  zeroFeeCount: number;
  paidFeeCount: number;
  couponUsedCount: number;
  totalDiscountInr: number;
  collectedRevenueInr: number;
  pptSubmittedCount: number;
  shortlistedCount: number;
  round2QualifiedCount: number;
  byTheme: Array<{ themeId: ChallengeThemeId; themeName: string; count: number }>;
  byCollege: Array<{ college: string; participantCount: number; teamCount: number }>;
  emailsSent: number;
  emailsFailed: number;
}
