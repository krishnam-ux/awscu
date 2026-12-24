import { sendEmail } from '@/lib/email/service';
import { getAwsSesStatus, sendViaAwsSesSmtp } from '@/lib/awsSesEmail';
import { IC27_EVENT_META, getThemeById } from '@/lib/innovationChallengeConfig';
import { emitStructuredLog } from '@/lib/cloudwatchLogger';
import {
  buildHacknovaDetailCard,
  getHacknovaEmailCidAttachments,
  renderHacknovaBrandedEmail,
  renderHacknovaRegistrationEmail,
  type HacknovaEmailAttachment,
  type HacknovaEmailDetailRow,
} from '@/lib/hacknovaRegistrationEmailTemplate';
import type { EmailType } from '@/types/email';
import type {
  EmailDeliveryState,
  InnovationRegistration,
  PaymentTransactionRecord,
  Round1SubmissionRecord,
} from '@/types/innovationChallenge';

const HACKNOVA_EVENT_URL = 'https://www.awssbgcuup.tech/innovation-challenge-2027';

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeUrl(value: string): string {
  const trimmed = String(value || '').trim();
  if (/^https?:\/\//i.test(trimmed)) return escapeHtml(trimmed);
  return '';
}

function regIdPill(regCode: string): string {
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0">
    <tr>
      <td style="background-color:#F5EFFC;border:1px solid #DFD1F3;border-radius:6px;padding:6px 12px;font-family:'Courier New',Courier,monospace;font-size:12px;color:#4B1286;font-weight:700;">
        Registration ID: <span style="color:#14122B;">${escapeHtml(regCode)}</span>
      </td>
    </tr>
  </table>`;
}

export interface EmailDispatchResult {
  deliveryStatus: EmailDeliveryState;
  messageId: string | null;
  provider?: 'AWS_SES' | 'RESEND' | 'SIMULATED';
  error?: string;
}

/**
 * Dispatches transactional email via Amazon SES SMTP when configured,
 * falling back cleanly to the existing Resend email service.
 */
async function dispatchHackathonEmail(params: {
  to: string;
  recipientName: string;
  subject: string;
  html: string;
  text: string;
  type: EmailType;
  metadata?: Record<string, unknown>;
  attachments?: HacknovaEmailAttachment[];
}): Promise<EmailDispatchResult> {
  if (process.env.IC27_DISABLE_REAL_EMAIL === 'true') {
    return {
      deliveryStatus: 'SIMULATED',
      messageId: `sim_${params.type}_${Date.now()}`,
      provider: 'SIMULATED',
    };
  }

  const resolvedAttachments =
    params.attachments || (params.html.includes('cid:hn-') ? getHacknovaEmailCidAttachments() : undefined);

  const sesStatus = getAwsSesStatus();
  if (sesStatus.configured) {
    try {
      const sesRes = await sendViaAwsSesSmtp({
        to: params.to,
        subject: params.subject,
        html: params.html,
        text: params.text,
      });
      emitStructuredLog('INFO', 'EMAIL_SENT_SES', { type: params.type, recipient: params.to, messageId: sesRes.messageId });
      return { deliveryStatus: 'SENT', messageId: sesRes.messageId, provider: 'AWS_SES' };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'SES delivery failed';
      emitStructuredLog('WARN', 'EMAIL_SES_FALLBACK_RESEND', { type: params.type, recipient: params.to, error: message });
    }
  }

  const res = await sendEmail({
    to: params.to,
    recipientName: params.recipientName,
    subject: params.subject,
    html: params.html,
    text: params.text,
    type: params.type,
    category: 'EVENTS',
    triggeredBy: 'SYSTEM_AUTO',
    metadata: params.metadata,
    attachments: resolvedAttachments,
  });

  if (res.status === 'SIMULATED') {
    return { deliveryStatus: 'SIMULATED', messageId: res.messageId || null, provider: 'SIMULATED' };
  }
  return {
    deliveryStatus: res.success ? 'SENT' : 'FAILED',
    messageId: res.messageId || null,
    provider: 'RESEND',
    error: res.error,
  };
}

/**
 * Sends a unique 6-digit OTP email.
 * STRICT: Contains ZERO pricing, college-domain, or fee classification information.
 */
export async function sendParticipantOtpEmail(params: {
  recipientEmail: string;
  recipientName: string;
  teamName: string;
  otpCode: string;
  expiresMinutes: number;
}): Promise<EmailDispatchResult> {
  const safeName = escapeHtml(params.recipientName || 'Participant');
  const safeTeam = escapeHtml(params.teamName);
  const safeOtp = escapeHtml(params.otpCode);

  const featureBlockHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F7F3FC;border:1.5px solid #D9C6F2;border-top:3px solid #7A28B8;border-radius:12px;">
      <tr>
        <td align="center" style="padding:24px 20px 20px 20px;">
          <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase;color:#6A22B0;margin-bottom:10px;">
            One-Time Verification Code
          </div>
          <div class="otp-code" style="font-family:'Courier New',Courier,monospace;font-size:36px;font-weight:900;letter-spacing:10px;color:#14122B;padding:10px 14px 10px 24px;background-color:#FFFFFF;border:1.5px dashed #B997E6;border-radius:10px;display:inline-block;">
            ${safeOtp}
          </div>
          <div style="font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12.5px;color:#4C4363;margin-top:12px;">
            This code expires in <strong style="color:#F26F18;">${params.expiresMinutes} minutes</strong> and can be used only once.
          </div>
        </td>
      </tr>
    </table>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:14px;background-color:#FFF5EC;border:1px solid #FAD3B5;border-left:3.5px solid #F26F18;border-radius:8px;">
      <tr>
        <td style="padding:12px 14px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:12px;color:#5D3418;line-height:1.55;">
          <strong style="color:#C75308;">Security Notice:</strong> Never share this verification code with anyone. It is bound strictly to your current HACKNOVA 2027 team registration session.
        </td>
      </tr>
    </table>
  `;

  const html = renderHacknovaBrandedEmail(
    {
      pageTitle: `Verification Code — ${IC27_EVENT_META.fullTitle}`,
      preheader: `${params.otpCode} is your HACKNOVA 2027 email verification code for team ${params.teamName}.`,
      badgeLabel: 'Email Verification',
      badgeTone: 'purple',
      greetingHtml: `Hello ${safeName},`,
      leadHtml: `Please verify your email address for team <strong style="color:#2D1B69;">${safeTeam}</strong> to continue your <strong>HACKNOVA 2027</strong> registration.`,
      subcopyHtml: 'Enter the 6-digit one-time verification code below on the registration page.',
      showLaptop: true,
      featureBlockHtml,
      showEventInfoStrip: false,
      ctaLabel: 'Return to HACKNOVA 2027',
      ctaUrl: `${HACKNOVA_EVENT_URL}/register`,
      footerNote: `This verification code was sent to ${escapeHtml(params.recipientEmail)}. If you did not request it, you can safely ignore this email.`,
      recipientEmail: params.recipientEmail,
    },
    { assetMode: 'cid' }
  );

  return dispatchHackathonEmail({
    to: params.recipientEmail,
    recipientName: params.recipientName,
    subject: `${params.otpCode} — Email Verification Code | ${IC27_EVENT_META.fullTitle}`,
    html,
    text: [
      `${IC27_EVENT_META.fullTitle} — ${IC27_EVENT_META.tagline}`,
      `Organized by ${IC27_EVENT_META.organizer}`,
      '',
      `Hello ${params.recipientName || 'Participant'},`,
      `Your verification code for team "${params.teamName}" is: ${params.otpCode}`,
      `This code expires in ${params.expiresMinutes} minutes and can only be used once.`,
      '',
      'Security notice: Never share this code with anyone.',
    ].join('\n'),
    type: 'ic27_otp_verification',
    metadata: { event: IC27_EVENT_META.shortCode, teamName: params.teamName },
    attachments: getHacknovaEmailCidAttachments(),
  });
}

/**
 * Sends Registration Confirmation email to Team Leader.
 * STRICT: Does NOT mention internal fee classification or college-based pricing rules.
 */
export async function sendRegistrationConfirmationEmail(
  registration: InnovationRegistration
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) {
    return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  }

  const theme = getThemeById(registration.themeId);
  const themeName = theme?.name || registration.themeId;
  const regCode = registration.registrationCode || registration.id;
  const eventUrl = HACKNOVA_EVENT_URL;

  const html = renderHacknovaRegistrationEmail(
    {
      teamName: registration.teamName,
      registrationId: regCode,
      eventUrl,
      recipientEmail: leader.email,
    },
    { assetMode: 'cid' }
  );

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Registration Confirmed (${regCode}) — HACKNOVA 2027`,
    html,
    text: [
      `HACKNOVA 2027 — A 48-Hour Online Innovation Challenge`,
      `Organized by AWS Student Builder Group, Chandigarh University – Uttar Pradesh`,
      '',
      `Hello ${registration.teamName},`,
      `Your registration for HACKNOVA 2027 has been successfully confirmed!`,
      `Registration ID: ${regCode}`,
      `Theme: ${themeName}`,
      '',
      `Duration: 48 Hours (Online)`,
      `Team Size: 2–3 Members`,
      `Registration Fee: ₹200 per Team`,
      `Rounds: Round 1: PPT Submission | Round 2: Final Round`,
      '',
      `What's Next:`,
      `- Prepare your solution as per the selected theme.`,
      `- Submit your PPT for Round 1 within the given timeline.`,
      `- Shortlisted teams will move to the final round.`,
      `- Keep an eye on your email for further updates.`,
      '',
      `View Event Details: ${eventUrl}`,
      '',
      `Regards,`,
      `AWS Student Builder Group`,
      `Chandigarh University – Uttar Pradesh`,
      `Email: awssbgchandigarhuniversity@gmail.com | Web: www.awssbgcuup.tech`,
    ].join('\n'),
    type: 'ic27_registration_confirmation',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode, registrationId: registration.id },
    attachments: getHacknovaEmailCidAttachments(),
  });
}

/**
 * Sends a payment receipt strictly using verified gateway payment data.
 * Shows original fee, coupon discount (when used), and final paid amount.
 * Never mentions internal fee classification or college eligibility rules.
 */
export async function sendPaymentReceiptEmail(
  registration: InnovationRegistration,
  payment: PaymentTransactionRecord
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) {
    return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  }
  const verifiedAt = payment.webhookVerifiedAt || payment.checkoutVerifiedAt || null;
  if (payment.status !== 'CAPTURED' || !verifiedAt) {
    return { deliveryStatus: 'FAILED', messageId: null, error: 'Payment not server-verified.' };
  }
  const verifiedViaLabel = payment.webhookVerifiedAt ? 'Webhook' : 'Checkout Signature';

  const regCode = registration.registrationCode || registration.id;
  const amountDisplay = `INR ${(payment.amountPaise / 100).toFixed(2)}`;
  const verifiedAtIso = new Date(verifiedAt).toISOString();

  const rows: HacknovaEmailDetailRow[] = [
    {
      label: 'Registration ID',
      valueHtml: `<span style="font-family:'Courier New',Courier,monospace;font-weight:800;color:#4B1286;">${escapeHtml(regCode)}</span>`,
    },
    { label: 'Team Name', valueHtml: `<strong>${escapeHtml(registration.teamName)}</strong>` },
  ];

  if (registration.couponCode && registration.discountAmountInr > 0) {
    rows.push({
      label: 'Original Team Fee',
      valueHtml: `INR ${registration.originalAmountInr.toFixed(2)}`,
    });
    rows.push({
      label: `Coupon (${registration.couponCode})`,
      valueHtml: `<strong style="color:#13733B;">&minus;INR ${registration.discountAmountInr.toFixed(2)}</strong>`,
    });
  }

  rows.push(
    {
      label: 'Amount Paid',
      valueHtml: `<strong style="color:#13733B;font-size:14px;">${escapeHtml(amountDisplay)}</strong>`,
    },
    {
      label: 'Order ID',
      valueHtml: `<span style="font-family:'Courier New',Courier,monospace;font-size:11.5px;color:#2D2944;">${escapeHtml(payment.gatewayOrderId)}</span>`,
    },
    {
      label: 'Payment ID',
      valueHtml: `<span style="font-family:'Courier New',Courier,monospace;font-size:11.5px;color:#2D2944;">${escapeHtml(payment.gatewayPaymentId || 'N/A')}</span>`,
    },
    {
      label: 'Verified At',
      valueHtml: `<span style="font-size:11.5px;color:#3A3550;">${escapeHtml(verifiedAtIso)} (${escapeHtml(verifiedViaLabel)})</span>`,
    }
  );

  const html = renderHacknovaBrandedEmail(
    {
      pageTitle: `Payment Receipt — ${regCode}`,
      preheader: `Payment receipt of ${amountDisplay} confirmed for team ${registration.teamName} (${regCode}).`,
      badgeLabel: 'Payment Receipt',
      badgeTone: 'green',
      greetingHtml: `Hello ${escapeHtml(leader.fullName)},`,
      leadHtml: `Thank you! We have verified your team payment for <strong style="color:#2D1B69;">HACKNOVA 2027</strong>.`,
      subcopyHtml: 'Please retain this official receipt along with your order and payment IDs for your records.',
      heroPillHtml: regIdPill(regCode),
      showLaptop: true,
      featureBlockHtml: buildHacknovaDetailCard(rows, '#13733B'),
      showEventInfoStrip: true,
      ctaLabel: 'View Event Details',
      ctaUrl: HACKNOVA_EVENT_URL,
      footerNote: `This payment receipt was sent to ${escapeHtml(leader.email)} for HACKNOVA 2027.`,
      recipientEmail: leader.email,
    },
    { assetMode: 'cid' }
  );

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Payment Receipt (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html,
    text: [
      `${IC27_EVENT_META.fullTitle} — Payment Receipt`,
      `Registration ID: ${regCode}`,
      `Team Name: ${registration.teamName}`,
      registration.couponCode ? `Coupon Applied: ${registration.couponCode} (-INR ${registration.discountAmountInr})` : '',
      `Amount Paid: ${amountDisplay}`,
      `Order ID: ${payment.gatewayOrderId}`,
      `Payment ID: ${payment.gatewayPaymentId || 'N/A'}`,
      `Verified At: ${verifiedAtIso} (${verifiedViaLabel})`,
    ]
      .filter(Boolean)
      .join('\n'),
    type: 'ic27_payment_receipt',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode, orderId: payment.gatewayOrderId },
    attachments: getHacknovaEmailCidAttachments(),
  });
}

export async function sendProjectSubmissionConfirmationEmail(
  registration: InnovationRegistration,
  submission: Round1SubmissionRecord
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) {
    return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  }
  const regCode = registration.registrationCode || registration.id;
  const projectTitle = submission.projectTitle || registration.projectTitle || 'Untitled';
  const safeGithub = sanitizeUrl(submission.githubUrl || '');
  const safeDemo = sanitizeUrl(submission.demoUrl || '');

  const rows: HacknovaEmailDetailRow[] = [
    {
      label: 'Registration ID',
      valueHtml: `<span style="font-family:'Courier New',Courier,monospace;font-weight:800;color:#4B1286;">${escapeHtml(regCode)}</span>`,
    },
    { label: 'Team Name', valueHtml: `<strong>${escapeHtml(registration.teamName)}</strong>` },
    { label: 'Project Title', valueHtml: `<strong>${escapeHtml(projectTitle)}</strong>` },
    { label: 'Presentation Deck', valueHtml: escapeHtml(submission.fileName) },
  ];
  if (submission.githubUrl) {
    rows.push({
      label: 'GitHub Repository',
      valueHtml: safeGithub
        ? `<a href="${safeGithub}" target="_blank" rel="noopener noreferrer" style="color:#6A22B0;font-weight:600;text-decoration:underline;word-break:break-all;">${escapeHtml(submission.githubUrl)}</a>`
        : escapeHtml(submission.githubUrl),
    });
  }
  if (submission.demoUrl) {
    rows.push({
      label: 'Prototype / Demo',
      valueHtml: safeDemo
        ? `<a href="${safeDemo}" target="_blank" rel="noopener noreferrer" style="color:#6A22B0;font-weight:600;text-decoration:underline;word-break:break-all;">${escapeHtml(submission.demoUrl)}</a>`
        : escapeHtml(submission.demoUrl),
    });
  }
  rows.push({
    label: 'Submitted At',
    valueHtml: escapeHtml(submission.submittedAt),
  });

  const html = renderHacknovaBrandedEmail(
    {
      pageTitle: `Submission Received — ${regCode}`,
      preheader: `Your Round 1 PPT submission for team ${registration.teamName} (${regCode}) has been received.`,
      badgeLabel: 'Round 1 Submission Received',
      badgeTone: 'green',
      greetingHtml: `Hello ${escapeHtml(leader.fullName)},`,
      leadHtml: `Your Round 1 presentation deck for <strong style="color:#2D1B69;">${escapeHtml(registration.teamName)}</strong> has been received and recorded.`,
      subcopyHtml: 'Our evaluation panel will review all Round 1 submissions and notify shortlisted teams via email.',
      heroPillHtml: regIdPill(regCode),
      showLaptop: true,
      featureBlockHtml: buildHacknovaDetailCard(rows, '#6A22B0'),
      showEventInfoStrip: false,
      nextSectionTitle: "What's Next?",
      nextBullets: [
        'Your Round 1 submission is locked to protect integrity.',
        'If an update is urgently required, email <a href="mailto:awssbgchandigarhuniversity@gmail.com" style="color:#6A22B0;text-decoration:underline;">awssbgchandigarhuniversity@gmail.com</a>.',
        'Shortlisted teams will receive Round 2 Final Round details by email.',
      ],
      ctaLabel: 'View Event Details',
      ctaUrl: HACKNOVA_EVENT_URL,
      footerNote: `This submission acknowledgement was sent to ${escapeHtml(leader.email)} for HACKNOVA 2027.`,
      recipientEmail: leader.email,
    },
    { assetMode: 'cid' }
  );

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Submission Received (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html,
    text: `Project submission received for ${registration.teamName} (${regCode}). Project: ${projectTitle}. Deck: ${submission.fileName}. GitHub: ${submission.githubUrl || 'N/A'}.`,
    type: 'ic27_submission_confirmation',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode },
    attachments: getHacknovaEmailCidAttachments(),
  });
}

export async function sendShortlistingAnnouncementEmail(
  registration: InnovationRegistration
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  const regCode = registration.registrationCode || registration.id;
  const theme = getThemeById(registration.themeId);
  const themeName = theme?.name || registration.themeId;

  const featureBlockHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#ECFDF3;border:1px solid #B9EBD0;border-left:4px solid #13733B;border-radius:10px;">
      <tr>
        <td style="padding:18px 20px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
          <div style="font-size:11px;font-weight:800;letter-spacing:1.4px;text-transform:uppercase;color:#13733B;margin-bottom:6px;">
            Round 1 Evaluation Result
          </div>
          <div style="font-size:17px;font-weight:800;color:#14122B;margin-bottom:6px;">
            Status: <span style="color:#13733B;">Shortlisted for Round 2</span>
          </div>
          <div style="font-size:13px;color:#2D4035;line-height:1.55;">
            Team <strong>${escapeHtml(registration.teamName)}</strong> (${escapeHtml(regCode)}) &middot; Theme: <strong>${escapeHtml(themeName)}</strong>
          </div>
        </td>
      </tr>
    </table>
  `;

  const html = renderHacknovaBrandedEmail(
    {
      pageTitle: `Shortlisted — ${regCode}`,
      preheader: `Congratulations! Team ${registration.teamName} (${regCode}) has been shortlisted for Round 2 of HACKNOVA 2027.`,
      badgeLabel: 'Round 1 Shortlist',
      badgeTone: 'green',
      greetingHtml: `Congratulations ${escapeHtml(registration.teamName)}!`,
      leadHtml: `Your team has been <strong style="color:#13733B;">shortlisted</strong> in Round 1 Initial Evaluation of <strong style="color:#2D1B69;">HACKNOVA 2027</strong>.`,
      subcopyHtml: 'You stood out among participating teams and are advancing to the Round 2 Final Presentation.',
      heroPillHtml: regIdPill(regCode),
      showLaptop: true,
      featureBlockHtml,
      showEventInfoStrip: false,
      nextSectionTitle: "What's Next?",
      nextBullets: [
        'Watch your inbox for your Round 2 Final Presentation invite and Google Meet link.',
        'Keep your final presentation deck and working demonstration ready.',
        'Ensure all team members are available during your assigned slot.',
      ],
      ctaLabel: 'View Event Details',
      ctaUrl: HACKNOVA_EVENT_URL,
      footerNote: `This shortlist notification was sent to ${escapeHtml(leader.email)} for HACKNOVA 2027.`,
      recipientEmail: leader.email,
    },
    { assetMode: 'cid' }
  );

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Shortlisted for Round 2 (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html,
    text: `Congratulations! Team ${registration.teamName} (${regCode}) has been shortlisted for Round 2 of ${IC27_EVENT_META.fullTitle}.`,
    type: 'ic27_shortlisted_announcement',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode },
    attachments: getHacknovaEmailCidAttachments(),
  });
}

export async function sendFinalRoundInvitationEmail(
  registration: InnovationRegistration,
  details: { dateLabel: string; durationLabel: string; meetUrl: string; notes?: string }
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  const regCode = registration.registrationCode || registration.id;
  const safeMeetUrl = sanitizeUrl(details.meetUrl || '');

  const rows: HacknovaEmailDetailRow[] = [
    {
      label: 'Registration ID',
      valueHtml: `<span style="font-family:'Courier New',Courier,monospace;font-weight:800;color:#4B1286;">${escapeHtml(regCode)}</span>`,
    },
    { label: 'Date & Time', valueHtml: `<strong>${escapeHtml(details.dateLabel)}</strong>` },
    { label: 'Duration', valueHtml: `<strong>${escapeHtml(details.durationLabel)}</strong>` },
    {
      label: 'Google Meet',
      valueHtml: safeMeetUrl
        ? `<a href="${safeMeetUrl}" target="_blank" rel="noopener noreferrer" style="color:#F26F18;font-weight:700;text-decoration:underline;word-break:break-all;">${escapeHtml(details.meetUrl)}</a>`
        : '<span style="color:#5A4B73;">To be shared shortly</span>',
    },
  ];
  if (details.notes) {
    rows.push({
      label: 'Instructions',
      valueHtml: escapeHtml(details.notes),
    });
  }

  const html = renderHacknovaBrandedEmail(
    {
      pageTitle: `Final Round Invitation — ${regCode}`,
      preheader: `You are invited to the HACKNOVA 2027 Round 2 Final Presentation (${regCode}).`,
      badgeLabel: 'Round 2 Invitation',
      badgeTone: 'orange',
      greetingHtml: `Hello ${escapeHtml(registration.teamName)},`,
      leadHtml: `You are officially invited to the <strong style="color:#2D1B69;">Round 2 Final Presentation</strong> of <strong>HACKNOVA 2027</strong>.`,
      subcopyHtml: 'Join the evaluation panel at the scheduled time below to present your solution and live demo.',
      heroPillHtml: regIdPill(regCode),
      showLaptop: true,
      featureBlockHtml: buildHacknovaDetailCard(rows, '#F26F18'),
      showEventInfoStrip: false,
      nextSectionTitle: 'Checklist',
      nextBullets: [
        'Join the meeting link 5–10 minutes prior to your presentation slot.',
        'Test your microphone, screen share, slides, and live prototype beforehand.',
        'All team members should be ready for the jury Q&amp;A session.',
      ],
      ctaLabel: safeMeetUrl ? 'Join Final Round' : 'View Event Details',
      ctaUrl: details.meetUrl && safeMeetUrl ? details.meetUrl : HACKNOVA_EVENT_URL,
      footerNote: `This Round 2 invitation was sent to ${escapeHtml(leader.email)} for HACKNOVA 2027.`,
      recipientEmail: leader.email,
    },
    { assetMode: 'cid' }
  );

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Final Round Invitation (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html,
    text: `Round 2 Final Presentation for ${registration.teamName} (${regCode}). Date: ${details.dateLabel}. Duration: ${details.durationLabel}. Google Meet: ${details.meetUrl || 'TBA'}.${details.notes ? ` Notes: ${details.notes}` : ''}`,
    type: 'ic27_final_round_invitation',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode },
    attachments: getHacknovaEmailCidAttachments(),
  });
}

export async function sendWinnerAnnouncementEmail(
  registration: InnovationRegistration,
  winnerLabel: string
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  const regCode = registration.registrationCode || registration.id;

  const featureBlockHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#FFF5EC;border:1.5px solid #FBD2B2;border-top:4px solid #F26F18;border-radius:12px;">
      <tr>
        <td align="center" style="padding:22px 20px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;">
          <div style="font-size:11px;font-weight:800;letter-spacing:1.6px;text-transform:uppercase;color:#C75308;margin-bottom:6px;">
            Official HACKNOVA 2027 Result
          </div>
          <div style="font-size:24px;font-weight:900;color:#4B1286;line-height:1.25;margin-bottom:6px;">
            &#127942; ${escapeHtml(winnerLabel)}
          </div>
          <div style="font-size:13.5px;color:#3A3550;">
            Awarded to Team <strong style="color:#14122B;">${escapeHtml(registration.teamName)}</strong> (${escapeHtml(regCode)})
          </div>
        </td>
      </tr>
    </table>
  `;

  const html = renderHacknovaBrandedEmail(
    {
      pageTitle: `Winner Announcement — ${regCode}`,
      preheader: `Congratulations! Team ${registration.teamName} (${regCode}) earned ${winnerLabel} at HACKNOVA 2027.`,
      badgeLabel: 'Official Result',
      badgeTone: 'orange',
      greetingHtml: `Congratulations ${escapeHtml(registration.teamName)}!`,
      leadHtml: `Your team has been recognized as <strong style="color:#F26F18;">${escapeHtml(winnerLabel)}</strong> at <strong style="color:#2D1B69;">HACKNOVA 2027</strong>.`,
      subcopyHtml: 'Thank you for building something impactful with the AWS Student Builder Group, Chandigarh University – Uttar Pradesh.',
      heroPillHtml: regIdPill(regCode),
      showLaptop: true,
      featureBlockHtml,
      showEventInfoStrip: false,
      nextSectionTitle: "What's Next?",
      nextBullets: [
        'Our organizing team will reach out regarding certificate issuance and recognition.',
        'Please keep an eye on your email for prize or reward distribution details.',
        'Feel free to showcase your achievement and tag AWS Student Builder Group CU-UP.',
      ],
      ctaLabel: 'View Event Details',
      ctaUrl: HACKNOVA_EVENT_URL,
      footerNote: `This official result email was sent to ${escapeHtml(leader.email)} for HACKNOVA 2027.`,
      recipientEmail: leader.email,
    },
    { assetMode: 'cid' }
  );

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Winner Announcement: ${winnerLabel} (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html,
    text: `Congratulations! Team ${registration.teamName} (${regCode}) earned ${winnerLabel} at ${IC27_EVENT_META.fullTitle}.`,
    type: 'ic27_winner_announcement',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode, winnerLabel },
    attachments: getHacknovaEmailCidAttachments(),
  });
}
