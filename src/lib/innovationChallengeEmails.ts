import { sendEmail } from '@/lib/email/service';
import { getAwsSesStatus, sendViaAwsSesSmtp } from '@/lib/awsSesEmail';
import { IC27_EVENT_META, getThemeById } from '@/lib/innovationChallengeConfig';
import { emitStructuredLog } from '@/lib/cloudwatchLogger';
import type { EmailType } from '@/types/email';
import type {
  EmailDeliveryState,
  InnovationRegistration,
  PaymentTransactionRecord,
  Round1SubmissionRecord,
} from '@/types/innovationChallenge';

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapHackathonEmail(title: string, badge: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#0A0A0C;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#F2EEE6;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0A0A0C;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#111114;border:1px solid #26262C;overflow:hidden;">
          <tr>
            <td style="height:3px;background:#E8491D;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:28px 32px 20px 32px;border-bottom:1px solid #232329;">
              <div style="font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#E8491D;margin-bottom:8px;">
                ${escapeHtml(badge)}
              </div>
              <div style="font-size:22px;font-weight:800;letter-spacing:0.6px;color:#FFFFFF;line-height:1.2;">
                ${escapeHtml(IC27_EVENT_META.fullTitle)}
              </div>
              <div style="font-size:12px;color:#9E9AA4;margin-top:6px;">
                ${escapeHtml(IC27_EVENT_META.tagline)} &middot; Organized by ${escapeHtml(IC27_EVENT_META.organizer)}
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:20px 32px;background-color:#08080A;border-top:1px solid #232329;font-size:11px;color:#7D7A84;line-height:1.6;">
              This is an automated transactional message for ${escapeHtml(IC27_EVENT_META.fullTitle)} (${escapeHtml(IC27_EVENT_META.organizer)}).
              If you did not initiate this action, you may safely ignore this email.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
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
}): Promise<EmailDispatchResult> {
  if (process.env.IC27_DISABLE_REAL_EMAIL === 'true') {
    return {
      deliveryStatus: 'SIMULATED',
      messageId: `sim_${params.type}_${Date.now()}`,
      provider: 'SIMULATED',
    };
  }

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

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;color:#F2EEE6;line-height:1.6;">
      Hello <strong style="color:#FFFFFF;">${safeName}</strong>,
    </p>
    <p style="margin:0 0 22px 0;font-size:14px;color:#D4D0C8;line-height:1.6;">
      Your email address was added to team <strong style="color:#FFFFFF;">${safeTeam}</strong> for
      <strong>${escapeHtml(IC27_EVENT_META.fullTitle)}</strong>. Use the one-time verification code below to confirm your email address:
    </p>
    <div style="background-color:#18181D;border:1px solid #E8491D;padding:22px;text-align:center;margin:0 0 22px 0;">
      <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#E8491D;font-weight:700;margin-bottom:10px;">
        Verification Code
      </div>
      <div style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:800;letter-spacing:10px;color:#FFFFFF;padding-left:10px;">
        ${safeOtp}
      </div>
      <div style="font-size:12px;color:#9E9AA4;margin-top:12px;">
        Expires in <strong style="color:#FFFFFF;">${params.expiresMinutes} minutes</strong>
      </div>
    </div>
    <div style="background-color:#1C1110;border-left:3px solid #E8491D;padding:12px 14px;font-size:12px;color:#F5B8A8;line-height:1.55;">
      <strong style="color:#FFFFFF;">Security notice:</strong> Never share this code with anyone.
      This code can only be used once and is bound to your current team registration session.
    </div>
  `;

  return dispatchHackathonEmail({
    to: params.recipientEmail,
    recipientName: params.recipientName,
    subject: `${params.otpCode} — Email Verification Code | ${IC27_EVENT_META.fullTitle}`,
    html: wrapHackathonEmail(`Verification Code — ${IC27_EVENT_META.fullTitle}`, 'Email Verification', bodyHtml),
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

  const participantRows = registration.participants
    .slice()
    .sort((a, b) => a.slot - b.slot)
    .map(
      (p) => `
      <tr>
        <td style="padding:10px 12px;border-bottom:1px solid #232329;font-size:13px;color:#FFFFFF;">${escapeHtml(p.fullName)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #232329;font-size:11px;color:#E8491D;text-transform:uppercase;letter-spacing:0.8px;">${p.role === 'LEADER' ? 'Team Leader' : `Member ${p.slot}`}</td>
      </tr>`
    )
    .join('');

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;color:#F2EEE6;line-height:1.6;">
      Hello <strong style="color:#FFFFFF;">${escapeHtml(leader.fullName)}</strong>,
    </p>
    <p style="margin:0 0 22px 0;font-size:14px;color:#D4D0C8;line-height:1.6;">
      Your team registration for <strong style="color:#FFFFFF;">${escapeHtml(IC27_EVENT_META.fullTitle)}</strong> is confirmed.
      Keep your Registration ID handy for project submissions and all official announcements.
    </p>
    <div style="background-color:#18181D;border:1px solid #2C2C35;padding:18px 20px;margin:0 0 22px 0;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;width:42%;">Registration ID</td><td style="padding:6px 0;font-family:'Courier New',Courier,monospace;font-size:14px;font-weight:700;color:#E8491D;">${escapeHtml(regCode)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Team Name</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#FFFFFF;">${escapeHtml(registration.teamName)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Selected Theme</td><td style="padding:6px 0;font-size:13px;color:#FFFFFF;">${escapeHtml(themeName)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Format</td><td style="padding:6px 0;font-size:13px;color:#FFFFFF;">2-Day Online Innovation Hackathon (48 Hours)</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Status</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#4ADE80;">CONFIRMED</td></tr>
      </table>
    </div>
    <div style="font-size:11px;font-weight:700;letter-spacing:1.6px;text-transform:uppercase;color:#9E9AA4;margin-bottom:8px;">
      Team Members
    </div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#131318;border:1px solid #232329;margin-bottom:22px;">
      ${participantRows}
    </table>
    <ul style="margin:0;padding-left:18px;font-size:13px;color:#D4D0C8;line-height:1.75;">
      <li>Submit your project deck (PPT/PPTX/PDF), GitHub repository URL, and working prototype link from the submission portal.</li>
      <li>Shortlisted teams advance to the Round 2 live presentation over Google Meet.</li>
      <li>Schedule dates and announcements will be emailed directly to verified members.</li>
    </ul>
  `;

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Registration Confirmed (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html: wrapHackathonEmail(`Registration Confirmed — ${regCode}`, 'Registration Confirmed', bodyHtml),
    text: [
      `${IC27_EVENT_META.fullTitle} — Registration Confirmed`,
      `Registration ID: ${regCode}`,
      `Team Name: ${registration.teamName}`,
      `Theme: ${themeName}`,
      `Status: CONFIRMED`,
      '',
      'Participants:',
      ...registration.participants.map((p) => `- ${p.fullName} (${p.role === 'LEADER' ? 'Team Leader' : `Member ${p.slot}`})`),
    ].join('\n'),
    type: 'ic27_registration_confirmation',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode, registrationId: registration.id },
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
  const couponRow =
    registration.couponCode && registration.discountAmountInr > 0
      ? `<tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Original Team Fee</td><td style="padding:6px 0;font-size:12px;color:#D4D0C8;">INR ${registration.originalAmountInr.toFixed(2)}</td></tr>
         <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Coupon (${escapeHtml(registration.couponCode)})</td><td style="padding:6px 0;font-size:12px;color:#4ADE80;">-INR ${registration.discountAmountInr.toFixed(2)}</td></tr>`
      : '';

  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;color:#F2EEE6;line-height:1.6;">
      Hello <strong style="color:#FFFFFF;">${escapeHtml(leader.fullName)}</strong>,
    </p>
    <p style="margin:0 0 22px 0;font-size:14px;color:#D4D0C8;line-height:1.6;">
      This receipt confirms your verified team registration payment for <strong style="color:#FFFFFF;">${escapeHtml(IC27_EVENT_META.fullTitle)}</strong>.
    </p>
    <div style="background-color:#18181D;border:1px solid #2C2C35;padding:18px 20px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;width:44%;">Registration ID</td><td style="padding:6px 0;font-family:monospace;font-size:13px;font-weight:700;color:#E8491D;">${escapeHtml(regCode)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Team Name</td><td style="padding:6px 0;font-size:13px;color:#FFFFFF;">${escapeHtml(registration.teamName)}</td></tr>
        ${couponRow}
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Amount Paid</td><td style="padding:6px 0;font-size:13px;font-weight:700;color:#4ADE80;">${escapeHtml(amountDisplay)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Order ID</td><td style="padding:6px 0;font-family:monospace;font-size:12px;color:#D4D0C8;">${escapeHtml(payment.gatewayOrderId)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Payment ID</td><td style="padding:6px 0;font-family:monospace;font-size:12px;color:#D4D0C8;">${escapeHtml(payment.gatewayPaymentId || 'N/A')}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Verified At</td><td style="padding:6px 0;font-size:12px;color:#D4D0C8;">${escapeHtml(new Date(verifiedAt).toISOString())} (${escapeHtml(verifiedViaLabel)})</td></tr>
      </table>
    </div>
  `;

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Payment Receipt (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html: wrapHackathonEmail(`Payment Receipt — ${regCode}`, 'Payment Receipt', bodyHtml),
    text: [
      `${IC27_EVENT_META.fullTitle} — Payment Receipt`,
      `Registration ID: ${regCode}`,
      `Team Name: ${registration.teamName}`,
      registration.couponCode ? `Coupon Applied: ${registration.couponCode} (-INR ${registration.discountAmountInr})` : '',
      `Amount Paid: ${amountDisplay}`,
      `Order ID: ${payment.gatewayOrderId}`,
      `Payment ID: ${payment.gatewayPaymentId || 'N/A'}`,
      `Verified At: ${verifiedAt} (${verifiedViaLabel})`,
    ]
      .filter(Boolean)
      .join('\n'),
    type: 'ic27_payment_receipt',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode, orderId: payment.gatewayOrderId },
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
  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;color:#F2EEE6;line-height:1.6;">
      Hello <strong style="color:#FFFFFF;">${escapeHtml(leader.fullName)}</strong>,
    </p>
    <p style="margin:0 0 20px 0;font-size:14px;color:#D4D0C8;line-height:1.6;">
      We have received your project submission for <strong style="color:#FFFFFF;">${escapeHtml(IC27_EVENT_META.fullTitle)}</strong>.
    </p>
    <div style="background-color:#18181D;border:1px solid #2C2C35;padding:18px 20px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;width:40%;">Registration ID</td><td style="padding:6px 0;font-family:monospace;font-size:13px;color:#E8491D;">${escapeHtml(regCode)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Project Title</td><td style="padding:6px 0;font-size:13px;color:#FFFFFF;">${escapeHtml(submission.projectTitle || registration.projectTitle || 'Untitled')}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Presentation Deck</td><td style="padding:6px 0;font-size:12px;color:#D4D0C8;">${escapeHtml(submission.fileName)}</td></tr>
        ${submission.githubUrl ? `<tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">GitHub Repository</td><td style="padding:6px 0;font-size:12px;color:#D4D0C8;">${escapeHtml(submission.githubUrl)}</td></tr>` : ''}
        ${submission.demoUrl ? `<tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Prototype / Demo</td><td style="padding:6px 0;font-size:12px;color:#D4D0C8;">${escapeHtml(submission.demoUrl)}</td></tr>` : ''}
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Submitted At</td><td style="padding:6px 0;font-size:12px;color:#D4D0C8;">${escapeHtml(submission.submittedAt)}</td></tr>
      </table>
    </div>
  `;

  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Submission Received (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html: wrapHackathonEmail(`Submission Received — ${regCode}`, 'Project Submission', bodyHtml),
    text: `Project submission received for ${registration.teamName} (${regCode}). Deck: ${submission.fileName}. GitHub: ${submission.githubUrl || 'N/A'}.`,
    type: 'ic27_submission_confirmation',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode },
  });
}

export async function sendShortlistingAnnouncementEmail(
  registration: InnovationRegistration
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  const regCode = registration.registrationCode || registration.id;
  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;color:#F2EEE6;line-height:1.6;">
      Congratulations <strong style="color:#FFFFFF;">${escapeHtml(registration.teamName)}</strong>!
    </p>
    <p style="margin:0 0 18px 0;font-size:14px;color:#D4D0C8;line-height:1.6;">
      Your team (${escapeHtml(regCode)}) has been <strong style="color:#4ADE80;">shortlisted</strong> in Round 1 Initial Evaluation
      of <strong>${escapeHtml(IC27_EVENT_META.fullTitle)}</strong>.
    </p>
    <p style="margin:0;font-size:13px;color:#D4D0C8;line-height:1.65;">
      You will shortly receive your Round 2 Final Presentation invitation with the Google Meet link and presentation slot details.
      Please ensure your live demo and slide deck are ready.
    </p>
  `;
  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Shortlisted for Round 2 (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html: wrapHackathonEmail(`Shortlisted — ${regCode}`, 'Round 1 Shortlist', bodyHtml),
    text: `Congratulations! Team ${registration.teamName} (${regCode}) has been shortlisted for Round 2 of ${IC27_EVENT_META.fullTitle}.`,
    type: 'ic27_shortlisted_announcement',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode },
  });
}

export async function sendFinalRoundInvitationEmail(
  registration: InnovationRegistration,
  details: { dateLabel: string; durationLabel: string; meetUrl: string; notes?: string }
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  const regCode = registration.registrationCode || registration.id;
  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;color:#F2EEE6;line-height:1.6;">
      Hello <strong style="color:#FFFFFF;">${escapeHtml(registration.teamName)}</strong> (${escapeHtml(regCode)}),
    </p>
    <p style="margin:0 0 20px 0;font-size:14px;color:#D4D0C8;line-height:1.6;">
      You are invited to the <strong>Round 2 Final Presentation</strong> of ${escapeHtml(IC27_EVENT_META.fullTitle)}.
    </p>
    <div style="background-color:#18181D;border:1px solid #E8491D;padding:18px 20px;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;width:36%;">Date &amp; Time</td><td style="padding:6px 0;font-size:13px;color:#FFFFFF;">${escapeHtml(details.dateLabel)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Duration</td><td style="padding:6px 0;font-size:13px;color:#FFFFFF;">${escapeHtml(details.durationLabel)}</td></tr>
        <tr><td style="padding:6px 0;font-size:12px;color:#9E9AA4;">Google Meet</td><td style="padding:6px 0;font-size:13px;color:#E8491D;">${details.meetUrl ? `<a href="${escapeHtml(details.meetUrl)}" style="color:#E8491D;">${escapeHtml(details.meetUrl)}</a>` : 'To be shared'}</td></tr>
      </table>
    </div>
    ${details.notes ? `<p style="margin:16px 0 0 0;font-size:13px;color:#D4D0C8;line-height:1.6;">${escapeHtml(details.notes)}</p>` : ''}
  `;
  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Final Round Invitation (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html: wrapHackathonEmail(`Final Round — ${regCode}`, 'Round 2 Invitation', bodyHtml),
    text: `Round 2 Final Presentation for ${registration.teamName} (${regCode}). Date: ${details.dateLabel}. Duration: ${details.durationLabel}. Google Meet: ${details.meetUrl || 'TBA'}.`,
    type: 'ic27_final_round_invitation',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode },
  });
}

export async function sendWinnerAnnouncementEmail(
  registration: InnovationRegistration,
  winnerLabel: string
): Promise<EmailDispatchResult> {
  const leader = registration.participants.find((p) => p.role === 'LEADER');
  if (!leader) return { deliveryStatus: 'FAILED', messageId: null, error: 'Missing team leader record.' };
  const regCode = registration.registrationCode || registration.id;
  const bodyHtml = `
    <p style="margin:0 0 14px 0;font-size:14px;color:#F2EEE6;line-height:1.6;">
      Congratulations <strong style="color:#FFFFFF;">${escapeHtml(registration.teamName)}</strong>!
    </p>
    <p style="margin:0 0 20px 0;font-size:14px;color:#D4D0C8;line-height:1.6;">
      Your team (${escapeHtml(regCode)}) has been recognized as <strong style="color:#E8491D;">${escapeHtml(winnerLabel)}</strong>
      in <strong>${escapeHtml(IC27_EVENT_META.fullTitle)}</strong>.
    </p>
    <p style="margin:0;font-size:13px;color:#D4D0C8;line-height:1.65;">
      Our organizing team will reach out with winner certificate issuance and reward distribution details.
    </p>
  `;
  return dispatchHackathonEmail({
    to: leader.email,
    recipientName: leader.fullName,
    subject: `Winner Announcement: ${winnerLabel} (${regCode}) — ${IC27_EVENT_META.fullTitle}`,
    html: wrapHackathonEmail(`Winner Announcement — ${regCode}`, 'Official Result', bodyHtml),
    text: `Congratulations! Team ${registration.teamName} (${regCode}) earned ${winnerLabel} at ${IC27_EVENT_META.fullTitle}.`,
    type: 'ic27_winner_announcement',
    metadata: { event: IC27_EVENT_META.shortCode, registrationCode: regCode, winnerLabel },
  });
}
