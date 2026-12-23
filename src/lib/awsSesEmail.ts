import nodemailer from 'nodemailer';

/**
 * Amazon SES SMTP adapter reusing existing `nodemailer` dependency.
 * Activates only when AWS_SES_SMTP_HOST, AWS_SES_SMTP_USER, AWS_SES_SMTP_PASS,
 * and AWS_SES_FROM_EMAIL are configured. Otherwise the email dispatcher
 * gracefully falls back to the existing Resend integration.
 */
export function getAwsSesStatus(): {
  configured: boolean;
  host: string | null;
  port: number;
  fromEmail: string | null;
} {
  const host = process.env.AWS_SES_SMTP_HOST?.trim() || null;
  const user = process.env.AWS_SES_SMTP_USER?.trim() || null;
  const pass = process.env.AWS_SES_SMTP_PASS?.trim() || null;
  const fromEmail = process.env.AWS_SES_FROM_EMAIL?.trim() || null;
  const port = Number(process.env.AWS_SES_SMTP_PORT || 587);
  return {
    configured: Boolean(host && user && pass && fromEmail),
    host,
    port: Number.isFinite(port) && port > 0 ? port : 587,
    fromEmail,
  };
}

export async function sendViaAwsSesSmtp(params: {
  to: string;
  subject: string;
  html: string;
  text: string;
}): Promise<{ messageId: string }> {
  const status = getAwsSesStatus();
  if (!status.configured || !status.host || !status.fromEmail) {
    throw new Error('Amazon SES SMTP credentials are not configured.');
  }

  const transporter = nodemailer.createTransport({
    host: status.host,
    port: status.port,
    secure: status.port === 465,
    auth: {
      user: process.env.AWS_SES_SMTP_USER?.trim(),
      pass: process.env.AWS_SES_SMTP_PASS?.trim(),
    },
  });

  const info = await transporter.sendMail({
    from: `"HACKNOVA 2027" <${status.fromEmail}>`,
    to: params.to,
    subject: params.subject,
    html: params.html,
    text: params.text,
  });

  return { messageId: info.messageId || `ses_${Date.now()}` };
}
